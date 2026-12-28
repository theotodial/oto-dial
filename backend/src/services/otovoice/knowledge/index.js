import { spawn } from "child_process";
import { safeFetch } from "../utils/safeUrl.js";
import { OtoVoiceKnowledgeChunk } from "../../../models/otovoice/OtoVoiceKnowledgeChunk.js";

const STOPWORDS = new Set([
  "a","about","above","after","again","against","all","am","an","and","any","are","aren't","as","at","be","because","been","before","being","below","between","both","but","by","can't","cannot","could","couldn't","did","didn't","do","does","doesn't","doing","don't","down","during","each","few","for","from","further","had","hadn't","has","hasn't","have","haven't","having","he","he'd","he'll","he's","her","here","here's","hers","herself","him","himself","his","how","how's","i","i'd","i'll","i'm","i've","if","in","into","is","isn't","it","it's","its","itself","let's","me","more","most","mustn't","my","myself","no","nor","not","of","off","on","once","only","or","other","ought","our","ours","ourselves","out","over","own","same","shan't","she","she'd","she'll","she's","should","shouldn't","so","some","such","than","that","that's","the","their","theirs","them","themselves","then","there","there's","these","they","they'd","they'll","they're","they've","this","those","through","to","too","under","until","up","very","was","wasn't","we","we'd","we'll","we're","we've","were","weren't","what","what's","when","when's","where","where's","which","while","who","who's","whom","why","why's","with","won't","would","wouldn't","you","you'd","you'll","you're","you've","your","yours","yourself","yourselves"
]);

export function tokenize(text) {
  if (!text) return [];
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function fnv1a(str) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = (hash * 16777619) >>> 0;
  }
  return hash >>> 0;
}

export function buildHashEmbedding(text, dims = 64) {
  const vec = new Array(dims).fill(0);
  const tokens = tokenize(text);
  const features = [...tokens];
  for (const t of tokens) {
    for (let i = 0; i <= t.length - 3; i++) features.push(t.slice(i, i + 3));
  }
  for (const f of features) {
    vec[fnv1a(f) % dims] += 1;
  }
  let norm = 0;
  for (let i = 0; i < dims; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dims; i++) vec[i] /= norm;
  return vec;
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export function chunkText(text, opts = {}) {
  const chunkSize = opts.chunkSize ?? 480;
  const overlap = opts.overlap ?? 60;
  if (!text) return [];
  const cleaned = String(text).replace(/\s+/g, " ").trim();
  const chunks = [];
  let start = 0;
  while (start < cleaned.length) {
    const end = Math.min(start + chunkSize, cleaned.length);
    chunks.push(cleaned.slice(start, end));
    if (end >= cleaned.length) break;
    start = Math.max(end - overlap, 0);
  }
  return chunks;
}

export function extractPdfText(buffer) {
  return new Promise((resolve) => {
    const proc = spawn("pdftotext", ["-", "-"], { timeout: 10000 });
    let stdout = "";
    let timedOut = false;

    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.on("error", () => resolve(fallbackAscii(buffer)));
    proc.on("close", (code) => {
      if (timedOut) return resolve(fallbackAscii(buffer));
      const text = stdout || "";
      if (code === 0 && text.trim().length > 0) return resolve(text);
      resolve(fallbackAscii(buffer));
    });
    proc.on("timeout", () => {
      timedOut = true;
      proc.kill();
      resolve(fallbackAscii(buffer));
    });

    proc.stdin.write(buffer);
    proc.stdin.end();
  });
}

function fallbackAscii(buffer) {
  const bytes = Buffer.from(buffer);
  let out = "";
  let run = "";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if ((c >= 32 && c <= 126) || c === 9 || c === 10 || c === 13) {
      run += String.fromCharCode(c);
    } else {
      if (run.length >= 3) out += run + "\n";
      run = "";
    }
  }
  if (run.length >= 3) out += run;
  return out.replace(/\s+/g, " ").trim();
}

export function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "::1") return false;
    if (host.endsWith(".local")) return false;
    const parts = host.split(".").map(Number);
    if (parts.every((p) => Number.isInteger(p))) {
      if (parts[0] === 127) return false;
      if (parts[0] === 10) return false;
      if (parts[0] === 192 && parts[1] === 168) return false;
      if (parts[0] === 169 && parts[1] === 254) return false;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function fetchUrlText(rawUrl, fetchImpl = fetch, { lookup } = {}) {
  if (!isSafePublicUrl(rawUrl)) throw new Error("Unsafe or invalid URL");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await safeFetch(rawUrl, { signal: controller.signal }, { fetchImpl, lookup });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.body) return "";
    const maxBytes = 512 * 1024;
    const chunks = [];
    let total = 0;
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (total > maxBytes) break;
    }
    clearTimeout(timeout);
    const buf = Buffer.concat(chunks, total);
    let html = buf.toString("utf8", 0, Math.min(buf.length, maxBytes));
    html = html.replace(/<script[\s\S]*?<\/script>/gi, " ");
    html = html.replace(/<style[\s\S]*?<\/style>/gi, " ");
    html = html.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
    html = html.replace(/<[^>]+>/g, " ");
    html = html
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
    return html.replace(/\s+/g, " ").trim();
  } finally {
    clearTimeout(timeout);
  }
}

export function formatFaqsToText(faqs) {
  if (!Array.isArray(faqs)) return "";
  return faqs
    .map((f) => `Q: ${f.question ?? ""}\nA: ${f.answer ?? ""}`)
    .join("\n\n");
}

export async function indexSourceChunks({
  userId,
  workspaceId = "",
  kbId,
  sourceId,
  sourceTitle,
  sourceType,
  text,
  ChunkModel = OtoVoiceKnowledgeChunk,
}) {
  const chunks = chunkText(text);
  const docs = chunks.map((t, i) => {
    const toks = tokenize(t);
    const tf = {};
    for (const tok of toks) tf[tok] = (tf[tok] || 0) + 1;
    return {
      userId,
      workspaceId,
      kbId,
      sourceId,
      sourceTitle: sourceTitle ?? "",
      sourceType: sourceType ?? "txt",
      chunkIndex: i,
      text: t,
      tokens: toks,
      tokenCount: toks.length,
      tf,
      vector: buildHashEmbedding(t),
    };
  });
  await ChunkModel.deleteMany({ kbId, sourceId });
  if (docs.length) await ChunkModel.insertMany(docs);
  return { chunkCount: docs.length };
}

export async function retrieveKnowledgeChunks({
  userId,
  kbIds = [],
  query = "",
  topK = 3,
  ChunkModel = OtoVoiceKnowledgeChunk,
}) {
  if (!kbIds || kbIds.length === 0) return [];
  const rows = await ChunkModel.find({ userId, kbId: { $in: kbIds } }).lean().limit(500);
  if (!rows.length) return [];

  const qTokens = tokenize(query);
  const qVec = buildHashEmbedding(query);
  const df = {};
  for (const r of rows) {
    const seen = new Set();
    for (const t of r.tokens || []) {
      if (!seen.has(t)) {
        seen.add(t);
        df[t] = (df[t] || 0) + 1;
      }
    }
  }
  const totalLen = rows.reduce((sum, r) => sum + (r.tokenCount || 0), 0);
  const avgdl = totalLen / rows.length || 1;
  const k1 = 1.5;
  const b = 0.75;
  const N = rows.length;

  const scored = rows.map((r) => {
    const toks = r.tokens || [];
    const dl = toks.length || 1;
    let bm25 = 0;
    for (const t of qTokens) {
      const tf = (r.tf && r.tf[t]) || 0;
      if (!tf) continue;
      const n = df[t] || 0;
      const idf = Math.log((N - n + 0.5) / (n + 0.5) + 1);
      bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl))));
    }
    const sim = cosineSimilarity(qVec, r.vector || []);
    const score = bm25 + 0.35 * sim;
    return { text: r.text, sourceTitle: r.sourceTitle, sourceType: r.sourceType, kbId: r.kbId, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export function formatKnowledgeContext(chunks) {
  if (!chunks || chunks.length === 0) return "";
  let out = "KNOWLEDGE BASE CONTEXT:\n";
  let used = out.length;
  for (const c of chunks) {
    const block = `- [${c.sourceTitle || "source"}] ${c.text}\n`;
    if (used + block.length > 1500) break;
    out += block;
    used += block.length;
  }
  return out.trim();
}
