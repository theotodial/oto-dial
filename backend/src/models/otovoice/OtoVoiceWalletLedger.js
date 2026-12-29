import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

/** Append-only money/minutes ledger for the OTO Voice wallet (signed amounts; negative = charge). */
const OtoVoiceWalletLedgerSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: { type: String, enum: ["topup", "call_usage", "sms_usage", "subscription_cycle", "subscription_change", "adjustment"], required: true },
    amountUsd: { type: Number, default: 0 },
    balanceAfterUsd: { type: Number, default: null },
    minutes: { type: Number, default: 0 },
    includedMinutesUsed: { type: Number, default: 0 },
    includedMinutesAfter: { type: Number, default: null },
    tier: { type: String, default: "" },
    rateUsd: { type: Number, default: 0 },
    plan: { type: String, default: "" },
    callId: { type: String, default: "" },
    stripeEventId: { type: String, default: "" },
    stripeObjectId: { type: String, default: "" },
    idempotencyKey: { type: String },
    note: { type: String, default: "" },
  },
  { collection: "otovoice_wallet_ledger", timestamps: true }
);
OtoVoiceWalletLedgerSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });
OtoVoiceWalletLedgerSchema.index({ userId: 1, createdAt: -1 });

export const OtoVoiceWalletLedger = models.OtoVoiceWalletLedger || model("OtoVoiceWalletLedger", OtoVoiceWalletLedgerSchema);
export default OtoVoiceWalletLedger;
