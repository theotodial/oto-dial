/**
 * FCM HTTP v1 sender for native call pushes. No extra npm dependency: the OAuth access token is
 * minted from the service-account key with node:crypto (RS256 JWT -> oauth2.googleapis.com).
 *
 * Absent-safe: if FCM_SERVICE_ACCOUNT_PATH (or FCM_SERVICE_ACCOUNT_JSON) is unset/unreadable,
 * every call is a logged no-op and nothing else in the call path changes.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import MobileDevice from "../../models/MobileDevice.js";

let cachedKey = null;
let cachedKeyLoadedAt = 0;
let cachedToken = null; // { value, expMs }
let warnedMissing = false;

function loadServiceAccount(env = process.env) {
  if (cachedKey && Date.now() - cachedKeyLoadedAt < 10 * 60 * 1000) return cachedKey;
  let raw = null;
  try {
    if (env.FCM_SERVICE_ACCOUNT_JSON) raw = env.FCM_SERVICE_ACCOUNT_JSON;
    else if (env.FCM_SERVICE_ACCOUNT_PATH) raw = fs.readFileSync(env.FCM_SERVICE_ACCOUNT_PATH, "utf8");
  } catch (e) {
    if (!warnedMissing) console.warn("[FCM] service account unreadable:", e?.code || e?.message);
    warnedMissing = true;
    return null;
  }
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (!j.client_email || !j.private_key || !j.project_id) throw new Error("incomplete key");
    cachedKey = { clientEmail: j.client_email, privateKey: j.private_key, projectId: env.FCM_PROJECT_ID || j.project_id };
    cachedKeyLoadedAt = Date.now();
    return cachedKey;
  } catch (e) {
    if (!warnedMissing) console.warn("[FCM] service account invalid:", e?.message);
    warnedMissing = true;
    return null;
  }
}

export function isFcmConfigured(env = process.env) {
  return Boolean(loadServiceAccount(env));
}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

async function accessToken(key) {
  if (cachedToken && cachedToken.expMs - Date.now() > 60_000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: key.clientEmail,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const sig = b64url(crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(key.privateKey));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${sig}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`oauth ${res.status} ${j.error || ""}`.trim());
  cachedToken = { value: j.access_token, expMs: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return cachedToken.value;
}

/** Send one data-only, high-priority message. Returns { ok, status, unregistered, error }. */
export async function sendFcmData(token, data, { ttlSeconds = 30, collapseKey } = {}) {
  const key = loadServiceAccount();
  if (!key) return { ok: false, error: "fcm_not_configured" };
  const strData = {};
  for (const [k, v] of Object.entries(data || {})) if (v !== undefined && v !== null) strData[k] = String(v);
  const body = {
    message: {
      token,
      data: strData,
      android: {
        priority: "HIGH",
        ttl: `${ttlSeconds}s`,
        ...(collapseKey ? { collapse_key: collapseKey } : {}),
      },
    },
  };
  try {
    const at = await accessToken(key);
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(key.projectId)}/messages:send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, status: res.status };
    const j = await res.json().catch(() => ({}));
    const code = j?.error?.details?.find?.((d) => d.errorCode)?.errorCode || j?.error?.status || "";
    const unregistered = res.status === 404 || code === "UNREGISTERED" || (res.status === 400 && /registration token/i.test(j?.error?.message || ""));
    return { ok: false, status: res.status, unregistered, error: `${code || res.status}: ${(j?.error?.message || "").slice(0, 160)}` };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/** Fan out to every active device of a user. Never throws. */
export async function pushToUser(userId, data, opts = {}) {
  if (!isFcmConfigured()) {
    return { sent: 0, devices: 0, configured: false };
  }
  let devices = [];
  try {
    devices = await MobileDevice.find({ user: userId, disabledAt: null }).select("_id token").lean();
  } catch (e) {
    console.warn("[FCM] device lookup failed", e?.message);
    return { sent: 0, devices: 0, configured: true };
  }
  let sent = 0;
  await Promise.all(
    devices.map(async (d) => {
      const r = await sendFcmData(d.token, data, opts);
      if (r.ok) {
        sent += 1;
        await MobileDevice.updateOne({ _id: d._id }, { $set: { lastPushAt: new Date(), lastPushError: null } }).catch(() => {});
      } else {
        const set = { lastPushError: String(r.error || "error").slice(0, 200) };
        if (r.unregistered) set.disabledAt = new Date();
        await MobileDevice.updateOne({ _id: d._id }, { $set: set }).catch(() => {});
        console.warn("[FCM] send failed", { userId: String(userId), device: String(d._id), error: r.error, unregistered: !!r.unregistered });
      }
    })
  );
  return { sent, devices: devices.length, configured: true };
}

export async function userHasPushDevices(userId) {
  try {
    return (await MobileDevice.countDocuments({ user: userId, disabledAt: null })) > 0;
  } catch {
    return false;
  }
}

/** For tests. */
export const __test = { loadServiceAccount, reset: () => { cachedKey = null; cachedToken = null; warnedMissing = false; } };
