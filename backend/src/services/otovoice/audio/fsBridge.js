import { WebSocketServer } from "ws";
import { URL } from "node:url";
import {
  OtoVoiceAgent,
  OtoVoiceCall,
  OtoVoiceIntegration,
  OtoVoiceWallet,
  OtoVoiceUsageLog,
} from "../../../models/otovoice/index.js";
import { decryptSecret } from "../utils/crypto.js";
import {
  roundUpToFullMinute,
  canStartCall,
  enforceMaxDuration,
} from "../utils/billingGuard.js";
import {
  generateReply,
  analyzePostCall,
  renderPromptTemplate,
} from "../providers/llm/index.js";
import { transcribeStream } from "../providers/stt/index.js";
import { synthesizeStream } from "../providers/tts/index.js";
import {
  OTOVOICE_TOOLS,
  executeTool,
  buildCallDateContext,
} from "../tools/registry.js";
import {
  createVadDetector,
  detectVoicemailGreeting,
  splitIntoSentences,
  resamplePcm16,
  pcm16ToWav,
  getCachedFillerAudio,
  FILLER_PHRASE,
} from "./vad.js";
import { getEsl } from "../../freeswitch/fsTelephonyService.js";

export function handleBargeIn(session, { ws, eslApi } = {}) {
  if (session.activeAbortController) {
    try { session.activeAbortController.abort(); } catch {}
    session.activeAbortController = null;
  }
  session.aiSpeaking = false;
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ event: "CLEAR_AUDIO", reason: "barge_in", ts: Date.now() }));
  }
  if (session.fsUuid && eslApi) {
    Promise.resolve(eslApi(`uuid_break ${session.fsUuid} all`)).catch(() => {});
  }
}

export async function settleAndAnalyzeCall({
  callId,
  userId,
  agentId,
  mode = "phone_outbound",
  rawDurationSeconds = 0,
  transcript = [],
  toolCalls = [],
  latencies = {},
  audioUrl = null,
  integration = null,
  models = null,
} = {}) {
  const CallModel = models?.OtoVoiceCall || OtoVoiceCall;
  const WalletModel = models?.OtoVoiceWallet || OtoVoiceWallet;
  const UsageLogModel = models?.OtoVoiceUsageLog || OtoVoiceUsageLog;

  const billedMinutes = roundUpToFullMinute(rawDurationSeconds);
  let costUsd = 0;
  const isPhone = mode === "phone_outbound" || mode === "phone_inbound";

  if (isPhone) {
    let wallet = await WalletModel.findOne({ userId });
    if (!wallet) {
      wallet = await WalletModel.create({
        userId,
        balanceUsd: 0,
        totalMinutesUsed: 0,
        totalSpentUsd: 0,
      });
    }
    const ratePerMinuteUsd = wallet.ratePerMinuteUsd ?? 0.08;
    costUsd = +(billedMinutes * ratePerMinuteUsd).toFixed(4);
    wallet.totalMinutesUsed = (wallet.totalMinutesUsed || 0) + billedMinutes;
    wallet.totalSpentUsd = +((wallet.totalSpentUsd || 0) + costUsd).toFixed(4);
    wallet.balanceUsd = +((wallet.balanceUsd || 0) - costUsd).toFixed(4);
    await wallet.save();

    await UsageLogModel.create({
      userId,
      agentId,
      callId,
      mode,
      billedMinutes,
      costUsd,
      createdAt: new Date(),
    });
  }

  await CallModel.findByIdAndUpdate(
    callId,
    {
      status: "completed",
      endedAt: new Date(),
      rawDurationSeconds,
      billedMinutes,
      costUsd,
      audioUrl,
      transcript,
      toolCalls,
      latency: latencies,
    },
    { new: true }
  );

  (async () => {
    try {
      const provider =
        integration?.providers?.postCallLlm?.provider ||
        "nvidia_nemotron_3_ultra";
      const analysis = await analyzePostCall(transcript, { provider });
      const valid = [
        "booked",
        "callback",
        "not_interested",
        "voicemail",
        "failed",
      ];
      const outcome = valid.includes(analysis.outcome)
        ? analysis.outcome
        : "failed";
      const actionItems = Array.isArray(analysis.actionItems)
        ? analysis.actionItems
            .map((item) => String(item ?? "").trim())
            .filter((item) => item.length > 0)
        : [];
      const analysisUpdate = {
        summary: typeof analysis.summary === "string" ? analysis.summary : "",
        outcome,
        outcomeJson: analysis,
        actionItems,
      };
      if (analysis.emailDraft && typeof analysis.emailDraft === "object") {
        analysisUpdate.emailDraft = {
          to: String(analysis.emailDraft.to ?? ""),
          subject: String(analysis.emailDraft.subject ?? ""),
          body: String(analysis.emailDraft.body ?? ""),
        };
      } else if (typeof analysis.emailDraft === "string") {
        analysisUpdate.emailDraft = { to: "", subject: "", body: analysis.emailDraft };
      }
      await CallModel.findByIdAndUpdate(callId, analysisUpdate);
    } catch {}
  })();

  return { callId, rawDurationSeconds, billedMinutes, costUsd };
}

export async function originateTestCall({
  userId,
  agentId,
  toNumber,
  callerId,
  timezone = "America/New_York",
  skipWalletGate = false,
  eslApi,
  models,
} = {}) {
  const e164 = String(toNumber || "");
  if (!/^\+?[1-9]\d{7,14}$/.test(e164)) {
    return { ok: false, error: "invalid_to_number" };
  }

  const AgentModel = models?.OtoVoiceAgent || OtoVoiceAgent;
  const CallModel = models?.OtoVoiceCall || OtoVoiceCall;
  const WalletModel = models?.OtoVoiceWallet || OtoVoiceWallet;

  const agent = await AgentModel.findOne({ _id: agentId, userId });
  if (!agent) {
    return { ok: false, error: "agent_not_found" };
  }

  if (!skipWalletGate) {
    const wallet = await WalletModel.findOne({ userId });
    const balanceUsd = wallet?.balanceUsd ?? 0;
    const gate = canStartCall(balanceUsd, { mode: "phone_outbound" });
    if (!gate.allowed) {
      return {
        ok: false,
        blocked: true,
        reason: "insufficient_balance",
        requiredUsd: 0.50,
        balanceUsd: gate.balanceUsd,
      };
    }
  }

  const call = await CallModel.create({
    userId,
    agentId,
    agentName: agent.name,
    mode: "phone_outbound",
    status: "active",
    startedAt: new Date(),
  });

  const esl = getEsl();
  const api = eslApi || (esl ? (cmd) => esl.api(cmd) : null);
  if (!api) {
    await CallModel.findByIdAndUpdate(call._id, {
      status: "failed",
      endedAt: new Date(),
    });
    return {
      ok: false,
      error: "FreeSWITCH ESL not connected",
      callId: String(call._id),
    };
  }

  const gw = agent.gateway || "default_gw";
  const from = callerId || agent.callerId || "+10000000000";
  const cmd = `bgapi originate {ignore_early_media=true,origination_caller_id_number=${from},otovoice_call_id=${call._id},otovoice_agent_id=${agent._id},otovoice_user_id=${userId},otovoice_timezone=${timezone}}sofia/gateway/${gw}/${e164} otovoice_ai_bridge XML otovoice_ai_call`;
  const response = await api(cmd);

  return {
    ok: true,
    callId: String(call._id),
    toNumber: e164,
    agentName: agent.name,
    response,
  };
}

export function attachOtoVoiceWsServer(httpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    } catch {
      return;
    }
    if (url.pathname !== "/ws/otovoice") return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws, req) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    } catch {
      ws.close(1008, "bad_url");
      return;
    }
    const params = Object.fromEntries(url.searchParams);
    const { callId, agentId, userId, uuid, tz, rate = "8000" } = params;
    const sampleRate = Number(rate) || 8000;

    const session = {
      fsUuid: uuid,
      aiSpeaking: false,
      activeAbortController: null,
      maxDurationTimer: null,
    };

    (async () => {
      const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId });
      if (!agent) {
        ws.close(1008, "agent_not_found");
        return;
      }

      const integration = await OtoVoiceIntegration.findOne({ userId });
      const systemPrompt = renderPromptTemplate(
        agent.promptTemplate || "",
        { ...buildCallDateContext(tz), agentName: agent.name }
      );

      const vad = createVadDetector({
        endpointingMs: agent.silenceThresholdMs || 500,
        sampleRate,
        onSpeechStart: () => {
          if (agent.bargeIn && session.aiSpeaking) {
            handleBargeIn(session, {
              ws,
              eslApi: getEsl()?.api,
            });
          }
        },
        onInitialDeadAir: () => {
          if (agent.amdEnabled && session.fsUuid) {
            getEsl()?.api(`uuid_kill ${session.fsUuid}`);
            ws.close();
          }
        },
        onSpeechEnd: async (pcm16) => {
          try {
            const wav = pcm16ToWav(
              resamplePcm16(pcm16, sampleRate, 16000)
            );
            const transcript = await transcribeStream(wav);
            if (!transcript) return;

            if (agent.amdEnabled && detectVoicemailGreeting(transcript)) {
              if (session.fsUuid) getEsl()?.api(`uuid_kill ${session.fsUuid}`);
              ws.close();
              return;
            }

            session.aiSpeaking = true;
            const abort = new AbortController();
            session.activeAbortController = abort;

            const reply = await generateReply(systemPrompt, transcript, {
              tools: OTOVOICE_TOOLS,
              signal: abort.signal,
            });

            if (reply.toolCalls?.length) {
              const filler = getCachedFillerAudio(FILLER_PHRASE);
              if (filler && ws.readyState === 1) ws.send(filler);
              for (const tc of reply.toolCalls) {
                await executeTool(tc, {
                  testMode: false,
                  callId,
                  agentId,
                  userId,
                });
              }
            }

            const sentences = splitIntoSentences(reply.text || "");
            for (const sentence of sentences) {
              if (abort.signal.aborted) break;
              const stream = synthesizeStream(sentence, {
                voice: agent.voiceId,
                sampleRate,
              });
              for await (const chunk of stream) {
                if (ws.readyState === 1) ws.send(chunk);
              }
            }

            session.aiSpeaking = false;
            session.activeAbortController = null;
          } catch {
            session.aiSpeaking = false;
            session.activeAbortController = null;
          }
        },
      });

      ws.on("message", (msg) => {
        vad.feed(msg);
      });

      ws.on("close", async () => {
        if (session.maxDurationTimer) clearTimeout(session.maxDurationTimer);
        try {
          await settleAndAnalyzeCall({
            callId,
            userId,
            agentId,
            mode: "phone_outbound",
            rawDurationSeconds: 0,
            transcript: [],
            toolCalls: [],
            integration,
            models: {
              OtoVoiceCall,
              OtoVoiceWallet,
              OtoVoiceUsageLog,
            },
          });
        } catch {}
      });

      session.maxDurationTimer = setTimeout(() => {
        if (session.fsUuid) getEsl()?.api(`uuid_kill ${session.fsUuid}`);
        ws.close(1001, "max_duration");
      }, enforceMaxDuration(callId, agent.maxDurationMinutes) * 1000);
    })().catch(() => {});
  });

  return wss;
}
