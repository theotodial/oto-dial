/**
 * M8.1-B: Server-controlled inbound Call Control delivery to owner telephony SIP URI.
 *
 * Verified Telnyx Node SDK (calls.actions):
 * - answer(callControlId) — required before subsequent commands on inbound
 * - transfer(callControlId, { to, timeout_secs, command_id, client_state, from })
 * - hangup(callControlId)
 *
 * Destination URI: sip:{gencred…}@sip.telnyx.com (Telnyx WebRTC docs).
 * No shared Credential Connection SIP fallback.
 */

import axios from "axios";
import Call from "../models/Call.js";
import { telecomStructuredLog } from "../utils/telecomStructuredLog.js";
import { resolveInboundDeliveryDestination } from "./inboundDeliveryDestination.js";
import getTelnyxClient from "./telnyxService.js";

const TELNYX_API = "https://api.telnyx.com/v2";

/**
 * M8.1-D11: Sole canonical opt-in for inbound Call Control delivery.
 * Case-insensitive after trim. Missing / empty / unknown / common truthy
 * aliases (yes/1/enabled) do NOT enable — fail closed.
 */
export const TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN = "true";

const INBOUND_DELIVERY_EXPLICIT_OPT_OUT = new Set([
  "false",
  "off",
  "0",
  "no",
  "disabled",
]);

/**
 * Authoritative fail-closed parser for TELNYX_INBOUND_CALL_CONTROL_DELIVERY.
 * Deterministic; no hidden defaults; never prints secrets.
 *
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 * @returns {{
 *   enabled: boolean,
 *   configured: boolean,
 *   valid: boolean,
 *   rawNormalized: string|null,
 *   source: "missing"|"empty"|"explicit_opt_in"|"explicit_opt_out"|"invalid",
 *   reason: string|null,
 * }}
 */
export function parseInboundCallControlDeliveryFlag(env = process.env) {
  if (env == null || typeof env !== "object") {
    return {
      enabled: false,
      configured: false,
      valid: true,
      rawNormalized: null,
      source: "missing",
      reason: "env_unavailable",
    };
  }
  if (!Object.prototype.hasOwnProperty.call(env, "TELNYX_INBOUND_CALL_CONTROL_DELIVERY")) {
    return {
      enabled: false,
      configured: false,
      valid: true,
      rawNormalized: null,
      source: "missing",
      reason: "missing",
    };
  }
  const raw = env.TELNYX_INBOUND_CALL_CONTROL_DELIVERY;
  if (raw == null) {
    return {
      enabled: false,
      configured: false,
      valid: true,
      rawNormalized: null,
      source: "missing",
      reason: "missing",
    };
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) {
    return {
      enabled: false,
      configured: true,
      valid: false,
      rawNormalized: "",
      source: "empty",
      reason: "empty",
    };
  }
  if (normalized === TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN) {
    return {
      enabled: true,
      configured: true,
      valid: true,
      rawNormalized: TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN,
      source: "explicit_opt_in",
      reason: null,
    };
  }
  if (INBOUND_DELIVERY_EXPLICIT_OPT_OUT.has(normalized)) {
    return {
      enabled: false,
      configured: true,
      valid: true,
      rawNormalized: normalized,
      source: "explicit_opt_out",
      reason: null,
    };
  }
  return {
    enabled: false,
    configured: true,
    valid: false,
    rawNormalized: normalized.slice(0, 32),
    source: "invalid",
    reason: "unknown_value",
  };
}

/**
 * Effective gate: only explicit canonical opt-in enables delivery.
 */
export function isInboundCallControlDeliveryEnabled(env = process.env) {
  return parseInboundCallControlDeliveryFlag(env).enabled === true;
}

/**
 * Safe diagnostics — configured/valid/enabled/source only; never secrets.
 */
export function describeInboundCallControlDeliveryGate(env = process.env) {
  const parsed = parseInboundCallControlDeliveryFlag(env);
  return {
    configured: parsed.configured,
    valid: parsed.valid,
    enabled: parsed.enabled,
    source: parsed.source,
    effectiveGate: parsed.enabled ? "allow" : "deny",
    optInValue: TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN,
    reason: parsed.reason,
  };
}

export function encodeInboundDeliveryClientState({ callId, userId }) {
  const payload = JSON.stringify({
    m81b: 1,
    callId: String(callId),
    userId: String(userId),
  });
  return Buffer.from(payload, "utf8").toString("base64");
}

export function parseInboundDeliveryClientState(raw) {
  if (raw == null || raw === "") return null;
  try {
    const s = String(raw).trim();
    let jsonStr;
    try {
      jsonStr = Buffer.from(s, "base64").toString("utf8");
    } catch {
      jsonStr = s;
    }
    const o = JSON.parse(jsonStr);
    if (!o?.m81b || !o.callId) return null;
    return {
      callId: String(o.callId),
      userId: o.userId != null ? String(o.userId) : null,
    };
  } catch {
    return null;
  }
}

function extractTelnyxError(err) {
  return (
    err?.response?.data?.errors?.[0]?.detail ||
    err?.response?.data?.errors?.[0]?.title ||
    err?.response?.data?.error ||
    err?.message ||
    "Unknown Telnyx error"
  );
}

/**
 * Default provider adapter — prefers installed SDK; falls back to axios.
 */
export function createDefaultInboundCallControlProvider({
  telnyxClient = getTelnyxClient(),
  apiKey = process.env.TELNYX_API_KEY,
} = {}) {
  const key = String(apiKey || "").trim();

  async function viaAxios(path, body = {}) {
    if (!key) throw new Error("TELNYX_API_KEY missing");
    const resp = await axios.post(`${TELNYX_API}${path}`, body, {
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
    });
    return resp?.data ?? null;
  }

  return {
    async answer(callControlId, body = {}) {
      if (telnyxClient?.calls?.actions?.answer) {
        return telnyxClient.calls.actions.answer(String(callControlId), body);
      }
      return viaAxios(
        `/calls/${encodeURIComponent(callControlId)}/actions/answer`,
        body
      );
    },
    async transfer(callControlId, body) {
      if (telnyxClient?.calls?.actions?.transfer) {
        return telnyxClient.calls.actions.transfer(String(callControlId), body);
      }
      return viaAxios(
        `/calls/${encodeURIComponent(callControlId)}/actions/transfer`,
        body
      );
    },
    async hangup(callControlId, body = {}) {
      if (telnyxClient?.calls?.actions?.hangup) {
        return telnyxClient.calls.actions.hangup(String(callControlId), body);
      }
      return viaAxios(
        `/calls/${encodeURIComponent(callControlId)}/actions/hangup`,
        body
      );
    },
  };
}

/**
 * Atomically claim inbound delivery for a Call row (cross-instance safe).
 * Also returns recovery hints when a prior claim is incomplete (crash window).
 */
export async function claimInboundDelivery(callId) {
  if (!callId) return { ok: false, reason: "missing_call_id" };
  const claimed = await Call.findOneAndUpdate(
    {
      _id: callId,
      direction: "inbound",
      user: { $exists: true, $ne: null },
      inboundDeliveryAttempted: { $ne: true },
    },
    {
      $set: {
        inboundDeliveryAttempted: true,
        inboundDeliveryStatus: "pending",
        inboundDeliveryStartedAt: new Date(),
      },
    },
    { new: true }
  );
  if (!claimed) {
    const existing = await Call.findById(callId)
      .select(
        "inboundDeliveryAttempted inboundDeliveryStatus inboundDeliveryStartedAt inboundDeliveryCommandId user direction telnyxCallControlId"
      )
      .lean();
    if (!existing) return { ok: false, reason: "call_not_found" };
    if (existing.inboundDeliveryAttempted) {
      const status = existing.inboundDeliveryStatus || null;
      // Incomplete claim: allow controlled recovery (same command_id) rather than silent stuck.
      if (status === "pending" || status === "answered") {
        return {
          ok: false,
          reason: "claim_incomplete",
          status,
          call: existing,
        };
      }
      return {
        ok: false,
        reason: "already_claimed",
        status,
        call: existing,
      };
    }
    return { ok: false, reason: "claim_rejected" };
  }
  return { ok: true, call: claimed };
}

/**
 * Whether provider call.answered on the inbound control leg is staging (not user answer).
 * Used to prevent premature ANSWERED/ACTIVE + billing before destination joins.
 */
export function isInboundControlLegStagingAnswer(call, callControlId) {
  if (!call || call.direction !== "inbound") return false;
  if (call.inboundDeliveryAttempted !== true) return false;
  const status = String(call.inboundDeliveryStatus || "");
  if (!["pending", "answered", "transferred"].includes(status)) return false;
  const primary = call.telnyxCallControlId ? String(call.telnyxCallControlId) : "";
  const ccid = callControlId != null ? String(callControlId) : "";
  // Staging answer is on the original inbound control id (before destination leg).
  if (primary && ccid && primary === ccid) return true;
  // If status is still pending/answered, transfer destination has not been marked bridged.
  if (status === "pending" || status === "answered") return true;
  return false;
}

/**
 * Deliver inbound Call Control leg to the authoritative owner's telephony SIP URI.
 *
 * @param {{
 *   callId: string,
 *   inboundCallControlId: string,
 *   rawCalledNumber: string,
 *   fromNumber?: string|null,
 *   telnyxEventId?: string|null,
 *   resolvedUserId?: string|null,
 *   ownedNumber?: object|null,
 *   ownershipAlreadyResolved?: boolean,
 *   provider?: ReturnType<typeof createDefaultInboundCallControlProvider>,
 *   timeoutSecs?: number,
 * }} args
 */
export async function deliverInboundCallToOwner(args = {}) {
  const {
    callId,
    inboundCallControlId,
    rawCalledNumber,
    fromNumber = null,
    telnyxEventId = null,
    resolvedUserId = null,
    ownedNumber = null,
    ownershipAlreadyResolved = false,
    timeoutSecs = Math.max(
      5,
      Number(process.env.TELNYX_INBOUND_TRANSFER_TIMEOUT_SECS || 30)
    ),
    resolveDestination = resolveInboundDeliveryDestination,
    env = process.env,
  } = args;

  const provider =
    args.provider || createDefaultInboundCallControlProvider();

  // M8.1-D11: gate before destination, claim, answer, or transfer.
  const gate = describeInboundCallControlDeliveryGate(env);
  if (!gate.enabled) {
    telecomStructuredLog("[INBOUND DELIVERY]", {
      eventType: "delivery_disabled",
      callId: callId != null ? String(callId) : null,
      gateSource: gate.source,
      effectiveGate: gate.effectiveGate,
    });
    return {
      ok: false,
      reason: "delivery_disabled",
      gate,
    };
  }

  if (!inboundCallControlId || !callId) {
    return { ok: false, reason: "missing_ids" };
  }

  const destination = await resolveDestination({
    rawCalledNumber,
    callControlId: inboundCallControlId,
    telnyxEventId,
    resolvedUserId,
    ownedNumber,
    ownershipAlreadyResolved,
  });

  telecomStructuredLog("[INBOUND DELIVERY]", {
    eventType: "destination_resolution",
    callId: String(callId),
    callControlId: inboundCallControlId,
    accepted: destination.ok === true,
    reason: destination.ok ? null : destination.reason || "unknown",
    userId: destination.userId || null,
    sipUsername: destination.ok ? destination.sipUsername : null,
  });

  if (!destination.ok) {
    return {
      ok: false,
      reason: destination.reason || "destination_failed",
      destination,
    };
  }

  // Enforce Call.user matches resolved owner before dialing.
  const callRow = await Call.findById(callId).select("user status").lean();
  if (!callRow?.user || String(callRow.user) !== String(destination.userId)) {
    return { ok: false, reason: "call_owner_mismatch", destination };
  }

  // Re-check gate after ownership work — flag may flip; never answer/transfer if denied.
  if (!isInboundCallControlDeliveryEnabled(env)) {
    telecomStructuredLog("[INBOUND DELIVERY]", {
      eventType: "delivery_disabled_before_claim",
      callId: String(callId),
    });
    return {
      ok: false,
      reason: "delivery_disabled",
      gate: describeInboundCallControlDeliveryGate(env),
      destination,
    };
  }

  const claim = await claimInboundDelivery(callId);
  if (!claim.ok) {
    if (claim.reason === "already_claimed" && claim.status === "transferred") {
      // Already committed provider transfer cannot be undone by flag flip.
      return { ok: true, reason: "already_transferred", destination, claim };
    }
    if (claim.reason !== "claim_incomplete") {
      return { ok: false, reason: claim.reason || "claim_failed", claim };
    }
    // Fall through: incomplete prior claim — resume only if gate still allows.
    telecomStructuredLog("[INBOUND DELIVERY]", {
      eventType: "delivery_claim_resume",
      callId: String(callId),
      priorStatus: claim.status || null,
    });
  }

  if (!isInboundCallControlDeliveryEnabled(env)) {
    telecomStructuredLog("[INBOUND DELIVERY]", {
      eventType: "delivery_disabled_before_provider",
      callId: String(callId),
      priorStatus: claim.ok ? "pending" : claim.status || null,
    });
    return {
      ok: false,
      reason: "delivery_disabled",
      gate: describeInboundCallControlDeliveryGate(env),
      claim,
      destination,
    };
  }

  const commandId = `m81b-xfer-${String(callId)}`;
  const answerCommandId = `m81b-answer-${String(callId)}`;
  const clientState = encodeInboundDeliveryClientState({
    callId,
    userId: destination.userId,
  });

  const priorStatus = claim.ok
    ? "pending"
    : String(claim.status || "pending");

  // Skip re-answer when a prior worker already recorded control-leg answer.
  if (priorStatus !== "answered" && priorStatus !== "transferred") {
    try {
      await provider.answer(inboundCallControlId, {
        command_id: answerCommandId,
      });
      await Call.updateOne(
        { _id: callId },
        { $set: { inboundDeliveryStatus: "answered" } }
      );
    } catch (err) {
      const detail = extractTelnyxError(err);
      // Duplicate answer command may be ignored by Telnyx — treat as resume if already answered.
      const msg = String(detail).toLowerCase();
      const maybeDup =
        msg.includes("already") ||
        msg.includes("answered") ||
        msg.includes("duplicate");
      if (!maybeDup) {
        await Call.updateOne(
          { _id: callId },
          {
            $set: {
              inboundDeliveryStatus: "failed",
              inboundDeliveryError: String(detail).slice(0, 500),
            },
          }
        );
        telecomStructuredLog("[INBOUND DELIVERY]", {
          eventType: "answer_failed",
          callId: String(callId),
          error: String(detail).slice(0, 200),
        });
        // WA-008: retry hangup once if the first attempt fails after answer_failed.
        try {
          await provider.hangup(inboundCallControlId, {});
        } catch {
          try {
            await provider.hangup(inboundCallControlId, {});
          } catch {
            /* outer webhook also hangs up (WA-008) */
          }
        }
        return { ok: false, reason: "answer_failed", error: detail, destination };
      }
      await Call.updateOne(
        { _id: callId },
        { $set: { inboundDeliveryStatus: "answered" } }
      );
    }
  }

  try {
    const transferBody = {
      to: destination.sipUri,
      timeout_secs: timeoutSecs,
      command_id: commandId,
      client_state: clientState,
      media_encryption: "SRTP",
    };
    if (fromNumber) {
      transferBody.from = String(fromNumber);
    }

    await provider.transfer(inboundCallControlId, transferBody);

    await Call.updateOne(
      { _id: callId },
      {
        $set: {
          inboundDeliveryStatus: "transferred",
          inboundDeliverySipUsername: destination.sipUsername,
          inboundDeliveryCredentialId: destination.telnyxCredentialId,
          inboundDeliveryCommandId: commandId,
          inboundDeliveryTransferredAt: new Date(),
          inboundDeliveryError: null,
        },
        $addToSet: {
          telnyxLegControlIds: inboundCallControlId,
        },
      }
    );

    telecomStructuredLog("[INBOUND DELIVERY]", {
      eventType: "transfer_issued",
      callId: String(callId),
      userId: destination.userId,
      sipUsername: destination.sipUsername,
      timeoutSecs,
    });

    return {
      ok: true,
      destination,
      commandId,
      sipUri: destination.sipUri,
    };
  } catch (err) {
    const detail = extractTelnyxError(err);
    const msg = String(detail).toLowerCase();
    // Same command_id replay after unknown prior success — treat as transferred.
    if (msg.includes("duplicate") || msg.includes("already")) {
      await Call.updateOne(
        { _id: callId },
        {
          $set: {
            inboundDeliveryStatus: "transferred",
            inboundDeliverySipUsername: destination.sipUsername,
            inboundDeliveryCredentialId: destination.telnyxCredentialId,
            inboundDeliveryCommandId: commandId,
            inboundDeliveryTransferredAt: new Date(),
            inboundDeliveryError: null,
          },
        }
      );
      return {
        ok: true,
        destination,
        commandId,
        sipUri: destination.sipUri,
        reason: "transfer_idempotent",
      };
    }
    await Call.updateOne(
      { _id: callId },
      {
        $set: {
          inboundDeliveryStatus: "failed",
          inboundDeliveryError: String(detail).slice(0, 500),
        },
      }
    );
    telecomStructuredLog("[INBOUND DELIVERY]", {
      eventType: "transfer_failed",
      callId: String(callId),
      error: String(detail).slice(0, 200),
    });
    // WA-008: retry hangup once if the first attempt fails after transfer_failed.
    try {
      await provider.hangup(inboundCallControlId, {});
    } catch {
      try {
        await provider.hangup(inboundCallControlId, {});
      } catch {
        /* outer webhook also hangs up (WA-008) */
      }
    }
    return { ok: false, reason: "transfer_failed", error: detail, destination };
  }
}
