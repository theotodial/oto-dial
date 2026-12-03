import mongoose from "mongoose";

/**
 * M8.1-C5: Durable Telnyx number-purchase operation tracking.
 *
 * Separates:
 * - telnyxOrderId (number order resource)
 * - telnyxPhoneNumberResourceId (verified phone_numbers.id only — C4)
 *
 * Never stores order IDs in PhoneNumber.telnyxPhoneNumberId.
 */
export const TELNYX_NUMBER_PURCHASE_STATUSES = [
  "submitting",
  /** Claimed for provider create; lock expiry must NOT allow another create. */
  "provider_submitting",
  "provider_order_accepted",
  "awaiting_phone_number_resource",
  "phone_number_resource_verified",
  "completed",
  "failed_retryable",
  "requires_operator_review",
];

const telnyxNumberPurchaseOperationSchema = new mongoose.Schema(
  {
    /** Client/server stable key for idempotent retries (unique). */
    operationKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },

    channel: {
      type: String,
      enum: ["admin_buy", "user_purchase"],
      required: true,
      index: true,
    },

    /** Admin actor (admin_buy) or null for user self-serve. */
    actorAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },

    /** Intended PhoneNumber owner — server-trusted, never from untrusted client alone. */
    ownerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    /** Requested E.164 (needed for retrieve/recovery; redact in logs/API). */
    requestedE164: {
      type: String,
      required: true,
      index: true,
    },

    /** Telnyx number-order id — dedicated field, never copied into PhoneNumber.telnyxPhoneNumberId. */
    telnyxOrderId: {
      type: String,
      default: null,
      // sparse unique below; empty string must never be stored (normalize to null).
      index: true,
      set: (v) => {
        if (v == null) return null;
        const s = String(v).trim();
        return s ? s : null;
      },
    },

    /** Verified phone_numbers.id only (C4). Empty/whitespace coerced to null. */
    telnyxPhoneNumberResourceId: {
      type: String,
      default: null,
      index: true,
      set: (v) => {
        if (v == null) return null;
        const s = String(v).trim();
        return s ? s : null;
      },
      validate: {
        validator(v) {
          if (v == null) return true;
          if (typeof v !== "string") return false;
          // Reject whitespace-only that somehow bypassed the setter.
          return v.trim().length > 0 && v === v.trim();
        },
        message: "telnyxPhoneNumberResourceId must be null or a non-empty trimmed string",
      },
    },

    status: {
      type: String,
      enum: TELNYX_NUMBER_PURCHASE_STATUSES,
      default: "submitting",
      index: true,
    },

    /** provider_rejected | provider_uncertain | resource_pending | conflict | persist_failed | none */
    providerOutcome: {
      type: String,
      enum: [
        "none",
        "provider_rejected",
        "provider_accepted",
        "provider_uncertain",
        "resource_pending",
        "resource_verified",
        "conflict",
        "persist_failed",
      ],
      default: "none",
    },

    attemptCount: {
      type: Number,
      default: 0,
    },

    lastErrorCode: {
      type: String,
      default: null,
    },

    lastErrorDetail: {
      type: String,
      default: null,
    },

    reconciliationStatus: {
      type: String,
      enum: ["not_needed", "pending", "in_progress", "resolved", "blocked"],
      default: "not_needed",
      index: true,
    },

    phoneNumberDocId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PhoneNumber",
      default: null,
    },

    resourceIdSource: {
      type: String,
      default: null,
    },

    /** Soft processing lock for concurrent workers. */
    processingLockUntil: {
      type: Date,
      default: null,
    },

    processingOwner: {
      type: String,
      default: null,
    },

    /** Monotonic fencing for CAS updates. */
    version: {
      type: Number,
      default: 0,
    },

    completedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

telnyxNumberPurchaseOperationSchema.index(
  { telnyxOrderId: 1 },
  {
    unique: true,
    sparse: true,
    name: "telnyxOrderId_unique_isolation",
  }
);

/**
 * M8.1-C6.3: Do NOT register telnyxPhoneNumberResourceId_unique_active_isolation
 * via schema.index(). Mongoose autoIndex on connect would otherwise create/race
 * that unique partial index before the controlled migration CLI runs, and
 * syncIndexes could drop it if it were absent from the schema after a partial deploy.
 *
 * Sole creation/drop authority:
 *   backend/scripts/m81PurchaseResourceIdIndexMigrate.mjs
 * Spec:
 *   m81PurchaseResourceIdIndexMigration.js → NEW_RESOURCE_ID_INDEX_SPEC
 *   partial: {
 *     telnyxPhoneNumberResourceId: { $type:"string", $gt:"" },
 *     status: { $in: [non-completed statuses] }  // NOT $ne — unsupported by MongoDB partial indexes
 *   }
 *
 * Field-level `index: true` above remains a non-unique lookup index only.
 */

telnyxNumberPurchaseOperationSchema.index({ status: 1, updatedAt: 1 });
telnyxNumberPurchaseOperationSchema.index({
  ownerUserId: 1,
  requestedE164: 1,
  status: 1,
});

export default mongoose.model(
  "TelnyxNumberPurchaseOperation",
  telnyxNumberPurchaseOperationSchema
);
