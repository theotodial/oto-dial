import mongoose from "mongoose";

/**
 * Pre-send SMS hold for fair-use plans: segments are taken up front (Super included segments first,
 * then wallet at $0.02/segment), refunded if the send fails, and trued-up to Telnyx's reported parts.
 */
const dialerSmsHoldSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    subscriptionId: { type: mongoose.Schema.Types.ObjectId, ref: "Subscription", default: null },
    planKey: { type: String, default: null },
    status: { type: String, enum: ["pending", "held", "settled", "released"], default: "pending" },
    parts: { type: Number, default: 0 },
    fromIncluded: { type: Number, default: 0 },
    walletMills: { type: Number, default: 0 },
    finalParts: { type: Number, default: null },
    encoding: { type: String, default: null },
    smsId: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, collection: "dialer_sms_holds" }
);

export default mongoose.models.DialerSmsHold || mongoose.model("DialerSmsHold", dialerSmsHoldSchema);
