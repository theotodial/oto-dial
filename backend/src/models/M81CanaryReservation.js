import mongoose from "mongoose";
import { mongoPerformancePlugin } from "../utils/mongoPerformancePlugin.js";
import { installM81ModelWriteGuardHooks } from "../services/m81CanaryReservationModelWriteGuard.js";

/**
 * M8.1-D2: Singleton distributed canary reservation (one DID globally).
 *
 * Authoritative fencing lives in Mongo via atomic findOneAndUpdate + ownership
 * token + monotonically increasing fencingGeneration — same family as
 * StripeInvoice activation claims. Not an in-memory lock.
 */
export const M81_CANARY_SLOT_KEY = "m81-canary";
export const M81_CANARY_PURPOSE = "m81-single-did-canary";

export const M81_CANARY_RESERVATION_STATUSES = [
  "available",
  "reserved",
  "expired",
  "released",
  "invalidated",
];

const evidenceBindingSchema = new mongoose.Schema(
  {
    evidenceFingerprint: { type: String, default: null },
    providerInventoryFetchedAt: { type: String, default: null },
    providerAccountScope: { type: String, default: null },
    e164: { type: String, default: null },
    providerPhoneNumberId: { type: String, default: null },
    providerClassification: { type: String, default: null },
    applicationPhoneNumberId: { type: String, default: null },
    ownerUserId: { type: String, default: null },
    ownerStatus: { type: String, default: null },
    ownerVoiceEnabled: { type: Boolean, default: null },
    credentialId: { type: String, default: null },
    credentialStatus: { type: String, default: null },
    credentialConnectionId: { type: String, default: null },
    inboundConnectionId: { type: String, default: null },
    credentialConnectionEnvId: { type: String, default: null },
    deliveryEnabled: { type: Boolean, default: null },
    sharedInboundBindAllowed: { type: Boolean, default: null },
  },
  { _id: false }
);

const m81CanaryReservationSchema = new mongoose.Schema(
  {
    slotKey: {
      type: String,
      required: true,
      unique: true,
      default: M81_CANARY_SLOT_KEY,
      maxlength: 64,
    },
    purpose: {
      type: String,
      required: true,
      default: M81_CANARY_PURPOSE,
      maxlength: 64,
    },
    status: {
      type: String,
      enum: M81_CANARY_RESERVATION_STATUSES,
      default: "available",
      index: true,
    },
    /**
     * Opaque ownership token; rotated on every acquire/reclaim.
     * D8: select:false by default — exclude from ordinary lean/status/reconcile reads.
     * Remains plaintext in Mongo for fencing + ack-loss recovery (slot is the authority).
     * Never log or serialize the full value; use redactOwnerToken / publicReservationView.
     */
    ownerToken: { type: String, default: null, select: false },
    /** Monotonic fencing generation; stale holders must match both token and generation. */
    fencingGeneration: { type: Number, default: 0, min: 0 },
    leaseExpiresAt: { type: Date, default: null, index: true },
    reservedAt: { type: Date, default: null },
    /** Absolute max lifetime; renewals cannot extend past this. */
    maxLifetimeExpiresAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
    invalidatedAt: { type: Date, default: null },
    invalidationReason: { type: String, default: null, maxlength: 200 },
    actorAdminId: { type: String, default: null },
    actorAdminIdRedacted: { type: String, default: null },
    binding: { type: evidenceBindingSchema, default: () => ({}) },
    lastRenewedAt: { type: Date, default: null },
    lastError: { type: String, default: null, maxlength: 300 },
    /**
     * D5: last successful mutating operationId applied to this slot.
     * Enables safe idempotent replay after ambiguous client responses.
     */
    lastSuccessfulOperationId: { type: String, default: null, maxlength: 80 },
    lastSuccessfulAction: { type: String, default: null, maxlength: 40 },
    /**
     * D35: request fingerprint of lastSuccessfulOperationId — required to heal
     * journal after wipe without accepting a substituted caller fingerprint.
     */
    lastSuccessfulRequestFingerprint: {
      type: String,
      default: null,
      maxlength: 128,
    },
    /**
     * D19.1: database-local audit chain tip (updated on every sealed audit append).
     * Enables detection of tail truncation; not an external anchor.
     */
    auditChainTipDigest: { type: String, default: null, maxlength: 128 },
    auditChainTipSequence: { type: Number, default: null },
    /** D20: key id that sealed the tip record (metadata only — not key material). */
    auditChainTipKeyId: { type: String, default: null, maxlength: 80 },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        delete ret.ownerToken;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.ownerToken;
        return ret;
      },
    },
  }
);

m81CanaryReservationSchema.index({ status: 1, leaseExpiresAt: 1 });

// D37: refuse Model.* writes outside active mutation ALS / service scope.
// Bootstrap upsert ($setOnInsert available slot only) remains allowed.
// Raw collection.* bypasses hooks — documented limitation (not process isolation).
installM81ModelWriteGuardHooks(m81CanaryReservationSchema, {
  allowBootstrapUpsert: true,
});

m81CanaryReservationSchema.plugin(mongoPerformancePlugin, {
  label: "m81_canary_reservation",
});

export default mongoose.model("M81CanaryReservation", m81CanaryReservationSchema);
