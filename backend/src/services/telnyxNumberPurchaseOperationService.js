/**
 * M8.1-C5: Durable Telnyx number purchase tracking, fencing, and recovery.
 *
 * Provider create/retrieve are injectable. Never stores order ids in
 * PhoneNumber.telnyxPhoneNumberId (C4). Never auto-submits a second order on
 * uncertain outcomes.
 */

import crypto from "node:crypto";
import mongoose from "mongoose";
import TelnyxNumberPurchaseOperation, {
  TELNYX_NUMBER_PURCHASE_STATUSES,
} from "../models/TelnyxNumberPurchaseOperation.js";
import PhoneNumber from "../models/PhoneNumber.js";
import { normalizeInboundNumberStrict } from "../utils/inboundOwnership.js";
import {
  resolveVerifiedTelnyxPhoneNumberResourceId,
} from "../utils/telnyxPhoneNumberResourceId.js";

/** Avoid Mongoose buffering hangs in unit tests when Mongo is not connected. */
async function defaultFindPhoneNumber(query) {
  if (mongoose.connection.readyState !== 1) return null;
  return PhoneNumber.findOne(query);
}

const DEFAULT_LOCK_MS = Math.max(
  5_000,
  Number(process.env.TELNYX_NUMBER_PURCHASE_LOCK_MS || 30_000)
);

const TERMINAL = new Set(["completed", "requires_operator_review"]);
/** States that must never call numberOrders.create again. */
const NO_RESUBMIT = new Set([
  "provider_submitting",
  "provider_order_accepted",
  "awaiting_phone_number_resource",
  "phone_number_resource_verified",
  "completed",
  "requires_operator_review",
]);

/** Allowed status transitions (enforced in service CAS helpers). */
export const PURCHASE_STATUS_TRANSITIONS = {
  submitting: new Set(["provider_submitting", "failed_retryable", "requires_operator_review"]),
  provider_submitting: new Set([
    "provider_order_accepted",
    "requires_operator_review",
    "failed_retryable",
  ]),
  provider_order_accepted: new Set([
    "awaiting_phone_number_resource",
    "phone_number_resource_verified",
    "requires_operator_review",
    "failed_retryable",
  ]),
  awaiting_phone_number_resource: new Set([
    "phone_number_resource_verified",
    "awaiting_phone_number_resource",
    "requires_operator_review",
    "failed_retryable",
  ]),
  phone_number_resource_verified: new Set([
    "completed",
    "failed_retryable",
    "requires_operator_review",
    "phone_number_resource_verified",
  ]),
  failed_retryable: new Set([
    "provider_submitting",
    "phone_number_resource_verified",
    "awaiting_phone_number_resource",
    "completed",
    "requires_operator_review",
    "failed_retryable",
  ]),
  completed: new Set([]),
  requires_operator_review: new Set([
    // Explicit operator-resume only (allowOperatorReviewResume on recover).
    "awaiting_phone_number_resource",
    "phone_number_resource_verified",
    "completed",
    "failed_retryable",
    "requires_operator_review",
    "provider_order_accepted",
  ]),
};

export class NumberPurchaseOperationError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ httpStatus?: number, recoverable?: boolean, operation?: object }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = "NumberPurchaseOperationError";
    this.code = code;
    this.httpStatus = opts.httpStatus || 503;
    this.recoverable = opts.recoverable !== false;
    this.operation = opts.operation || null;
  }
}

function redactPhone(raw) {
  const s = String(raw || "");
  if (s.length < 6) return "***";
  return `${s.slice(0, 3)}…${s.slice(-2)}`;
}

function redactId(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export function redactPurchaseOperation(op) {
  if (!op) return null;
  return {
    id: op._id != null ? String(op._id) : null,
    operationKey: op.operationKey || null,
    channel: op.channel,
    status: op.status,
    providerOutcome: op.providerOutcome,
    requestedE164Redacted: redactPhone(op.requestedE164),
    ownerUserIdRedacted: redactId(op.ownerUserId),
    actorAdminIdRedacted: redactId(op.actorAdminId),
    telnyxOrderIdRedacted: redactId(op.telnyxOrderId),
    telnyxPhoneNumberResourceIdRedacted: redactId(op.telnyxPhoneNumberResourceId),
    phoneNumberDocId: op.phoneNumberDocId != null ? String(op.phoneNumberDocId) : null,
    attemptCount: op.attemptCount,
    lastErrorCode: op.lastErrorCode,
    reconciliationStatus: op.reconciliationStatus,
    version: op.version,
    completedAt: op.completedAt || null,
    updatedAt: op.updatedAt || null,
    createdAt: op.createdAt || null,
  };
}

function defaultRepo() {
  return TelnyxNumberPurchaseOperation;
}

function isLockHeld(doc, now = new Date()) {
  if (!doc?.processingLockUntil) return false;
  const until = new Date(doc.processingLockUntil).getTime();
  return Number.isFinite(until) && until > now.getTime();
}

/**
 * Normalize optional provider ids. Whitespace-only → null (never stored as " ").
 * Exported for tests / shared validation consistency with C4 resource-id helper.
 */
export function normalizeOptionalId(value) {
  if (value == null) return null;
  if (typeof value === "string" && value.length > 0 && value.trim() === "") {
    // Explicit whitespace-only: treat as invalid unset (same as empty).
    return null;
  }
  const s = String(value).trim();
  return s ? s : null;
}

function assertTransition(fromStatus, toStatus) {
  const allowed = PURCHASE_STATUS_TRANSITIONS[fromStatus];
  if (!allowed || !allowed.has(toStatus)) {
    throw new NumberPurchaseOperationError(
      "illegal_status_transition",
      `Illegal purchase status transition ${fromStatus} → ${toStatus}`,
      { httpStatus: 409, recoverable: false }
    );
  }
}

function assertClientOperationId(raw) {
  if (raw == null || raw === "") return null;
  const cid = String(raw).trim().slice(0, 120);
  if (!cid) return null;
  if (!/^[\w.:-]+$/.test(cid)) {
    throw new NumberPurchaseOperationError(
      "invalid_client_operation_id",
      "clientOperationId must be 1-120 chars of [A-Za-z0-9_.:-]",
      { httpStatus: 400, recoverable: false }
    );
  }
  return cid;
}

function assertOperationBinding(existing, { channel, ownerUserId, requestedE164 }) {
  if (!existing) return;
  if (existing.channel && channel && existing.channel !== channel) {
    throw new NumberPurchaseOperationError(
      "operation_parameter_conflict",
      "Operation key is bound to a different purchase channel",
      { httpStatus: 409, recoverable: false, operation: existing }
    );
  }
  if (String(existing.ownerUserId) !== String(ownerUserId)) {
    throw new NumberPurchaseOperationError(
      "operation_parameter_conflict",
      "Operation key is bound to a different owner",
      { httpStatus: 409, recoverable: false, operation: existing }
    );
  }
  if (String(existing.requestedE164) !== String(requestedE164)) {
    throw new NumberPurchaseOperationError(
      "operation_parameter_conflict",
      "Operation key is bound to a different E.164",
      { httpStatus: 409, recoverable: false, operation: existing }
    );
  }
}

function normalizeE164OrThrow(raw) {
  const e164 = normalizeInboundNumberStrict(raw) || String(raw || "").trim();
  if (!e164 || !e164.startsWith("+")) {
    throw new NumberPurchaseOperationError(
      "invalid_e164",
      "A valid E.164 phone number is required",
      { httpStatus: 400, recoverable: false }
    );
  }
  return e164;
}

/**
 * Stable operation key contract (channel + owner scoped — NOT global):
 * - With clientOperationId: `channel:owner:client:<cid>` (E.164 not in key).
 *   Param changes for the same cid → operation_parameter_conflict.
 *   Same cid string MAY be reused by a different owner or channel (different keys).
 *   Routes always embed authenticated/server-resolved owner; a client cannot
 *   address another owner's operation by guessing a cid.
 * - Without clientOperationId: `channel:owner:<E.164>` (+ optional `:gN` generation).
 *   In-flight retries coalesce on the active generation. A completed generation is
 *   immutable. Delayed retries while the PhoneNumber remains active for that owner
 *   resolve to already_completed (no second create). After the number is not active
 *   (released / absent), begin may allocate the next `:gN` identity for a new
 *   logical purchase — never by mutating the completed record, never for uncertain
 *   / provider_submitting / operator-review states, and never for client-scoped keys
 *   (those require a new clientOperationId for a new logical purchase).
 */
export function buildAdminBuyOperationKey({ ownerUserId, requestedE164, clientOperationId }) {
  normalizeE164OrThrow(requestedE164);
  const cid = assertClientOperationId(clientOperationId);
  if (cid) return `admin_buy:${String(ownerUserId)}:client:${cid}`;
  return `admin_buy:${String(ownerUserId)}:${normalizeE164OrThrow(requestedE164)}`;
}

export function buildUserPurchaseOperationKey({ ownerUserId, requestedE164, clientOperationId }) {
  normalizeE164OrThrow(requestedE164);
  const cid = assertClientOperationId(clientOperationId);
  if (cid) return `user_purchase:${String(ownerUserId)}:client:${cid}`;
  return `user_purchase:${String(ownerUserId)}:${normalizeE164OrThrow(requestedE164)}`;
}

export function isClientScopedOperationKey(operationKey) {
  return String(operationKey || "").includes(":client:");
}

export function noClientGenerationRoot(operationKey) {
  return String(operationKey || "").replace(/:g\d+$/, "");
}

/**
 * Peek the next generation key (read-only). Not race-safe alone — prefer
 * openOrCreateNextNoClientGeneration which upserts under unique operationKey.
 */
export async function allocateNextNoClientGenerationKey(baseKey, { repo = defaultRepo() } = {}) {
  const root = noClientGenerationRoot(baseKey);
  for (let gen = 2; gen < 10_000; gen += 1) {
    const candidate = `${root}:g${gen}`;
    const existing = await repo.findOne({ operationKey: candidate });
    if (!existing) return candidate;
    if (existing.status === "completed") continue;
    return candidate;
  }
  throw new NumberPurchaseOperationError(
    "operation_generation_exhausted",
    "No free purchase operation generation key available",
    { httpStatus: 503, recoverable: true }
  );
}

/**
 * Atomically open the next no-client generation after a completed root purchase.
 * Concurrency guarantee: unique `operationKey` upsert — concurrent callers coalesce
 * onto the same `:gN` document; completed gens are skipped; unresolved gens
 * (provider_submitting, requires_operator_review, failed_retryable, …) are reused
 * and never skipped. No in-memory counter.
 */
export async function openOrCreateNextNoClientGeneration(
  baseKey,
  {
    channel,
    actorAdminId = null,
    ownerUserId,
    requestedE164,
    repo = defaultRepo(),
  }
) {
  const root = noClientGenerationRoot(baseKey);
  const e164 = normalizeE164OrThrow(requestedE164);
  for (let gen = 2; gen < 10_000; gen += 1) {
    const candidate = `${root}:g${gen}`;
    try {
      const doc = await repo.findOneAndUpdate(
        { operationKey: candidate },
        {
          $setOnInsert: {
            operationKey: candidate,
            channel,
            actorAdminId: actorAdminId || null,
            ownerUserId,
            requestedE164: e164,
            status: "submitting",
            providerOutcome: "none",
            attemptCount: 0,
            reconciliationStatus: "not_needed",
            version: 0,
            telnyxOrderId: null,
            telnyxPhoneNumberResourceId: null,
          },
        },
        { upsert: true, new: true }
      );
      assertOperationBinding(doc, { channel, ownerUserId, requestedE164: e164 });
      if (doc.status === "completed") continue;
      return doc;
    } catch (err) {
      if (err?.code === 11000) {
        const latest = await repo.findOne({ operationKey: candidate });
        if (!latest) continue;
        assertOperationBinding(latest, { channel, ownerUserId, requestedE164: e164 });
        if (latest.status === "completed") continue;
        return latest;
      }
      throw err;
    }
  }
  throw new NumberPurchaseOperationError(
    "operation_generation_exhausted",
    "No free purchase operation generation key available",
    { httpStatus: 503, recoverable: true }
  );
}

/**
 * Gate for minting a new no-client-id generation after completed.
 * Fail-closed:
 * - any active PhoneNumber for this E.164 → no (delayed retry / still owned / other owner)
 * - completed op references a PhoneNumber doc id but row missing → no (incomplete reconcile)
 * - row present but not explicitly released → no
 * Released or absent (and no orphan doc id) → yes (provider availability still enforced later;
 * app inactivity alone must not be treated as provider proof).
 */
export async function allowNewLogicalPurchaseAfterCompleted(
  { ownerUserId, requestedE164, completedOperation = null },
  { findPhoneNumber = defaultFindPhoneNumber } = {}
) {
  const pn = await findPhoneNumber({ phoneNumber: requestedE164 });
  if (pn && pn.status === "active") {
    return false;
  }
  if (completedOperation?.phoneNumberDocId && !pn) {
    return false;
  }
  if (pn && pn.status !== "released") {
    return false;
  }
  return true;
}

/**
 * Persist intent before provider side effect (idempotent by operationKey).
 */
export async function beginPurchaseOperation(
  {
    operationKey,
    channel,
    actorAdminId = null,
    ownerUserId,
    requestedE164,
    workerId = null,
    lockMs = DEFAULT_LOCK_MS,
  },
  {
    repo = defaultRepo(),
    findPhoneNumber = defaultFindPhoneNumber,
  } = {}
) {
  if (!ownerUserId) {
    throw new NumberPurchaseOperationError(
      "missing_owner",
      "ownerUserId is required",
      { httpStatus: 400, recoverable: false }
    );
  }
  const e164 = normalizeE164OrThrow(requestedE164);
  let key = String(operationKey || "").trim();
  if (!key) {
    throw new NumberPurchaseOperationError(
      "missing_operation_key",
      "operationKey is required",
      { httpStatus: 400, recoverable: false }
    );
  }

  const lockUntil = new Date(Date.now() + lockMs);
  const owner = String(workerId || crypto.randomUUID());

  const upsertIntent = async (operationKeyToUse) =>
    repo.findOneAndUpdate(
      { operationKey: operationKeyToUse },
      {
        $setOnInsert: {
          operationKey: operationKeyToUse,
          channel,
          actorAdminId: actorAdminId || null,
          ownerUserId,
          requestedE164: e164,
          status: "submitting",
          providerOutcome: "none",
          attemptCount: 0,
          reconciliationStatus: "not_needed",
          version: 0,
          telnyxOrderId: null,
          telnyxPhoneNumberResourceId: null,
        },
      },
      { upsert: true, new: true }
    );

  try {
    let created = await upsertIntent(key);
    assertOperationBinding(created, { channel, ownerUserId, requestedE164: e164 });

    // Completed no-client-id key: delayed retry while still owned → already_completed.
    // After explicit release (or absent without orphan doc) → atomic :gN upsert.
    // Client-scoped keys never auto-mint; callers must supply a new clientOperationId.
    if (created.status === "completed" && !isClientScopedOperationKey(key)) {
      const allowNew = await allowNewLogicalPurchaseAfterCompleted(
        {
          ownerUserId,
          requestedE164: e164,
          completedOperation: created,
        },
        { findPhoneNumber }
      );
      if (allowNew) {
        created = await openOrCreateNextNoClientGeneration(key, {
          channel,
          actorAdminId,
          ownerUserId,
          requestedE164: e164,
          repo,
        });
        key = String(created.operationKey);
      } else {
        return {
          operation: created,
          maySubmitProviderOrder: false,
          reason: "already_completed",
        };
      }
    }

    // Existing terminal / provider-submit boundary / in-flight with order → never create.
    if (created.telnyxOrderId || NO_RESUBMIT.has(created.status)) {
      return {
        operation: created,
        maySubmitProviderOrder: false,
        reason:
          created.status === "completed"
            ? "already_completed"
            : created.status === "provider_submitting"
              ? "provider_submit_inflight"
              : "resume_existing",
      };
    }
    if (
      (created.status === "submitting" || created.status === "failed_retryable") &&
      isLockHeld(created) &&
      created.processingOwner !== owner
    ) {
      throw new NumberPurchaseOperationError(
        "purchase_in_progress",
        "Number purchase already in progress; retry shortly",
        { httpStatus: 503, recoverable: true, operation: created }
      );
    }

    // Release/purchase race: re-check app ownership before claiming submit.
    // Active (any owner) ⇒ fail closed — do not authorize provider submission.
    const phoneNow = await findPhoneNumber({ phoneNumber: e164 });
    if (phoneNow?.status === "active") {
      return {
        operation: created,
        maySubmitProviderOrder: false,
        reason:
          String(phoneNow.userId) === String(ownerUserId)
            ? "already_completed"
            : "number_active_other_owner",
      };
    }

    // Enter provider_submitting BEFORE createOrder so lease expiry cannot resubmit.
    const claimed = await repo.findOneAndUpdate(
      {
        _id: created._id,
        operationKey: key,
        version: created.version,
        telnyxOrderId: null,
        status: { $in: ["submitting", "failed_retryable"] },
        $or: [
          { processingLockUntil: null },
          { processingLockUntil: { $lte: new Date() } },
          { processingOwner: owner },
        ],
      },
      {
        $set: {
          status: "provider_submitting",
          providerOutcome: "none",
          processingLockUntil: lockUntil,
          processingOwner: owner,
          lastErrorCode: null,
          lastErrorDetail: null,
        },
        $inc: { attemptCount: 1, version: 1 },
      },
      { new: true }
    );

    if (!claimed) {
      const latest = await repo.findOne({ operationKey: key });
      if (latest?.telnyxOrderId || NO_RESUBMIT.has(latest?.status)) {
        return {
          operation: latest,
          maySubmitProviderOrder: false,
          reason:
            latest?.status === "provider_submitting"
              ? "provider_submit_inflight"
              : "resume_existing",
        };
      }
      throw new NumberPurchaseOperationError(
        "purchase_claim_conflict",
        "Could not claim purchase operation lock",
        { httpStatus: 503, recoverable: true, operation: latest }
      );
    }

    // Final ownership fence after claim (release/purchase race). Never submit.
    const phoneAfterClaim = await findPhoneNumber({ phoneNumber: e164 });
    if (phoneAfterClaim?.status === "active") {
      let fenced = claimed;
      try {
        fenced = await casUpdate(
          claimed._id,
          claimed.version,
          {
            status: "requires_operator_review",
            providerOutcome: "conflict",
            reconciliationStatus: "blocked",
            lastErrorCode: "number_active_during_submit_claim",
            lastErrorDetail:
              "PhoneNumber became active during submit claim — provider order was not submitted",
            processingLockUntil: null,
          },
          { repo, fromStatus: claimed.status }
        );
      } catch {
        fenced = (await repo.findOne({ _id: claimed._id })) || claimed;
      }
      return {
        operation: fenced,
        maySubmitProviderOrder: false,
        reason:
          String(phoneAfterClaim.userId) === String(ownerUserId)
            ? "already_completed"
            : "number_active_other_owner",
      };
    }

    return {
      operation: claimed,
      maySubmitProviderOrder: true,
      reason: "claimed_provider_submitting",
      processingOwner: owner,
    };
  } catch (err) {
    if (err instanceof NumberPurchaseOperationError) throw err;
    if (err?.code === 11000) {
      const latest = await repo.findOne({ operationKey: key });
      assertOperationBinding(latest, { channel, ownerUserId, requestedE164: e164 });
      return {
        operation: latest,
        maySubmitProviderOrder: false,
        reason: "duplicate_key_existing",
      };
    }
    throw err;
  }
}

async function casUpdate(
  operationId,
  expectedVersion,
  setFields,
  { repo = defaultRepo(), unsetFields = null, fromStatus = null } = {}
) {
  if (setFields.status != null && fromStatus != null) {
    assertTransition(fromStatus, setFields.status);
  }
  if (setFields.telnyxOrderId !== undefined) {
    setFields.telnyxOrderId = normalizeOptionalId(setFields.telnyxOrderId);
  }
  if (setFields.telnyxPhoneNumberResourceId !== undefined) {
    setFields.telnyxPhoneNumberResourceId = normalizeOptionalId(
      setFields.telnyxPhoneNumberResourceId
    );
  }
  const update = {
    $set: setFields,
    $inc: { version: 1 },
  };
  if (unsetFields) update.$unset = unsetFields;
  const filter = { _id: operationId, version: expectedVersion };
  if (fromStatus != null) filter.status = fromStatus;
  const updated = await repo.findOneAndUpdate(filter, update, { new: true });
  if (!updated) {
    throw new NumberPurchaseOperationError(
      "stale_operation_version",
      "Stale purchase operation worker lost fencing race",
      { httpStatus: 409, recoverable: true }
    );
  }
  return updated;
}

/**
 * Record provider order id. Safe for late workers if the same operation still lacks
 * an order id and is in provider_submitting or provider_uncertain review.
 */
export async function markProviderOrderAccepted(
  operation,
  { orderId, repo = defaultRepo() } = {}
) {
  const id = normalizeOptionalId(orderId);
  if (!id) {
    throw new NumberPurchaseOperationError(
      "missing_order_id",
      "Provider order id is required after acceptance",
      { httpStatus: 502, recoverable: true, operation }
    );
  }

  const latest = await repo.findOne({ _id: operation._id });
  if (!latest) {
    throw new NumberPurchaseOperationError(
      "operation_not_found",
      "Purchase operation not found",
      { httpStatus: 404, recoverable: false }
    );
  }

  if (normalizeOptionalId(latest.telnyxOrderId) === id) {
    // Idempotent late/duplicate response with same order id.
    if (latest.status === "provider_order_accepted" || NO_RESUBMIT.has(latest.status)) {
      return latest;
    }
  }

  if (
    latest.telnyxOrderId &&
    normalizeOptionalId(latest.telnyxOrderId) !== id
  ) {
    return casUpdate(
      latest._id,
      latest.version,
      {
        status: "requires_operator_review",
        providerOutcome: "conflict",
        reconciliationStatus: "blocked",
        lastErrorCode: "conflicting_telnyx_order_id",
        lastErrorDetail: "A different provider order id was observed for this operation",
        processingLockUntil: null,
      },
      { repo, fromStatus: latest.status }
    );
  }

  const attachable =
    latest.status === "provider_submitting" ||
    (latest.status === "requires_operator_review" &&
      latest.providerOutcome === "provider_uncertain" &&
      !latest.telnyxOrderId);

  if (!attachable && latest.status !== "provider_order_accepted") {
    throw new NumberPurchaseOperationError(
      "illegal_status_transition",
      `Cannot attach provider order id from status=${latest.status}`,
      { httpStatus: 409, recoverable: false, operation: latest }
    );
  }

  try {
    return await casUpdate(
      latest._id,
      latest.version,
      {
        telnyxOrderId: id,
        status: "provider_order_accepted",
        providerOutcome: "provider_accepted",
        reconciliationStatus: "pending",
        lastErrorCode: null,
        lastErrorDetail: null,
      },
      { repo, fromStatus: latest.status }
    );
  } catch (err) {
    if (err?.code === 11000 || String(err?.message || "").includes("duplicate")) {
      const byOrder = await repo.findOne({ telnyxOrderId: id });
      if (byOrder && String(byOrder._id) !== String(latest._id)) {
        return casUpdate(
          latest._id,
          latest.version,
          {
            status: "requires_operator_review",
            providerOutcome: "conflict",
            reconciliationStatus: "blocked",
            lastErrorCode: "duplicate_telnyx_order_id",
            lastErrorDetail: "Order id already bound to another purchase operation",
            processingLockUntil: null,
          },
          { repo, fromStatus: latest.status }
        );
      }
    }
    if (err instanceof NumberPurchaseOperationError) throw err;
    throw err;
  }
}

export async function markProviderSubmissionUncertain(
  operation,
  { errorCode = "provider_submission_uncertain", detail = null, repo = defaultRepo() } = {}
) {
  return casUpdate(
    operation._id,
    operation.version,
    {
      status: "requires_operator_review",
      providerOutcome: "provider_uncertain",
      reconciliationStatus: "blocked",
      lastErrorCode: errorCode,
      lastErrorDetail: detail ? String(detail).slice(0, 500) : null,
      processingLockUntil: null,
    },
    { repo, fromStatus: operation.status }
  );
}

export async function markProviderOrderRejected(
  operation,
  { errorCode = "provider_order_rejected", detail = null, repo = defaultRepo() } = {}
) {
  return casUpdate(
    operation._id,
    operation.version,
    {
      status: "failed_retryable",
      providerOutcome: "provider_rejected",
      reconciliationStatus: "not_needed",
      lastErrorCode: errorCode,
      lastErrorDetail: detail ? String(detail).slice(0, 500) : null,
      processingLockUntil: null,
    },
    { repo, fromStatus: operation.status }
  );
}

/** Statuses safe to auto-resume via retrieve (never create). */
export const SAFE_AUTO_RESUME_STATUSES = new Set([
  "provider_order_accepted",
  "awaiting_phone_number_resource",
  "phone_number_resource_verified",
  "failed_retryable",
]);

/**
 * Apply C4-verified resource id. Conflict if a different verified id already set.
 */
export async function advanceWithVerifiedResourceId(
  operation,
  { resourceId, source = null, repo = defaultRepo() } = {}
) {
  const id = String(resourceId || "").trim();
  if (!id) {
    throw new NumberPurchaseOperationError(
      "missing_phone_number_resource_id",
      "Verified phone_numbers.id required",
      { httpStatus: 502, recoverable: true, operation }
    );
  }

  if (
    operation.telnyxPhoneNumberResourceId &&
    String(operation.telnyxPhoneNumberResourceId) !== id
  ) {
    return casUpdate(
      operation._id,
      operation.version,
      {
        status: "requires_operator_review",
        providerOutcome: "conflict",
        reconciliationStatus: "blocked",
        lastErrorCode: "conflicting_phone_number_resource_id",
        lastErrorDetail: "A different verified phone_numbers.id was observed for this operation",
        processingLockUntil: null,
      },
      { repo, fromStatus: operation.status }
    );
  }

  // Idempotent same id
  if (operation.telnyxPhoneNumberResourceId === id) {
    if (operation.status === "phone_number_resource_verified" || operation.status === "completed") {
      return operation;
    }
  }

  try {
    return await casUpdate(
      operation._id,
      operation.version,
      {
        telnyxPhoneNumberResourceId: id,
        resourceIdSource: source || null,
        status: "phone_number_resource_verified",
        providerOutcome: "resource_verified",
        reconciliationStatus: "pending",
        lastErrorCode: null,
        lastErrorDetail: null,
      },
      { repo, fromStatus: operation.status }
    );
  } catch (err) {
    if (err?.code === 11000) {
      return casUpdate(
        operation._id,
        operation.version,
        {
          status: "requires_operator_review",
          providerOutcome: "conflict",
          reconciliationStatus: "blocked",
          lastErrorCode: "duplicate_phone_number_resource_id",
          lastErrorDetail: "phone_numbers.id already bound to another purchase operation",
          processingLockUntil: null,
        },
        { repo, fromStatus: operation.status }
      );
    }
    throw err;
  }
}

export async function markAwaitingPhoneNumberResource(
  operation,
  { errorCode = "telnyx_phone_number_id_pending", detail = null, repo = defaultRepo() } = {}
) {
  return casUpdate(
    operation._id,
    operation.version,
    {
      status: "awaiting_phone_number_resource",
      providerOutcome: "resource_pending",
      reconciliationStatus: "pending",
      lastErrorCode: errorCode,
      lastErrorDetail: detail ? String(detail).slice(0, 500) : null,
      processingLockUntil: null,
    },
    { repo, fromStatus: operation.status }
  );
}

export async function markPhoneNumberPersistFailed(
  operation,
  { errorCode = "phone_number_persist_failed", detail = null, repo = defaultRepo() } = {}
) {
  return casUpdate(
    operation._id,
    operation.version,
    {
      status: "failed_retryable",
      providerOutcome: "persist_failed",
      reconciliationStatus: "pending",
      lastErrorCode: errorCode,
      lastErrorDetail: detail ? String(detail).slice(0, 500) : null,
      processingLockUntil: null,
    },
    { repo, fromStatus: operation.status }
  );
}

export async function markPurchaseCompleted(
  operation,
  { phoneNumberDocId, repo = defaultRepo() } = {}
) {
  if (!normalizeOptionalId(operation.telnyxPhoneNumberResourceId)) {
    throw new NumberPurchaseOperationError(
      "resource_not_verified",
      "Cannot complete purchase without verified phone_numbers.id",
      { httpStatus: 502, recoverable: true, operation }
    );
  }
  if (!phoneNumberDocId) {
    throw new NumberPurchaseOperationError(
      "phone_number_doc_required",
      "Cannot complete purchase without durable PhoneNumber document id",
      { httpStatus: 502, recoverable: true, operation }
    );
  }
  return casUpdate(
    operation._id,
    operation.version,
    {
      status: "completed",
      providerOutcome: "resource_verified",
      reconciliationStatus: "resolved",
      phoneNumberDocId,
      completedAt: new Date(),
      processingLockUntil: null,
      lastErrorCode: null,
      lastErrorDetail: null,
    },
    { repo, fromStatus: operation.status }
  );
}

/**
 * Create/activate PhoneNumber only with verified resource id. No ownership reassignment
 * of a different active owner.
 */
export async function persistPhoneNumberFromVerifiedOperation(
  operation,
  {
    findPhoneNumber = (q) => PhoneNumber.findOne(q),
    createPhoneNumber = (doc) => PhoneNumber.create(doc),
    savePhoneNumber = (doc) => doc.save(),
    messagingProfileId = null,
  } = {}
) {
  if (!operation?.telnyxPhoneNumberResourceId) {
    throw new NumberPurchaseOperationError(
      "resource_not_verified",
      "Cannot activate PhoneNumber without verified phone_numbers.id",
      { httpStatus: 502, recoverable: true, operation }
    );
  }
  if (
    operation.status !== "phone_number_resource_verified" &&
    operation.status !== "completed" &&
    operation.status !== "failed_retryable"
  ) {
    // Allow persist_failed recovery when resource already verified on doc.
    if (operation.providerOutcome !== "persist_failed" && operation.providerOutcome !== "resource_verified") {
      throw new NumberPurchaseOperationError(
        "invalid_status_for_activation",
        `Cannot activate from status=${operation.status}`,
        { httpStatus: 409, recoverable: true, operation }
      );
    }
  }

  const e164 = operation.requestedE164;
  const existing = await findPhoneNumber({ phoneNumber: e164 });
  if (
    existing &&
    existing.status === "active" &&
    String(existing.userId) !== String(operation.ownerUserId)
  ) {
    throw new NumberPurchaseOperationError(
      "ownership_mismatch",
      "Active PhoneNumber is owned by a different user",
      { httpStatus: 409, recoverable: false, operation }
    );
  }

  if (existing) {
    // Active row with a different verified id ⇒ conflict. Released/inactive may
    // adopt the newly verified phone_numbers.id on legitimate repurchase.
    if (
      existing.status === "active" &&
      existing.telnyxPhoneNumberId &&
      String(existing.telnyxPhoneNumberId) !== String(operation.telnyxPhoneNumberResourceId)
    ) {
      throw new NumberPurchaseOperationError(
        "conflicting_phone_number_resource_id",
        "Existing PhoneNumber resource id conflicts with verified operation id",
        { httpStatus: 409, recoverable: false, operation }
      );
    }
    // Never reassign an active number owned by someone else (checked above).
    existing.userId = operation.ownerUserId;
    existing.status = "active";
    existing.telnyxPhoneNumberId = operation.telnyxPhoneNumberResourceId;
    if (messagingProfileId != null) existing.messagingProfileId = messagingProfileId;
    await savePhoneNumber(existing);
    return existing;
  }

  return createPhoneNumber({
    userId: operation.ownerUserId,
    phoneNumber: e164,
    telnyxPhoneNumberId: operation.telnyxPhoneNumberResourceId,
    status: "active",
    messagingProfileId: messagingProfileId || null,
    purchaseDate: new Date(),
  });
}

/**
 * Recovery: never places a new order. Uses order retrieve + phone number retrieve.
 * requires_operator_review is not auto-resumed unless allowOperatorReviewResume=true.
 * Never recovers by guessing from E.164 alone when no verified order/resource id is known.
 */
export async function recoverPurchaseOperation(
  operationId,
  {
    repo = defaultRepo(),
    provider,
    workerId = null,
    lockMs = DEFAULT_LOCK_MS,
    persistDeps = {},
    allowOperatorReviewResume = false,
  } = {}
) {
  if (!provider?.retrieveOrder && !provider?.retrievePhoneNumber) {
    throw new NumberPurchaseOperationError(
      "provider_adapter_required",
      "Recovery requires injectable provider retrieve adapters",
      { httpStatus: 500, recoverable: false }
    );
  }

  let op = await repo.findOne({ _id: operationId });
  if (!op) {
    throw new NumberPurchaseOperationError(
      "operation_not_found",
      "Purchase operation not found",
      { httpStatus: 404, recoverable: false }
    );
  }

  if (op.status === "completed") {
    return { operation: op, outcome: "already_completed" };
  }

  if (op.status === "requires_operator_review" && !allowOperatorReviewResume) {
    throw new NumberPurchaseOperationError(
      "operator_review_required",
      "Operation requires explicit operator review resume (allowOperatorReviewResume)",
      { httpStatus: 409, recoverable: false, operation: op }
    );
  }

  // provider_submitting without order id: do not invent retrieve targets from E.164 alone.
  if (
    op.status === "provider_submitting" &&
    !normalizeOptionalId(op.telnyxOrderId) &&
    !normalizeOptionalId(op.telnyxPhoneNumberResourceId)
  ) {
    throw new NumberPurchaseOperationError(
      "provider_submit_inflight",
      "Provider submission is in-flight or uncertain without a persisted order id — do not create a second order; reconcile with a known order id",
      { httpStatus: 409, recoverable: true, operation: op }
    );
  }

  const owner = String(workerId || crypto.randomUUID());
  const lockUntil = new Date(Date.now() + lockMs);
  const claimed = await repo.findOneAndUpdate(
    {
      _id: op._id,
      version: op.version,
      status: { $nin: ["completed"] },
      $or: [
        { processingLockUntil: null },
        { processingLockUntil: { $lte: new Date() } },
        { processingOwner: owner },
      ],
    },
    {
      $set: {
        processingLockUntil: lockUntil,
        processingOwner: owner,
        reconciliationStatus: "in_progress",
      },
      $inc: { version: 1, attemptCount: 1 },
    },
    { new: true }
  );
  if (!claimed) {
    throw new NumberPurchaseOperationError(
      "purchase_claim_conflict",
      "Could not claim operation for recovery",
      { httpStatus: 503, recoverable: true, operation: op }
    );
  }
  op = claimed;

  // Uncertain without order id → operator review only (no new order).
  if (!op.telnyxOrderId && op.providerOutcome === "provider_uncertain") {
    op = await casUpdate(
      op._id,
      op.version,
      {
        status: "requires_operator_review",
        reconciliationStatus: "blocked",
        lastErrorCode: "uncertain_without_order_id",
        lastErrorDetail:
          "Provider submission outcome unknown and no order id was persisted — do not submit a second order",
        processingLockUntil: null,
      },
      { repo, fromStatus: op.status }
    );
    return { operation: op, outcome: "requires_operator_review" };
  }

  let orderData = null;
  if (op.telnyxOrderId && provider.retrieveOrder) {
    try {
      orderData = await provider.retrieveOrder(op.telnyxOrderId);
    } catch (err) {
      op = await casUpdate(
        op._id,
        op.version,
        {
          status: "failed_retryable",
          reconciliationStatus: "pending",
          lastErrorCode: "order_retrieve_failed",
          lastErrorDetail: String(err?.message || err).slice(0, 500),
          processingLockUntil: null,
        },
        { repo, fromStatus: op.status }
      );
      return { operation: op, outcome: "order_retrieve_failed" };
    }
  }

  let phoneResource = null;
  if (provider.retrievePhoneNumber) {
    try {
      phoneResource = await provider.retrievePhoneNumber(op.requestedE164);
    } catch {
      phoneResource = null;
    }
  }

  const verified = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData,
    phoneNumbersResource: phoneResource,
    phoneNumberE164: op.requestedE164,
  });

  if (!verified.ok || !verified.id) {
    op = await markAwaitingPhoneNumberResource(op, {
      detail: verified.reason || "resource_not_yet_available",
      repo,
    });
    return { operation: op, outcome: "awaiting_phone_number_resource" };
  }

  op = await advanceWithVerifiedResourceId(op, {
    resourceId: verified.id,
    source: verified.source,
    repo,
  });
  if (op.status === "requires_operator_review") {
    return { operation: op, outcome: "conflict" };
  }

  try {
    const doc = await persistPhoneNumberFromVerifiedOperation(op, persistDeps);
    op = await markPurchaseCompleted(op, {
      phoneNumberDocId: doc?._id,
      repo,
    });
    return { operation: op, outcome: "completed", phoneNumber: doc };
  } catch (err) {
    if (err instanceof NumberPurchaseOperationError && err.code === "ownership_mismatch") {
      op = await casUpdate(
        op._id,
        op.version,
        {
          status: "requires_operator_review",
          providerOutcome: "conflict",
          reconciliationStatus: "blocked",
          lastErrorCode: err.code,
          lastErrorDetail: err.message,
          processingLockUntil: null,
        },
        { repo, fromStatus: op.status }
      );
      return { operation: op, outcome: "ownership_mismatch" };
    }
    if (
      err instanceof NumberPurchaseOperationError &&
      err.code === "conflicting_phone_number_resource_id"
    ) {
      op = await casUpdate(
        op._id,
        op.version,
        {
          status: "requires_operator_review",
          providerOutcome: "conflict",
          reconciliationStatus: "blocked",
          lastErrorCode: err.code,
          lastErrorDetail: err.message,
          processingLockUntil: null,
        },
        { repo, fromStatus: op.status }
      );
      return { operation: op, outcome: "conflict" };
    }
    op = await markPhoneNumberPersistFailed(op, {
      detail: err?.message || String(err),
      repo,
    });
    return { operation: op, outcome: "persist_failed" };
  }
}

/**
 * Full admin buy orchestration with injectable provider (for tests / routes).
 * Provider must expose: createOrder({ phoneNumber }), retrievePhoneNumber(e164)
 */
export async function executeAdminNumberPurchase(
  {
    actorAdminId,
    ownerUserId,
    phoneNumber,
    clientOperationId = null,
    messagingProfileId = null,
  },
  {
    repo = defaultRepo(),
    provider,
    persistDeps = {},
    workerId = null,
  } = {}
) {
  if (!provider?.createOrder) {
    throw new NumberPurchaseOperationError(
      "provider_adapter_required",
      "createOrder provider adapter required",
      { httpStatus: 500, recoverable: false }
    );
  }

  const e164 = normalizeE164OrThrow(phoneNumber);
  const operationKey = buildAdminBuyOperationKey({
    ownerUserId,
    requestedE164: e164,
    clientOperationId,
  });

  const began = await beginPurchaseOperation(
    {
      operationKey,
      channel: "admin_buy",
      actorAdminId,
      ownerUserId,
      requestedE164: e164,
      workerId,
    },
    {
      repo,
      ...(persistDeps.findPhoneNumber
        ? { findPhoneNumber: persistDeps.findPhoneNumber }
        : {}),
    }
  );

  let op = began.operation;

  if (op.status === "completed" && op.phoneNumberDocId) {
    return {
      ok: true,
      alreadyCompleted: true,
      operation: op,
      phoneNumberId: op.phoneNumberDocId,
    };
  }

  // Resume path: order already known and status is safe — never create a second order.
  if (
    !began.maySubmitProviderOrder &&
    op.telnyxOrderId &&
    SAFE_AUTO_RESUME_STATUSES.has(op.status)
  ) {
    const recovered = await recoverPurchaseOperation(op._id, {
      repo,
      provider: {
        retrieveOrder: provider.retrieveOrder,
        retrievePhoneNumber: provider.retrievePhoneNumber,
      },
      persistDeps: {
        ...persistDeps,
        messagingProfileId,
      },
      workerId,
    });
    return {
      ok: recovered.outcome === "completed",
      resumed: true,
      outcome: recovered.outcome,
      operation: recovered.operation,
      phoneNumber: recovered.phoneNumber || null,
    };
  }

  if (!began.maySubmitProviderOrder) {
    return {
      ok: false,
      outcome: "blocked",
      operation: op,
      error: new NumberPurchaseOperationError(
        "purchase_not_submittable",
        `Purchase operation status=${op.status} cannot submit a new provider order`,
        { httpStatus: 409, recoverable: true, operation: op }
      ),
    };
  }

  let orderResponse;
  try {
    orderResponse = await provider.createOrder({ phoneNumber: e164 });
  } catch (err) {
    // Timeout / network: do NOT prove rejection; do NOT resubmit automatically.
    op = await markProviderSubmissionUncertain(op, {
      errorCode: "provider_create_uncertain",
      detail: err?.message || String(err),
      repo,
    });
    return {
      ok: false,
      outcome: "provider_uncertain",
      operation: op,
      recoverable: true,
      code: "provider_submission_uncertain",
    };
  }

  const orderData = orderResponse?.data || orderResponse;
  const orderId = orderData?.id != null ? String(orderData.id) : null;
  if (!orderId) {
    op = await markProviderSubmissionUncertain(op, {
      errorCode: "provider_create_missing_order_id",
      detail: "createOrder returned no order id",
      repo,
    });
    return {
      ok: false,
      outcome: "provider_uncertain",
      operation: op,
      recoverable: true,
      code: "provider_submission_uncertain",
    };
  }

  try {
    op = await markProviderOrderAccepted(op, { orderId, repo });
  } catch (err) {
    // Critical: provider accepted but local persist of order id failed.
    throw new NumberPurchaseOperationError(
      "order_id_persist_failed",
      "Provider accepted order but local order id persistence failed — operator must reconcile",
      {
        httpStatus: 500,
        recoverable: true,
        operation: {
          ...(op.toObject?.() || op),
          _orphanProviderOrderId: orderId,
        },
      }
    );
  }

  let retrieveData = null;
  if (provider.retrievePhoneNumber) {
    try {
      retrieveData = await provider.retrievePhoneNumber(e164);
    } catch {
      retrieveData = null;
    }
  }

  const verified = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData,
    phoneNumbersResource: retrieveData,
    phoneNumberE164: e164,
  });

  if (!verified.ok || !verified.id) {
    op = await markAwaitingPhoneNumberResource(op, {
      detail: verified.reason || null,
      repo,
    });
    return {
      ok: false,
      outcome: "awaiting_phone_number_resource",
      operation: op,
      recoverable: true,
      code: "telnyx_phone_number_id_pending",
    };
  }

  op = await advanceWithVerifiedResourceId(op, {
    resourceId: verified.id,
    source: verified.source,
    repo,
  });
  if (op.status === "requires_operator_review") {
    return { ok: false, outcome: "conflict", operation: op, recoverable: false };
  }

  try {
    const doc = await persistPhoneNumberFromVerifiedOperation(op, {
      ...persistDeps,
      messagingProfileId,
    });
    op = await markPurchaseCompleted(op, { phoneNumberDocId: doc._id, repo });
    return {
      ok: true,
      outcome: "completed",
      operation: op,
      phoneNumber: doc,
    };
  } catch (err) {
    op = await markPhoneNumberPersistFailed(op, {
      detail: err?.message || String(err),
      repo,
    });
    return {
      ok: false,
      outcome: "persist_failed",
      operation: op,
      recoverable: true,
      code: "phone_number_persist_failed",
      error: err,
    };
  }
}

/** In-memory repo for unit tests. */
export function createMemoryPurchaseOperationRepo() {
  /** @type {Map<string, object>} */
  const byId = new Map();
  /** @type {Map<string, string>} */
  const keyToId = new Map();
  let seq = 0;

  function clone(doc) {
    return doc ? { ...doc, _id: doc._id } : null;
  }

  function matchesQuery(doc, query) {
    if (!doc) return false;
    for (const [k, v] of Object.entries(query || {})) {
      if (k === "$or") {
        if (!v.some((clause) => matchesQuery(doc, clause))) return false;
        continue;
      }
      if (k === "$in" || typeof v === "object" && v && !Array.isArray(v) && !(v instanceof Date)) {
        if (v.$in) {
          if (!v.$in.map(String).includes(String(doc[k]))) return false;
        } else if (v.$nin) {
          if (v.$nin.map(String).includes(String(doc[k]))) return false;
        } else if (v.$lte) {
          const left = doc[k] == null ? null : new Date(doc[k]).getTime();
          const right = new Date(v.$lte).getTime();
          if (left == null || left > right) return false;
        } else if (v.$ne !== undefined) {
          if (String(doc[k]) === String(v.$ne)) return false;
        } else {
          // nested not supported beyond above
          if (String(doc[k]) !== String(v)) return false;
        }
        continue;
      }
      if (v === null) {
        if (doc[k] != null) return false;
      } else if (String(doc[k]) !== String(v)) {
        return false;
      }
    }
    return true;
  }

  return {
    async findOne(query) {
      if (query?.operationKey) {
        const id = keyToId.get(String(query.operationKey));
        return clone(id ? byId.get(id) : null);
      }
      if (query?._id) {
        return clone(byId.get(String(query._id)));
      }
      if (query?.telnyxOrderId) {
        for (const doc of byId.values()) {
          if (String(doc.telnyxOrderId) === String(query.telnyxOrderId)) return clone(doc);
        }
        return null;
      }
      for (const doc of byId.values()) {
        if (matchesQuery(doc, query)) return clone(doc);
      }
      return null;
    },
    async findOneAndUpdate(query, update, opts = {}) {
      let doc = null;
      if (query.operationKey && query._id == null && Object.keys(query).length <= 2) {
        // upsert path for begin
        const existingId = keyToId.get(String(query.operationKey));
        doc = existingId ? byId.get(existingId) : null;
        if (!doc && opts.upsert && update.$setOnInsert) {
          seq += 1;
          const id = `op_${seq}`;
          doc = {
            _id: id,
            ...update.$setOnInsert,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          byId.set(id, doc);
          keyToId.set(String(doc.operationKey), id);
          return clone(doc);
        }
      } else {
        for (const candidate of byId.values()) {
          if (matchesQuery(candidate, query)) {
            doc = candidate;
            break;
          }
        }
      }
      if (!doc) return null;

      const next = { ...doc };
      if (update.$set) Object.assign(next, update.$set);
      if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
          next[k] = Number(next[k] || 0) + Number(v);
        }
      }
      if (update.$unset) {
        for (const k of Object.keys(update.$unset)) next[k] = null;
      }
      // unique sparse simulations — check before mutating stored doc
      if (next.telnyxOrderId) {
        for (const other of byId.values()) {
          if (other._id !== next._id && other.telnyxOrderId === next.telnyxOrderId) {
            const err = new Error("duplicate key");
            err.code = 11000;
            throw err;
          }
        }
      }
      if (next.telnyxPhoneNumberResourceId) {
        for (const other of byId.values()) {
          if (
            other._id !== next._id &&
            other.status !== "completed" &&
            other.telnyxPhoneNumberResourceId === next.telnyxPhoneNumberResourceId
          ) {
            const err = new Error("duplicate key");
            err.code = 11000;
            throw err;
          }
        }
      }
      next.updatedAt = new Date();
      Object.assign(doc, next);
      byId.set(String(doc._id), doc);
      if (doc.operationKey) keyToId.set(String(doc.operationKey), String(doc._id));
      return clone(doc);
    },
  };
}

export {
  TELNYX_NUMBER_PURCHASE_STATUSES,
  DEFAULT_LOCK_MS,
  TERMINAL,
  NO_RESUBMIT,
  assertTransition,
  assertClientOperationId,
  assertOperationBinding,
};
