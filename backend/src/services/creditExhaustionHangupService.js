/**
 * H3: durable mid-call credit-exhaustion hangup with ownership fencing.
 *
 * States:
 *   detecting → requested → accepted | already_ended | failed | permanent_failed
 *   accepted / already_ended remain UNCONFIRMED until provider call.hangup
 *   confirmed = authenticated Telnyx call.hangup only (never local Call.status)
 *
 * Local Call.status terminal ≠ provider-confirmed media end. Unconfirmed H3
 * rows remain recoverable (including cleanup hangup) until provider evidence
 * or operator-visible permanent_failed (incl. retry_limit_exhausted).
 */

import crypto from "node:crypto";
import Call from "../models/Call.js";
import { hangupTelnyxByCallDoc } from "../utils/telnyxHangup.js";
import { isTerminalStatus } from "../utils/callStateMachine.js";
import { telecomStructuredLog } from "../utils/telecomStructuredLog.js";

export const CREDIT_EXHAUSTION_REASON = "credit_exhausted";
export const RETRY_LIMIT_EXHAUSTED = "retry_limit_exhausted";
export const UNRESOLVED_NO_CONTROL_IDS = "unresolved_local_terminal_no_control_ids";

const ACTIVE = ["answered", "in-progress"];
const DEFAULT_CONFIRMATION_MS = 30_000;
const MIN_CONFIRMATION_MS = 5_000;

export const MAX_ATTEMPTS = Math.max(
  1,
  Number.isFinite(Number(process.env.CREDIT_EXHAUSTION_HANGUP_MAX_ATTEMPTS))
    ? Math.floor(Number(process.env.CREDIT_EXHAUSTION_HANGUP_MAX_ATTEMPTS))
    : 8
);

const BASE_BACKOFF_MS = Math.max(
  1000,
  Number.isFinite(Number(process.env.CREDIT_EXHAUSTION_HANGUP_BACKOFF_MS))
    ? Number(process.env.CREDIT_EXHAUSTION_HANGUP_BACKOFF_MS)
    : 6000
);

/**
 * Resolve confirmation SLA ms. Deterministic, testable.
 * Missing/invalid/NaN/Infinity → 30000; finite < 5000 → 5000; else value.
 */
export function resolveConfirmationMs(raw = process.env.CREDIT_EXHAUSTION_CONFIRMATION_MS) {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_CONFIRMATION_MS;
  }
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) {
    return DEFAULT_CONFIRMATION_MS;
  }
  return Math.max(MIN_CONFIRMATION_MS, n);
}

export const CREDIT_EXHAUSTION_CONFIRMATION_MS = resolveConfirmationMs();

/**
 * Max operator requeues per call (lifetime). Configurable.
 * Default 10 — each requeue grants another MAX_ATTEMPTS budget without
 * erasing historical attempt count; beyond this, requeue is rejected.
 */
export const OPERATOR_REQUEUE_MAX = Math.max(
  1,
  Number.isFinite(Number(process.env.CREDIT_EXHAUSTION_OPERATOR_REQUEUE_MAX))
    ? Math.floor(Number(process.env.CREDIT_EXHAUSTION_OPERATOR_REQUEUE_MAX))
    : 10
);

const CONFIRMED_STATUSES = new Set(["confirmed"]);
const PERMANENT_STATUSES = new Set(["permanent_failed"]);
const UNCONFIRMED_WORKFLOW = new Set([
  "detecting",
  "requested",
  "accepted",
  "already_ended",
  "failed",
]);

function newOwnerToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function backoffMs(attempt) {
  const n = Math.max(1, Number(attempt) || 1);
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.min(n - 1, 5), 5 * 60_000);
}

function confirmationDeadline(now = new Date()) {
  const ms = resolveConfirmationMs(process.env.CREDIT_EXHAUSTION_CONFIRMATION_MS);
  const safe = Number.isFinite(ms) ? ms : DEFAULT_CONFIRMATION_MS;
  return new Date(now.getTime() + safe);
}

function apiKey() {
  return process.env.TELNYX_API_KEY?.trim() || "";
}

function attemptLimitOf(doc) {
  const lim = Number(doc?.creditExhaustionHangupAttemptLimit);
  return Number.isFinite(lim) && lim > 0 ? lim : MAX_ATTEMPTS;
}

export function hasTelnyxControlIds(call) {
  if (!call) return false;
  const legs = Array.isArray(call.telnyxLegControlIds) ? call.telnyxLegControlIds : [];
  return Boolean(
    (call.telnyxCallControlId && String(call.telnyxCallControlId).trim()) ||
      (call.webrtcParkPstnCallControlId && String(call.webrtcParkPstnCallControlId).trim()) ||
      legs.some((x) => x && String(x).trim())
  );
}

/**
 * Skip normal interval billing once credit-exhaustion hangup workflow started.
 */
export function shouldSkipIntervalBillingForCreditExhaustion(call) {
  const st = call?.creditExhaustionHangupStatus;
  if (!st) return false;
  return (
    UNCONFIRMED_WORKFLOW.has(st) ||
    CONFIRMED_STATUSES.has(st) ||
    PERMANENT_STATUSES.has(st)
  );
}

/**
 * Eligible for acquire/reclaim:
 * - New H3 only while Call is active outbound
 * - Existing unconfirmed H3 recoverable even if local Call.status is terminal
 *   (cleanup hangup / confirmation wait) until confirmed or permanent_failed
 */
function eligibleAcquireFilter(now) {
  return {
    _id: undefined,
    direction: "outbound",
    $or: [
      {
        status: { $in: ACTIVE },
        $or: [
          { creditExhaustionHangupStatus: null },
          { creditExhaustionHangupStatus: { $exists: false } },
        ],
      },
      {
        creditExhaustionHangupStatus: {
          $in: ["failed", "detecting", "requested", "accepted", "already_ended"],
        },
        creditExhaustionHangupNextRetryAt: { $lte: now },
        $expr: {
          $lt: [
            { $ifNull: ["$creditExhaustionHangupAttempts", 0] },
            {
              $ifNull: ["$creditExhaustionHangupAttemptLimit", MAX_ATTEMPTS],
            },
          ],
        },
      },
    ],
  };
}

/**
 * Atomically acquire / reclaim hangup ownership with a new owner token.
 */
export async function acquireCreditExhaustionHangupGuard(callId) {
  const now = new Date();
  const ownerToken = newOwnerToken();
  const filter = eligibleAcquireFilter(now);
  filter._id = callId;

  const updated = await Call.findOneAndUpdate(
    filter,
    [
      {
        $set: {
          creditExhaustionDetectedAt: {
            $ifNull: ["$creditExhaustionDetectedAt", now],
          },
          creditExhaustionHangupAttemptLimit: {
            $ifNull: ["$creditExhaustionHangupAttemptLimit", MAX_ATTEMPTS],
          },
          creditExhaustionHangupStatus: "detecting",
          creditExhaustionHangupOwnerToken: ownerToken,
          creditExhaustionHangupRequestedAt: now,
          creditExhaustionHangupNextRetryAt: new Date(now.getTime() + backoffMs(1)),
          hangupCause: CREDIT_EXHAUSTION_REASON,
          creditExhaustionInternalReason: CREDIT_EXHAUSTION_REASON,
          creditExhaustionProviderConfirmed: false,
          creditExhaustionOperatorActionRequired: false,
          creditExhaustionHangupAttempts: {
            $add: [{ $ifNull: ["$creditExhaustionHangupAttempts", 0] }, 1],
          },
        },
      },
    ],
    {
      new: true,
      lean: true,
      projection: {
        _id: 1,
        user: 1,
        status: 1,
        direction: 1,
        telnyxCallControlId: 1,
        telnyxLegControlIds: 1,
        webrtcParkPstnCallControlId: 1,
        creditExhaustionHangupStatus: 1,
        creditExhaustionHangupAttempts: 1,
        creditExhaustionHangupAttemptLimit: 1,
        creditExhaustionHangupOwnerToken: 1,
        hangupCause: 1,
        creditExhaustionDetectedAt: 1,
      },
    }
  );

  if (!updated) {
    const existing = await Call.findById(callId)
      .select(
        "status direction creditExhaustionHangupStatus creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit creditExhaustionHangupNextRetryAt telnyxCallControlId telnyxLegControlIds webrtcParkPstnCallControlId"
      )
      .lean();
    if (!existing) return { acquired: false, reason: "not_found" };
    if (CONFIRMED_STATUSES.has(existing.creditExhaustionHangupStatus)) {
      return { acquired: false, reason: "already_confirmed", call: existing };
    }
    if (PERMANENT_STATUSES.has(existing.creditExhaustionHangupStatus)) {
      return { acquired: false, reason: "permanent_failed", call: existing };
    }
    if (
      UNCONFIRMED_WORKFLOW.has(existing.creditExhaustionHangupStatus) &&
      Number(existing.creditExhaustionHangupAttempts || 0) >= attemptLimitOf(existing)
    ) {
      return { acquired: false, reason: "retry_limit_exhausted", call: existing };
    }
    if (
      isTerminalStatus(existing.status) &&
      !UNCONFIRMED_WORKFLOW.has(existing.creditExhaustionHangupStatus)
    ) {
      return { acquired: false, reason: "already_terminal", call: existing };
    }
    return { acquired: false, reason: "guard_not_acquired", call: existing };
  }

  return { acquired: true, call: updated, ownerToken: updated.creditExhaustionHangupOwnerToken };
}

/**
 * Owner-fenced permanent_failed. Never overwrites provider-confirmed.
 */
async function persistPermanentFailed(callId, ownerToken, fields) {
  const now = new Date();
  const filter = ownerToken
    ? {
        _id: callId,
        creditExhaustionHangupOwnerToken: ownerToken,
        creditExhaustionHangupStatus: { $in: [...UNCONFIRMED_WORKFLOW] },
      }
    : {
        _id: callId,
        creditExhaustionHangupStatus: { $in: [...UNCONFIRMED_WORKFLOW] },
      };

  const res = await Call.findOneAndUpdate(
    filter,
    {
      $set: {
        creditExhaustionHangupStatus: "permanent_failed",
        creditExhaustionHangupNextRetryAt: null,
        creditExhaustionHangupOwnerToken: null,
        creditExhaustionProviderConfirmed: false,
        creditExhaustionOperatorActionRequired: true,
        hangupCause: CREDIT_EXHAUSTION_REASON,
        creditExhaustionInternalReason: CREDIT_EXHAUSTION_REASON,
        ...fields,
        ...(fields.creditExhaustionRetryLimitExhaustedAt === undefined &&
        fields.creditExhaustionHangupLastClassification === RETRY_LIMIT_EXHAUSTED
          ? { creditExhaustionRetryLimitExhaustedAt: now }
          : {}),
      },
    },
    { new: true, lean: true }
  );
  if (!res) return { ok: false, reason: "ownership_lost_or_confirmed", status: null };
  return { ok: true, status: "permanent_failed", call: res };
}

/**
 * Promote due unconfirmed rows that hit attempt limit → permanent_failed.
 * Skips provider-confirmed (filter excludes confirmed).
 */
export async function promoteRetryLimitExhaustedHangups(limit = 50) {
  const candidates = await Call.find({
    direction: "outbound",
    creditExhaustionHangupStatus: { $in: [...UNCONFIRMED_WORKFLOW] },
    $expr: {
      $gte: [
        { $ifNull: ["$creditExhaustionHangupAttempts", 0] },
        { $ifNull: ["$creditExhaustionHangupAttemptLimit", MAX_ATTEMPTS] },
      ],
    },
  })
    .select("_id creditExhaustionHangupStatus creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit creditExhaustionHangupLastClassification creditExhaustionHangupLastError")
    .limit(limit)
    .lean();

  const results = [];
  const now = new Date();
  for (const c of candidates) {
    const out = await Call.findOneAndUpdate(
      {
        _id: c._id,
        creditExhaustionHangupStatus: { $in: [...UNCONFIRMED_WORKFLOW] },
        $expr: {
          $gte: [
            { $ifNull: ["$creditExhaustionHangupAttempts", 0] },
            { $ifNull: ["$creditExhaustionHangupAttemptLimit", MAX_ATTEMPTS] },
          ],
        },
      },
      {
        $set: {
          creditExhaustionHangupStatus: "permanent_failed",
          creditExhaustionHangupLastClassification: RETRY_LIMIT_EXHAUSTED,
          creditExhaustionHangupLastError: String(
            c.creditExhaustionHangupLastError || RETRY_LIMIT_EXHAUSTED
          ).slice(0, 500),
          creditExhaustionHangupNextRetryAt: null,
          creditExhaustionHangupOwnerToken: null,
          creditExhaustionRetryLimitExhaustedAt: now,
          creditExhaustionProviderConfirmed: false,
          creditExhaustionOperatorActionRequired: true,
          hangupCause: CREDIT_EXHAUSTION_REASON,
          creditExhaustionInternalReason: CREDIT_EXHAUSTION_REASON,
        },
      },
      { new: true, lean: true }
    );
    results.push({
      callId: String(c._id),
      ok: Boolean(out),
      reason: out ? RETRY_LIMIT_EXHAUSTED : "race_confirmed_or_changed",
    });
  }
  return { scanned: candidates.length, results };
}

/**
 * Owner-fenced outcome write. Stale tokens cannot overwrite newer owners.
 * Cannot overwrite provider-confirmed (ownedFilter excludes confirmed).
 */
export async function persistHangupOutcome(callId, ownerToken, hang) {
  if (!callId || !ownerToken) {
    return { ok: false, reason: "missing_owner", status: null, hang };
  }

  const now = new Date();
  const ownedFilter = {
    _id: callId,
    creditExhaustionHangupOwnerToken: ownerToken,
    creditExhaustionHangupStatus: { $in: ["detecting", "requested"] },
  };

  const attemptsDoc = await Call.findOne({
    _id: callId,
    creditExhaustionHangupOwnerToken: ownerToken,
  })
    .select("creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit creditExhaustionHangupStatus")
    .lean();

  if (!attemptsDoc || CONFIRMED_STATUSES.has(attemptsDoc.creditExhaustionHangupStatus)) {
    return { ok: false, reason: "ownership_lost", status: null, hang };
  }

  const attempts = Number(attemptsDoc.creditExhaustionHangupAttempts || 1);
  const limit = attemptLimitOf(attemptsDoc);
  const atLimit = attempts >= limit;

  if (hang.ok && hang.classification === "already_terminated") {
    if (atLimit) {
      // Last attempt soft-ended — still unconfirmed; wait one confirmation window then promote.
      // Persist already_ended with deadline; promotion sweep handles post-deadline.
    }
    const res = await Call.findOneAndUpdate(
      ownedFilter,
      {
        $set: {
          creditExhaustionHangupStatus: "already_ended",
          creditExhaustionHangupLastClassification: "already_terminated",
          creditExhaustionHangupLastError: null,
          creditExhaustionHangupAcceptedAt: now,
          creditExhaustionHangupControlId: hang.controlId || null,
          creditExhaustionHangupNextRetryAt: confirmationDeadline(now),
          hangupCause: CREDIT_EXHAUSTION_REASON,
          creditExhaustionInternalReason: CREDIT_EXHAUSTION_REASON,
          creditExhaustionProviderConfirmed: false,
        },
      },
      { new: true, lean: true }
    );
    if (!res) return { ok: false, reason: "ownership_lost", status: null, hang };
    return { ok: true, status: "already_ended", hang };
  }

  if (hang.ok) {
    const res = await Call.findOneAndUpdate(
      ownedFilter,
      {
        $set: {
          creditExhaustionHangupStatus: "accepted",
          creditExhaustionHangupLastClassification: hang.classification || "accepted",
          creditExhaustionHangupLastError: null,
          creditExhaustionHangupAcceptedAt: now,
          creditExhaustionHangupControlId: hang.controlId || null,
          creditExhaustionHangupNextRetryAt: confirmationDeadline(now),
          hangupCause: CREDIT_EXHAUSTION_REASON,
          creditExhaustionInternalReason: CREDIT_EXHAUSTION_REASON,
          creditExhaustionProviderConfirmed: false,
        },
      },
      { new: true, lean: true }
    );
    if (!res) return { ok: false, reason: "ownership_lost", status: null, hang };
    return { ok: true, status: "accepted", hang };
  }

  const classification = hang.classification || "provider_error";
  const ambiguous = classification === "ambiguous_timeout";
  const configPermanent =
    classification === "missing_config" ||
    classification === "auth_failure" ||
    classification === "invalid_control_id";

  if (configPermanent && !ambiguous) {
    return persistPermanentFailed(callId, ownerToken, {
      creditExhaustionHangupLastClassification: classification,
      creditExhaustionHangupLastError: String(hang.error || classification).slice(0, 500),
    });
  }

  if (atLimit) {
    return persistPermanentFailed(callId, ownerToken, {
      creditExhaustionHangupLastClassification: RETRY_LIMIT_EXHAUSTED,
      creditExhaustionHangupLastError: String(hang.error || classification).slice(0, 500),
      creditExhaustionRetryLimitExhaustedAt: now,
      creditExhaustionPreviousPermanentClassification: classification,
    });
  }

  const res = await Call.findOneAndUpdate(
    ownedFilter,
    {
      $set: {
        creditExhaustionHangupStatus: "failed",
        creditExhaustionHangupLastClassification: classification,
        creditExhaustionHangupLastError: String(hang.error || classification).slice(0, 500),
        creditExhaustionHangupNextRetryAt: new Date(now.getTime() + backoffMs(attempts)),
        hangupCause: CREDIT_EXHAUSTION_REASON,
        creditExhaustionInternalReason: CREDIT_EXHAUSTION_REASON,
        creditExhaustionProviderConfirmed: false,
      },
    },
    { new: true, lean: true }
  );
  if (!res) return { ok: false, reason: "ownership_lost", status: null, hang };
  return { ok: true, status: "failed", hang };
}

/**
 * Provider call.hangup confirmed — ONLY path that sets confirmed.
 * Authenticated Telnyx webhook callers only.
 */
export async function markCreditExhaustionHangupProviderConfirmed(callId, providerHangupCause = null) {
  if (!callId) return { ok: false, reason: "missing_call" };
  const now = new Date();
  const updated = await Call.findOneAndUpdate(
    {
      _id: callId,
      creditExhaustionHangupStatus: {
        $in: [
          "detecting",
          "requested",
          "accepted",
          "already_ended",
          "failed",
          "permanent_failed",
        ],
      },
    },
    {
      $set: {
        creditExhaustionHangupStatus: "confirmed",
        creditExhaustionHangupCompletedAt: now,
        creditExhaustionHangupNextRetryAt: null,
        creditExhaustionHangupOwnerToken: null,
        creditExhaustionProviderConfirmed: true,
        creditExhaustionOperatorActionRequired: false,
        ...(providerHangupCause
          ? { creditExhaustionProviderHangupCause: String(providerHangupCause).slice(0, 200) }
          : {}),
      },
    },
    { new: true, lean: true }
  );
  return { ok: Boolean(updated), call: updated };
}

/**
 * Authorized operator requeue after permanent_failed.
 * Preserves historical attempts; grants additional attempt budget.
 * Appends durable audit history. Lifetime requeue cap: OPERATOR_REQUEUE_MAX.
 * Allows local-terminal Calls (cleanup after control-id fix).
 */
export async function operatorRequeuePermanentCreditExhaustionHangup(
  callId,
  { operatorId, reason } = {}
) {
  if (!callId) return { ok: false, reason: "missing_call" };
  if (!operatorId || !String(reason || "").trim()) {
    return { ok: false, reason: "operator_id_and_reason_required" };
  }

  const now = new Date();
  const reasonTrim = String(reason).trim().slice(0, 500);
  const opId = String(operatorId).slice(0, 120);

  const existing = await Call.findById(callId)
    .select(
      "status direction creditExhaustionHangupStatus creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit creditExhaustionHangupLastClassification creditExhaustionOperatorRequeueHistory creditExhaustionProviderConfirmed"
    )
    .lean();

  if (!existing) return { ok: false, reason: "not_found" };
  if (String(existing.direction) !== "outbound") {
    return { ok: false, reason: "not_outbound", call: existing };
  }
  if (existing.creditExhaustionHangupStatus === "confirmed" || existing.creditExhaustionProviderConfirmed) {
    return { ok: false, reason: "already_confirmed", call: existing };
  }
  if (existing.creditExhaustionHangupStatus !== "permanent_failed") {
    return { ok: false, reason: "not_permanent_failed", call: existing };
  }

  const history = Array.isArray(existing.creditExhaustionOperatorRequeueHistory)
    ? existing.creditExhaustionOperatorRequeueHistory
    : [];
  if (history.length >= OPERATOR_REQUEUE_MAX) {
    return { ok: false, reason: "operator_requeue_limit_reached", call: existing };
  }

  const prevClass = existing.creditExhaustionHangupLastClassification || null;
  const prevAttempts = Number(existing.creditExhaustionHangupAttempts || 0);
  const prevLimit = attemptLimitOf(existing);
  const historyEntry = {
    at: now,
    operatorId: opId,
    reason: reasonTrim,
    previousClassification: prevClass,
    attemptsBefore: prevAttempts,
    attemptLimitBefore: prevLimit,
    attemptLimitAfter: prevLimit + MAX_ATTEMPTS,
  };

  // Atomic: only while still permanent_failed and under requeue cap (history size).
  const updated = await Call.findOneAndUpdate(
    {
      _id: callId,
      direction: "outbound",
      creditExhaustionHangupStatus: "permanent_failed",
      creditExhaustionProviderConfirmed: { $ne: true },
      $expr: {
        $lt: [
          { $size: { $ifNull: ["$creditExhaustionOperatorRequeueHistory", []] } },
          OPERATOR_REQUEUE_MAX,
        ],
      },
    },
    {
      $set: {
        creditExhaustionPreviousPermanentClassification: prevClass,
        creditExhaustionHangupStatus: "failed",
        creditExhaustionHangupNextRetryAt: now,
        creditExhaustionHangupOwnerToken: null,
        creditExhaustionOperatorRequeuedAt: now,
        creditExhaustionOperatorRequeuedBy: opId,
        creditExhaustionOperatorRequeueReason: reasonTrim,
        creditExhaustionOperatorActionRequired: false,
        creditExhaustionProviderConfirmed: false,
        // Grant another MAX_ATTEMPTS without erasing historical attempt count.
        creditExhaustionHangupAttemptLimit: prevLimit + MAX_ATTEMPTS,
      },
      $push: {
        creditExhaustionOperatorRequeueHistory: historyEntry,
      },
    },
    { new: true, lean: true }
  );

  if (!updated) {
    return { ok: false, reason: "requeue_conflict", call: existing };
  }

  telecomStructuredLog("[CREDIT EXHAUSTION]", {
    sourcePath: "creditExhaustionHangupService.operatorRequeuePermanentCreditExhaustionHangup",
    phase: "operator_requeue",
    callId: String(callId),
    operatorId: opId,
    attemptsBefore: prevAttempts,
    attemptLimitAfter: prevLimit + MAX_ATTEMPTS,
  });

  return { ok: true, call: updated };
}

export async function handleInsufficientCreditsForActiveCall(call) {
  if (!call?._id) return { ok: false, reason: "missing_call" };
  if (String(call.direction) !== "outbound") {
    return { ok: false, reason: "not_outbound" };
  }

  // Promote this call if stuck at attempt limit (operator-visible; not provider-confirmed).
  if (
    call.creditExhaustionHangupStatus &&
    UNCONFIRMED_WORKFLOW.has(call.creditExhaustionHangupStatus)
  ) {
    const lim = attemptLimitOf(call);
    if (Number(call.creditExhaustionHangupAttempts || 0) >= lim) {
      const now = new Date();
      const promoted = await Call.findOneAndUpdate(
        {
          _id: call._id,
          creditExhaustionHangupStatus: { $in: [...UNCONFIRMED_WORKFLOW] },
        },
        {
          $set: {
            creditExhaustionHangupStatus: "permanent_failed",
            creditExhaustionHangupLastClassification: RETRY_LIMIT_EXHAUSTED,
            creditExhaustionHangupNextRetryAt: null,
            creditExhaustionHangupOwnerToken: null,
            creditExhaustionRetryLimitExhaustedAt: now,
            creditExhaustionProviderConfirmed: false,
            creditExhaustionOperatorActionRequired: true,
          },
        },
        { new: true, lean: true }
      );
      if (promoted) {
        return { ok: false, reason: RETRY_LIMIT_EXHAUSTED, callId: String(call._id) };
      }
    }
  }

  const guard = await acquireCreditExhaustionHangupGuard(call._id);
  if (!guard.acquired) {
    if (guard.reason === "retry_limit_exhausted") {
      await Call.findOneAndUpdate(
        {
          _id: call._id,
          creditExhaustionHangupStatus: { $in: [...UNCONFIRMED_WORKFLOW] },
        },
        {
          $set: {
            creditExhaustionHangupStatus: "permanent_failed",
            creditExhaustionHangupLastClassification: RETRY_LIMIT_EXHAUSTED,
            creditExhaustionHangupNextRetryAt: null,
            creditExhaustionHangupOwnerToken: null,
            creditExhaustionRetryLimitExhaustedAt: new Date(),
            creditExhaustionProviderConfirmed: false,
            creditExhaustionOperatorActionRequired: true,
          },
        }
      );
    }
    telecomStructuredLog("[CREDIT EXHAUSTION]", {
      sourcePath: "creditExhaustionHangupService.handleInsufficientCreditsForActiveCall",
      phase: "guard_skipped",
      callId: String(call._id),
      reason: guard.reason,
      status: guard.call?.creditExhaustionHangupStatus || null,
    });
    return { ok: false, reason: guard.reason, call: guard.call };
  }

  const ownerToken = guard.ownerToken;
  const live = await Call.findById(call._id)
    .select(
      "_id user status direction telnyxCallControlId telnyxLegControlIds webrtcParkPstnCallControlId creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit creditExhaustionHangupOwnerToken creditExhaustionHangupStatus"
    )
    .lean();

  if (!live) {
    // Ownership abandoned — do not mark provider-confirmed.
    await persistPermanentFailed(call._id, ownerToken, {
      creditExhaustionHangupLastClassification: "call_missing",
      creditExhaustionHangupLastError: "call_document_missing_after_acquire",
    });
    return { ok: false, reason: "not_found" };
  }

  // Provider confirmation may have won a race after acquire.
  if (CONFIRMED_STATUSES.has(live.creditExhaustionHangupStatus)) {
    return { ok: true, reason: "already_confirmed", callId: String(live._id) };
  }

  const localTerminal = isTerminalStatus(live.status);
  const hasIds = hasTelnyxControlIds(live);

  // Local terminal without control IDs: unresolved, operator-visible — NOT provider-confirmed.
  if (localTerminal && !hasIds) {
    const outcome = await persistPermanentFailed(live._id, ownerToken, {
      creditExhaustionHangupLastClassification: UNRESOLVED_NO_CONTROL_IDS,
      creditExhaustionHangupLastError: UNRESOLVED_NO_CONTROL_IDS,
    });
    telecomStructuredLog("[CREDIT EXHAUSTION]", {
      sourcePath: "creditExhaustionHangupService.handleInsufficientCreditsForActiveCall",
      phase: "local_terminal_no_control_ids",
      callId: String(live._id),
      persistOk: outcome.ok,
    });
    return {
      ok: false,
      reason: UNRESOLVED_NO_CONTROL_IDS,
      callId: String(live._id),
      localTerminal: true,
    };
  }

  // Local terminal WITH control IDs: bounded cleanup hangup; keep unconfirmed until webhook.
  // Active call: normal hangup path. Neither marks Call.status.

  await Call.findOneAndUpdate(
    {
      _id: live._id,
      creditExhaustionHangupOwnerToken: ownerToken,
      creditExhaustionHangupStatus: "detecting",
    },
    { $set: { creditExhaustionHangupStatus: "requested" } }
  );

  const key = apiKey();
  const hang = await hangupTelnyxByCallDoc(live, key);
  const outcome = await persistHangupOutcome(live._id, ownerToken, hang);

  // If last-budget accepted/already_ended and confirmation SLA elapsed with no webhook,
  // promotion sweep (called from retryPending) will surface permanent_failed.

  telecomStructuredLog("[CREDIT EXHAUSTION]", {
    sourcePath: "creditExhaustionHangupService.handleInsufficientCreditsForActiveCall",
    phase: localTerminal ? "local_terminal_cleanup_hangup" : "hangup_attempt",
    callId: String(live._id),
    userId: live.user ? String(live.user) : null,
    hangupStatus: outcome.status,
    persistOk: outcome.ok,
    persistReason: outcome.reason || null,
    classification: hang.classification || null,
    controlId: hang.controlId || null,
    localTerminal,
    ok: Boolean(hang.ok),
  });

  return {
    ok: Boolean(outcome.ok && hang.ok),
    reason: outcome.status || outcome.reason,
    hang,
    callId: String(live._id),
    localTerminal,
    ownershipLost: outcome.reason === "ownership_lost",
  };
}

/**
 * WA-009: permanent_failed stops user metering, but PSTN may still be live.
 * Keep issuing provider hangups for still-active local legs (no credit billing).
 */
export async function bestEffortHangupPermanentFailedActiveLegs(limit = 25) {
  const orphans = await Call.find({
    direction: "outbound",
    status: { $in: ACTIVE },
    creditExhaustionHangupStatus: "permanent_failed",
    creditExhaustionProviderConfirmed: { $ne: true },
  })
    .select(
      "_id user status direction telnyxCallControlId telnyxLegControlIds webrtcParkPstnCallControlId creditExhaustionHangupStatus"
    )
    .sort({ updatedAt: 1 })
    .limit(limit)
    .lean();

  const results = [];
  const key = apiKey();
  for (const call of orphans) {
    if (!hasTelnyxControlIds(call)) {
      results.push({ callId: String(call._id), ok: false, reason: "no_control_ids" });
      continue;
    }
    try {
      const hang = await hangupTelnyxByCallDoc(call, key);
      results.push({
        callId: String(call._id),
        ok: Boolean(hang?.ok),
        classification: hang?.classification || null,
      });
      telecomStructuredLog("[CREDIT EXHAUSTION]", {
        sourcePath: "creditExhaustionHangupService.bestEffortHangupPermanentFailedActiveLegs",
        phase: "orphan_permanent_failed_hangup",
        callId: String(call._id),
        ok: Boolean(hang?.ok),
        classification: hang?.classification || null,
      });
    } catch (err) {
      results.push({
        callId: String(call._id),
        ok: false,
        reason: String(err?.message || err).slice(0, 200),
      });
    }
  }
  return { scanned: orphans.length, results };
}

export async function retryPendingCreditExhaustionHangups(limit = 50) {
  await promoteRetryLimitExhaustedHangups(limit);

  const now = new Date();
  const pending = await Call.find({
    direction: "outbound",
    creditExhaustionHangupStatus: {
      $in: ["failed", "detecting", "requested", "accepted", "already_ended"],
    },
    creditExhaustionHangupNextRetryAt: { $lte: now },
    $expr: {
      $lt: [
        { $ifNull: ["$creditExhaustionHangupAttempts", 0] },
        { $ifNull: ["$creditExhaustionHangupAttemptLimit", MAX_ATTEMPTS] },
      ],
    },
  })
    .select(
      "_id user status direction telnyxCallControlId telnyxLegControlIds webrtcParkPstnCallControlId creditExhaustionHangupStatus creditExhaustionHangupNextRetryAt creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit"
    )
    .sort({ creditExhaustionHangupNextRetryAt: 1 })
    .limit(limit)
    .lean();

  // Also promote accepted/already_ended at limit whose confirmation deadline passed.
  const dueExhaustedAccept = await Call.find({
    direction: "outbound",
    creditExhaustionHangupStatus: { $in: ["accepted", "already_ended"] },
    creditExhaustionHangupNextRetryAt: { $lte: now },
    $expr: {
      $gte: [
        { $ifNull: ["$creditExhaustionHangupAttempts", 0] },
        { $ifNull: ["$creditExhaustionHangupAttemptLimit", MAX_ATTEMPTS] },
      ],
    },
  })
    .select("_id")
    .limit(limit)
    .lean();

  for (const row of dueExhaustedAccept) {
    await Call.findOneAndUpdate(
      {
        _id: row._id,
        creditExhaustionHangupStatus: { $in: ["accepted", "already_ended"] },
      },
      {
        $set: {
          creditExhaustionHangupStatus: "permanent_failed",
          creditExhaustionHangupLastClassification: RETRY_LIMIT_EXHAUSTED,
          creditExhaustionHangupNextRetryAt: null,
          creditExhaustionHangupOwnerToken: null,
          creditExhaustionRetryLimitExhaustedAt: now,
          creditExhaustionProviderConfirmed: false,
          creditExhaustionOperatorActionRequired: true,
        },
      }
    );
  }

  const results = [];
  for (const call of pending) {
    results.push(await handleInsufficientCreditsForActiveCall(call));
  }

  // WA-009: continue provider hangup attempts for permanent_failed active legs.
  let orphan = { scanned: 0, results: [] };
  try {
    orphan = await bestEffortHangupPermanentFailedActiveLegs(Math.min(25, limit));
  } catch (err) {
    telecomStructuredLog("[CREDIT EXHAUSTION]", {
      sourcePath: "creditExhaustionHangupService.retryPendingCreditExhaustionHangups",
      phase: "orphan_permanent_failed_sweep_error",
      error: String(err?.message || err).slice(0, 200),
    });
  }

  return {
    scanned: pending.length,
    results,
    orphanPermanentFailedScanned: orphan.scanned,
    orphanPermanentFailedResults: orphan.results,
  };
}

export async function enforceCreditExhaustionForUserActiveCalls(
  userId,
  { excludeCallId = null } = {}
) {
  if (!userId) return { processed: 0, results: [] };
  const q = {
    user: userId,
    direction: "outbound",
    status: { $in: ACTIVE },
  };
  if (excludeCallId) q._id = { $ne: excludeCallId };

  const siblings = await Call.find(q)
    .select(
      "_id user status direction telnyxCallControlId telnyxLegControlIds webrtcParkPstnCallControlId creditExhaustionHangupStatus creditExhaustionHangupNextRetryAt creditExhaustionHangupAttempts creditExhaustionHangupAttemptLimit"
    )
    .limit(50)
    .lean();

  const results = [];
  for (const sib of siblings) {
    if (CONFIRMED_STATUSES.has(sib.creditExhaustionHangupStatus)) {
      results.push({ ok: true, reason: "sibling_confirmed", callId: String(sib._id) });
      continue;
    }
    if (PERMANENT_STATUSES.has(sib.creditExhaustionHangupStatus)) {
      // WA-009: still attempt provider hangup for live permanent_failed siblings.
      if (hasTelnyxControlIds(sib)) {
        try {
          const hang = await hangupTelnyxByCallDoc(sib, apiKey());
          results.push({
            ok: Boolean(hang?.ok),
            reason: "sibling_permanent_failed_hangup",
            callId: String(sib._id),
            classification: hang?.classification || null,
          });
        } catch (err) {
          results.push({
            ok: false,
            reason: "sibling_permanent_failed_hangup_error",
            callId: String(sib._id),
            error: String(err?.message || err).slice(0, 200),
          });
        }
      } else {
        results.push({ ok: false, reason: "sibling_permanent_failed", callId: String(sib._id) });
      }
      continue;
    }
    if (sib.creditExhaustionHangupStatus) {
      const due =
        !sib.creditExhaustionHangupNextRetryAt ||
        new Date(sib.creditExhaustionHangupNextRetryAt) <= new Date();
      if (due) {
        results.push(await handleInsufficientCreditsForActiveCall(sib));
      } else {
        results.push({
          ok: true,
          reason: "sibling_awaiting_confirmation_or_backoff",
          callId: String(sib._id),
        });
      }
      continue;
    }
    const { billConnectedDurationIntervals } = await import("./callCreditBillingService.js");
    const bill = await billConnectedDurationIntervals(sib);
    if (bill?.ok === false && bill?.code === "INSUFFICIENT_CREDITS") {
      results.push(await handleInsufficientCreditsForActiveCall(sib));
    } else {
      results.push({
        ok: true,
        reason: "sibling_still_billable",
        callId: String(sib._id),
        bill,
      });
    }
  }
  return { processed: siblings.length, results };
}

/** Test helpers */
export const _internals = {
  CONFIRMATION_MS: () => CREDIT_EXHAUSTION_CONFIRMATION_MS,
  MAX_ATTEMPTS: () => MAX_ATTEMPTS,
  OPERATOR_REQUEUE_MAX: () => OPERATOR_REQUEUE_MAX,
  eligibleAcquireFilter,
  confirmationDeadline,
  newOwnerToken,
  resolveConfirmationMs,
  DEFAULT_CONFIRMATION_MS,
  MIN_CONFIRMATION_MS,
};
