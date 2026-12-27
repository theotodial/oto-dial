import WebSocket, { WebSocketServer } from "ws";
import jwt from "jsonwebtoken";
import OtoVoiceAgent from "../../../models/otovoice/OtoVoiceAgent.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import { buildSystemPromptForTurn, renderAgentTemplate } from "../flow/engine.js";
import { analyzePostCall } from "../providers/llm/index.js";
import { evaluatePostCallQA } from "../qa/evaluator.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";
import { stripMetaCommentary } from "../speech/shaping.js";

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

export function buildEngineSessionConfig({ agent, variables = {}, timezone = "", messages = [] }) {
  const built = buildSystemPromptForTurn({
    agent,
    stepIndex: 0,
    variables: { ...(agent?.variableDefaults || {}), ...variables },
    timezone: timezone || agent?.timezone || "America/New_York",
  });
  const systemPrompt = typeof built === "string" ? built : built?.systemPrompt || "";
  const vars = { ...(agent?.variableDefaults || {}), ...variables };
  const companyName = vars.company_name || vars.company || "";
  const rawGreeting = agent?.firstMessage || `Hi, this is ${agent?.name || "the front desk"}. How can I help you today?`;
  const greeting = stripMetaCommentary(renderAgentTemplate(rawGreeting, { ...vars, agent_name: vars.agent_name || agent?.name || "", company_name: companyName }));
  const history = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && String(m.content || m.text || "").trim())
    .slice(-40)
    .map((m) => ({ role: m.role, content: String(m.content || m.text) }));
  const maxMinutes = Number(agent?.maxDurationMinutes) || 10;
  return {
    type: "config",
    systemPrompt,
    companyName,
    voiceId: agent?.voice || "aura-2-thalia-en",
    greeting,
    messages: history,
    endpointingMs: agent?.silenceThresholdMs ?? 500,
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

async function saveEngineCall({ userId, agent, startedAt, transcript, timings }) {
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
          await saveEngineCall({ userId, agent, startedAt, transcript, timings });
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
          const cfg = buildEngineSessionConfig({ agent, variables: msg.variables || {}, timezone: msg.timezone || "", messages: msg.messages || [] });
          upstream = new WebSocket(`${engineBaseUrl().replace(/^http/, "ws")}/session`, { handshakeTimeout: 3000 });
          upstream.on("open", () => {
            startedAt = Date.now();
            upstream.send(JSON.stringify(cfg));
            if (cfg.greeting) transcript.push({ role: "assistant", text: cfg.greeting, ts: new Date() });
            console.log(`[OtoVoice Engine] session start userId=${userId} agent=${agent._id} voice=${cfg.voiceId}`);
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
