import { groqKeyCandidates, groqKeyPool, markGroqKeyLimited, _resetGroqKeyCooldowns } from "../groqKeys.js";
import https from "node:https";
import { generateReply } from "./index.js";
import { RECOVERY_PHRASE } from "../../speech/fillerCache.js";

export const GROQ_KEEPALIVE_AGENT = new https.Agent({
  keepAlive: true,
  maxSockets: 16,
  keepAliveMsecs: 30000,
});

export const NVIDIA_KEEPALIVE_AGENT = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
  keepAliveMsecs: 30000,
});

export function extractCompletedSentences(buffer) {
  const sentences = [];
  let start = 0;
  let i = 0;

  while (i < buffer.length) {
    const ch = buffer[i];
    if (ch === "." || ch === "?" || ch === "!") {
      const next = buffer[i + 1];
      if (next === undefined || next === " " || next === "\n" || next === "\r" || next === "\t") {
        const sentence = buffer.slice(start, i + 1).trim();
        if (sentence.length >= 8) {
          sentences.push(sentence);
          start = i + 1;
          while (start < buffer.length && /\s/.test(buffer[start])) {
            start++;
          }
          i = start;
          continue;
        }
      }
    }
    i++;
  }

  return { sentences, remainder: buffer.slice(start) };
}

function collectToolDelta(store, deltas) {
  for (const delta of deltas || []) {
    const idx = delta.index ?? 0;
    if (!store[idx]) {
      store[idx] = { id: delta.id || `call_${idx}`, type: "function", function: { name: "", arguments: "" } };
    }
    if (delta.id) store[idx].id = delta.id;
    if (delta.function?.name) store[idx].function.name += delta.function.name;
    if (delta.function?.arguments) store[idx].function.arguments += delta.function.arguments;
  }
}

async function generateReplyStreamOnce(messages, tools = [], opts = {}, onSentence = null) {
  const start = Date.now();
  let ttftMs = null;
  const provider = opts.provider || "groq_gpt_oss_20b";
  const model = opts.model || "openai/gpt-oss-20b";
  const apiKey = opts.apiKey || process.env.GROQ_API_KEY;
  const timeoutMs = opts.timeoutMs || 25000;

  if (provider !== "groq_gpt_oss_20b" || !apiKey) {
    const result = await generateReply(messages, tools, opts);
    return {
      ...result,
      streamed: false,
      mock: result.mock ?? false,
      provider,
      model,
      timedOut: false,
    };
  }

  return new Promise((resolve) => {
    let resolved = false;
    let timeout;
    let ttftWatch;
    let text = "";
    let buffer = "";
    let sentenceChain = Promise.resolve();
    let streamEndedAt = null;
    let spokenSentences = 0;
    const maxSentences = opts.maxSentences ?? 1;
    let sawToolCall = false;
    const toolStore = [];

    const finish = (result) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      clearTimeout(ttftWatch);
      resolve(result);
    };

    const queueSentence = (sentence) => {
      if (!sentence || !sentence.trim()) return;
      const piece = sentence.trim();
      if (!text.includes(piece)) text += (text ? " " : "") + piece;
      if (sawToolCall || spokenSentences >= maxSentences) return;
      spokenSentences += 1;
      sentenceChain = sentenceChain.then(() => {
        if (onSentence) return onSentence(piece);
        return Promise.resolve();
      });
    };

    try {
      const controller = new AbortController();
      if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener("abort", () => controller.abort(), { once: true });
      }
      const payload = {
        model,
        messages,
        stream: true,
        temperature: opts.temperature ?? 0.6,
        max_tokens: opts.maxTokens ?? 55,
        reasoning_effort: opts.reasoningEffort || "low",
        include_reasoning: false,
      };
      if (!String(model).startsWith("openai/gpt-oss")) {
        // Non gpt-oss fallbacks (e.g. Qwen) reject include_reasoning; turn thinking off for speed.
        payload.reasoning_effort = "none";
        delete payload.include_reasoning;
      }
      if (tools && tools.length) {
        payload.tools = tools;
        payload.tool_choice = "auto";
      }
      const body = JSON.stringify(payload);

      const options = {
        hostname: "api.groq.com",
        port: 443,
        path: "/openai/v1/chat/completions",
        method: "POST",
        agent: GROQ_KEEPALIVE_AGENT,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Connection: "keep-alive",
          "Content-Length": Buffer.byteLength(body),
        },
        signal: controller.signal,
      };

      const req = https.request(options, (res) => {
        let lineBuf = "";
        if (res.statusCode && res.statusCode >= 400) {
          let errBody = "";
          res.on("data", (chunk) => { errBody += chunk.toString(); });
          res.on("end", () => {
            finish({
              text: RECOVERY_PHRASE,
              toolCalls: [],
              ttftMs,
              totalMs: Date.now() - start,
              streamed: false,
              mock: true,
              warning: `Groq stream HTTP ${res.statusCode}: ${errBody.slice(0, 180)}`,
              provider,
              model,
              timedOut: false,
            });
          });
          return;
        }

        const flushLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") return;
          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices?.[0]?.delta || {};
            if (delta.tool_calls?.length) {
              sawToolCall = true;
              collectToolDelta(toolStore, delta.tool_calls);
            }
            const content = delta.content || "";
            if (content) {
              if (ttftMs === null) ttftMs = Date.now() - start;
              buffer += content;
              if (spokenSentences === 0) {
                const clause = buffer.match(/^(.{8,}?[,;:])\s+/);
                if (clause && clause[1].trim().split(/\s+/).length >= 3) {
                  queueSentence(clause[1].trim());
                  buffer = buffer.slice(clause[0].length);
                }
              }
              const { sentences, remainder } = extractCompletedSentences(buffer);
              for (const s of sentences) queueSentence(s);
              buffer = remainder;
            }
          } catch {
            // ignore malformed SSE lines
          }
        };

        res.on("data", (chunk) => {
          if (resolved) return;
          lineBuf += chunk.toString();
          const parts = lineBuf.split("\n");
          lineBuf = parts.pop() || "";
          for (const line of parts) flushLine(line);
        });

        res.on("end", () => {
          if (resolved) return;
          flushLine(lineBuf);
          if (buffer.trim()) queueSentence(buffer.trim());
          buffer = "";
          streamEndedAt = Date.now();
          const toolCalls = toolStore.filter((tc) => tc?.function?.name);
          sentenceChain.then(async () => {
            let finalText = text.trim();
            if (!finalText && toolCalls.length === 0 && !controller.signal.aborted) {
              const fallback = await generateReply(messages, tools, opts);
              finalText = String(fallback.text || "").trim();
            }
            finish({
              text: finalText,
              toolCalls,
              ttftMs,
              totalMs: (streamEndedAt || Date.now()) - start,
              streamed: spokenSentences > 0 && toolCalls.length === 0,
              mock: false,
              provider,
              model,
              timedOut: false,
            });
          }).catch(() => {
            finish({
              text: text.trim() || RECOVERY_PHRASE,
              toolCalls,
              ttftMs,
              totalMs: Date.now() - start,
              streamed: false,
              mock: false,
              provider,
              model,
              timedOut: false,
            });
          });
        });
      });

      req.on("error", () => {
        finish({
          text: RECOVERY_PHRASE,
          toolCalls: [],
          ttftMs,
          totalMs: Date.now() - start,
          streamed: false,
          mock: true,
          provider,
          model,
          timedOut: false,
        });
      });

      req.on("abort", () => {
        finish({
          text: text.trim() || buffer.trim() || RECOVERY_PHRASE,
          toolCalls: [],
          timedOut: true,
          ttftMs,
          totalMs: Date.now() - start,
          mock: false,
          provider,
          model,
          streamed: false,
        });
      });

      timeout = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
        try {
          req.destroy();
        } catch {
          // ignore
        }
      }, timeoutMs);

      const ttftTimeoutMs = Number(opts.ttftTimeoutMs) || 0;
      if (ttftTimeoutMs > 0) {
        ttftWatch = setTimeout(() => {
          if (ttftMs !== null || resolved) return;
          try { controller.abort(); } catch {}
          try { req.destroy(); } catch {}
        }, ttftTimeoutMs);
      }

      req.write(body);
      req.end();
    } catch {
      finish({
        text: RECOVERY_PHRASE,
        toolCalls: [],
        ttftMs,
        totalMs: Date.now() - start,
        streamed: false,
        mock: true,
        provider,
        model,
        timedOut: false,
      });
    }
  });
}

// Groq free tier caps each model per day (RPD). When one model answers 429 we park it until its
// retry-after and move to the next model, so live calls keep talking instead of saying the recovery line.
const RATE_BLOCKED_UNTIL = new Map();

export function llmFallbackModels() {
  return String(process.env.OTOVOICE_LLM_FALLBACKS ?? "openai/gpt-oss-120b,qwen/qwen3.8-27b")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
}

export function parseRetryAfterMs(warning = "") {
  const m = String(warning).match(/try again in\s+(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i);
  if (!m || (!m[1] && !m[2] && !m[3])) return 60000;
  const ms = ((Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 60 + Number(m[3] || 0)) * 1000;
  return Math.min(3600000, Math.max(5000, Math.round(ms)));
}

export function _resetRateBlocks() {
  RATE_BLOCKED_UNTIL.clear();
  _resetGroqKeyCooldowns();
}

async function generateWithModelFallback(messages, tools, opts, onSentence) {
  const provider = opts.provider || "groq_gpt_oss_20b";
  const primary = opts.model || "openai/gpt-oss-20b";
  if (provider !== "groq_gpt_oss_20b") return generateReplyStreamOnce(messages, tools, opts, onSentence);
  const explicitKey = opts.apiKey || process.env.GROQ_API_KEY;
  if (!groqKeyPool(explicitKey).length) return generateReplyStreamOnce(messages, tools, opts, onSentence);
  const all = [primary, ...llmFallbackModels().filter((m) => m !== primary)];
  const now = Date.now();
  let candidates = all.filter((m) => (RATE_BLOCKED_UNTIL.get(m) || 0) <= now);
  if (!candidates.length) candidates = [primary];
  let result = null;
  // Key rotation first (same model on the next key), then model fallback.
  for (const model of candidates) {
    const maxTokens = model === primary ? opts.maxTokens : Math.max(opts.maxTokens ?? 55, 140);
    let keys = groqKeyCandidates(explicitKey, model);
    let longest = 0;
    for (const k of keys) {
      result = await generateReplyStreamOnce(messages, tools, { ...opts, apiKey: k.key, model, maxTokens }, onSentence);
      if (!/HTTP 429/.test(result.warning || "")) return { ...result, model, groqKey: k.name };
      longest = Math.max(longest, markGroqKeyLimited(k.name, model, parseRetryAfterMs(result.warning)));
      if (opts.signal?.aborted) return result;
    }
    if (keys.length) RATE_BLOCKED_UNTIL.set(model, Date.now() + (longest || 60000));
    if (opts.signal?.aborted) break;
  }
  if (!result) result = await generateReplyStreamOnce(messages, tools, { ...opts, model: primary }, onSentence);
  return result;
}

export async function generateReplyStream(messages, tools = [], opts = {}, onSentence = null) {
  const result = await generateWithModelFallback(messages, tools, opts, onSentence);
  const ttftLimit = Number(opts.ttftTimeoutMs) || 0;
  const noFirstToken = result.ttftMs == null;
  const empty = !String(result.text || "").trim() || result.timedOut;
  const canRetry = ttftLimit > 0 && !opts._retried && !opts.signal?.aborted && !(result.toolCalls || []).length;
  if (canRetry && (noFirstToken || (result.ttftMs > ttftLimit && empty))) {
    console.log(`[OtoVoice LLM] ttftRetry after ${result.ttftMs ?? "none"}ms`);
    return generateReplyStreamOnce(messages, tools, { ...opts, model: result.model || opts.model, _retried: true }, onSentence);
  }
  return result;
}
