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
        if (sentence.length >= 12) {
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

export async function generateReplyStream(messages, tools = [], opts = {}, onSentence = null) {
  const start = Date.now();
  let ttftMs = null;
  const provider = opts.provider || "groq_gpt_oss_20b";
  const model = opts.model || "gpt-oss-20b";
  const apiKey = opts.apiKey || process.env.GROQ_API_KEY;
  const timeoutMs = opts.timeoutMs || 12000;

  if (provider !== "groq_gpt_oss_20b" || !apiKey || tools.length > 0) {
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
    let text = "";
    let buffer = "";
    let sentenceChain = Promise.resolve();

    const finish = (result) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      resolve(result);
    };

    try {
      const controller = new AbortController();
      const body = JSON.stringify({
        model,
        messages,
        stream: true,
        temperature: opts.temperature ?? 0.7,
        max_tokens: opts.maxTokens ?? 1024,
      });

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

        const flushLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") return;
          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices?.[0]?.delta || {};
            const content = delta.content || "";
            if (content) {
              if (ttftMs === null) ttftMs = Date.now() - start;
              buffer += content;
              const { sentences, remainder } = extractCompletedSentences(buffer);
              for (const s of sentences) {
                text += s;
                sentenceChain = sentenceChain.then(() => {
                  if (onSentence) return onSentence(s);
                  return Promise.resolve();
                });
              }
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
          text += buffer;
          buffer = "";
          finish({
            text,
            toolCalls: [],
            ttftMs,
            totalMs: Date.now() - start,
            streamed: true,
            mock: false,
            provider,
            model,
            timedOut: false,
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
          text: RECOVERY_PHRASE,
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
