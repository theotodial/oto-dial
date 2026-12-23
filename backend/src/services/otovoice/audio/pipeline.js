import jwt from "jsonwebtoken";
import OtoVoiceAgent from "../../../models/otovoice/OtoVoiceAgent.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import OtoVoiceIntegration from "../../../models/otovoice/OtoVoiceIntegration.js";
import { decryptSecret } from "../utils/crypto.js";
import { enforceMaxDuration } from "../utils/billingGuard.js";
import { generateReply, analyzePostCall, renderPromptTemplate } from "../providers/llm/index.js";
import { transcribeStream } from "../providers/stt/index.js";
import { synthesizeStream } from "../providers/tts/index.js";
import { OTOVOICE_TOOLS, executeTool } from "../tools/registry.js";
import { retrieveKnowledgeChunks, formatKnowledgeContext } from "../knowledge/index.js";
import { buildSystemPromptForTurn, filterToolsForAgent, evaluateFlowTransition, renderAgentTemplate } from "../flow/engine.js";
import { getCallerMemory, detectTimezoneFromPhone, updateCallerMemoryAfterCall } from "../memory/contacts.js";
import { humanizeForSpeech, pickFillerPhrase, pickBackchannel, shouldPlayBackchannel } from "../speech/shaping.js";
import { normalizeSpokenEmails } from "../speech/emailNormalizer.js";
import { providerForVoice } from "../providers/tts/index.js";
import { evaluatePostCallQA } from "../qa/evaluator.js";
import { generateReplyStream } from "../providers/llm/streaming.js";
import { getCachedFillerClip } from "../speech/fillerCache.js";
import { detectOptOutPhrase, markContactDnc } from "../campaigns/runner.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";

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
      direction: "inbound",
      ringing: false,
      finalized: false,
      history: [],
      transcriptEntries: [],
      toolCalls: [],
      latencies: [],
      startedAt: null,
      durationGuard: null,
      activeAbortController: null,
      endpointTimer: null,
      speaking: false,
      callerPhone: "",
      timezone: "America/New_York",
      callerMemoryText: "",
      lastCallSummary: "",
      contactId: null,
      currentStepIndex: 0,
      silenceTimer: null,
      silenceRepromptCount: 0,
    };

    const ttsOpts = () => {
      const voice = session.agent?.voice || "aura-2-thalia-en";
      let apiKey = "";
      const enc = session.integration?.providers?.tts?.encryptedApiKey;
      if (enc) {
        try { apiKey = decryptSecret(enc); } catch { apiKey = ""; }
      }
      return {
        provider: providerForVoice(voice, session.integration?.providers?.tts?.provider || "deepgram"),
        encoding: "mp3",
        rate: session.agent?.speechRate ?? 4,
        pitch: session.agent?.speechPitch ?? 0,
        apiKey,
        humanize: session.agent?.speechShaping?.enabled !== false,
        signal: session.activeAbortController?.signal,
      };
    };
    const speakText = (text) => {
      if (session.agent?.speechShaping?.enabled === false) return text;
      const bookingConfirm = /\b(confirm|email|appointment|booked|tuesday|wednesday|thursday|friday|monday|saturday|sunday)\b/i.test(text || "")
        && /\b(\d|am|pm|dot com|@)\b/i.test(text || "");
      const maxSentences = bookingConfirm ? 2 : 1;
      return humanizeForSpeech(text, { maxSentences });
    };
    const decryptMaybe = (value) => {
      if (!value) return "";
      try { return decryptSecret(value); } catch { return ""; }
    };
    const sttOpts = () => ({
      provider: session.integration?.providers?.stt?.provider || "groq_whisper_turbo",
      apiKey: decryptMaybe(session.integration?.providers?.stt?.encryptedApiKey) || process.env.GROQ_API_KEY || "",
      language: "en",
    });
    const llmOpts = () => ({
      provider: session.integration?.providers?.liveLlm?.provider || "groq_gpt_oss_20b",
      model: session.integration?.providers?.liveLlm?.model || "openai/gpt-oss-20b",
      apiKey: decryptMaybe(session.integration?.providers?.liveLlm?.encryptedApiKey) || process.env.GROQ_API_KEY || "",
      timeoutMs: 25000,
      maxTokens: 220,
      maxSentences: 1,
      reasoningEffort: "low",
      signal: session.activeAbortController?.signal,
    });
    const turnVars = () => ({
      ...(session.agent?.variableDefaults || {}),
      ...session.variables,
    });
    const emitState = (state, extra = {}) => {
      socket.emit("TURN_STATE", { state, ts: Date.now(), ...extra });
    };

    const clampSilenceSeconds = (seconds) => {
      const s = Number(seconds) || 8;
      return Math.min(120, Math.max(3, s));
    };

    const clearSilenceTimer = () => {
      if (session.silenceTimer) {
        clearTimeout(session.silenceTimer);
        session.silenceTimer = null;
      }
    };

    const resetSilenceTimer = () => {
      clearSilenceTimer();
      if (!session.agent || session.finalized) return;
      const shaping = session.agent.speechShaping || {};
      if (!shaping.silenceRepromptSeconds) return;
      const intervalMs = clampSilenceSeconds(shaping.silenceRepromptSeconds) * 1000;
      session.silenceTimer = setTimeout(async () => {
        if (session.speaking || session.finalized) {
          resetSilenceTimer();
          return;
        }
        session.silenceRepromptCount += 1;
        const maxReprompts = shaping.maxSilenceReprompts ?? 2;
        const repromptText = shaping.silenceRepromptText || "Are you still there?";
        if (session.silenceRepromptCount <= maxReprompts) {
          socket.emit("SILENCE_REPROMPT", {
            text: repromptText,
            count: session.silenceRepromptCount,
            ts: Date.now(),
          });
          try {
            const tts = await synthesizeStream(speakText(repromptText), session.agent.voice || "aura-2-thalia-en", ttsOpts());
            socket.emit("TTS_AUDIO", {
              audioBase64: tts.audioBase64 || "",
              mimeType: tts.mimeType || "audio/mpeg",
              useBrowserSpeech: tts.useBrowserSpeech === true,
              text: repromptText,
              ttsMs: tts.ttsMs ?? 0,
              voice: session.agent.voice,
              provider: tts.provider,
              mock: tts.mock === true,
              warning: tts.warning || null,
              ts: Date.now(),
            });
          } catch (_) {
            // TTS failure for reprompt is non-fatal
          }
          resetSilenceTimer();
        } else {
          socket.emit("SILENCE_REPROMPT", {
            text: "Thanks for calling, goodbye.",
            ending: true,
            count: session.silenceRepromptCount,
            ts: Date.now(),
          });
          finalizeSession();
        }
      }, intervalMs);
    };

    const clearTurn = () => {
      clearSilenceTimer();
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

    async function startActiveCall(ack) {
      session.startedAt = Date.now();
      const maxMinutes = session.agent.maxDurationMinutes || 5;
      session.durationGuard = enforceMaxDuration(session.sessionId, maxMinutes, () => {
        socket.emit("SESSION_TIMEOUT", { reason: "max_duration_reached", ts: Date.now() });
      });
      session.durationGuard.start();

      const rawGreeting = session.agent.firstMessage || ("Hi, this is " + (session.agent.name || "your AI assistant") + ". How can I help you today?");
      const greetingText = speakText(renderAgentTemplate(rawGreeting, {
        ...turnVars(),
        timezone: session.timezone,
        caller_memory: session.callerMemoryText,
        last_call_summary: session.lastCallSummary,
        agent_name: session.variables.agent_name || session.agent?.variableDefaults?.agent_name || session.agent?.name || "",
        company_name: session.variables.company_name || session.agent?.variableDefaults?.company_name || session.variables.company || "",
      }));

      const greetingAbort = new AbortController();
      session.activeAbortController = greetingAbort;
      session.speaking = true;
      let tts = null;
      let greetingStreamed = false;
      const greetingStreamId = `${session.sessionId}-greeting`;
      try {
        tts = await synthesizeStream(greetingText, session.agent.voice || "aura-2-thalia-en", {
          ...ttsOpts(),
          signal: greetingAbort.signal,
          onChunk: (buf, meta) => {
            if (greetingAbort.signal.aborted || !socket.connected || !buf?.length) return;
            greetingStreamed = true;
            socket.emit("TTS_AUDIO_CHUNK", {
              streamId: greetingStreamId,
              audioBase64: buf.toString("base64"),
              mimeType: meta.mimeType || "audio/mpeg",
              done: false,
              ttsMs: meta.ttsMs || 0,
              text: greetingText,
              voice: session.agent.voice || "aura-2-thalia-en",
              ts: Date.now(),
            });
          },
        });
        if (greetingStreamed) {
          socket.emit("TTS_AUDIO_CHUNK", { streamId: greetingStreamId, done: true, ttsMs: tts?.ttsMs || 0, ts: Date.now() });
          tts = { ...tts, audioBase64: "", streamed: true };
        }
      } catch {
        tts = greetingAbort.signal.aborted || greetingStreamed
          ? { audioBase64: "", mimeType: "audio/mpeg", streamed: greetingStreamed, useBrowserSpeech: false }
          : { audioBase64: "", mimeType: "audio/mpeg", useBrowserSpeech: true, mock: true, warning: "tts_unavailable" };
      }

      session.history.push({ role: "assistant", content: greetingText });
      session.transcriptEntries.push({ role: "assistant", text: greetingText, ts: new Date() });

      socket.emit("SESSION_READY", {
        sessionId: session.sessionId,
        direction: session.direction,
        agentName: session.agent.name,
        firstMessage: greetingText,
        tts,
        warnings: [],
        currentStepIndex: session.currentStepIndex,
        totalSteps: session.agent.flowSteps?.length || 0,
        mode: session.agent.mode || "single_prompt",
        timezone: session.timezone,
        hasCallerMemory: Boolean(session.callerMemoryText),
        config: {
          silenceThresholdMs: session.agent.silenceThresholdMs ?? 500,
          bargeIn: session.agent.bargeIn !== false,
          maxDurationMinutes: maxMinutes,
          amdEnabled: Boolean(session.agent.amdEnabled),
          comfortNoise: session.agent.comfortNoise !== false,
          comfortNoiseDb: session.agent.comfortNoiseDb ?? -38,
        },
      });

      session.speaking = false;
      session.activeAbortController = null;
      resetSilenceTimer();
      emitState("speaking");

      ack?.({ ok: true, sessionId: session.sessionId, direction: session.direction });
    }

    socket.on("START_SESSION", async ({ agentId, variables = {}, direction = "inbound", callerPhone = "", timezone = "" }, ack) => {
      try {
        if (!agentId) throw new Error("agentId is required");
        const userId = socket.userId;

        const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId }).lean();
        if (!agent) throw new Error("agent not found");

        const integration = await OtoVoiceIntegration.findOne({ userId }).lean();
        if (integration && integration.secret) {
          try {
            integration.secret = decryptSecret(integration.secret);
          } catch (_) {
            // leave encrypted if decryption fails
          }
        }

        const mem = await getCallerMemory({ userId, workspaceId: agent.workspaceId || "", phone: callerPhone });
        const resolvedTimezone = timezone || mem.timezone || detectTimezoneFromPhone(callerPhone, mem.contact) || "America/New_York";

        session.agent = agent;
        session.integration = integration;
        session.variables = variables || {};
        session.direction = direction === "outbound" ? "outbound" : "inbound";
        session.ringing = false;
        session.finalized = false;
        session.history = [];
        session.transcriptEntries = [];
        session.toolCalls = [];
        session.latencies = [];
        session.startedAt = null;
        session.speaking = false;
        session.callerPhone = callerPhone;
        session.timezone = resolvedTimezone;
        session.callerMemoryText = mem.callerMemoryText || "";
        session.lastCallSummary = mem.lastCallSummary || "";
        session.contactId = mem.contact ? mem.contact._id : null;
        session.currentStepIndex = 0;
        session.silenceRepromptCount = 0;

        if (session.direction === "outbound") {
          session.ringing = true;
          socket.emit("INCOMING_TEST_CALL", {
            sessionId: session.sessionId,
            agentId: String(agent._id),
            agentName: agent.name,
            voice: agent.voice || "en-US-AriaNeural",
            firstMessage: agent.firstMessage || "",
            direction: "outbound",
            ts: Date.now(),
          });
          return ack?.({ ok: true, sessionId: session.sessionId, ringing: true, direction: "outbound" });
        }

        await startActiveCall(ack);
      } catch (err) {
        socket.emit("SESSION_ERROR", { error: err.message, ts: Date.now() });
        if (ack) ack({ ok: false, error: err.message });
      }
    });

    socket.on("ACCEPT_CALL", async (ack) => {
      if (!session.agent || !session.ringing) {
        return ack?.({ ok: false, error: "no_ringing_call" });
      }
      session.ringing = false;
      await startActiveCall(ack);
    });

    socket.on("DECLINE_CALL", (ack) => {
      session.ringing = false;
      session.agent = null;
      socket.emit("SESSION_ENDED", {
        callId: null,
        reason: "declined",
        rawDurationSeconds: 0,
        billedMinutes: 0,
        costUsd: 0,
        ts: Date.now(),
      });
      ack?.({ ok: true });
    });

    socket.on("AUDIO_IN", async ({ audioBase64, mimeType, textOverride, vadSpeaking }) => {
      const turnStart = Date.now();
      try {
        if (!session.agent) {
          socket.emit("ERROR", { code: "SESSION_NOT_STARTED", ts: Date.now() });
          return;
        }

        if (vadSpeaking === true && session.speaking && session.agent?.bargeIn !== false) {
          clearTurn();
          session.speaking = false;
          socket.emit("CLEAR_AUDIO", { reason: "barge_in", ts: Date.now() });
          return;
        }

        await processTurn({ audioBase64, mimeType, textOverride, turnStart });
      } catch (err) {
        session.speaking = false;
        session.activeAbortController = null;
        socket.emit("ERROR", { code: "AUDIO_IN_FAILED", error: err.message, ts: Date.now() });
        emitState("listening", { error: err.message });
        resetSilenceTimer();
      }
    });

    async function processTurn({ audioBase64, mimeType, textOverride, turnStart }) {
      clearSilenceTimer();
      session.silenceRepromptCount = 0;
      const abortController = new AbortController();
      session.activeAbortController = abortController;
      session.speaking = true;
      emitState(textOverride ? "thinking" : "transcribing");

      let sttMs = 0;
      let sttMock = false;
      let sttWarning = null;
      let userText = textOverride ? normalizeSpokenEmails(textOverride) : "";

      if (!userText) {
        const sttStart = Date.now();
        const sttResult = await transcribeStream(audioBase64, {
          ...sttOpts(),
          mimeType: mimeType || "audio/wav",
        });
        sttMs = sttResult.sttMs ?? Date.now() - sttStart;
        userText = sttResult.text || "";
        sttMock = sttResult.mock === true;
        sttWarning = sttResult.warning || null;
      }

      if (!userText.trim()) {
        socket.emit("TRANSCRIPT", {
          role: "user",
          text: "",
          sttMs,
          mock: sttMock,
          warning: sttWarning || "Empty speech",
          ts: Date.now(),
        });
        session.speaking = false;
        session.activeAbortController = null;
        emitState("listening", { error: sttWarning || "I didn't catch that. Try again, or hold to talk." });
        resetSilenceTimer();
        return;
      }

      session.history.push({ role: "user", content: userText, ts: new Date() });
      session.transcriptEntries.push({ role: "user", text: userText, ts: new Date() });

      socket.emit("TRANSCRIPT", {
        role: "user",
        text: userText,
        sttMs,
        mock: sttMock,
        warning: sttWarning,
        ts: Date.now(),
      });

      let knowledgeContext = "";
      let kbHits = [];
      if (session.agent.knowledgeBaseIds?.length > 0) {
        try {
          kbHits = await retrieveKnowledgeChunks({
            userId: socket.userId,
            kbIds: session.agent.knowledgeBaseIds,
            query: userText,
            topK: 3,
          });
          knowledgeContext = formatKnowledgeContext(kbHits);
          socket.emit("KB_HITS", {
            hits: kbHits.map((h) => ({
              sourceTitle: h.sourceTitle,
              score: h.score,
              snippet: h.text.slice(0, 140),
            })),
            ts: Date.now(),
          });
        } catch (_) {
          // KB failures are non-fatal
        }
      }

      const vadEndToSttMs = Math.max(0, Date.now() - turnStart - sttMs);
      if (session.callerPhone && detectOptOutPhrase(userText)) {
        markContactDnc({
          userId: socket.userId,
          workspaceId: session.agent?.workspaceId || "",
          phone: session.callerPhone,
          reason: "In-call opt-out request",
        }).catch(() => {});
      }

      emitState("thinking", { userText });
      const builtPrompt = buildSystemPromptForTurn({
        agent: session.agent,
        stepIndex: session.currentStepIndex,
        variables: turnVars(),
        knowledgeContext,
        callerMemoryText: session.callerMemoryText,
        lastCallSummary: session.lastCallSummary,
        timezone: session.timezone,
      });
      const renderedSystemPrompt = typeof builtPrompt === "string" ? builtPrompt : (builtPrompt?.systemPrompt || "");

      const availableTools = filterToolsForAgent(session.agent, OTOVOICE_TOOLS, session.currentStepIndex);

      const llmStart = Date.now();
      let ttsFirstByteMs = 0;
      let streamedAudioEmitted = false;
      const voiceId = session.agent.voice || "aura-2-thalia-en";
      const voiceOpts = ttsOpts();
      const llmMessages = [
        { role: "system", content: renderedSystemPrompt },
        ...session.history.map((h) => ({ role: h.role, content: h.content })),
      ];
      const llmResult = await generateReplyStream(
        llmMessages,
        availableTools,
        llmOpts(),
        async (sentence) => {
          if (abortController.signal.aborted) return;
          if (!sentence || !sentence.trim() || !socket.connected) return;
          const cleanSent = speakText(sentence);
          if (!cleanSent.trim()) return;
          const t0 = Date.now();
          const streamId = `${session.sessionId}-${t0}-${Math.random().toString(16).slice(2)}`;
          let chunkStreamed = false;
          const chunkTts = await synthesizeStream(cleanSent, voiceId, {
            ...voiceOpts,
            onChunk: (buf, meta) => {
              if (abortController.signal.aborted || !socket.connected || !buf?.length) return;
              if (!chunkStreamed) {
                chunkStreamed = true;
                streamedAudioEmitted = true;
                emitState("speaking");
                if (!ttsFirstByteMs) ttsFirstByteMs = meta.ttsMs || (Date.now() - t0);
              }
              socket.emit("TTS_AUDIO_CHUNK", {
                streamId,
                audioBase64: buf.toString("base64"),
                mimeType: meta.mimeType || "audio/mpeg",
                done: false,
                ttsMs: meta.ttsMs || (Date.now() - t0),
                text: cleanSent,
                voice: voiceId,
                ts: Date.now(),
              });
            },
          });
          if (abortController.signal.aborted) return;
          if (chunkStreamed) {
            socket.emit("TTS_AUDIO_CHUNK", { streamId, done: true, ttsMs: chunkTts?.ttsMs || ttsFirstByteMs, ts: Date.now() });
            return;
          }
          if (!ttsFirstByteMs) ttsFirstByteMs = chunkTts?.ttsMs || (Date.now() - t0);
          if (chunkTts?.audioBase64 || chunkTts?.useBrowserSpeech) {
            streamedAudioEmitted = true;
            emitState("speaking");
            socket.emit("TTS_AUDIO", {
              audioBase64: chunkTts.audioBase64 || "",
              mimeType: chunkTts.mimeType || "audio/mpeg",
              useBrowserSpeech: chunkTts.useBrowserSpeech === true || !chunkTts.audioBase64,
              text: cleanSent,
              ttsMs: chunkTts.ttsMs || (Date.now() - t0),
              voice: voiceId,
              streamed: true,
              ts: Date.now(),
            });
          }
        }
      );
      if (abortController.signal.aborted) {
        session.speaking = false;
        session.activeAbortController = null;
        emitState("listening");
        return;
      }
      const llmTtftMs = llmResult.ttftMs ?? Date.now() - llmStart;
      let llmMs = llmResult.totalMs ?? Date.now() - llmStart;
      let replyText = llmResult.text || "";

      const toolCalls = llmResult.toolCalls || [];
      if (toolCalls.length > 0) {
        try {
          const filler = pickBackchannel() || pickFillerPhrase(session.agent);
          socket.emit("FILLER_PHRASE", { text: filler, ts: Date.now() });
          const fillerClip = await getCachedFillerClip(filler, voiceId, (text, voice) => synthesizeStream(text, voice, { ...voiceOpts, rawText: true }));
          if (fillerClip?.audioBase64) {
            socket.emit("TTS_AUDIO", { audioBase64: fillerClip.audioBase64, mimeType: fillerClip.mimeType || "audio/mpeg", text: filler, ttsMs: fillerClip.ttsMs || 0, cached: fillerClip.cached, filler: true, ts: Date.now() });
          }
        } catch (_) {
          // filler phrase failure is non-fatal
        }
        for (const tc of toolCalls) {
          try {
            const tcName = tc.function?.name || tc.name;
            let tcArgs = {};
            try {
              tcArgs = JSON.parse(tc.function?.arguments ?? "{}");
            } catch (_) {
              tcArgs = {};
            }
            const toolResult = await executeTool(tcName, tcArgs, {
              testMode: true,
              integrations: session.integration,
              synthesizeFn: synthesizeStream,
            });
            socket.emit("TOOL_CALL", {
              tool: tcName,
              args: tcArgs,
              result: toolResult,
              ts: Date.now(),
            });
            session.toolCalls.push({
              name: tcName,
              args: tcArgs,
              result: toolResult,
              mode: toolResult?.mode || "mock",
              ts: new Date(),
            });
          } catch (toolErr) {
            socket.emit("TOOL_CALL_ERROR", {
              toolCall: tc,
              error: toolErr.message,
              ts: Date.now(),
            });
          }
        }
      }

      const flowTransition = evaluateFlowTransition({
        agent: session.agent,
        currentStepIndex: session.currentStepIndex,
        userText,
        assistantReply: replyText,
        toolCalls,
      });

      if (flowTransition && flowTransition.transitioned) {
        const nextStepIndex = flowTransition.nextStepIndex ?? session.currentStepIndex;
        session.currentStepIndex = nextStepIndex;
        socket.emit("FLOW_STEP", {
          stepIndex: nextStepIndex,
          totalSteps: session.agent.flowSteps?.length || 0,
          stepName: session.agent.flowSteps?.[nextStepIndex]?.name || "",
          transitioned: true,
          reason: flowTransition.reason || "",
          ts: Date.now(),
        });
      }

      if (toolCalls.length && !String(replyText).trim()) {
        const toolSummary = session.toolCalls.slice(-toolCalls.length).map((tc) => `${tc.name}: ${JSON.stringify(tc.result || {})}`).join(" | ");
        const follow = await generateReply(
          [
            ...llmMessages,
            { role: "assistant", content: `Tool results: ${toolSummary}. Answer the caller in one or two short sentences.` },
          ],
          [],
          llmOpts(),
        );
        replyText = follow.text || "Got it. What would you like to do next?";
        llmMs += follow.totalMs || 0;
      }
      if (!String(replyText).trim()) replyText = "Sorry, I missed that. Could you say it again?";

      session.history.push({ role: "assistant", content: replyText, ts: new Date() });
      session.transcriptEntries.push({ role: "assistant", text: replyText, ts: new Date() });

      const cleanReply = String(flowTransition?.cleanReply || replyText || "").trim();
      const spokenReply = speakText(cleanReply) || cleanReply || "Sorry, could you say that again?";
      if (!toolCalls.length && shouldPlayBackchannel({ replyText: spokenReply })) {
        const reaction = pickBackchannel();
        try {
          const reactionClip = await getCachedFillerClip(reaction, voiceId, (text, voice) => synthesizeStream(text, voice, { ...voiceOpts, rawText: true }));
          if (reactionClip?.audioBase64) {
            socket.emit("TTS_AUDIO", { audioBase64: reactionClip.audioBase64, mimeType: reactionClip.mimeType || "audio/mpeg", text: reaction, cached: reactionClip.cached, filler: true, ts: Date.now() });
          }
        } catch (_) {}
      }

      socket.emit("LLM_REPLY", {
        text: spokenReply,
        provider: llmResult.provider,
        model: llmResult.model,
        ttftMs: llmTtftMs,
        mock: llmResult.mock === true,
        warning: llmResult.warning || null,
        ts: Date.now(),
      });

      let ttsMs = ttsFirstByteMs;
      if (!streamedAudioEmitted) {
        const ttsStart = Date.now();
        const ttsResult = await synthesizeStream(spokenReply, voiceId, voiceOpts);
        ttsMs = ttsResult.ttsMs ?? Date.now() - ttsStart;
        if (!ttsFirstByteMs) ttsFirstByteMs = ttsMs;

        emitState("speaking");
        socket.emit("TTS_AUDIO", {
          audioBase64: ttsResult.audioBase64 || "",
          mimeType: ttsResult.mimeType || "audio/mpeg",
          useBrowserSpeech: ttsResult.useBrowserSpeech === true || !ttsResult.audioBase64,
          text: spokenReply,
          ttsMs,
          voice: voiceId,
          provider: ttsResult.provider,
          mock: ttsResult.mock === true,
          warning: ttsResult.warning || null,
          ts: Date.now(),
        });
      }

      const totalTurnLatencyMs = Date.now() - turnStart;
      const latencyEntry = {
        turn: session.latencies.length + 1,
        vadEndToSttMs,
        sttMs,
        llmMs,
        llmTtftMs,
        ttsMs,
        ttsFirstByteMs,
        totalMs: totalTurnLatencyMs,
        totalTurnLatencyMs,
        ts: new Date(),
      };
      session.latencies.push(latencyEntry);

      socket.emit("LATENCY", {
        ...latencyEntry,
        ts: Date.now(),
      });

      session.speaking = false;
      session.activeAbortController = null;
      emitState("listening");
      resetSilenceTimer();
    }

    socket.on("BARGE_IN", () => {
      clearTurn();
      session.speaking = false;
      socket.emit("CLEAR_AUDIO", { reason: "user_barge_in", ts: Date.now() });
      emitState("listening");
    });

    async function finalizeSession() {
      if (session.finalized || !session.startedAt) return;
      session.finalized = true;

      clearSilenceTimer();
      endSessionGuard();
      clearTurn();

      const now = Date.now();
      const rawDurationSeconds = Math.max(0, Math.round((now - session.startedAt) / 1000));
      const avgField = (field) => {
        const vals = session.latencies.map((l) => l[field]).filter((v) => Number.isFinite(v));
        return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
      };

      let call;
      try {
        call = await OtoVoiceCall.create({
          userId: socket.userId,
          agentId: session.agent ? session.agent._id : null,
          agentName: session.agent ? session.agent.name : "",
          mode: "webrtc_test",
          direction: session.direction || "inbound",
          status: "completed",
          startedAt: new Date(session.startedAt),
          endedAt: new Date(),
          rawDurationSeconds,
          billedMinutes: 0,
          costUsd: 0,
          callerPhone: session.callerPhone || "",
          toNumber: session.callerPhone || "",
          contactId: session.contactId || null,
          latency: {
            vadEndToSttMs: avgField("vadEndToSttMs"),
            sttMs: avgField("sttMs"),
            llmTtftMs: avgField("llmTtftMs"),
            ttsMs: avgField("ttsMs"),
            ttsFirstByteMs: avgField("ttsFirstByteMs"),
            totalMs: avgField("totalTurnLatencyMs"),
            totalTurnLatencyMs: avgField("totalTurnLatencyMs"),
          },
          turnLatencies: session.latencies,
          transcript: session.transcriptEntries,
          toolCalls: session.toolCalls,
        });

        (async () => {
          try {
            const analysis = await analyzePostCall(session.transcriptEntries);
            const qaResult = await evaluatePostCallQA({
              transcript: session.transcriptEntries,
              agent: session.agent,
              analysis,
            });
            const updatedCall = await OtoVoiceCall.findByIdAndUpdate(call._id, {
              summary: analysis.summary,
              outcome: analysis.outcome,
              actionItems: analysis.actionItems,
              emailDraft: analysis.emailDraft,
              qaResult,
            }, { new: true });
            dispatchCallWebhook({ userId: socket.userId, call: updatedCall || call, agent: session.agent }).catch(() => {});
            if (session.callerPhone) {
              try {
                await updateCallerMemoryAfterCall({
                  userId: socket.userId,
                  workspaceId: session.agent?.workspaceId || "",
                  phone: session.callerPhone,
                  transcript: session.transcriptEntries,
                  analysis,
                });
              } catch (_) {
                // memory update failure is non-fatal
              }
            }
          } catch (_) {
            // post-call analysis failures must not break session end flow
          }
        })();
      } catch (err) {
        socket.emit("SESSION_END_ERROR", { error: err.message, ts: Date.now() });
        return;
      }

      socket.emit("SESSION_ENDED", {
        callId: String(call._id),
        rawDurationSeconds,
        billedMinutes: 0,
        costUsd: 0,
        ts: Date.now(),
      });
    }

    socket.on("STOP_SESSION", async () => {
      clearSilenceTimer();
      await finalizeSession();
    });

    socket.on("disconnect", () => {
      clearSilenceTimer();
      finalizeSession();
    });
  });

  return ns;
}

export function attachOtoVoicePipeline(io) {
  return registerOtoVoiceNamespace(io);
}
