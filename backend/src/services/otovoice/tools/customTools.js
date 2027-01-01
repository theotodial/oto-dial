import crypto from "node:crypto";
import { safeFetch, checkUrlShape } from "../utils/safeUrl.js";
import { encryptSecret, decryptSecret } from "../utils/crypto.js";

/**
 * Custom function tools ("webhook tools"): the agent calls the customer's own HTTPS endpoint mid-call
 * (check an order, look up a patient, create a lead) and speaks from the response.
 * Header values (API keys) are stored encrypted and never returned to the browser or sent to the engine.
 */

export const MAX_CUSTOM_TOOLS = 10;
export const RESERVED_TOOL_NAMES = new Set(["end_call", "transfer_call", "transfer_to_human", "book_appointment", "check_availability", "check_available_slots", "send_email", "append_sheet", "lookup_sheet", "dtmf"]);
const PARAM_TYPES = new Set(["string", "number", "boolean"]);
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
export const MASK = "********";

/** Validate + normalise the editor payload. `existing` keeps stored header secrets when the UI sends the mask. */
export function sanitizeCustomTools(list, existing = []) {
  if (!Array.isArray(list)) return { error: "customTools must be a list" };
  if (list.length > MAX_CUSTOM_TOOLS) return { error: `At most ${MAX_CUSTOM_TOOLS} custom tools per agent` };
  const out = [];
  const names = new Set();
  for (const raw of list) {
    const name = clip(raw?.name, 40).toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(name)) return { error: `Tool name "${name || "?"}" must be 2-40 lowercase letters, numbers or underscores` };
    if (RESERVED_TOOL_NAMES.has(name)) return { error: `"${name}" is a built-in tool name` };
    if (names.has(name)) return { error: `Duplicate tool name "${name}"` };
    names.add(name);
    const description = clip(raw?.description, 500);
    if (description.length < 8) return { error: `Describe when the agent should use "${name}"` };
    const url = clip(raw?.url, 800);
    if (!/^https:\/\//i.test(url) || !checkUrlShape(url, { allowHttp: false })) return { error: `"${name}" needs a public https:// URL` };
    const method = String(raw?.method || "POST").toUpperCase() === "GET" ? "GET" : "POST";
    const params = [];
    for (const p of Array.isArray(raw?.parameters) ? raw.parameters.slice(0, 12) : []) {
      const pn = clip(p?.name, 40);
      if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/.test(pn)) return { error: `Parameter "${pn || "?"}" in "${name}" has an invalid name` };
      params.push({ name: pn, type: PARAM_TYPES.has(p?.type) ? p.type : "string", description: clip(p?.description, 200), required: Boolean(p?.required) });
    }
    const prev = (existing || []).find((t) => t.id && t.id === raw?.id) || null;
    const prevHeaders = prev ? decodeHeaders(prev.headersEnc) : {};
    const headers = {};
    for (const h of Array.isArray(raw?.headers) ? raw.headers.slice(0, 8) : []) {
      const hk = clip(h?.name, 60);
      if (!hk) continue;
      if (!/^[A-Za-z0-9-]{1,60}$/.test(hk) || /^(host|content-length|connection|transfer-encoding)$/i.test(hk)) return { error: `Header "${hk}" is not allowed` };
      const hv = String(h?.value ?? "");
      headers[hk] = hv === MASK ? String(prevHeaders[hk] ?? "") : clip(hv, 2000);
    }
    out.push({
      id: clip(raw?.id, 40) || crypto.randomUUID(),
      name, description, url, method,
      parameters: params,
      headersEnc: Object.keys(headers).length ? encryptSecret(JSON.stringify(headers)) : "",
      headerNames: Object.keys(headers),
      timeoutMs: Math.min(8000, Math.max(1000, Number(raw?.timeoutMs) || 5000)),
      speakWhileWaiting: clip(raw?.speakWhileWaiting, 120),
      enabled: raw?.enabled !== false,
    });
  }
  return { tools: out };
}

export function decodeHeaders(enc) {
  if (!enc) return {};
  try {
    const v = JSON.parse(decryptSecret(enc) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** Browser view: header values masked. */
export function publicCustomTools(tools = []) {
  return (tools || []).map(({ headersEnc, ...t }) => ({ ...t, headers: (t.headerNames || []).map((name) => ({ name, value: MASK })) }));
}

/** What the engine (LLM) sees: name, description and a JSON schema; never the URL or headers. */
export function engineToolSchemas(tools = []) {
  return (tools || []).filter((t) => t && t.enabled !== false && t.name).map((t) => ({
    name: t.name,
    description: (t.description + (t.speakWhileWaiting ? ` Before calling it, say: "${t.speakWhileWaiting}"` : " Before calling it, say a short line like \"One sec, let me check.\"")).slice(0, 500),
    timeoutMs: t.timeoutMs || 5000,
    properties: Object.fromEntries((t.parameters || []).map((p) => [p.name, { type: p.type, description: p.description || p.name }])),
    required: (t.parameters || []).filter((p) => p.required).map((p) => p.name),
  }));
}

function coerceArgs(tool, args) {
  const src = args && typeof args === "object" ? args : {};
  const out = {};
  for (const p of tool.parameters || []) {
    if (src[p.name] === undefined || src[p.name] === null) continue;
    const v = src[p.name];
    out[p.name] = p.type === "number" ? Number(v) : p.type === "boolean" ? v === true || v === "true" : String(v).slice(0, 1000);
  }
  return out;
}

/** Call the customer's endpoint. Returns { ok, status, ms, result } with result capped at 4 KB. */
export async function executeCustomTool(tool, args, ctx = {}, { fetchImpl = globalThis.fetch, lookup } = {}) {
  const started = Date.now();
  const clean = coerceArgs(tool, args);
  const headers = { "User-Agent": "OTO-Voice-Tools/1.0", Accept: "application/json, text/plain;q=0.9", ...decodeHeaders(tool.headersEnc) };
  let url = tool.url;
  const init = { method: tool.method === "GET" ? "GET" : "POST", headers, signal: AbortSignal.timeout(Math.min(8000, Math.max(1000, Number(tool.timeoutMs) || 5000))) };
  if (init.method === "GET") {
    const u = new URL(url);
    for (const [k, v] of Object.entries(clean)) u.searchParams.set(k, String(v));
    url = u.toString();
  } else {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify({ tool: tool.name, arguments: clean, call: { callId: String(ctx.callId || ""), agentId: String(ctx.agentId || ""), from: String(ctx.from || ""), to: String(ctx.to || ""), test: Boolean(ctx.test) } });
  }
  try {
    const res = await safeFetch(url, init, { fetchImpl, lookup, allowHttp: false });
    const text = String(await res.text()).slice(0, 4000);
    let result = text;
    try { result = JSON.parse(text); } catch { /* plain text is fine */ }
    return { ok: res.status >= 200 && res.status < 300, status: res.status, ms: Date.now() - started, args: clean, result };
  } catch (err) {
    const timedOut = /abort|timeout/i.test(String(err?.name || "") + String(err?.message || ""));
    return { ok: false, status: 0, ms: Date.now() - started, args: clean, error: timedOut ? "timeout" : err?.code === "unsafe_url" ? "blocked_url" : "request_failed" };
  }
}
