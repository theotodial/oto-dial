/**
 * FreeSWITCH (self-hosted) telephony engine settings.
 *
 * Calls for an "FS-enabled" user run browser (SIP over WSS, JsSIP) -> FreeSWITCH -> Telnyx Elastic
 * SIP trunk (IP auth). No Telnyx Voice API / Call Control and no Telnyx WebRTC on that path.
 *
 * Engine selection (per user):
 *   FREESWITCH_ENABLED=true                master switch (false => everyone stays on Telnyx WebRTC)
 *   FREESWITCH_DEFAULT_ENGINE=telnyx|freeswitch   engine for users not listed below
 *   FREESWITCH_USER_IDS=<id,id,...>        users forced onto FreeSWITCH (rollout / pilot)
 *   FREESWITCH_TELNYX_ROLLBACK_USER_IDS=<id,...>  users forced back onto Telnyx WebRTC (rollback)
 */
import crypto from "crypto";

const clean = (v) => String(v ?? "").trim().replace(/^["']|["']$/g, "");
const list = (v) =>
  clean(v)
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function isFreeswitchMasterEnabled(env = process.env) {
  return /^(1|true|yes|on)$/i.test(clean(env.FREESWITCH_ENABLED));
}

/** Engine for a user: "freeswitch" | "telnyx". Rollback list always wins. */
export function telephonyEngineForUser(userId, env = process.env) {
  if (!isFreeswitchMasterEnabled(env)) return "telnyx";
  const id = userId == null ? "" : String(userId);
  if (id && list(env.FREESWITCH_TELNYX_ROLLBACK_USER_IDS).includes(id)) return "telnyx";
  const pilot = list(env.FREESWITCH_USER_IDS);
  if (pilot.includes("*") || (id && pilot.includes(id))) return "freeswitch";
  return clean(env.FREESWITCH_DEFAULT_ENGINE).toLowerCase() === "freeswitch" ? "freeswitch" : "telnyx";
}

export function isFreeswitchEnabledForUser(userId, env = process.env) {
  return telephonyEngineForUser(userId, env) === "freeswitch";
}

export function fsSettings(env = process.env) {
  return {
    sipDomain: clean(env.FREESWITCH_SIP_DOMAIN) || "otodial.com",
    wssUrl: clean(env.FREESWITCH_WSS_URL) || "wss://otodial.com/fs-ws",
    eslHost: clean(env.FREESWITCH_ESL_HOST) || "127.0.0.1",
    eslPort: Number(clean(env.FREESWITCH_ESL_PORT) || 8021),
    eslPassword: clean(env.FREESWITCH_ESL_PASSWORD),
    sipSecret: clean(env.FREESWITCH_SIP_SECRET),
    xmlCurlToken: clean(env.FREESWITCH_XML_CURL_TOKEN),
    credTtlSec: Math.max(3600, Number(clean(env.FREESWITCH_CRED_TTL_HOURS) || 12) * 3600),
    iceServers: [{ urls: clean(env.FREESWITCH_STUN_URL) || "stun:stun.l.google.com:19302" }],
    /** Seconds an outbound authorization stays valid (POST /api/calls -> SIP INVITE). */
    outboundAuthTtlSec: Math.max(15, Number(clean(env.FREESWITCH_OUTBOUND_AUTH_TTL_SEC) || 90)),
  };
}

export function isObjectIdString(v) {
  return /^[a-f0-9]{24}$/i.test(String(v || ""));
}

/**
 * Short-lived, stateless SIP credential. username = userId (stable, so inbound can ring the
 * user's registrations), password = HMAC(secret, userId:window). A credential is valid for the
 * window it was minted in; the dialer re-fetches before `expiresAt`. Rotating
 * FREESWITCH_SIP_SECRET revokes every credential at once; the directory lookup also re-checks the
 * user's engine flag and calling access on every REGISTER / INVITE challenge.
 */
export function credentialWindow(nowMs = Date.now(), env = process.env) {
  const ttl = fsSettings(env).credTtlSec * 1000;
  const index = Math.floor(nowMs / ttl);
  return { index, startsAt: index * ttl, expiresAt: (index + 1) * ttl };
}

export function sipPasswordFor(userId, windowIndex, env = process.env) {
  const secret = fsSettings(env).sipSecret;
  if (!secret || secret.length < 16) {
    const e = new Error("FREESWITCH_SIP_SECRET missing or too short");
    e.code = "fs_secret_missing";
    throw e;
  }
  return crypto
    .createHmac("sha256", secret)
    .update(`${String(userId)}:${windowIndex}`)
    .digest("base64url")
    .slice(0, 32);
}

export function mintSipCredential(userId, { nowMs = Date.now(), env = process.env } = {}) {
  const s = fsSettings(env);
  const w = credentialWindow(nowMs, env);
  // The dialer re-fetches at `expiresAt` (it re-registers with the next window's password).
  return {
    username: String(userId),
    password: sipPasswordFor(userId, w.index, env),
    sipUri: `sip:${String(userId)}@${s.sipDomain}`,
    domain: s.sipDomain,
    wssUrl: s.wssUrl,
    expiresAt: new Date(w.expiresAt).toISOString(),
    iceServers: s.iceServers,
  };
}

/** Constant-time compare for the xml_curl shared token. */
export function safeTokenEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/** +1 US/Canada (NANP) E.164 only. */
export function normalizeNanpE164(raw) {
  const d = String(raw || "").replace(/[^\d]/g, "");
  let ten = null;
  if (d.length === 10) ten = d;
  else if (d.length === 11 && d.startsWith("1")) ten = d.slice(1);
  if (!ten || !/^[2-9]\d{2}[2-9]\d{6}$/.test(ten)) return null;
  return `+1${ten}`;
}
