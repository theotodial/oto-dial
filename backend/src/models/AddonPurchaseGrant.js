import mongoose from "mongoose";

/**
 * D52 — Durable add-on purchase grant ledger.
 *
 * Uniqueness is keyed by Stripe checkout session + add-on identity so
 * webhook retries / concurrent workers cannot grant minutes or SMS twice.
 * Credit packs continue to use CreditLedger as economic truth; this
 * collection may also record credit grants for cross-type audit when used.
 */
const addonPurchaseGrantSchema = new mongoose.Schema(
  {
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      // unique implies index — do not also set index:true (duplicate definition warning)
      maxlength: 200,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Subscription",
      required: true,
      index: true,
    },
    checkoutSessionId: {
      type: String,
      required: true,
      index: true,
    },
    addonId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AddonPlan",
      required: true,
    },
    addonType: {
      type: String,
      enum: ["minutes", "sms", "credits"],
      required: true,
      index: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: ["completed", "refunded"],
      default: "completed",
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    createdAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    versionKey: false,
  }
);

addonPurchaseGrantSchema.index({ userId: 1, createdAt: -1 });
addonPurchaseGrantSchema.index({ checkoutSessionId: 1, addonId: 1 });

export default mongoose.model("AddonPurchaseGrant", addonPurchaseGrantSchema);
