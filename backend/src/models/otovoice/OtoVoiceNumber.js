import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Numbers bought inside OTO Voice (plan-included or $/mo add-on). The live number also gets a normal
 * PhoneNumber row so inbound AI answering, caller ID and Overview keep working unchanged.
 */
const OtoVoiceNumberSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    phoneNumber: { type: String, required: true, index: true },
    countryCode: { type: String, enum: ["US", "CA"], default: "US" },
    numberType: { type: String, enum: ["local", "toll_free"], default: "local" },
    source: { type: String, enum: ["plan", "addon"], required: true },
    status: { type: String, enum: ["pending_payment", "pending_order", "provisioning", "active", "failed", "released", "past_due", "orphan_quarantine"], default: "provisioning", index: true },
    region: { type: String, default: "" },
    telnyxOrderId: { type: String, default: "" },
    telnyxPhoneNumberId: { type: String, default: "" },
    connectionId: { type: String, default: "" },
    stripeSubscriptionId: { type: String, default: "", index: true },
    stripeCheckoutSessionId: { type: String, default: "" },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent", default: null },
    monthlyCostUsd: { type: Number, default: 0 },
    error: { type: String, default: "" },
    // Branded caller name (outbound CNAM listing, free on Telnyx, 12-72 h to propagate). Local numbers only.
    callerName: { type: String, default: "" },
    callerNameStatus: { type: String, enum: ["", "pending", "failed"], default: "" },
    callerNameUpdatedAt: { type: Date, default: null },
    activatedAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
  },
  { collection: "otovoice_numbers", timestamps: true }
);

export default mongoose.models.OtoVoiceNumber || mongoose.model("OtoVoiceNumber", OtoVoiceNumberSchema);
