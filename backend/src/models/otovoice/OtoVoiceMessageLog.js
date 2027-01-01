import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

/** SMS / email activity for OTO Voice follow-ups. Isolated from the OTO DIAL Sms collection. */
const OtoVoiceMessageLogSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    followUpId: { type: Schema.Types.ObjectId, ref: "OtoVoiceFollowUp", default: null, index: true },
    callId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCall", default: null },
    channel: { type: String, enum: ["sms", "email"], required: true, index: true },
    direction: { type: String, enum: ["outbound", "inbound"], default: "outbound" },
    to: { type: String, default: "" },
    from: { type: String, default: "" },
    subject: { type: String, default: "" },
    body: { type: String, default: "" },
    status: { type: String, default: "queued" },
    providerId: { type: String, default: "", index: true },
    events: { type: [Schema.Types.Mixed], default: [] },
    error: { type: String, default: "" },
  },
  { collection: "otovoice_message_logs", timestamps: true }
);

OtoVoiceMessageLogSchema.index({ userId: 1, createdAt: -1 });

export const OtoVoiceMessageLog = models.OtoVoiceMessageLog || model("OtoVoiceMessageLog", OtoVoiceMessageLogSchema);
export default OtoVoiceMessageLog;
