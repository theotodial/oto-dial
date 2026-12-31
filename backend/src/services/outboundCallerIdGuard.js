/**
 * Server-side caller-ID enforcement for browser (WebRTC) outbound legs on the per-user
 * credential connection. The browser chooses the caller ID, so the backend checks it on the
 * first webhook (call.initiated) and hangs up the leg when it is not an Otodial number — or,
 * when the leg identifies the per-user credential (gencred…), not a number owned by THAT user.
 */
import PhoneNumber from "../models/PhoneNumber.js";
import UserTelephonyCredential from "../models/UserTelephonyCredential.js";

function cleanEnvStr(value) {
  if (value == null) return "";
  let s = String(value).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function isPerUserCredentialConnection(connectionId, env = process.env) {
  const id = cleanEnvStr(env.TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID);
  return Boolean(id && connectionId && String(connectionId) === id);
}

/** Telnyx SIP credential connections that end users could register to directly (per-user + legacy shared). */
export function isDialerCredentialConnection(connectionId, env = process.env) {
  const id = String(connectionId || "").trim();
  if (!id) return false;
  const ids = [env.TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID, env.TELNYX_CONNECTION_ID]
    .map((v) => cleanEnvStr(v))
    .filter(Boolean);
  return ids.includes(id);
}

export function normalizeCallerE164(raw) {
  let s = String(raw || "").trim();
  if (!s) return null;
  const m = s.match(/^sip:([^@;]+)/i);
  if (m) s = m[1];
  s = s.replace(/[\s()-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  if (/^1\d{10}$/.test(s)) return `+${s}`;
  return null;
}

/** Find a per-user credential username (gencred…) anywhere in the webhook payload. */
export function extractCredentialUsername(payload = {}) {
  const seen = new Set();
  const stack = [payload];
  while (stack.length) {
    const v = stack.pop();
    if (v == null) continue;
    if (typeof v === "string") {
      const m = v.match(/gencred[A-Za-z0-9]{8,}/);
      if (m) return m[0];
      continue;
    }
    if (typeof v === "object" && !seen.has(v)) {
      seen.add(v);
      for (const x of Array.isArray(v) ? v : Object.values(v)) stack.push(x);
    }
  }
  return null;
}

/**
 * @returns {Promise<{ allow: boolean, reason: string, from?: string|null, userId?: string|null }>}
 */
export async function evaluateOutboundCallerId(payload = {}, deps = {}) {
  const findNumber =
    deps.findNumber ||
    ((e164) => PhoneNumber.findOne({ phoneNumber: e164, status: "active" }).select("userId").lean());
  const findCredential =
    deps.findCredential ||
    ((sipUsername) => UserTelephonyCredential.findOne({ sipUsername }).select("userId status").lean());

  // Only browser-originated legs toward a PSTN destination are checked. Legs toward the
  // credential (server-side inbound delivery: to = gencred… / sip:) and Telnyx→client legs
  // (direction "outgoing") carry the external caller's number and must never be blocked.
  const dir = String(payload.direction || "").toLowerCase();
  if (dir === "outgoing" || dir === "outbound") return { allow: true, reason: "not_client_originated", from: null };
  const toRaw = String(payload.to || "");
  if (!toRaw || /gencred|^sip:/i.test(toRaw) || !normalizeCallerE164(toRaw)) {
    return { allow: true, reason: "destination_not_pstn", from: null };
  }
  const from = normalizeCallerE164(payload.from);
  if (!from) return { allow: true, reason: "caller_not_e164", from: null };

  const [owned, cred] = await Promise.all([
    findNumber(from),
    (async () => {
      const u = extractCredentialUsername(payload);
      return u ? findCredential(u) : null;
    })(),
  ]);
  if (!owned?.userId) return { allow: false, reason: "caller_id_not_otodial_number", from };
  if (cred?.userId && String(cred.userId) !== String(owned.userId)) {
    return {
      allow: false,
      reason: "caller_id_owned_by_other_user",
      from,
      userId: String(cred.userId),
    };
  }
  return { allow: true, reason: cred ? "owner_verified" : "otodial_number", from, userId: String(owned.userId) };
}
