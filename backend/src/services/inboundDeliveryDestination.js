/**
 * M8.1-B: Authoritative inbound delivery destination resolution.
 * Never trusts client-supplied owner/credential/SIP destination.
 */

import User from "../models/User.js";
import UserTelephonyCredential from "../models/UserTelephonyCredential.js";
import { resolveInboundOwner } from "../utils/inboundOwnership.js";
import { loadUserSubscription } from "./subscriptionService.js";
import { evaluateInboundCallCreditGate } from "./inboundBillingPolicy.js";

const SIP_HOST = "sip.telnyx.com";

/**
 * Build SIP URI for a telephony credential username (Telnyx-documented format).
 * @param {string} sipUsername
 * @returns {string|null}
 */
export function buildOwnerTelephonySipUri(sipUsername) {
  const user = String(sipUsername || "").trim();
  if (!user) return null;
  if (user.includes("@") || user.includes(":") || user.includes(" ") || user.includes("/")) {
    return null;
  }
  // Telnyx on-demand telephony credentials use gencred… usernames.
  if (!/^gencred[A-Za-z0-9_-]+$/i.test(user)) {
    return null;
  }
  return `sip:${user}@${SIP_HOST}`;
}

/**
 * Resolve exclusive owner SIP delivery target for an inbound called number.
 *
 * @param {{
 *   rawCalledNumber: string|null|undefined,
 *   callControlId?: string|null,
 *   telnyxEventId?: string|null,
 *   resolvedUserId?: string|null,
 *   ownedNumber?: object|null,
 *   ownershipAlreadyResolved?: boolean,
 * }} args
 */
export async function resolveInboundDeliveryDestination({
  rawCalledNumber,
  callControlId = null,
  telnyxEventId = null,
  resolvedUserId = null,
  ownedNumber = null,
  ownershipAlreadyResolved = false,
  /** @type {{ findUser?: Function, loadSubscription?: Function, findCredential?: Function, resolveOwner?: Function }|undefined} */
  deps = undefined,
} = {}) {
  const findUser =
    deps?.findUser ||
    ((id) => User.findById(id).select("_id status").lean());
  const loadSubscription = deps?.loadSubscription || loadUserSubscription;
  const findCredential =
    deps?.findCredential ||
    ((id) => UserTelephonyCredential.findOne({ userId: id }).lean());
  const resolveOwner = deps?.resolveOwner || resolveInboundOwner;

  let ownership;
  if (ownershipAlreadyResolved && resolvedUserId && ownedNumber) {
    const ownedUser = ownedNumber.userId != null ? String(ownedNumber.userId) : "";
    if (!ownedUser || ownedUser !== String(resolvedUserId)) {
      return {
        ok: false,
        reason: "ownership_inconsistent",
        ownership: {
          ok: false,
          reason: "ownership_inconsistent",
          resolvedUserId: String(resolvedUserId),
          ownedNumber,
        },
      };
    }
    ownership = {
      ok: true,
      resolvedUserId: String(resolvedUserId),
      ownedNumber,
      canonical: null,
      reason: null,
    };
  } else {
    ownership = await resolveOwner({
      rawCalledNumber,
      callControlId,
      telnyxEventId,
    });
  }

  if (!ownership.ok) {
    return {
      ok: false,
      reason: ownership.reason || "ownership_failed",
      ownership,
    };
  }

  const userId = String(ownership.resolvedUserId);
  // Ring-time critical: run the independent lookups concurrently (each is a Mongo round trip).
  const [user, sub, cred] = await Promise.all([
    findUser(userId),
    Promise.resolve(loadSubscription(userId)).catch(() => null),
    findCredential(userId),
  ]);
  if (!user || user.status !== "active") {
    return {
      ok: false,
      reason: "owner_ineligible",
      ownership,
      userId,
    };
  }

  if (sub && sub.isCallEnabled === false) {
    return {
      ok: false,
      reason: "voice_disabled",
      ownership,
      userId,
    };
  }

  // pt32u zero-balance rule: inbound is billed, so only ring the browser when the owner can
  // cover at least one 6-second bucket. Otherwise the call is recorded as missed (not dropped
  // mid-call). Fails open when the balance is unknown.
  let creditGate = (deps?.evaluateCreditGate || evaluateInboundCallCreditGate)(sub);
  try {
    const checkInboundVoiceAllowed =
      deps?.checkInboundVoiceAllowed || (await import("./dialerFairUseService.js")).checkInboundVoiceAllowed;
    const fairUseGate = await checkInboundVoiceAllowed(userId);
    if (fairUseGate.fairUse) creditGate = fairUseGate.ok ? { ok: true, reason: "fair_use" } : { ok: false, reason: fairUseGate.code || "fair_use_wallet_empty" };
  } catch (fuErr) {
    console.warn("[INBOUND BILLING] fair-use inbound gate failed", fuErr?.message || fuErr);
  }
  if (!creditGate.ok) {
    console.warn("[INBOUND BILLING] not delivering: insufficient credits", {
      userId,
      available: creditGate.available,
      required: creditGate.required,
    });
    return {
      ok: false,
      reason: "insufficient_credits",
      ownership,
      userId,
    };
  }

  if (!cred) {
    return { ok: false, reason: "credential_missing", ownership, userId };
  }
  if (cred.status === "revoked") {
    return { ok: false, reason: "credential_revoked", ownership, userId };
  }
  if (cred.status !== "ready" || !cred.telnyxCredentialId || !cred.sipUsername) {
    return {
      ok: false,
      reason: "credential_not_ready",
      ownership,
      userId,
      credentialStatus: cred.status || null,
    };
  }
  if (String(cred.userId) !== userId) {
    return { ok: false, reason: "credential_owner_mismatch", ownership, userId };
  }

  const sipUri = buildOwnerTelephonySipUri(cred.sipUsername);
  if (!sipUri) {
    return {
      ok: false,
      reason: "invalid_sip_username",
      ownership,
      userId,
    };
  }

  // Never allow routing to the legacy shared Credential Connection username.
  const sharedSip = String(process.env.TELNYX_SIP_USERNAME || "").trim();
  if (sharedSip && String(cred.sipUsername).trim() === sharedSip) {
    return {
      ok: false,
      reason: "shared_sip_destination_forbidden",
      ownership,
      userId,
    };
  }

  return {
    ok: true,
    userId,
    ownedNumber: ownership.ownedNumber,
    ownership,
    telnyxCredentialId: String(cred.telnyxCredentialId),
    sipUsername: String(cred.sipUsername),
    sipUri,
    connectionId: cred.connectionId ? String(cred.connectionId) : null,
  };
}
