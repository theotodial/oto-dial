import mongoose from "mongoose";
import { mongoPerformancePlugin } from "../utils/mongoPerformancePlugin.js";
import { M81_CANARY_SLOT_KEY } from "./M81CanaryReservation.js";
import { installM81ModelWriteGuardHooks } from "../services/m81CanaryReservationModelWriteGuard.js";

/**
 * M8.1-D6/D7: Durable per-operation journal for canary reservation mutations.
 *
 * Not an unbounded array on the singleton slot. Unique operationId.
 * D7: never store recoverable owner tokens in plaintext. Store SHA-256 hash only;
 * ack-loss recovery returns slot.ownerToken when hash + pointer + generation match.
 *
 * Retention: operator-managed (no automatic TTL). Superseded/denied rows preserve
 * idempotency and forensic classification — pruning risks operationId reuse.
 * Immutable once committed: operationId, action, requestFingerprint, actorAdminIdRedacted,
 * fencingGeneration (when set). D16: on real Mongo the journal write commits in the same
 * multi-document transaction as the slot mutation + mandatory audit. Unsupported
 * topologies fail closed (no non-transactional multi-doc fallback).
 */
export const M81_CANARY_OPERATION_STATUSES = [
  "pending",
  "committed_current",
  "committed_superseded",
  "denied",
  "compensated",
];

/** Terminal statuses — must never return to committed_current. */
export const M81_CANARY_OPERATION_TERMINAL = [
  "committed_superseded",
  "denied",
  "compensated",
];

const m81CanaryReservationOperationSchema = new mongoose.Schema(
  {
    operationId: { type: String, required: true, maxlength: 80, unique: true },
    slotKey: { type: String, required: true, default: M81_CANARY_SLOT_KEY, index: true },
    action: {
      type: String,
      required: true,
      enum: [
        "acquire",
        "reclaim",
        "renew",
        "release",
        "invalidate",
        "compensate_invalidate",
      ],
      index: true,
    },
    status: {
      type: String,
      required: true,
      enum: M81_CANARY_OPERATION_STATUSES,
      index: true,
    },
    requestFingerprint: { type: String, required: true, maxlength: 64 },
    actorAdminIdRedacted: { type: String, default: null },
    reason: { type: String, default: null, maxlength: 300 },
    fencingGeneration: { type: Number, default: null },
    /** SHA-256 of owner token; comparison aid — never sufficient alone for authorization. */
    ownerTokenHash: { type: String, default: null, maxlength: 64 },
    /**
     * @deprecated D7 — always null. Legacy plaintext recovery field; stripped from JSON.
     * Recovery uses ownerTokenHash + authoritative slot.ownerToken.
     */
    ownerTokenCurrent: { type: String, default: null, select: false },
    statusAfter: { type: String, default: null },
    leaseExpiresAt: { type: Date, default: null },
    maxLifetimeExpiresAt: { type: Date, default: null },
    bindingFingerprint: { type: String, default: null, maxlength: 64 },
    applicationPhoneNumberId: { type: String, default: null },
    supersededByOperationId: { type: String, default: null },
    supersededAt: { type: Date, default: null },
    auditWritten: { type: Boolean, default: false },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        delete ret.ownerTokenCurrent;
        delete ret.ownerTokenHash;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.ownerTokenCurrent;
        return ret;
      },
    },
  }
);

m81CanaryReservationOperationSchema.index({ slotKey: 1, status: 1, createdAt: -1 });
m81CanaryReservationOperationSchema.index({ slotKey: 1, fencingGeneration: 1 });

// D37: journal writes require active mutation ALS or service write scope.
// No bootstrap exception. Raw collection.* bypass remains Unresolved.
installM81ModelWriteGuardHooks(m81CanaryReservationOperationSchema, {
  allowBootstrapUpsert: false,
});

m81CanaryReservationOperationSchema.plugin(mongoPerformancePlugin, {
  label: "m81_canary_reservation_operation",
});

export default mongoose.model(
  "M81CanaryReservationOperation",
  m81CanaryReservationOperationSchema
);
