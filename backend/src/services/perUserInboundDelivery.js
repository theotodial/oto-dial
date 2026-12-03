/**
 * Server-side inbound call delivery to the DID owner's own Telnyx telephony credential.
 *
 * Inbound DIDs that live on the Call Control application (TELNYX_INBOUND_CALL_CONTROL_APP_ID)
 * never ring a shared SIP login. On call.initiated the backend resolves the DID owner from
 * PhoneNumber (server-side), looks up THAT user's per-user credential, and transfers the call
 * to sip:<gencred…>@sip.telnyx.com. Only that user's browser can receive it.
 *
 * Anything ambiguous (no owner, inactive owner, no ready credential) is hung up — never
 * delivered to a shared credential.
 */
import axios from "axios";
import { resolveInboundDeliveryDestination } from "./inboundDeliveryDestination.js";
import { telecomStructuredLog } from "../utils/telecomStructuredLog.js";

const TELNYX_API = "https://api.telnyx.com/v2";
export const INBOUND_CALLED_NUMBER_HEADER = "X-Oto-Called-Number";

function cleanEnvStr(value) {
  if (value == null) return "";
  let s = String(value).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** Connection ids (comma list) whose inbound calls the backend must route per-user. */
export function getInboundCallControlAppIds(env = process.env) {
  return cleanEnvStr(env.TELNYX_INBOUND_CALL_CONTROL_APP_ID)
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function isPerUserInboundConnection(connectionId, env = process.env) {
  if (!connectionId) return false;
  return getInboundCallControlAppIds(env).includes(String(connectionId));
}

export function encodeInboundClientState(obj) {
  return Buffer.from(JSON.stringify({ k: "oto_in", ...obj }), "utf8").toString("base64");
}

export function decodeInboundClientState(raw) {
  if (!raw) return null;
  try {
    const j = JSON.parse(Buffer.from(String(raw), "base64").toString("utf8"));
    return j && j.k === "oto_in" ? j : null;
  } catch {
    return null;
  }
}

function telnyxHeaders(env) {
  const key = cleanEnvStr(env.TELNYX_API_KEY);
  if (!key) throw new Error("TELNYX_API_KEY missing");
  return { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

export function createDefaultCallControlProvider(env = process.env) {
  const post = (path, body) =>
    axios.post(`${TELNYX_API}${path}`, body, { headers: telnyxHeaders(env), timeout: 10000 });
  return {
    transfer: (ccid, body) => post(`/calls/${encodeURIComponent(ccid)}/actions/transfer`, body),
    answer: (ccid, body = {}) => post(`/calls/${encodeURIComponent(ccid)}/actions/answer`, body),
    hangup: (ccid, body = {}) => post(`/calls/${encodeURIComponent(ccid)}/actions/hangup`, body),
  };
}

function errDetail(err) {
  return (
    err?.response?.data?.errors?.[0]?.detail ||
    err?.response?.data?.errors?.[0]?.title ||
    err?.message ||
    String(err)
  );
}

/**
 * @param {{ payload: object, callId?: string|null, ownership?: object|null,
 *   deps?: { resolveDestination?: Function, provider?: object }, env?: object }} args
 * @returns {Promise<{ ok: boolean, reason?: string, sipUri?: string, userId?: string }>}
 */
export async function deliverInboundToOwnerCredential({
  payload = {},
  callId = null,
  ownership = null,
  deps = {},
  env = process.env,
} = {}) {
  const callControlId = payload?.call_control_id;
  const provider = deps.provider || createDefaultCallControlProvider(env);
  const resolveDestination = deps.resolveDestination || resolveInboundDeliveryDestination;
  if (!callControlId) return { ok: false, reason: "missing_call_control_id" };

  const dest = await resolveDestination(
    ownership?.ok && ownership.resolvedUserId && ownership.ownedNumber
      ? {
          rawCalledNumber: payload?.to,
          callControlId,
          resolvedUserId: ownership.resolvedUserId,
          ownedNumber: ownership.ownedNumber,
          ownershipAlreadyResolved: true,
        }
      : { rawCalledNumber: payload?.to, callControlId }
  );

  telecomStructuredLog("[TENANT SECURITY]", {
    sourcePath: "perUserInboundDelivery.js",
    eventType: "inbound_per_user_destination",
    callControlId,
    calledNumber: payload?.to || null,
    accepted: dest.ok === true,
    reason: dest.ok ? null : dest.reason,
    userId: dest.userId || null,
    sipUsername: dest.ok ? dest.sipUsername : null,
  });

  if (!dest.ok) {
    try {
      await provider.hangup(callControlId, {});
    } catch (e) {
      console.warn("[INBOUND PER-USER] hangup after undeliverable failed:", errDetail(e));
    }
    return { ok: false, reason: dest.reason, userId: dest.userId || null };
  }

  const calledE164 = dest.ownedNumber?.phoneNumber || payload?.to || null;
  const body = {
    to: dest.sipUri,
    from: payload?.from || undefined,
    timeout_secs: Math.max(10, Number(env.TELNYX_INBOUND_RING_TIMEOUT_SECS || 30)),
    client_state: encodeInboundClientState({
      callId: callId ? String(callId) : null,
      userId: dest.userId,
      did: calledE164,
    }),
    custom_headers: calledE164 ? [{ name: INBOUND_CALLED_NUMBER_HEADER, value: String(calledE164) }] : [],
  };
  if (body.from == null) delete body.from;

  try {
    await provider.transfer(callControlId, body);
  } catch (err) {
    const status = err?.response?.status;
    // Some accounts require the inbound leg to be answered before transfer.
    if (status === 422 || status === 403) {
      try {
        await provider.answer(callControlId, {});
        await provider.transfer(callControlId, body);
      } catch (err2) {
        console.error("[INBOUND PER-USER] answer+transfer failed:", errDetail(err2));
        try {
          await provider.hangup(callControlId, {});
        } catch (_) {
          /* ignore */
        }
        return { ok: false, reason: "transfer_failed", userId: dest.userId };
      }
    } else {
      console.error("[INBOUND PER-USER] transfer failed:", errDetail(err));
      try {
        await provider.hangup(callControlId, {});
      } catch (_) {
        /* ignore */
      }
      return { ok: false, reason: "transfer_failed", userId: dest.userId };
    }
  }

  console.log("[INBOUND PER-USER] transferred to owner credential", {
    callControlId,
    userId: dest.userId,
    sipUsername: dest.sipUsername,
  });
  return { ok: true, sipUri: dest.sipUri, userId: dest.userId };
}
