import jwt from "jsonwebtoken";
import OtoVoiceAgent from "../../../models/otovoice/OtoVoiceAgent.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import OtoVoiceIntegration from "../../../models/otovoice/OtoVoiceIntegration.js";
import { decryptSecret } from "../utils/crypto.js";
import { roundUpToFullMinute, enforceMaxDuration } from "../utils/billingGuard.js";
import { generateReply, analyzePostCall, renderPromptTemplate } from "../providers/llm/index.js";
import { transcribeStream } from "../providers/stt/index.js";
import { synthesizeStream } from "../providers/tts/index.js";
import { OTOVOICE_TOOLS, executeTool } from "../tools/registry.js";

/**
 * Phase 2 FreeSWITCH mod_audio_stream event / PCM contract.
 * Documents the JSON/PCM schema used by the future C bridge adapter.
 */
export const FREESWITCH_MOD_AUDIO_STREAM_CONTRACT = {
  version: "1.0.0",
  transport: "websocket",
  events: {
    start: { direction: "FS->Node", payload: ["callId", "agentId", "sampleRate", "codec"] },
    media: { direction: "FS->Node", payload: ["callId", "timestampMs", "audioBase64", "mimeType", "sequence"] },
    barge_in: { direction: "FS->Node", payload: ["callId", "ts"] },
    stop: { direction: "FS->Node", payload: ["callId", "reason"] },
    tts_audio: { direction: "Node->FS", payload: ["callId", "audioBase64", "mimeType", "sequence", "final"] },
    clear_audio: { direction: "Node->FS", payload: ["callId", "reason", "ts"] },
  },
  pcm: {
    encoding: "L16",
    sampleRate: 8000,
    channels: 1,
    frameSizeMs: 20,
  },
};

/**
 * Stub adapter for FreeSWITCH mod_audio_stream bridge (Phase 2).
 */
export function createFreeSwitchStreamAdapter({ callId, agentId, userId }) {
  return {
    callId,
    agentId,
    userId,
    started: false,
    onStart: (opts = {}) => {
      this.started = true;
      return Promise.resolve({ accepted: true, callId });
    },
    onMediaChunk: (audioBase64, mimeType = "audio/l16", opts = {}) => {
      return Promise.resolve({
        enqueued: true,
        bytes: Buffer.byteLength(audioBase64, "base64"),
        callId,
      });
    },
    onBargeIn: () => {
      return Promise.resolve({ cleared: true, callId, ts: Date.now() });
    },
    onStop: (reason = "normal") => {
      this.started = false;
      return Promise.resolve({ stopped: true, callId, reason, ts: Date.now() });
    },
  };
}

export function registerOtoVoiceNamespace(io) {
  const ns = io.of("/otovoice-voice");

  ns.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      if (!token) {
        return next(new Error("authentication token required"));
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (!decoded || !decoded.userId) {
        return next(new Error("invalid token payload"));
      }
      socket.userId = decoded.userId;
      next();
    } catch (err) {
      next(new Error("invalid authentication token"));
    }
  });

  ns.on("connection", (socket) => {
    const session = {
      sessionId: `oto_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
      agent: null,
      integration: null,
      variables: {},
      history: [],
      transcript: "",
      toolCalls: [],
      latencies: [],
      startedAt: null,
      durationGuard: null,
      activeAbortController: null,
      endpointTimer: null,
      speaking: false,
    };

    const clearTurn = () => {
      if (session.activeAbortController) {
        try { session.activeAbortController.abort(); } catch (_) {}
        session.activeAbortController = null;
      }
      if (session.endpointTimer) {
        clearTimeout(session.endpointTimer);
        session.endpointTimer = null;
      }
    };

    const endSessionGuard = () => {
      if (session.durationGuard) {
        try {
          if (typeof session.durationGuard.stop === "function") {
            session.durationGuard.stop();
          }
        } catch (_) {}
        session.durationGuard = null;
      }
    };

    socket.on("START_SESSION", async ({ agentId, variables = {} }, ack) => {
      try {
        if (!agentId) throw new Error("agentId is required");
        const userId = socket.userId;

        const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId }).lean();
        if (!agent) throw new Error("agent not found");

        let integration = null;
        if (agent.integrationId) {
          integration = await OtoVoiceIntegration.findOne({
            _id: agent.integrationId,
            userId,
          }).lean();
          if (integration && integration.secret) {
            try {
              integration.secret = decryptSecret(integration.secret);
            } catch (_) {
              // leave encrypted if decryption fails; downstream can handle
            }
          }
        }

        session.agent = agent;
        session.integration = integration;
        session.variables = variables || {};
        session.history = [];
        session.transcript = "";
        session.toolCalls = [];
        session.latencies = [];
        session.startedAt = Date.now();
        session.speaking = false;

        const maxMinutes = agent.maxDurationMinutes || 10;
        session.durationGuard = enforceMaxDuration(maxMinutes, () => {
          socket.emit("SESSION_TIMEOUT", { reason: "max_duration_reached", ts: Date.now() });
        });

        let tts = null;
        if (agent.firstMessage) {
          try {
            tts = await synthesizeStream({
              text: agent.firstMessage,
              voice: agent.voice,
            });
          } catch (_) {
            tts = {
              audioBase64: "",
              mimeType: "audio/mpeg",
              mock: true,
              warning: "tts_unavailable",
            };
          }
        }

        socket.emit("SESSION_READY", {
          sessionId: session.sessionId,
          agentName: agent.name || "OtoVoice Agent",
          firstMessage: agent.firstMessage || null,
          tts,
          warnings: [],
          config: {
            silenceThresholdMs: agent.silenceThresholdMs ?? 500,
            bargeIn: agent.bargeIn === true,
            maxDurationMinutes: maxMinutes,
            amdEnabled: agent.amdEnabled === true,
            comfortNoise: agent.comfortNoise ?? true,
          },
        });

        if (ack) ack({ ok: true, sessionId: session.sessionId });
      } catch (err) {
        socket.emit("SESSION_ERROR", { error: err.message, ts: Date.now() });
        if (ack) ack({ ok: false, error: err.message });
      }
    });

    socket.on("AUDIO_IN", async ({ audioBase64, mimeType, textOverride, vadSpeaking }) => {
      const turnStart = Date.now();
      try {
        if (!session.agent) {
          socket.emit("ERROR", { code: "SESSION_NOT_STARTED", ts: Date.now() });
          return;
        }

        // Silero VAD barge-in hook
        if (vadSpeaking === true && session.speaking && session.agent.bargeIn) {
          clearTurn();
          session.speaking = false;
          socket.emit("CLEAR_AUDIO", { reason: "barge_in", ts: Date.now() });
          return;
        }

        const silenceThresholdMs = session.agent.silenceThresholdMs ?? 500;
        const isCompleteUtterance = Boolean(textOverride) || Boolean(audioBase64);

        if (session.endpointTimer) {
          clearTimeout(session.endpointTimer);
          session.endpointTimer = null;
        }

        if (!isCompleteUtterance && audioBase64) {
          session.endpointTimer = setTimeout(() => {
            session.endpointTimer = null;
            processTurn({ audioBase64, mimeType, textOverride });
          }, silenceThresholdMs);
          return;
        }

        await processTurn({ audioBase64, mimeType, textOverride });
      } catch (err) {
        socket.emit("ERROR", { code: "AUDIO_IN_FAILED", error: err.message, ts: Date.now() });
      }
    });

    async function processTurn({ audioBase64, mimeType, textOverride }) {
      clearTurn();
      const abortController = new AbortController();
      session.activeAbortController = abortController;
      session.speaking = true;

      let sttMs = 0;
      let sttMock = false;
      let sttWarning = null;
      let userText = textOverride || "";

      if (!userText) {
        const sttStart = Date.now();
        const sttResult = await transcribeStream({
          audioBase64,
          mimeType,
          signal: abortController.signal,
        });
        sttMs = Date.now() - sttStart;
        userText = sttResult.text || "";
        sttMock = sttResult.mock === true;
        sttWarning = sttResult.warning || null;
      }

      session.transcript = session.transcript
        ? `${session.transcript} ${userText}`
        : userText;
      session.history.push({ role: "user", content: userText, ts: Date.now() });

      socket.emit("TRANSCRIPT", {
        role: "user",
        text: userText,
        sttMs,
        mock: sttMock,
        warning: sttWarning,
        ts: Date.now(),
      });

      const llmStart = Date.now();
      const llmResult = await generateReply({
        history: session.history,
        tools: OTOVOICE_TOOLS,
        agent: session.agent,
        variables: session.variables,
        signal: abortController.signal,
        renderPromptTemplate,
      });
      const llmTtftMs = Date.now() - llmStart;
      const replyText = llmResult.text || "";
      session.history.push({ role: "assistant", content: replyText, ts: Date.now() });

      const toolCalls = llmResult.toolCalls || [];
      session.toolCalls = session.toolCalls.concat(toolCalls);

      for (const toolCall of toolCalls) {
        try {
          const toolResult = await executeTool({
            toolCall,
            testMode: true,
            integrations: session.integration ? [session.integration] : [],
          });
          socket.emit("TOOL_CALL", {
            toolCall,
            result: toolResult,
            ts: Date.now(),
          });
        } catch (toolErr) {
          socket.emit("TOOL_CALL_ERROR", {
            toolCall,
            error: toolErr.message,
            ts: Date.now(),
          });
        }
      }

      socket.emit("LLM_REPLY", {
        text: replyText,
        provider: llmResult.provider,
        model: llmResult.model,
        ttftMs: llmTtftMs,
        mock: llmResult.mock === true,
        warning: llmResult.warning || null,
        ts: Date.now(),
      });

      const ttsStart = Date.now();
      const ttsResult = await synthesizeStream({
        text: replyText,
        voice: session.agent.voice,
        signal: abortController.signal,
      });
      const ttsMs = Date.now() - ttsStart;

      session.speaking = true;

      socket.emit("TTS_AUDIO", {
        audioBase64: ttsResult.audioBase64 || "",
        mimeType: ttsResult.mimeType || "audio/mpeg",
        useBrowserSpeech: ttsResult.useBrowserSpeech === true,
        text: replyText,
        ttsMs,
        voice: session.agent.voice,
        provider: ttsResult.provider,
        mock: ttsResult.mock === true,
        warning: ttsResult.warning || null,
        ts: Date.now(),
      });

      const totalMs = Date.now() - turnStart;
      session.latencies.push({ sttMs, llmTtftMs, ttsMs, totalMs, ts: Date.now() });

      socket.emit("LATENCY", {
        sttMs,
        llmTtftMs,
        ttsMs,
        totalMs,
        ts: Date.now(),
      });

      session.speaking = false;
      session.activeAbortController = null;
    }

    socket.on("BARGE_IN", () => {
      clearTurn();
      session.speaking = false;
      socket.emit("CLEAR_AUDIO", { reason: "user_barge_in", ts: Date.now() });
    });

    async function finalizeSession() {
      endSessionGuard();
      clearTurn();

      const now = Date.now();
      const rawDurationSeconds = session.startedAt
        ? Math.max(0, Math.round((now - session.startedAt) / 1000))
        : 0;
      const billedMinutes = roundUpToFullMinute(rawDurationSeconds);

      let callId = null;
      try {
        const call = await OtoVoiceCall.create({
          callId: session.sessionId,
          userId: socket.userId,
          agentId: session.agent ? session.agent._id : null,
          mode: "webrtc_test",
          status: "completed",
          startedAt: session.startedAt || now,
          endedAt: now,
          rawDurationSeconds,
          billedMinutes,
          transcript: session.transcript,
          toolCalls: session.toolCalls,
          latencies: session.latencies,
        });
        callId = call._id || call.callId || session.sessionId;

        (async () => {
          try {
            await analyzePostCall({
              callId,
              transcript: session.transcript,
              history: session.history,
              agent: session.agent,
              variables: session.variables,
            });
          } catch (_) {
            // post-call analysis failures must not break session end flow
          }
        })();
      } catch (err) {
        socket.emit("SESSION_END_ERROR", { error: err.message, ts: Date.now() });
      }

      socket.emit("SESSION_ENDED", {
        callId,
        rawDurationSeconds,
        billedMinutes,
        ts: now,
      });
    }

    socket.on("STOP_SESSION", async () => {
      await finalizeSession();
    });

    socket.on("disconnect", () => {
      endSessionGuard();
      clearTurn();
      (async () => {
        try {
          if (!session.startedAt) return;
          const now = Date.now();
          const rawDurationSeconds = Math.max(
            0,
            Math.round((now - session.startedAt) / 1000)
          );
          const billedMinutes = roundUpToFullMinute(rawDurationSeconds);
          await OtoVoiceCall.create({
            callId: session.sessionId,
            userId: socket.userId,
            agentId: session.agent ? session.agent._id : null,
            mode: "webrtc_test",
            status: "completed",
            startedAt: session.startedAt || now,
            endedAt: now,
            rawDurationSeconds,
            billedMinutes,
            transcript: session.transcript,
            toolCalls: session.toolCalls,
            latencies: session.latencies,
            endedByDisconnect: true,
          });
          await analyzePostCall({
            callId: session.sessionId,
            transcript: session.transcript,
            history: session.history,
            agent: session.agent,
            variables: session.variables,
          });
        } catch (_) {
          // disconnect cleanup is best-effort
        }
      })();
    });
  });

  return ns;
}
