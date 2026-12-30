import mongoose from "mongoose";

/** Append-only ledger for the OTO DIAL prepaid wallet. idempotencyKey makes every movement exactly-once. */
const dialerWalletLedgerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    actorUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    type: {
      type: String,
      enum: ["topup", "voice_overage", "sms", "sms_refund", "number_addon", "admin_adjust", "refund"],
      required: true,
    },
    status: { type: String, enum: ["pending", "applied"], default: "pending" },
    requestedMills: { type: Number, required: true },
    amountMills: { type: Number, default: 0 }, // signed: + credit, - debit (actually applied)
    shortfallMills: { type: Number, default: 0 }, // post-paid usage that the balance could not cover
    balanceAfterMills: { type: Number, default: null },
    idempotencyKey: { type: String, required: true, unique: true },
    description: { type: String, default: "" },
    meta: { type: Object, default: {} },
  },
  { timestamps: true, collection: "dialer_wallet_ledger" }
);
dialerWalletLedgerSchema.index({ userId: 1, createdAt: -1 });

export default mongoose.models.DialerWalletLedger ||
  mongoose.model("DialerWalletLedger", dialerWalletLedgerSchema);
