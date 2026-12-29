import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceUsageLogSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    callId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCall" },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent" },
    mode: { type: String, default: "" },
    rawSeconds: { type: Number, default: 0 },
    billedMinutes: { type: Number, default: 0 },
    ratePerMinuteUsd: { type: Number, default: 0 },
    amountUsd: { type: Number, default: 0 },
    tier: { type: String, default: "" },
    includedMinutesUsed: { type: Number, default: 0 },
    providerBreakdown: { type: Schema.Types.Mixed },
  },
  { collection: "otovoice_usage_logs", timestamps: true }
);

export const OtoVoiceUsageLog = models.OtoVoiceUsageLog || model("OtoVoiceUsageLog", OtoVoiceUsageLogSchema);
export default OtoVoiceUsageLog;

