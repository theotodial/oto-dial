import { WebSocketServer } from "ws";
import { evaluatePostCallQA } from "../qa/evaluator.js";
import { updateCallerMemoryAfterCall } from "../memory/contacts.js";
import { complianceReport, redactTranscript, redactPii, complianceAnalysisFields } from "../compliance/compliance.js";
import { URL } from "node:url";
import {
  OtoVoiceAgent,
  OtoVoiceCall,
  OtoVoiceIntegration,
  OtoVoiceWallet,
  OtoVoiceUsageLog,
  OtoVoiceWalletLedger,
} from "../../../models/otovoice/index.js";
import { applyCallCharge, preCallCheck, voiceTierFor } from "../billing/metering.js";
import { decryptSecret } from "../utils/crypto.js";
import { runPostCallLearning } from "../learning/selfLearning.js";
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
import { createCallPlaybackQueue } from "./playback.js";
import { createComfortNoiseController } from "./comfortNoise.js";
import { humanizeForSpeech, pickBackchannel, shouldPlayBackchannel, buildSpeechShapingInstruction, clipLiveReply } from "../speech/shaping.js";
import { rollingHistory, historyTurnCount, isMidCallHello } from "./sessionStore.js";
import { prewarmCommonFillers } from "../speech/fillerCache.js";
import { providerForVoice } from "../providers/tts/index.js";

export function handleBargeIn(session, { ws, eslApi } = {}) {
  if (session.activeAbortController) {
    try { session.activeAbortController.abort(); } catch {}
    session.activeAbortController = null;
  }
  session.aiSpeaking = false;
  if (session.playbackQueue) {
    session.playbackQueue.clear("barge_in");
  } else if (session.fsUuid && eslApi) {
    Promise.resolve(eslApi(`uuid_break ${session.fsUuid} all`)).catch(() => {});
  }
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ event: "CLEAR_AUDIO", reason: "barge_in", ts: Date.now() }));
  }
}

const NOOP_LEDGER = { findOne: () => ({ lean: async () => null }), create: async (d) => d, updateOne: async () => ({}) };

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
  forcedOutcome = null,
  complianceAgent = null,
  contactPhone = "",
  liveAgent = null,
  tier: tierOverride = null,
} = {}) {
  // Regulated-industry controls: disclosure check on the raw transcript, then PII redaction before anything is stored.
  const compAgent = complianceAgent || (agentId && !models && OtoVoiceAgent.db?.readyState === 1
    ? await OtoVoiceAgent.findOne({ _id: agentId, userId }).select("compliance").lean().catch(() => null)
    : null);
  const compliance = complianceReport(compAgent, transcript);
  if (compAgent?.compliance?.redactPii) transcript = redactTranscript(transcript);
  const CallModel = models?.OtoVoiceCall || OtoVoiceCall;
  const WalletModel = models?.OtoVoiceWallet || OtoVoiceWallet;
  const UsageLogModel = models?.OtoVoiceUsageLog || OtoVoiceUsageLog;

  const billedMinutes = roundUpToFullMinute(rawDurationSeconds);
  let costUsd = 0;
  // Billable live channels: phone calls and website-widget calls (Test Lab, test calls and test-mode widget calls are free).
  const isPhone = mode === "phone_outbound" || mode === "phone_inbound" || mode === "web_widget";

  if (isPhone) {
    // Metered once per call (ledger key call:<id>): plan minutes first when the plan covers the voice tier, then wallet.
    const AgentModel = models?.OtoVoiceAgent || OtoVoiceAgent;
    const LedgerModel = models?.OtoVoiceWalletLedger || (models ? NOOP_LEDGER : OtoVoiceWalletLedger);
    const agentDoc = agentId && typeof AgentModel.findById === "function"
      ? await Promise.resolve(AgentModel.findById(agentId)).then((q) => (q && typeof q.lean === "function" ? q.lean() : q)).catch(() => null)
      : null;
    const tier = tierOverride === "cartesia" || tierOverride === "standard" ? tierOverride : voiceTierFor(agentDoc, integration);
    const charge = await applyCallCharge({ WalletModel, LedgerModel, userId, callId: String(callId || ""), minutes: billedMinutes, tier, mode });
    costUsd = charge.costUsd;
    if (!charge.duplicate) {
      await UsageLogModel.create({
        userId,
        agentId,
        callId,
        mode,
        rawSeconds: rawDurationSeconds,
        billedMinutes,
        ratePerMinuteUsd: charge.rateUsd,
        amountUsd: costUsd,
        tier,
        includedMinutesUsed: charge.includedUsed,
        createdAt: new Date(),
      });
    }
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
      ...(compliance ? { compliance } : {}),
    },
    { new: true }
  );

  (async () => {
    try {
      const provider =
        integration?.providers?.postCallLlm?.provider ||
        "nvidia_nemotron_3_ultra";
      const agentForFields = agentId && !models && OtoVoiceAgent.db?.readyState === 1
        ? await OtoVoiceAgent.findOne({ _id: agentId, userId }).select("analysisFields").lean()
        : null;
      const analysis = await (models?.analyze || analyzePostCall)(transcript, { provider, fields: [...(agentForFields?.analysisFields || []), ...complianceAnalysisFields(compAgent)] });
      if (analysis.mock && !models) {
        // No analysis provider reachable: keep the call honest (no invented summary/outcome).
        await CallModel.findByIdAndUpdate(callId, { outcome: forcedOutcome || "unknown", summary: "" });
        return;
      }
      const valid = [
        "booked",
        "callback",
        "not_interested",
        "voicemail",
        "failed",
      ];
      // Carrier facts (voicemail detected, warm transfer bridged) beat the transcript classifier.
      const outcome = forcedOutcome || (valid.includes(analysis.outcome)
        ? analysis.outcome
        : "failed");
      const actionItems = Array.isArray(analysis.actionItems)
        ? analysis.actionItems
            .map((item) => String(item ?? "").trim())
            .filter((item) => item.length > 0)
        : [];
      const analysisUpdate = {
        summary: typeof analysis.summary === "string" ? (compAgent?.compliance?.redactPii ? redactPii(analysis.summary) : analysis.summary) : "",
        outcome,
        outcomeJson: analysis,
        actionItems,
        ...(analysis.extracted ? { extracted: analysis.extracted } : {}),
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
      const qaAgent = liveAgent || (!models && agentId && OtoVoiceAgent.db?.readyState === 1 ? await OtoVoiceAgent.findOne({ _id: agentId, userId }).lean() : null);
      if ((String(mode).startsWith("phone") || String(mode).startsWith("web_widget")) && qaAgent && transcript.some((t) => t?.role === "user")) {
        // AI QA on every real phone call (Test Lab and campaigns already had it): rubric score + issues on the call record.
        const qaResult = await (models?.evaluateQA || evaluatePostCallQA)({ transcript, agent: qaAgent, analysis }).catch(() => null);
        if (qaResult) await CallModel.findByIdAndUpdate(callId, { qaResult });
        // Cross-call memory per phone number (skipped for voicemail: nobody spoke).
        if (contactPhone && qaAgent.memoryEnabled !== false && outcome !== "voicemail") {
          await (models?.updateMemory || updateCallerMemoryAfterCall)({ userId, workspaceId: qaAgent.workspaceId || "", phone: contactPhone, transcript, analysis: { ...analysis, outcome } }).catch(() => null);
        }
      }
      if (!models && agentId && OtoVoiceAgent.db?.readyState === 1) {
        const agentDoc = await OtoVoiceAgent.findOne({ _id: agentId, userId }).lean();
        if (agentDoc) await runPostCallLearning({ userId, agent: agentDoc, callId, transcript, analysis, integration });
      }
      if (!models && callId && OtoVoiceAgent.db?.readyState === 1) {
        const { runPostCallFollowups } = await import("../followups/followups.js");
        await runPostCallFollowups({ callId, userId, agentId }).catch(() => null);
      }
    } catch {}
  })();

  return { callId, rawDurationSeconds, billedMinutes, costUsd };
}

export function isSafeTimezone(tz) {
  const s = String(tz || "");
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(s) || s.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s });
    return true;
  } catch {
    return false;
  }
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
    const gate = preCallCheck(wallet, voiceTierFor(agent, null));
    if (!gate.allowed) {
      return {
        ok: false,
        blocked: true,
        reason: gate.reason,
        requiredUsd: gate.requiredUsd,
        balanceUsd: gate.balanceUsd,
        message: gate.message,
        topUpUrl: gate.topUpUrl,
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

  const gw = agent.gateway || process.env.OTOVOICE_FS_GATEWAY || process.env.FREESWITCH_GATEWAY || "telnyx";
  const from = callerId || agent.callerId || "";
  // Everything below is interpolated into an ESL command: allow only strict shapes (no spaces, commas, braces).
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(String(gw))) {
    await CallModel.findByIdAndUpdate(call._id, { status: "failed", endedAt: new Date() });
    return { ok: false, error: "invalid_gateway", callId: String(call._id) };
  }
  if (!/^\+[1-9]\d{7,14}$/.test(String(from))) {
    await CallModel.findByIdAndUpdate(call._id, { status: "failed", endedAt: new Date() });
    return { ok: false, error: "invalid_caller_id", callId: String(call._id) };
  }
  if (!isSafeTimezone(timezone)) timezone = "America/New_York";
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

export function isLoopbackPeer(req) {
  const addr = String(req?.socket?.remoteAddress || "");
  const loop = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  const proxied = Boolean(req?.headers?.["x-forwarded-for"] || req?.headers?.["x-real-ip"]);
  return loop && !proxied;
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
    // Only FreeSWITCH on this host may open the AI audio bridge: loopback peer, never via the public proxy.
    if (!isLoopbackPeer(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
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
    const { callId, agentId, userId, uuid, tz, rate = "16000" } = params;
    const sampleRate = Number(rate) || 16000;

    const session = {
      fsUuid: uuid,
      aiSpeaking: false,
      activeAbortController: null,
      maxDurationTimer: null,
      playbackQueue: null,
    };

    const eslApi = (cmd) => {
      const e = getEsl();
      if (!e?.connected) return Promise.reject(new Error("esl_disconnected"));
      return e.api(cmd);
    };

    const playbackQueue = createCallPlaybackQueue({
      callId,
      fsUuid: uuid,
      eslApi,
      sampleRate: 16000,
    });
    session.playbackQueue = playbackQueue;

    let startedAt = Date.now();
    const transcriptLog = [];
    const toolCallsLog = [];
    const conversation = [];

    (async () => {
      const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId });
      if (!agent) {
        ws.close(1008, "agent_not_found");
        return;
      }

      const integration = await OtoVoiceIntegration.findOne({ userId });
      const systemPrompt = agent.systemPrompt || agent.promptTemplate || "You are a helpful AI phone assistant. Keep replies concise and natural for spoken phone conversation.";
      const shapingBlock = agent.speechShaping?.enabled === false ? "" : `\n\n${buildSpeechShapingInstruction({ maxSentences: 1 })}`;
      conversation.push({ role: "system", content: `${systemPrompt}${shapingBlock}\nSpeak like a warm human. Keep every normal turn to one short sentence. If the caller says hello, hey, or are you there mid-conversation, acknowledge naturally and continue the current topic. Never restart your greeting. Use short reactions such as "Oh gotcha," or "Totally hear you." Match the caller's energy. The caller timezone is already known. Do not ask for their timezone unless they mention a different city or refuse the proposed time.` });

      const voice = agent.voice || agent.voiceId || "aura-2-thalia-en";
      const ttsProvider = providerForVoice(voice, integration?.providers?.tts?.provider || "deepgram");
      let ttsApiKey = "";
      if (integration?.providers?.tts?.encryptedApiKey) {
        try { ttsApiKey = decryptSecret(integration.providers.tts.encryptedApiKey); } catch { ttsApiKey = ""; }
      }
      const speechRate = agent.speechRate ?? 4;
      const speechPitch = agent.speechPitch ?? 0;
      const speak = (text, opts = {}) => {
        if (agent.speechShaping?.enabled === false) return text;
        if (opts.greeting) return humanizeForSpeech(text, { maxSentences: 2 });
        return clipLiveReply(text);
      };
      const ttsPlay = { voice, rate: speechRate, pitch: speechPitch, provider: ttsProvider, apiKey: ttsApiKey, humanize: agent.speechShaping?.enabled !== false, encoding: "linear16", sampleRate: 16000, output: "phone" };

      console.log(`[OtoVoice WS] connected callId=${callId} uuid=${uuid} sampleRate=${sampleRate} playbackMethod=uuid_broadcast_wav voice=${voice} provider=${ttsProvider}`);

      await playbackQueue.ready;
      const comfort = createComfortNoiseController({
        fsUuid: uuid,
        eslApi,
        hostDir: playbackQueue.resolvedHostDir,
        fsDir: playbackQueue.resolvedFsDir,
        sampleRate: 16000,
      });
      if (agent.comfortNoise !== false) {
        comfort.start({ db: agent.comfortNoiseDb ?? -38 }).catch(() => {});
      }
      prewarmCommonFillers(voice, (text, v) => synthesizeStream(text, v, ttsPlay), "wav");



      let bargeHoldTimer = null;
      const vad = createVadDetector({
        endpointingMs: agent.silenceThresholdMs || 500,
        sampleRate,
        minSpeechMs: 160,
        onSpeechStart: () => {
          if (agent.bargeIn !== false && (session.aiSpeaking || playbackQueue.isSpeaking())) {
            if (bargeHoldTimer) clearTimeout(bargeHoldTimer);
            bargeHoldTimer = setTimeout(() => {
              bargeHoldTimer = null;
              if ((session.aiSpeaking || playbackQueue.isSpeaking()) && vad.isSpeaking) {
                handleBargeIn(session, { ws, eslApi });
              }
            }, 280);
          }
        },
        onInitialDeadAir: () => {
          if (agent.amdEnabled && session.fsUuid) {
            eslApi(`uuid_kill ${session.fsUuid}`).catch(() => {});
            ws.close();
          }
        },
        onSpeechEnd: async (evt) => {
          if (bargeHoldTimer) {
            clearTimeout(bargeHoldTimer);
            bargeHoldTimer = null;
          }
          const pcm16 = Buffer.isBuffer(evt) ? evt : evt?.pcmBuffer;
          if (!Buffer.isBuffer(pcm16) || pcm16.length === 0) return;
          try {
            const wav = pcm16ToWav(resamplePcm16(pcm16, sampleRate, 16000), 16000, 1);
            const sttRes = await transcribeStream(wav, { mimeType: "audio/wav", language: "en" });
            const userText = String(typeof sttRes === "string" ? sttRes : sttRes?.text || "").trim();
            if (!userText) return;

            if (agent.amdEnabled && detectVoicemailGreeting(userText)?.isVoicemail) {
              if (session.fsUuid) eslApi(`uuid_kill ${session.fsUuid}`).catch(() => {});
              ws.close();
              return;
            }

            transcriptLog.push({ role: "user", text: userText, ts: new Date() });
            conversation.push({ role: "user", content: userText });

            session.aiSpeaking = true;
            const abort = new AbortController();
            session.activeAbortController = abort;

            const rolling = rollingHistory(conversation.filter((m) => m.role !== "system"), 16);
            const liveMessages = [
              conversation[0],
              ...rolling,
            ];
            if (isMidCallHello(userText, conversation.filter((m) => m.role === "user").slice(0, -1).map((m) => ({ role: "user", content: m.content })))) {
              liveMessages.push({
                role: "system",
                content: "The caller just said hello mid-conversation. Acknowledge naturally and continue the current topic. Never restart your greeting.",
              });
            }
            console.log(`[OtoVoice Memory] sessionId=${callId} historyTurns=${historyTurnCount(conversation)} historyMessages=${rolling.length}`);
            const reply = await generateReply(liveMessages, OTOVOICE_TOOLS, { signal: abort.signal, maxTokens: 60, temperature: 0.6 });

            if (reply.toolCalls?.length) {
              const filler = pickBackchannel() || FILLER_PHRASE;
              await playbackQueue.enqueueText(filler, {
                ...ttsPlay,
                signal: abort.signal,
                cacheGreetingKey: `filler:${voice}:${speechRate}:${filler}`,
                label: "filler",
              });
              for (const tc of reply.toolCalls) {
                const r = await executeTool(tc, { testMode: false, callId, agentId, userId });
                toolCallsLog.push({ ...tc, result: r });
              }
            }

            const replyText = speak(String(reply.text || "").trim());
            if (!reply.toolCalls?.length && shouldPlayBackchannel({ replyText })) {
              const reaction = pickBackchannel();
              await playbackQueue.enqueueText(reaction, {
                ...ttsPlay,
                signal: abort.signal,
                cacheGreetingKey: `backchannel:${voice}:${reaction}`,
                label: "backchannel",
              });
            }
            if (replyText) {
              transcriptLog.push({ role: "assistant", text: replyText, ts: new Date() });
              conversation.push({ role: "assistant", content: replyText });
            }

            for (const sentence of splitIntoSentences(replyText)) {
              if (abort.signal.aborted) break;
              await playbackQueue.enqueueText(sentence, { ...ttsPlay, signal: abort.signal, label: "reply" });
            }
          } catch (err) {
            console.error(`[OtoVoice Playback] callId=${callId} uuid=${uuid} playbackMethod=uuid_broadcast_wav sampleRate=16000 bytesSent=0 playbackError=${err?.message || err}`);
          } finally {
            session.aiSpeaking = playbackQueue.isSpeaking();
            session.activeAbortController = null;
          }
        },
      });

      ws.on("message", (msg, isBinary) => {
        if (isBinary === false) return;
        const buf = Buffer.isBuffer(msg) ? msg : Buffer.from(msg);
        vad.processFrame(buf);
      });

      // Play greeting immediately after VAD & WS handlers are attached (allows barge-in during greeting)
      (async () => {
        try {
          const greeting = speak((agent.firstMessage || "").trim() || `Hello, this is ${agent.name || "your AI assistant"}. How can I help you today?`, { greeting: true });
          session.aiSpeaking = true;
          transcriptLog.push({ role: "assistant", text: greeting, ts: new Date() });
          conversation.push({ role: "assistant", content: greeting });
          await playbackQueue.enqueueText(greeting, {
            ...ttsPlay,
            cacheGreetingKey: `${agent._id}:${voice}:${speechRate}:${speechPitch}:${greeting}`,
            label: "greeting",
          });
        } catch (err) {
          console.error(`[OtoVoice Playback] callId=${callId} uuid=${uuid} playbackMethod=uuid_broadcast_wav sampleRate=16000 bytesSent=0 playbackError=${err?.message || err}`);
        } finally {
          session.aiSpeaking = playbackQueue.isSpeaking();
        }
      })();

      ws.on("close", async () => {
        if (session.maxDurationTimer) clearTimeout(session.maxDurationTimer);
        comfort.stop().catch(() => {});
        playbackQueue.cleanup();
        const rawDurationSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        try {
          await settleAndAnalyzeCall({
            callId,
            userId,
            agentId,
            mode: "phone_outbound",
            rawDurationSeconds,
            transcript: transcriptLog,
            toolCalls: toolCallsLog,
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
      }, Math.max(1, Number(agent.maxDurationMinutes) || 5) * 60 * 1000);
    })().catch(() => {});
  });

  return wss;
}
