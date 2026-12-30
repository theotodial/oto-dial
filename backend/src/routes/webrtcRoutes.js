import express from "express";
import { telephonyEngineForUser, isFreeswitchEnabledForUser, mintSipCredential } from "../services/freeswitch/fsSettings.js";
import jwt from "jsonwebtoken";
import axios from "axios";
import PhoneNumber from "../models/PhoneNumber.js";
import getTelnyxClient from "../services/telnyxService.js";
import { resolveTelnyxDestinationCountry, getBaseOutboundWhitelistCountries } from "../utils/countryUtils.js";
import {
  checkUnlimitedUsageBeforeAction,
  createSuspiciousActivityErrorPayload,
  isUnlimitedSubscription
} from "../services/unlimitedUsageService.js";
import { isParkOutboundEnabled } from "../services/telnyxParkedOutboundService.js";
import {
  listOwnedNumbersForUser,
  normalizeInboundNumberStrict,
  verifyCalledNumberBelongsToUser,
} from "../utils/inboundOwnership.js";
import { telecomStructuredLog } from "../utils/telecomStructuredLog.js";
import { isRatingV1Enabled, rateCallEvent, CALL_BILLING_EVENT } from "../services/telecomRatingEngine.js";
import { checkNanpDestination } from "../utils/nanpPolicy.js";
import {
  isPerUserTelephonyCredentialsEnabled,
  mintLoginTokenForUser,
} from "../services/userTelephonyCredentialService.js";

const router = express.Router();
const TELNYX_API_BASE_URL = "https://api.telnyx.com/v2";

/** Strip accidental wrapping quotes from .env (common on Windows). */
function cleanEnvStr(value) {
  if (value == null) return "";
  let s = String(value).trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function parseCommaList(value) {
  return parseCommaListRaw(cleanEnvStr(value));
}

function parseCommaListRaw(s) {
  if (!s) return [];
  return String(s)
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * Preferred WebRTC auth: JWT from On-demand Telephony Credential (no SIP password in browser).
 * Create in Telnyx → link to your Credential Connection → copy ID into TELNYX_TELEPHONY_CREDENTIAL_ID.
 */
async function mintTelephonyJwtIfConfigured() {
  const id = cleanEnvStr(process.env.TELNYX_TELEPHONY_CREDENTIAL_ID);
  if (!id) return null;
  const telnyx = getTelnyxClient();
  if (!telnyx) return null;
  try {
    const raw = await telnyx.telephonyCredentials.createToken(id);
    const token =
      typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && "data" in raw
          ? String(/** @type {{ data?: string }} */ (raw).data ?? "")
          : raw != null
            ? String(raw)
            : "";
    if (token) {
      console.log("[WebRTC] Minted JWT via telephony_credentials.createToken");
    }
    return token || null;
  } catch (err) {
    console.warn(
      "[WebRTC] telephonyCredentials.createToken failed:",
      extractTelnyxError(err)
    );
    return null;
  }
}

function getTelnyxAuthHeaders() {
  if (!process.env.TELNYX_API_KEY) return null;
  return {
    Authorization: `Bearer ${process.env.TELNYX_API_KEY}`,
    "Content-Type": "application/json"
  };
}

function extractTelnyxError(err) {
  if (!err) return "Unknown Telnyx error";
  return (
    err?.response?.data?.errors?.[0]?.detail ||
    err?.response?.data?.errors?.[0]?.title ||
    err?.response?.data?.error ||
    err?.message ||
    "Unknown Telnyx error"
  );
}

function trimTrailingSlash(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function buildTelnyxVoiceWebhookUrl() {
  const explicit = cleanEnvStr(process.env.TELNYX_VOICE_WEBHOOK_URL);
  if (explicit) {
    const base = trimTrailingSlash(explicit);
    return base.endsWith("/api/webhooks/telnyx/voice")
      ? base
      : `${base}/api/webhooks/telnyx/voice`;
  }

  const base = trimTrailingSlash(cleanEnvStr(process.env.BACKEND_URL));
  if (!base) return null;
  return `${base}/api/webhooks/telnyx/voice`;
}

function shouldSyncCallerNumberConnectionId() {
  const raw = cleanEnvStr(process.env.TELNYX_SYNC_CALLER_CONNECTION_ID).toLowerCase();
  if (!raw) return true;
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false;
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function buildCredentialWebhookPatchPayload(webhookUrl) {
  const timeoutRaw = Number(process.env.TELNYX_WEBHOOK_TIMEOUT_SECS || 55);
  const timeoutSecs = Number.isFinite(timeoutRaw)
    ? Math.min(90, Math.max(20, Math.round(timeoutRaw)))
    : 55;
  return {
    webhook_event_url: webhookUrl,
    webhook_event_failover_url: webhookUrl,
    webhook_api_version: "2",
    webhook_timeout_secs: timeoutSecs,
  };
}

function credentialWebhookDiffers(currentConn, webhookUrl) {
  const desiredUrl = trimTrailingSlash(webhookUrl);
  const currentUrl = trimTrailingSlash(currentConn?.webhook_event_url);
  const failoverUrl = trimTrailingSlash(currentConn?.webhook_event_failover_url);
  const apiVersion =
    currentConn?.webhook_api_version != null
      ? String(currentConn.webhook_api_version).trim()
      : "";
  const timeout = Number(currentConn?.webhook_timeout_secs);
  return (
    currentUrl !== desiredUrl ||
    failoverUrl !== desiredUrl ||
    apiVersion !== "2" ||
    !Number.isFinite(timeout) ||
    timeout < 20
  );
}

/** NANP toll-free → Telnyx Outbound Voice Profile often needs `uitf` (not only `US`). */
function isUsTollFreeE164(e164) {
  const d = String(e164 || "").replace(/[^\d+]/g, "");
  return /^\+1(800|888|877|866|855|844|833|822)\d{7}$/.test(d);
}

/** Credential connections expose OVP id under `outbound` and/or as a flat field (API versions / denormalization). */
function getOutboundVoiceProfileIdFromCredentialConnection(conn) {
  if (!conn || typeof conn !== "object") return null;
  const nested = conn.outbound?.outbound_voice_profile_id;
  if (nested != null && String(nested).trim() !== "") {
    return String(nested).trim();
  }
  const flat = conn.outbound_voice_profile_id;
  if (flat != null && String(flat).trim() !== "") {
    return String(flat).trim();
  }
  return null;
}

/**
 * Telnyx expects outbound voice profile on credential SIP connections under `outbound.outbound_voice_profile_id`.
 * For NANP (+1 US/CA + toll-free), also set `localization` and (for toll-free) `ani_override` so PSTN toll-free
 * legs complete instead of failing at answer with EXCHANGE_ROUTING_ERROR (cause 25).
 *
 * @param {object|null} connection — credential_connections GET `data`
 * @param {string} profileId
 * @param {{ callerNumber?: string | null, destinationNumber?: string | null } | null} dialContext
 */
function buildCredentialOutboundPatchPayload(connection, profileId, dialContext = null) {
  const existing =
    connection?.outbound != null && typeof connection.outbound === "object"
      ? { ...connection.outbound }
      : {};
  const out = {
    ...existing,
    outbound_voice_profile_id: String(profileId),
  };
  // Prefer direct WebRTC outbound by default. Parked outbound requires a fully working
  // public webhook bridge and has been the source of pre-ringing production failures.
  out.call_parking_enabled = false;

  if (!dialContext) {
    return { outbound: out };
  }

  const destRaw = dialContext.destinationNumber
    ? String(dialContext.destinationNumber).trim()
    : "";
  const destDigits = destRaw.replace(/[^\d+]/g, "");
  const destCountry = destRaw ? resolveTelnyxDestinationCountry(destRaw) : null;

  const nanpLike =
    (destRaw && isUsTollFreeE164(destRaw)) ||
    destCountry === "US" ||
    destCountry === "CA" ||
    (destDigits.startsWith("+1") && destDigits.length >= 12);

  if (nanpLike) {
    if (!out.localization || String(out.localization).trim() === "") {
      out.localization = "US";
    }
  }

  const tf =
    Boolean(destRaw && isUsTollFreeE164(destRaw)) ||
    Boolean(destDigits && isUsTollFreeE164(destDigits));
  if (tf && process.env.TELNYX_SKIP_TF_ANI_OVERRIDE !== "true") {
    let ani = String(dialContext.callerNumber || "")
      .trim()
      .replace(/\s/g, "");
    if (ani && !ani.toLowerCase().startsWith("sip:")) {
      if (!ani.startsWith("+")) {
        const d = ani.replace(/\D/g, "");
        if (d.length === 10) ani = `+1${d}`;
        else if (d.length >= 8) ani = `+${d}`;
      }
      if (/^\+[1-9]\d{6,14}$/.test(ani)) {
        out.ani_override = ani;
        out.ani_override_type = "always";
      }
    }
  }

  return { outbound: out };
}

function credentialOutboundRoutingDiffers(currentConn, desiredPayload) {
  const c = currentConn?.outbound && typeof currentConn.outbound === "object" ? currentConn.outbound : {};
  const d = desiredPayload?.outbound && typeof desiredPayload.outbound === "object" ? desiredPayload.outbound : {};
  const keys = [
    "outbound_voice_profile_id",
    "localization",
    "ani_override",
    "ani_override_type",
    "call_parking_enabled",
  ];
  for (const k of keys) {
    if (k === "call_parking_enabled") {
      const cv = c[k] === true || c[k] === "true";
      const dv = d[k] === true || d[k] === "true";
      if (cv !== dv) return true;
      continue;
    }
    const cv = c[k] != null && String(c[k]).trim() !== "" ? String(c[k]).trim() : "";
    const dv = d[k] != null && String(d[k]).trim() !== "" ? String(d[k]).trim() : "";
    if (cv !== dv) return true;
  }
  return false;
}

/**
 * Point the caller ID at the WebRTC credential connection (voice). Missing/wrong connection_id → routing errors.
 */
async function ensureCallerNumberVoiceConnection({ headers, connectionId, callerNumber }) {
  const raw = String(callerNumber || "").trim().replace(/\s/g, "");
  if (!raw || raw.toLowerCase().startsWith("sip:")) {
    return { ok: true, skipped: true };
  }
  let e164 = raw;
  if (!e164.startsWith("+")) {
    const digits = raw.replace(/\D/g, "");
    if (!digits) return { ok: true, skipped: true };
    e164 = `+${digits}`;
  }

  try {
    const listResp = await axios.get(`${TELNYX_API_BASE_URL}/phone_numbers`, {
      headers,
      params: { "filter[phone_number]": e164, "page[size]": 10 },
    });
    const rows = listResp?.data?.data;
    if (!Array.isArray(rows) || !rows.length) {
      return {
        ok: false,
        reason: `No Telnyx inventory for ${e164} on this API key (buy the number here or fix caller ID).`,
      };
    }
    const row = rows[0];
    const id = row?.id;
    const cur = row?.connection_id;
    if (!id) {
      return { ok: false, reason: "Telnyx phone_numbers list returned no id" };
    }
    if (cur != null && String(cur) === String(connectionId)) {
      return { ok: true, unchanged: true };
    }
    await axios.patch(
      `${TELNYX_API_BASE_URL}/phone_numbers/${encodeURIComponent(id)}`,
      { connection_id: String(connectionId) },
      { headers }
    );
    return { ok: true, updated: true };
  } catch (err) {
    return { ok: false, reason: extractTelnyxError(err) };
  }
}

async function retrieveTelnyxConnection({ connectionId, headers }) {
  const attempted = [];
  const tryGet = async (path, type) => {
    attempted.push(path);
    const resp = await axios.get(`${TELNYX_API_BASE_URL}${path}`, { headers });
    return { type, data: resp?.data?.data || null, attempted };
  };

  // WebRTC uses Credential Connections. Some deployments mistakenly set TELNYX_CONNECTION_ID
  // to an IP connection or other voice connection type. Probe both so we can return an
  // actionable error message instead of a generic 502.
  try {
    return await tryGet(`/credential_connections/${encodeURIComponent(connectionId)}`, "credential");
  } catch (err) {
    const status = err?.response?.status;
    // Only fallback on "not found"/client errors; if Telnyx is down, bubble up.
    if (status && status >= 500) {
      err.attempted = attempted;
      throw err;
    }
  }

  try {
    return await tryGet(`/ip_connections/${encodeURIComponent(connectionId)}`, "ip");
  } catch (err) {
    err.attempted = attempted;
    throw err;
  }
}

/**
 * GET /api/webrtc/engine
 * Which telephony engine this user's dialer must use: "freeswitch" (SIP over WSS to our own
 * FreeSWITCH + Telnyx SIP trunk) or "telnyx" (legacy @telnyx/webrtc). Per-user flag.
 */
router.get("/engine", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({ success: true, engine: telephonyEngineForUser(req.userId) });
});

/**
 * GET /api/webrtc/fs-credentials
 * Short-lived SIP credential for the FreeSWITCH WSS endpoint (username = userId).
 */
router.get("/fs-credentials", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (req.user?.mode === "campaign") {
      return res.status(403).json({ error: "CALLING_DISABLED_FOR_PLAN" });
    }
    if (!isFreeswitchEnabledForUser(req.userId)) {
      return res.status(409).json({ error: "engine_not_freeswitch", engine: "telnyx" });
    }
    if (!req.subscription || !(req.subscription.id || req.subscription._id)) {
      return res.status(403).json({ error: "No subscription found" });
    }
    const ownedNumbers = await listOwnedNumbersForUser(req.userId);
    const phoneNumbers = await PhoneNumber.find({ userId: req.userId, status: "active" })
      .select("phoneNumber")
      .lean();
    const callerIdNumber = phoneNumbers[0]?.phoneNumber || null;
    const cred = mintSipCredential(req.userId);
    return res.json({
      success: true,
      engine: "freeswitch",
      credentials: {
        ...cred,
        callerIdNumber,
        ownedNumbers,
        userId: String(req.userId),
      },
    });
  } catch (e) {
    console.error("[FS] fs-credentials failed", e?.message || e);
    return res.status(503).json({ error: "Calling is temporarily unavailable. Please retry in a moment." });
  }
});

/**
 * POST /api/webrtc/fs-client-log
 * FreeSWITCH dialer timeline (answer/ICE/SDP/failure events) mirrored into the server log as
 * [FS-CLIENT] so call setup problems can be diagnosed without the user's browser console.
 */
router.post("/fs-client-log", (req, res) => {
  try {
    const events = Array.isArray(req.body?.events) ? req.body.events.slice(-40) : [];
    for (const ev of events) {
      if (!ev || typeof ev !== "object") continue;
      const clean = {};
      for (const [k, v] of Object.entries(ev).slice(0, 12)) {
        clean[String(k).slice(0, 40)] = typeof v === "string" ? v.slice(0, 300) : typeof v === "number" || typeof v === "boolean" || v === null ? v : String(v).slice(0, 120);
      }
      console.log("[FS-CLIENT]", String(req.userId), JSON.stringify(clean));
    }
  } catch {}
  return res.status(204).end();
});

/**
 * GET /api/webrtc/token
 * Generates a JWT token for Telnyx WebRTC client authentication
 */
router.get("/token", async (req, res) => {
  const t0 = Date.now();
  const execTraceHeader = String(req.get("x-oto-exec-trace") || "").trim() || null;
  try {
    console.log("[EXEC TRACE BACKEND] GET /api/webrtc/token entry", {
      execTraceHeader,
      userId: req.userId ? String(req.userId) : null,
    });
    if (req.user?.mode === "campaign") {
      return res.status(403).json({ error: "CALLING_DISABLED_FOR_PLAN" });
    }
    if (!req.subscription || !(req.subscription.id || req.subscription._id)) {
      return res.status(403).json({ error: "No subscription found" });
    }
    // Telnyx WebRTC (and its Call Control charges) only for users still on the Telnyx engine
    // (rollback list or pre-cutover). Stale tabs get a clear reload hint instead of a Telnyx login.
    if (
      String(process.env.FREESWITCH_BLOCK_TELNYX_TOKENS || "").trim().toLowerCase() === "true" &&
      isFreeswitchEnabledForUser(req.userId)
    ) {
      return res.status(409).json({
        error: "Calling moved to the new dialer. Please reload the page.",
        engine: "freeswitch",
      });
    }

    const unlimitedGate = await checkUnlimitedUsageBeforeAction({
      subscriptionId: req.subscription.id,
      userId: req.userId,
      channel: "webrtc_token"
    });

    if (!unlimitedGate.allowed) {
      return res.status(403).json(createSuspiciousActivityErrorPayload());
    }

    const unlimitedPlan = isUnlimitedSubscription(
      unlimitedGate.subscription || req.subscription
    );

    if (isRatingV1Enabled()) {
      // v1: telecom credits are the single authority for voice. Gate on plan voice policy
      // (isCallEnabled) + available credits (remaining minus reserved) sufficient to begin a call.
      const callEnabled =
        req.subscription.isCallEnabled !== false &&
        (unlimitedPlan ||
          Number(req.subscription.creditsLimit ?? 0) > 0 ||
          Number(req.subscription.minutesLimit ?? 0) > 0);
      if (!unlimitedPlan && !callEnabled) {
        return res.status(403).json({
          error: "Calling is not included in your current plan.",
        });
      }
      // Basic/Super (fair use) are gated by minutes/wallet in POST /api/calls, not telecom credits.
      const { isFairUseAccount } = await import("../services/dialerFairUseService.js");
      if (!unlimitedPlan && !(await isFairUseAccount(req.userId))) {
        const remaining = Number(req.subscription.remainingCredits ?? 0);
        const reserved = Number(req.subscription.reservedCredits ?? 0);
        const available = Math.max(0, remaining - reserved);
        const minToStart =
          rateCallEvent(CALL_BILLING_EVENT.ROUTED) + rateCallEvent(CALL_BILLING_EVENT.RINGING);
        if (available < Math.max(1, minToStart)) {
          return res.status(403).json({
            error:
              "Insufficient telecom credits to start a call. Please top up or upgrade your plan.",
          });
        }
      }
    } else {
      if (!unlimitedPlan && !(Number(req.subscription.minutesLimit) > 0)) {
        return res.status(403).json({
          error: "Calling is not included in your current plan.",
        });
      }

      if (!unlimitedPlan && (req.subscription.minutesRemaining || 0) <= 0) {
        return res.status(403).json({
          error: "No minutes remaining. Please upgrade your plan or wait for your next billing cycle."
        });
      }
    }

    // Get user's phone numbers
    let numbers = req.subscription.numbers || [];
    
    // Fallback: query PhoneNumber directly
    if (!numbers.length) {
      const phoneNumbers = await PhoneNumber.find({
        userId: req.userId,
        status: "active"
      }).lean();
      numbers = phoneNumbers.map(n => ({ phoneNumber: n.phoneNumber }));
    }

    if (!numbers.length) {
      return res.status(400).json({ error: "No phone number assigned" });
    }

    const callerIdNumber = numbers[0].phoneNumber;

    // TENANT ISOLATION: per-user Telnyx telephony credential. The browser logs in with a
    // short-lived JWT minted for THIS user's own credential; the shared SIP login/password
    // is never returned. Inbound calls are delivered server-side to this credential only.
    if (isPerUserTelephonyCredentialsEnabled(process.env, req.userId)) {
      try {
        const minted = await mintLoginTokenForUser(req.userId);
        const ownedNumbersPerUser = await listOwnedNumbersForUser(req.userId);
        res.set("Cache-Control", "no-store");
        console.log("[WebRTC token] per-user ok", {
          userId: String(req.userId),
          ms: Date.now() - t0,
        });
        return res.json({
          success: true,
          credentials: {
            sipUsername: minted.sipUsername,
            loginToken: minted.loginToken,
            connectionId: minted.connectionId,
            callerIdNumber,
            userId: req.userId.toString(),
            ownedNumbers: ownedNumbersPerUser,
            isolationMode: "per_user_credential",
          },
        });
      } catch (credErr) {
        console.error("[WebRTC token] per-user credential failed", {
          userId: String(req.userId),
          code: credErr?.code || null,
          message: credErr?.message || String(credErr),
        });
        // Fail closed: never fall back to the shared credential.
        return res.status(credErr?.httpStatus || 503).json({
          error: "Calling is temporarily unavailable. Please retry in a moment.",
          code: credErr?.code || "telephony_credential_unavailable",
        });
      }
    }

    // SECURITY: the shared SIP connection's password is never returned to a browser. Users without a
    // per-user Telnyx credential get a fail-closed 503 (FreeSWITCH is the default engine).
    if (String(process.env.TELNYX_ALLOW_SHARED_SIP_LOGIN || "").trim().toLowerCase() !== "true") {
      return res.status(503).json({
        error: "Calling is temporarily unavailable. Please reload the page.",
        code: "shared_sip_login_disabled",
      });
    }
    const sipUsername = cleanEnvStr(process.env.TELNYX_SIP_USERNAME);
    const sipPasswordServer = null;
    const connectionId = cleanEnvStr(process.env.TELNYX_CONNECTION_ID);

    if (!sipUsername || !connectionId) {
      console.error("Missing TELNYX_SIP_USERNAME or TELNYX_CONNECTION_ID");
      return res.status(503).json({ error: "WebRTC not configured" });
    }

    // SIP password on the server → use classic login/password in the browser only. Do not mint JWT
    // (avoids Telnyx credential JWT vs SIP credential mismatch; most deployments use SIP only).
    // Set TELNYX_USE_TELEPHONY_JWT=true to also mint JWT when both are configured (advanced).
    const forceTelephonyJwt = process.env.TELNYX_USE_TELEPHONY_JWT === "true";
    let loginToken = null;
    if (!sipPasswordServer || forceTelephonyJwt) {
      loginToken = await mintTelephonyJwtIfConfigured();
    }

    // Password may live only on the client (VITE_TELNYX_SIP_PASSWORD). Do not 503 — otherwise
    // the browser never gets username/connectionId and cannot fall back to the Vite env.
    if (!loginToken && !sipPasswordServer) {
      console.warn(
        "[WebRTC] No JWT (set TELNYX_TELEPHONY_CREDENTIAL_ID) and no TELNYX_SIP_PASSWORD — client must use VITE_TELNYX_SIP_PASSWORD"
      );
    }

    // SECURITY: client must authoritatively know which numbers it owns so it
    // can reject SIP INVITEs delivered for another tenant's PSTN number.
    // Shared SIP credentials would otherwise let Telnyx fork inbound to all
    // registered browsers.
    const ownedNumbers = await listOwnedNumbersForUser(req.userId);

    console.log("[WebRTC token] ok", { userId: String(req.userId), ms: Date.now() - t0 });
    res.json({
      success: true,
      credentials: {
        sipUsername,
        ...(sipPasswordServer ? { sipPassword: sipPasswordServer } : {}),
        ...(loginToken ? { loginToken } : {}),
        connectionId,
        callerIdNumber,
        userId: req.userId.toString(),
        ownedNumbers,
      }
    });
  } catch (err) {
    console.error("WebRTC token error:", err?.stack || err?.message || err);
    const msg = String(err?.message || err || "token_failed").slice(0, 500);
    res.status(500).json({
      error: "Failed to generate WebRTC credentials",
      detail: msg,
    });
  }
});

/**
 * GET /api/webrtc/status
 * Check WebRTC connection status and provide debugging info
 */
router.get("/status", async (req, res) => {
  try {
    const connectionId = process.env.TELNYX_CONNECTION_ID;
    const sipUsername = process.env.TELNYX_SIP_USERNAME;
    const sipPasswordConfigured = Boolean(process.env.TELNYX_SIP_PASSWORD);
    const voiceWebhookUrl = buildTelnyxVoiceWebhookUrl();
    
    // Get user's phone numbers
    let numbers = req.subscription?.numbers || [];
    if (!numbers.length) {
      const phoneNumbers = await PhoneNumber.find({
        userId: req.userId,
        status: "active"
      }).lean();
      numbers = phoneNumbers.map(n => ({ phoneNumber: n.phoneNumber }));
    }
    
    res.json({
      success: true,
      status: {
        connectionId: connectionId || "NOT SET",
        sipUsername: sipUsername ? "SET" : "NOT SET",
        telnyxSipPassword: sipPasswordConfigured ? "SET" : "NOT SET",
        phoneNumbers: numbers.map(n => n.phoneNumber || n),
        webhookUrl: voiceWebhookUrl || "NOT SET",
        instructions: {
          step1: "Ensure TELNYX_CONNECTION_ID is set in backend .env",
          step2: "Ensure TELNYX_SIP_USERNAME is set in backend .env",
          step3:
            "Set TELNYX_SIP_PASSWORD on the server (recommended) or VITE_TELNYX_SIP_PASSWORD on the frontend (quote if password contains +)",
          step4: `Set webhook URL in Telnyx Connection: ${voiceWebhookUrl || 'YOUR_API_URL/api/webhooks/telnyx/voice'}`,
          step5: `Ensure each phone number has connection_id set to: ${connectionId || 'YOUR_CONNECTION_ID'}`,
          step6:
            "If your public API host differs from BACKEND_URL, set TELNYX_VOICE_WEBHOOK_URL explicitly so parked outbound can dial and bridge real PSTN calls.",
          step7: "Frontend WebRTC client must be connected and ready to receive calls"
        }
      }
    });
  } catch (err) {
    console.error("WebRTC status error:", err);
    res.status(500).json({ error: "Failed to get WebRTC status" });
  }
});

/**
 * POST /api/webrtc/verify-inbound-ownership
 *
 * SECURITY-CRITICAL: server-of-record check that the called-party number on an
 * inbound SIP INVITE actually belongs to the authenticated user. The browser
 * MUST call this before presenting an incoming-call UI and MUST auto-hangup if
 * the response is not `{ ok: true, ownsNumber: true }`.
 *
 * Body: { calledNumber: string, callerNumber?: string, callControlId?: string }
 *
 * This endpoint is intentionally cheap and does NOT mutate state — it can be
 * called from the inbound INVITE path on every ring with no rate-limit risk.
 */
router.post("/verify-inbound-ownership", async (req, res) => {
  try {
    const calledNumberRaw = String(req.body?.calledNumber || "").trim();
    const callerNumberRaw = String(req.body?.callerNumber || "").trim();
    const callControlId = String(req.body?.callControlId || "").trim() || null;
    if (!calledNumberRaw) {
      return res.status(400).json({
        ok: false,
        ownsNumber: false,
        error: "calledNumber required",
      });
    }

    const verdict = await verifyCalledNumberBelongsToUser({
      userId: req.userId,
      calledNumber: calledNumberRaw,
    });

    telecomStructuredLog("[TENANT SECURITY]", {
      sourcePath: "webrtcRoutes.js:/verify-inbound-ownership",
      eventType: "inbound_ownership_verified",
      userId: String(req.userId),
      callControlId,
      canonicalCalled: verdict.canonical || normalizeInboundNumberStrict(calledNumberRaw),
      callerNumber: callerNumberRaw || null,
      accepted: verdict.ok === true,
      rejectionReason: verdict.ok ? null : verdict.reason || "unknown",
      ownerUserId: verdict.ownerUserId || null,
    });

    return res.json({
      ok: verdict.ok === true,
      ownsNumber: verdict.ok === true,
      reason: verdict.ok ? null : verdict.reason || "unknown",
      canonical: verdict.canonical || null,
    });
  } catch (err) {
    console.error("[TENANT SECURITY] verify-inbound-ownership error:", err);
    // Fail closed: never tell the client "owned" on error.
    return res.status(500).json({
      ok: false,
      ownsNumber: false,
      error: "verification_failed",
    });
  }
});

/** Returns the canonical owned E.164 when `raw` is an active PhoneNumber of `userId`, else null. */
async function findActiveOwnedNumberForUser(userId, raw) {
  const s = String(raw || "").trim();
  if (!s || /^sips?:/i.test(s)) return null;
  const digits = s.replace(/\D/g, "");
  if (!digits) return null;
  const candidates = new Set([`+${digits}`]);
  if (digits.length === 10) candidates.add(`+1${digits}`);
  const row = await PhoneNumber.findOne({
    userId,
    status: "active",
    phoneNumber: { $in: [...candidates] },
  })
    .select("phoneNumber")
    .lean();
  return row?.phoneNumber ? String(row.phoneNumber) : null;
}

/**
 * POST /api/webrtc/repair-outbound
 * Best-effort: ensures the credential connection has a usable outbound voice profile
 * and that the profile allows the destination country.
 *
 * body: { destinationNumber?: string, callerNumber?: string }
 */
router.post("/repair-outbound", async (req, res) => {
  const repairStarted = Date.now();
  const rid = `${req.userId || "?"}-${repairStarted}`;
  const execTraceHeader = String(req.get("x-oto-exec-trace") || "").trim() || null;
  console.log("[WebRTC repair-outbound] start", {
    rid,
    execTraceHeader,
    userId: req.userId ? String(req.userId) : null,
    bodyKeys: req.body && typeof req.body === "object" ? Object.keys(req.body) : [],
  });
  try {
    if (!req.subscription || !(req.subscription.id || req.subscription._id)) {
      return res.status(403).json({ success: false, error: "No subscription found" });
    }

    const unlimitedGate = await checkUnlimitedUsageBeforeAction({
      subscriptionId: req.subscription.id,
      userId: req.userId,
      channel: "webrtc_repair_outbound"
    });

    if (!unlimitedGate.allowed) {
      return res.status(403).json(createSuspiciousActivityErrorPayload());
    }

    const unlimitedPlanRepair = isUnlimitedSubscription(
      unlimitedGate.subscription || req.subscription
    );
    if (!unlimitedPlanRepair && !(Number(req.subscription.minutesLimit) > 0)) {
      return res.status(403).json({
        success: false,
        error: "Calling is not included in your current plan.",
      });
    }

    const headers = getTelnyxAuthHeaders();
    if (!headers) {
      return res.status(503).json({ success: false, error: "Telnyx not configured" });
    }

    const connectionId = cleanEnvStr(process.env.TELNYX_CONNECTION_ID);
    if (!connectionId) {
      return res.status(500).json({ success: false, error: "TELNYX_CONNECTION_ID not configured" });
    }

    const destinationNumber = String(req.body?.destinationNumber || "").trim() || null;
    const callerNumberRaw = String(req.body?.callerNumber || "").trim() || null;
    // SECURITY: never let a customer request re-point Telnyx number routing on the shared
    // connection. The env flag (TELNYX_SYNC_CALLER_CONNECTION_ID) remains the only switch.
    const forceSyncCallerConnectionId = false;

    // SECURITY: this route mutates the SHARED production credential connection / outbound
    // voice profile. Only +1 US/CA destinations may influence it (never whitelist other
    // countries from user input), and the caller number must belong to this user.
    if (destinationNumber) {
      const nanp = checkNanpDestination(destinationNumber);
      if (!nanp.allowed) {
        console.warn("[TENANT SECURITY] repair-outbound rejected non-+1 destination", {
          rid,
          userId: String(req.userId),
        });
        return res.status(403).json({
          success: false,
          error: nanp.error,
          countryRestricted: true,
        });
      }
    }
    let callerNumber = null;
    if (callerNumberRaw) {
      const ownedCaller = await findActiveOwnedNumberForUser(req.userId, callerNumberRaw);
      if (!ownedCaller) {
        console.warn("[TENANT SECURITY] repair-outbound rejected unowned callerNumber", {
          rid,
          userId: String(req.userId),
        });
        return res.status(403).json({
          success: false,
          error: "Caller number is not an active number on your account.",
        });
      }
      callerNumber = ownedCaller;
    }
    const destinationCountry = destinationNumber ? resolveTelnyxDestinationCountry(destinationNumber) : null;

    const result = {
      success: true,
      connectionId,
      destinationCountry,
      parkOutboundEnabled: isParkOutboundEnabled(),
      voiceWebhookUrl: buildTelnyxVoiceWebhookUrl(),
      actions: [],
      warnings: []
    };

    if (result.parkOutboundEnabled && !result.voiceWebhookUrl) {
      return res.status(500).json({
        success: false,
        error:
          "Parked outbound is enabled but no public Telnyx voice webhook URL is configured. Set TELNYX_VOICE_WEBHOOK_URL or BACKEND_URL to your public API host.",
        result,
      });
    }

    // 1) Retrieve connection (credential preferred).
    let connection = null;
    let connectionType = null;
    let attemptedEndpoints = [];
    try {
      const lookup = await retrieveTelnyxConnection({ connectionId, headers });
      connection = lookup.data;
      connectionType = lookup.type;
      attemptedEndpoints = lookup.attempted || [];
    } catch (err) {
      return res.status(502).json({
        success: false,
        error: `Unable to retrieve Telnyx connection ${connectionId}: ${extractTelnyxError(err)}`,
        attemptedEndpoints: err?.attempted || attemptedEndpoints,
        telnyxStatus: err?.response?.status || null,
        hint:
          "Verify TELNYX_CONNECTION_ID is valid in Telnyx Mission Control. For WebRTC, it MUST be a Credential Connection ID."
      });
    }

    result.connectionType = connectionType;
    result.attemptedEndpoints = attemptedEndpoints;

    if (connectionType !== "credential") {
      return res.status(400).json({
        success: false,
        error:
          `TELNYX_CONNECTION_ID (${connectionId}) is not a Credential Connection (found type: ${connectionType}). WebRTC requires a Credential Connection.`,
        hint:
          "Create/choose a Credential Connection in Telnyx (WebRTC) and set TELNYX_CONNECTION_ID + TELNYX_SIP_USERNAME + VITE_TELNYX_SIP_PASSWORD accordingly. If you're using Voice API only, do not force WebRTC.",
        result
      });
    }

    result.connectionUserName = connection?.user_name || null;
    const envUser = cleanEnvStr(process.env.TELNYX_SIP_USERNAME);
    result.envSipUsername = envUser || null;
    if (
      result.connectionUserName &&
      envUser &&
      String(result.connectionUserName).trim() !== String(envUser).trim()
    ) {
      result.warnings.push(
        `TELNYX_SIP_USERNAME (${envUser}) does not match the credential connection username (${result.connectionUserName}). This mismatch can cause CALL REJECTED.`
      );
    }

    // 2) Ensure connection is active.
    if (connection?.active === false) {
      try {
        await axios.patch(
          `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
          { active: true },
          { headers }
        );
        result.actions.push("activated_credential_connection");
      } catch (err) {
        result.warnings.push(`Could not activate connection: ${extractTelnyxError(err)}`);
      }
    }

    // 2a) Parked outbound requires a credential connection voice webhook so the server can
    // dial the PSTN leg and bridge it back to the parked WebRTC leg.
    if (result.parkOutboundEnabled && result.voiceWebhookUrl) {
      try {
        if (credentialWebhookDiffers(connection, result.voiceWebhookUrl)) {
          await axios.patch(
            `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
            buildCredentialWebhookPatchPayload(result.voiceWebhookUrl),
            { headers }
          );
          result.actions.push("updated_credential_connection_voice_webhook");
          const refreshed = await axios.get(
            `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
            { headers }
          );
          connection = refreshed?.data?.data || connection;
        } else {
          result.actions.push("credential_connection_voice_webhook_ok");
        }
      } catch (err) {
        return res.status(502).json({
          success: false,
          error: `Unable to configure credential connection voice webhook: ${extractTelnyxError(err)}`,
          result,
        });
      }
    }

    // 2b) Optional: sync caller number connection_id to this credential connection.
    // Disabled by default to avoid accidentally overwriting inbound routing.
    if (callerNumber && (forceSyncCallerConnectionId || shouldSyncCallerNumberConnectionId())) {
      const vn = await ensureCallerNumberVoiceConnection({
        headers,
        connectionId,
        callerNumber,
      });
      if (vn.updated) result.actions.push("synced_caller_number_connection_id");
      if (vn.unchanged) result.actions.push("caller_number_connection_id_ok");
      if (!vn.ok && !vn.skipped && vn.reason) {
        result.warnings.push(`Caller voice connection: ${vn.reason}`);
      }
    } else if (callerNumber) {
      result.warnings.push(
        "Skipped caller number connection sync (set TELNYX_SYNC_CALLER_CONNECTION_ID=true to enable)."
      );
    }

    // 3) Ensure outbound voice profile exists.
    let outboundVoiceProfileId = getOutboundVoiceProfileIdFromCredentialConnection(connection);
    result.outboundVoiceProfileId = outboundVoiceProfileId;
    if (!outboundVoiceProfileId) {
      try {
        const profileName = `auto-outbound-${String(req.userId).slice(-6)}-${Date.now()}`;
        const createResp = await axios.post(
          `${TELNYX_API_BASE_URL}/outbound_voice_profiles`,
          {
            name: profileName,
            enabled: true,
            service_plan: "global",
            traffic_type: "conversational",
            usage_payment_method: "rate-deck",
          },
          { headers }
        );
        outboundVoiceProfileId = createResp?.data?.data?.id || null;
        if (outboundVoiceProfileId) {
          result.actions.push("created_outbound_voice_profile");
          result.outboundVoiceProfileId = outboundVoiceProfileId;
        }
      } catch (err) {
        return res.status(502).json({
          success: false,
          error: `Unable to create outbound voice profile: ${extractTelnyxError(err)}`
        });
      }

      if (outboundVoiceProfileId) {
        try {
          await axios.patch(
            `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
            buildCredentialOutboundPatchPayload(connection, outboundVoiceProfileId, {
              callerNumber,
              destinationNumber,
            }),
            { headers }
          );
          result.actions.push("attached_outbound_voice_profile_to_connection");
        } catch (err) {
          return res.status(502).json({
            success: false,
            error: `Unable to attach outbound voice profile to connection: ${extractTelnyxError(err)}`
          });
        }

        try {
          const connSnap = await axios.get(
            `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
            { headers }
          );
          const cSnap = connSnap?.data?.data || null;
          const pidAfter = getOutboundVoiceProfileIdFromCredentialConnection(cSnap);
          if (pidAfter && String(pidAfter) !== String(outboundVoiceProfileId)) {
            outboundVoiceProfileId = pidAfter;
            result.outboundVoiceProfileId = pidAfter;
            result.actions.push("refreshed_outbound_profile_id_from_credential_connection");
          }
        } catch {
          /* non-fatal */
        }
      }
    }

    // 4) Ensure outbound voice profile is enabled and allows destination country if we can detect it.
    if (outboundVoiceProfileId) {
      try {
        const profileResp = await axios.get(
          `${TELNYX_API_BASE_URL}/outbound_voice_profiles/${encodeURIComponent(outboundVoiceProfileId)}`,
          { headers }
        );
        const profile = profileResp?.data?.data || null;
        const whitelist = Array.isArray(profile?.whitelisted_destinations)
          ? profile.whitelisted_destinations
          : [];

        const replaceList = parseCommaList(process.env.TELNYX_REPLACE_OUTBOUND_WHITELIST);
        let next;
        if (replaceList.length) {
          next = new Set(replaceList);
          result.actions.push("using_TELNYX_REPLACE_OUTBOUND_WHITELIST");
        } else {
          next = new Set(whitelist);
          for (const c of parseCommaList(process.env.TELNYX_MERGE_OUTBOUND_WHITELIST)) {
            next.add(c);
          }
          for (const c of getBaseOutboundWhitelistCountries()) {
            next.add(c);
          }
        }

        if (destinationCountry) next.add(destinationCountry);
        if (destinationNumber && isUsTollFreeE164(destinationNumber)) {
          next.add("US");
          next.add("uitf");
        } else if (destinationCountry === "US") {
          // Business dialers often mix local + toll-free; whitelisting `uitf` for all US destinations avoids
          // profile gaps when users switch between +1 local and +1-8xx without a separate repair shape.
          next.add("uitf");
        }
        if (!replaceList.length && !whitelist.length && destinationCountry === "US") {
          next.add("US");
        }

        const arrNext = Array.from(next);
        const tollFree = Boolean(destinationNumber && isUsTollFreeE164(destinationNumber));
        const planStr =
          profile?.service_plan != null && String(profile.service_plan).trim() !== ""
            ? String(profile.service_plan).toLowerCase()
            : "";
        const needsTollFreeServicePlanPatch = tollFree && planStr !== "global";
        const maxRateNum =
          profile?.max_destination_rate != null && profile.max_destination_rate !== ""
            ? Number(profile.max_destination_rate)
            : null;
        const needsMaxRateBump =
          tollFree &&
          maxRateNum != null &&
          !Number.isNaN(maxRateNum) &&
          maxRateNum > 0 &&
          maxRateNum < 3;

        const needsEnable = profile?.enabled === false;
        const listsDiffer =
          arrNext.length !== whitelist.length ||
          arrNext.some((c) => !whitelist.includes(c)) ||
          whitelist.some((c) => !arrNext.includes(c));
        const needsWhitelistPatch =
          listsDiffer || (whitelist.length === 0 && arrNext.length > 0);

        if (needsEnable || needsWhitelistPatch || needsTollFreeServicePlanPatch || needsMaxRateBump) {
          const payload = { enabled: true };
          if (needsWhitelistPatch) {
            payload.whitelisted_destinations = arrNext;
          }
          if (tollFree) {
            payload.service_plan = "global";
            payload.traffic_type = "conversational";
          }
          if (needsMaxRateBump) {
            payload.max_destination_rate = 20;
          }

          await axios.patch(
            `${TELNYX_API_BASE_URL}/outbound_voice_profiles/${encodeURIComponent(outboundVoiceProfileId)}`,
            payload,
            { headers }
          );

          if (needsEnable && profile?.enabled === false) {
            result.actions.push("enabled_outbound_voice_profile");
          }
          if (tollFree) {
            result.actions.push("set_outbound_voice_profile_service_plan_global");
          }
          if (needsMaxRateBump) {
            result.actions.push("raised_max_destination_rate_for_toll_free");
          }
          if (needsWhitelistPatch) {
            result.actions.push("updated_outbound_voice_profile_whitelist");
            if (arrNext.includes("uitf")) {
              result.actions.push("added_uitf_for_toll_free");
            }
          }
        }

        const snapResp = await axios.get(
          `${TELNYX_API_BASE_URL}/outbound_voice_profiles/${encodeURIComponent(outboundVoiceProfileId)}`,
          { headers }
        );
        const snap = snapResp?.data?.data;
        const snapList = Array.isArray(snap?.whitelisted_destinations)
          ? snap.whitelisted_destinations
          : [];
        result.outboundProfileSnapshot = {
          enabled: snap?.enabled,
          whitelisted_destinations: snapList,
          service_plan: snap?.service_plan ?? null,
          max_destination_rate: snap?.max_destination_rate ?? null,
        };
        if (
          destinationNumber &&
          isUsTollFreeE164(destinationNumber) &&
          !snapList.includes("uitf")
        ) {
          result.warnings.push(
            "Toll-free dial but outbound profile still has no `uitf` after API update. In Mission Control enable Special: Universal International Toll-Free, OR set TELNYX_REPLACE_OUTBOUND_WHITELIST=US,uitf in backend .env and restart."
          );
        }
      } catch (err) {
        result.warnings.push(`Could not verify/update outbound voice profile: ${extractTelnyxError(err)}`);
        if (err?.response?.data) {
          result.outboundVoiceProfileTelnyxError = err.response.data;
          console.error("[WebRTC repair-outbound] profile Telnyx error body:", err.response.data);
        }
      }
    }

    // 4c–4d) One credential GET: sync nested `outbound` (profile + US localization + TF ANI) and anchorsite.
    if (outboundVoiceProfileId) {
      try {
        const freshConnResp = await axios.get(
          `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
          { headers }
        );
        const freshConn = freshConnResp?.data?.data || null;
        const nestedRaw = freshConn?.outbound?.outbound_voice_profile_id;
        const nestedId =
          nestedRaw != null && String(nestedRaw).trim() !== ""
            ? String(nestedRaw).trim()
            : null;
        const desiredOutbound = buildCredentialOutboundPatchPayload(freshConn, outboundVoiceProfileId, {
          callerNumber,
          destinationNumber,
        });
        const needsNestedWrite =
          !nestedId ||
          String(nestedId) !== String(outboundVoiceProfileId) ||
          credentialOutboundRoutingDiffers(freshConn, desiredOutbound);
        if (needsNestedWrite) {
          await axios.patch(
            `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
            desiredOutbound,
            { headers }
          );
          result.actions.push("synced_credential_connection_outbound_routing");
        }

        const as =
          freshConn?.anchorsite_override != null ? String(freshConn.anchorsite_override).trim() : "";
        if (freshConn && as === "") {
          await axios.patch(
            `${TELNYX_API_BASE_URL}/credential_connections/${encodeURIComponent(connectionId)}`,
            { anchorsite_override: "Latency" },
            { headers }
          );
          result.actions.push("set_credential_anchorsite_latency");
        }
      } catch (err) {
        result.warnings.push(
          `Could not sync credential connection routing/anchorsite: ${extractTelnyxError(err)}`
        );
      }
    }

    // 5) Caller ID policy cannot always be auto-fixed via API.
    if (callerNumber) {
      result.warnings.push(
        "If CALL REJECTED persists, ensure this caller ID is a Telnyx-owned number assigned to the connection, or a Verified Number in Telnyx."
      );
    }

    result.hints = [
      "EXCHANGE_ROUTING_ERROR (cause 25): requires Outbound Voice Profile service_plan `global`, whitelists `US` + `uitf`, caller’s Telnyx number on this credential connection, and credential `outbound.localization` US + `outbound.ani_override` (E.164) for toll-free. This repair applies those automatically. If it persists, open a Telnyx ticket with call timestamps — some toll-free routes need account-level termination enablement.",
    ];

    if (result.actions?.length) {
      console.log("[WebRTC repair-outbound] actions:", result.actions);
    }

    console.log("[WebRTC repair-outbound] ok", {
      rid,
      execTraceHeader,
      ms: Date.now() - repairStarted,
    });
    return res.json(result);
  } catch (err) {
    console.error("WebRTC repair-outbound error:", err?.stack || err?.message || err, { rid, ms: Date.now() - repairStarted });
    const msg = String(err?.message || err || "repair_failed").slice(0, 500);
    return res.status(500).json({
      success: false,
      error: "Failed to repair outbound calling",
      detail: msg,
    });
  }
});

/**
 * GET /api/webrtc/outbound-diagnostics
 * Live Telnyx credential + outbound profile (for EXCHANGE_ROUTING_ERROR / cause 25 triage).
 */
router.get("/outbound-diagnostics", async (req, res) => {
  try {
    if (!req.subscription || !(req.subscription.id || req.subscription._id)) {
      return res.status(403).json({ success: false, error: "No subscription found" });
    }

    const unlimitedDiag = isUnlimitedSubscription(req.subscription);
    if (!unlimitedDiag && !(Number(req.subscription.minutesLimit) > 0)) {
      return res.status(403).json({
        success: false,
        error: "Calling is not included in your current plan.",
      });
    }

    const headers = getTelnyxAuthHeaders();
    if (!headers) {
      return res.status(503).json({ success: false, error: "Telnyx not configured" });
    }

    const connectionId = cleanEnvStr(process.env.TELNYX_CONNECTION_ID);
    if (!connectionId) {
      return res.status(500).json({ success: false, error: "TELNYX_CONNECTION_ID missing" });
    }

    const lookup = await retrieveTelnyxConnection({ connectionId, headers });
    const connection = lookup.data;
    const envUser = cleanEnvStr(process.env.TELNYX_SIP_USERNAME);
    const connUser = connection?.user_name ? String(connection.user_name).trim() : "";

    let profile = null;
    const pid = getOutboundVoiceProfileIdFromCredentialConnection(connection);
    if (pid) {
      const pr = await axios.get(
        `${TELNYX_API_BASE_URL}/outbound_voice_profiles/${encodeURIComponent(pid)}`,
        { headers }
      );
      profile = pr?.data?.data || null;
    }

    return res.json({
      success: true,
      connectionType: lookup.type,
      connectionId,
      connectionActive: connection?.active ?? null,
      anchorsiteOverride: connection?.anchorsite_override ?? null,
      webhookEventUrl: connection?.webhook_event_url ?? null,
      webhookEventFailoverUrl: connection?.webhook_event_failover_url ?? null,
      webhookApiVersion: connection?.webhook_api_version ?? null,
      webhookTimeoutSecs: connection?.webhook_timeout_secs ?? null,
      outboundLocalization: connection?.outbound?.localization ?? null,
      outboundAniOverride: connection?.outbound?.ani_override ?? null,
      outboundAniOverrideType: connection?.outbound?.ani_override_type ?? null,
      credentialUserName: connUser || null,
      envSipUsername: envUser || null,
      usernameMatches: Boolean(envUser && connUser && envUser === connUser),
      outboundVoiceProfileId: pid || null,
      outboundProfileEnabled: profile?.enabled ?? null,
      servicePlan: profile?.service_plan ?? null,
      maxDestinationRate: profile?.max_destination_rate ?? null,
      whitelistedDestinations: profile?.whitelisted_destinations || [],
      tollFreeNote:
        "Toll-free (+1-8xx): profile needs `uitf` + service_plan `global`; credential connection needs `outbound.localization` US and `outbound.ani_override` (your E.164 caller ID) for many carriers. Run POST /api/webrtc/repair-outbound before dialing or check Mission Control.",
      expectedVoiceWebhookUrl: buildTelnyxVoiceWebhookUrl(),
    });
  } catch (e) {
    return res.status(502).json({ success: false, error: extractTelnyxError(e) });
  }
});

export default router;
