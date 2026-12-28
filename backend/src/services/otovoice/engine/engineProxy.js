import WebSocket, { WebSocketServer } from "ws";
import jwt from "jsonwebtoken";
import OtoVoiceAgent from "../../../models/otovoice/OtoVoiceAgent.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import { buildSystemPromptForTurn, renderAgentTemplate } from "../flow/engine.js";
import { analyzePostCall } from "../providers/llm/index.js";
import { evaluatePostCallQA } from "../qa/evaluator.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";
import { stripMetaCommentary } from "../speech/shaping.js";
import OtoVoiceIntegration from "../../../models/otovoice/OtoVoiceIntegration.js";
import { resolveSheetConfig, readSheetRecords, formatSheetContext, calendarTokensFromIntegration } from "../connectors/googleSheets.js";
import { checkCalendarAvailability } from "../connectors/googleCalendar.js";
import { runPostCallLearning } from "../learning/selfLearning.js";
import { CARTESIA_VOICES, cartesiaEnabled, cartesiaFallbackVoice, cartesiaVoiceUuid, isCartesiaVoice, normalizeEmotion } from "../providers/tts/cartesia.js";

export const ENGINE_LLM_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
export const DEFAULT_ENGINE_LLM_MODEL = "openai/gpt-oss-120b";

/** TTS for the streaming engine: the agent's Cartesia voice, or Cartesia picked in Connectors & AI, else Aura-2. */
export function resolveEngineTts(agent, integration = null) {
  const voice = agent?.voice || "aura-2-thalia-en";
  const emotion = normalizeEmotion(agent?.voiceEmotion);
  if (cartesiaEnabled()) {
    if (isCartesiaVoice(voice)) {
      return { ttsProvider: "cartesia", cartesiaVoiceId: cartesiaVoiceUuid(voice), voiceEmotion: emotion, voiceId: cartesiaFallbackVoice(voice), fallbackVoice: cartesiaFallbackVoice(voice) };
    }
    if (integration?.providers?.tts?.provider === "cartesia") {
      const male = /aries|apollo|odysseus|orion|arcas|zeus|Guy|Davis|Andrew|Brian/i.test(voice);
      const pick = CARTESIA_VOICES.find((v) => v.gender === (male ? "Male" : "Female"));
      const aura = voice.startsWith("aura-") ? voice : pick.fallbackVoice;
      return { ttsProvider: "cartesia", cartesiaVoiceId: pick.uuid, voiceEmotion: emotion, voiceId: aura, fallbackVoice: aura };
    }
  }
  const aura = isCartesiaVoice(voice) ? cartesiaFallbackVoice(voice) : voice;
  return { ttsProvider: "deepgram", voiceId: aura };
}

/**
 * Bridge between the Test Lab browser socket and the Pipecat streaming engine
 * (otovoice-engine, bound to 127.0.0.1). Node keeps auth + agent ownership;
 * the engine never sees a JWT or a Mongo connection.
 *
 * Flag: USE_PIPECAT_ENGINE=true|false (default false). If the flag is off or the
 * worker is down, the browser gets {type:"fallback"} and uses the legacy loop.
 */

export const ENGINE_WS_PATH = "/api/otovoice/engine/ws";

export function pipecatEngineEnabled() {
  return String(process.env.USE_PIPECAT_ENGINE || "").trim().toLowerCase() === "true";
}

export function engineBaseUrl() {
  return String(process.env.OTOVOICE_ENGINE_URL || "http://127.0.0.1:8765").replace(/\/$/, "");
}

let healthCache = { at: 0, value: null };

export async function engineHealth({ force = false, timeoutMs = 800 } = {}) {
  if (!pipecatEngineEnabled()) return { enabled: false, healthy: false };
  if (!force && healthCache.value && Date.now() - healthCache.at < 5000) return healthCache.value;
  let value;
  try {
    const res = await fetch(`${engineBaseUrl()}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = res.ok ? await res.json().catch(() => ({})) : {};
    value = {
      enabled: true,
      healthy: res.ok && body.ok === true && body.keys?.groq === true && body.keys?.deepgram === true,
      sessions: body.sessions ?? 0,
    };
  } catch {
    value = { enabled: true, healthy: false };
  }
  healthCache = { at: Date.now(), value };
  return value;
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

function isValidTimezone(tz) {
  try {
    if (!tz) return false;
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function resolveCallTimezone(agent, browserTz = "") {
  const clinicTz = String(agent?.variableDefaults?.clinic_timezone || "").trim();
  if (isValidTimezone(clinicTz)) return clinicTz;
  if (isValidTimezone(browserTz)) return browserTz;
  return agent?.timezone && isValidTimezone(agent.timezone) ? agent.timezone : "America/New_York";
}

// Open 30-min slots inside daytime hours, spoken-friendly, from today and the next two days.
export function formatCalendarSlots(slots = [], timezone = "America/New_York", { max = 8, now = Date.now() } = {}) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", hourCycle: "h23" });
  const out = [];
  for (const s of slots) {
    const d = new Date(s.start);
    if (!Number.isFinite(d.getTime()) || d.getTime() < now + 30 * 60 * 1000) continue;
    const h = Number(hourFmt.format(d));
    if (h < 8 || h >= 18) continue;
    out.push(fmt.format(d));
    if (out.length >= max) break;
  }
  return out.join("\n");
}

/** Live clinic data for the streaming engine: Sheets rows + Calendar slots, each capped at ~1.5 s, never throws. */
export async function prepareEngineLiveData({ agent, userId, timezone, deps = {} }) {
  const out = { sheetContext: "", calendarContext: "", liveDataNote: "", integration: null };
  try {
    out.integration = await withTimeout((deps.findIntegration || ((uid) => OtoVoiceIntegration.findOne({ userId: uid }).lean()))(userId), 1200);
  } catch {}
  const tasks = [];
  const sheetCfg = resolveSheetConfig(agent, out.integration);
  if (agent?.tools?.sheets && (sheetCfg.spreadsheetId || sheetCfg.csvUrl)) {
    tasks.push(withTimeout((deps.readSheet || readSheetRecords)({ ...sheetCfg, integration: out.integration }), 1500)
      .then((sheet) => { if (sheet?.records?.length) out.sheetContext = formatSheetContext(sheet.records); })
      .catch(() => {}));
  }
  let calendarConnected = false;
  const tokens = agent?.tools?.calendar !== false ? calendarTokensFromIntegration(out.integration) : null;
  if (tokens) {
    calendarConnected = true;
    const days = [0, 1, 2].map((i) => new Date(Date.now() + i * 86400000).toISOString().slice(0, 10));
    tasks.push(withTimeout(Promise.all(days.map((date) => (deps.checkCalendar || checkCalendarAvailability)({ tokens, date, timezone }).catch(() => null))), 1500)
      .then((results) => {
        const slots = (results || []).filter(Boolean).flatMap((r) => r.availableSlots || []);
        out.calendarContext = formatCalendarSlots(slots, timezone);
      })
      .catch(() => {}));
  }
  await Promise.all(tasks);
  if (!out.calendarContext) {
    out.liveDataNote = calendarConnected
      ? "Live calendar: no open times found in the next few days. Don't invent times; take their preferred day and time and say the team will call or text to confirm."
      : "Live calendar: not connected. Never invent open appointment times; take their preferred day and time and say the team will call or text to confirm shortly.";
  }
  return out;
}

export function buildEngineSessionConfig({ agent, variables = {}, timezone = "", messages = [], live = {} }) {
  const built = buildSystemPromptForTurn({
    agent,
    stepIndex: 0,
    variables: { ...(agent?.variableDefaults || {}), ...variables },
    timezone: resolveCallTimezone(agent, timezone),
    flowAsGuide: true,
    compact: true,
    sheetContext: live.sheetContext || "",
    calendarContext: live.calendarContext || "",
    liveDataNote: live.liveDataNote || "",
  });
  const systemPrompt = typeof built === "string" ? built : built?.systemPrompt || "";
  const vars = { ...(agent?.variableDefaults || {}), ...variables };
  const companyName = vars.company_name || vars.clinic_name || vars.company || "";
  const rawGreeting = agent?.firstMessage || `Hi, this is ${agent?.name || "the front desk"}. How can I help you today?`;
  const greeting = stripMetaCommentary(renderAgentTemplate(rawGreeting, { ...vars, agent_name: vars.agent_name || agent?.name || "", company_name: companyName }));
  const history = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && String(m.content || m.text || "").trim())
    .slice(-40)
    .map((m) => ({ role: m.role, content: String(m.content || m.text) }));
  const maxMinutes = Number(agent?.maxDurationMinutes) || 10;
  const llmModel = ENGINE_LLM_MODELS.includes(agent?.llmModel) ? agent.llmModel : DEFAULT_ENGINE_LLM_MODEL;
  return {
    type: "config",
    systemPrompt,
    companyName,
    ...resolveEngineTts(agent, live.integration || null),
    llmModel,
    greeting,
    messages: history,
    endpointingMs: agent?.silenceThresholdMs ?? 500,
    humanStyle: ["subtle", "natural", "expressive"].includes(agent?.humanStyle) ? agent.humanStyle : "natural",
    moodPacing: true,
    bargeInMs: 400,
    speed: Number(process.env.OTOVOICE_TTS_SPEED) || 1.1,
    maxSeconds: Math.min(1800, maxMinutes * 60),
  };
}

function verifyToken(token) {
  try {
    const decoded = jwt.verify(String(token || ""), process.env.JWT_SECRET);
    return decoded?.userId ? String(decoded.userId) : null;
  } catch {
    return null;
  }
}

function safeSend(ws, data) {
  try {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  } catch {}
}

async function saveEngineCall({ userId, agent, startedAt, transcript, timings, integration = null }) {
  if (!transcript.some((t) => t.role === "user")) return null;
  const avg = (k) => {
    const vals = timings.map((t) => t[k]).filter((v) => Number.isFinite(v));
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  };
  const call = await OtoVoiceCall.create({
    userId,
    agentId: agent?._id || null,
    agentName: agent?.name || "",
    mode: "webrtc_test",
    direction: "inbound",
    status: "completed",
    startedAt: new Date(startedAt),
    endedAt: new Date(),
    rawDurationSeconds: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
    billedMinutes: 0,
    costUsd: 0,
    latency: {
      sttMs: avg("sttDoneMs"),
      llmTtftMs: avg("llmFirstTokenMs"),
      ttsFirstByteMs: avg("ttsFirstByteMs"),
      totalMs: avg("ttfaMs"),
      totalTurnLatencyMs: avg("ttfaMs"),
    },
    turnLatencies: timings.map((t) => ({
      turn: t.turn,
      sttMs: t.sttDoneMs,
      llmTtftMs: t.llmFirstTokenMs,
      ttsFirstByteMs: t.ttsFirstByteMs,
      totalMs: t.ttfaMs,
      totalTurnLatencyMs: t.ttfaMs,
      ts: new Date(t.ts || Date.now()),
    })),
    transcript,
    toolCalls: [],
  });
  (async () => {
    try {
      const analysis = await analyzePostCall(transcript);
      const qaResult = await evaluatePostCallQA({ transcript, agent, analysis });
      const updated = await OtoVoiceCall.findByIdAndUpdate(call._id, {
        summary: analysis.summary,
        outcome: analysis.outcome,
        actionItems: analysis.actionItems,
        emailDraft: analysis.emailDraft,
        qaResult,
      }, { new: true });
      dispatchCallWebhook({ userId, call: updated || call, agent }).catch(() => {});
      await runPostCallLearning({ userId, agent, callId: call._id, transcript, analysis, integration });
    } catch {}
  })();
  return call;
}

export function attachOtoVoiceEngineProxy(httpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

  httpServer.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      return;
    }
    if (url.pathname !== ENGINE_WS_PATH) return;
    const userId = verifyToken(url.searchParams.get("token"));
    if (!userId) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.userId = userId;
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (client) => {
    const userId = client.userId;
    let upstream = null;
    let agent = null;
    let startedAt = 0;
    let integration = null;
    let closed = false;
    const transcript = [];
    const timings = [];

    const fallback = (reason) => {
      console.log(`[OtoVoice Engine] fallback userId=${userId} reason=${reason}`);
      safeSend(client, JSON.stringify({ type: "fallback", reason }));
      try { client.close(1000, "fallback"); } catch {}
    };

    const finish = async () => {
      if (closed) return;
      closed = true;
      try { upstream?.close(); } catch {}
      if (startedAt && agent) {
        try {
          await saveEngineCall({ userId, agent, startedAt, transcript, timings, integration });
        } catch (err) {
          console.log(`[OtoVoice Engine] save failed: ${err.message}`);
        }
      }
    };

    client.on("message", async (data, isBinary) => {
      if (isBinary) {
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(data, { binary: true });
        return;
      }
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg.type === "start" && !upstream) {
        try {
          const health = await engineHealth();
          if (!health.enabled) return fallback("disabled");
          if (!health.healthy) return fallback("engine_down");
          agent = await OtoVoiceAgent.findOne({ _id: msg.agentId, userId }).lean();
          if (!agent) return fallback("agent_not_found");
          const tz = resolveCallTimezone(agent, msg.timezone || "");
          const live = await prepareEngineLiveData({ agent, userId, timezone: tz });
          integration = live.integration;
          const cfg = buildEngineSessionConfig({ agent, variables: msg.variables || {}, timezone: tz, messages: msg.messages || [], live });
          upstream = new WebSocket(`${engineBaseUrl().replace(/^http/, "ws")}/session`, { handshakeTimeout: 3000 });
          upstream.on("open", () => {
            startedAt = Date.now();
            upstream.send(JSON.stringify(cfg));
            if (cfg.greeting) transcript.push({ role: "assistant", text: cfg.greeting, ts: new Date() });
            console.log(`[OtoVoice Engine] session start userId=${userId} agent=${agent._id} voice=${cfg.voiceId} tts=${cfg.ttsProvider} llm=${cfg.llmModel}`);
          });
          upstream.on("message", (payload, bin) => {
            if (bin) {
              safeSend(client, payload);
              return;
            }
            const text = String(payload);
            try {
              const evt = JSON.parse(text);
              if (evt.type === "transcript" && evt.text) transcript.push({ role: "user", text: evt.text, ts: new Date() });
              if (evt.type === "agent_text" && evt.text) transcript.push({ role: "assistant", text: evt.text, ts: new Date() });
              if (evt.type === "timing") timings.push(evt);
              if (evt.type === "clear_audio" && evt.bargeIn) {
                const last = transcript[transcript.length - 1];
                if (last && last.role === "assistant") last.interrupted = true;
              }
            } catch {}
            safeSend(client, text);
          });
          upstream.on("error", () => {
            if (!startedAt) fallback("engine_unreachable");
          });
          upstream.on("close", () => {
            if (startedAt) {
              safeSend(client, JSON.stringify({ type: "ended" }));
              try { client.close(1000, "ended"); } catch {}
            }
            finish();
          });
        } catch (err) {
          fallback("start_failed");
        }
        return;
      }
      if (msg.type === "stop") {
        try { client.close(1000, "stop"); } catch {}
      }
    });

    client.on("close", finish);
    client.on("error", finish);
  });

  return wss;
}
