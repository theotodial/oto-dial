// Groq key pool: GROQ_API_KEY (primary) plus optional GROQ_API_KEY_2 / GROQ_API_KEY_3 backups.
// On a 429 the key is cooled down for that model (short, from Groq's retry hint) and the next key is tried.
// Key values are never logged; only their env names are.

const KEY_NAMES = ["GROQ_API_KEY", "GROQ_API_KEY_2", "GROQ_API_KEY_3"];
const COOLDOWN = new Map(); // `${keyName}|${model}` -> until (ms)

export function groqEnvKeys() {
  const seen = new Set();
  const out = [];
  for (const name of KEY_NAMES) {
    const key = String(process.env[name] || "").trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push({ name, key });
    }
  }
  return out;
}

/** Keys to try, in order. A caller-supplied key that isn't one of ours (BYOK) is used alone. */
export function groqKeyPool(explicitKey) {
  const env = groqEnvKeys();
  if (explicitKey && !env.some((k) => k.key === explicitKey)) return [{ name: "BYOK", key: explicitKey }];
  return env;
}

export function groqKeyCandidates(explicitKey, model = "*") {
  const pool = groqKeyPool(explicitKey);
  const now = Date.now();
  return pool.filter((k) => (COOLDOWN.get(`${k.name}|${model}`) || 0) <= now);
}

export function markGroqKeyLimited(name, model = "*", ms = 60000) {
  const wait = Math.min(3600000, Math.max(5000, Number(ms) || 60000));
  COOLDOWN.set(`${name}|${model}`, Date.now() + wait);
  console.warn(`[OtoVoice Groq] ${name} rate-limited on ${model}; cooling ${Math.round(wait / 1000)}s, rotating key`);
  return wait;
}

export function parseGroqRetryMs(text = "") {
  const m = String(text).match(/try again in\s+(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i);
  if (!m || (!m[1] && !m[2] && !m[3])) return 60000;
  return Math.round(((Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 60 + Number(m[3] || 0)) * 1000);
}

export function _resetGroqKeyCooldowns() {
  COOLDOWN.clear();
}

/**
 * Run a Groq HTTP call with key rotation. `call(key)` must resolve to a fetch Response.
 * Returns the first non-429 response (or the last 429 when every key is limited).
 */
export async function groqFetchWithRotation(call, { explicitKey, model = "*" } = {}) {
  let keys = groqKeyCandidates(explicitKey, model);
  if (!keys.length) keys = groqKeyPool(explicitKey).slice(0, 1);
  let last = null;
  for (const k of keys) {
    const res = await call(k.key);
    if (res.status !== 429) return res;
    const text = await res.clone().text().catch(() => "");
    markGroqKeyLimited(k.name, model, parseGroqRetryMs(text));
    last = res;
  }
  return last;
}
