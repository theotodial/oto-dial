import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceAgentSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    language: { type: String, default: "en-US" },
    callType: {
      type: String,
      enum: ["inbound", "outbound", "appointment_setter", "support", "custom"],
      default: "appointment_setter",
    },
    firstMessage: { type: String, default: "" },
    voice: { type: String, default: "en-US-AriaNeural" },
    systemPrompt: { type: String, default: "" },
    variables: [{ type: String }],
    tools: {
      calendar: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
    },
    postCall: {
      autoAnalyze: { type: Boolean, default: true },
      sendFollowUpEmail: { type: Boolean, default: false },
      webhookUrl: { type: String, default: "" },
    },
    silenceThresholdMs: { type: Number, default: 500 },
    bargeIn: { type: Boolean, default: true },
    maxDurationMinutes: { type: Number, default: 5 },
    amdEnabled: { type: Boolean, default: false },
    comfortNoise: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { collection: "otovoice_agents", timestamps: true }
);

export const OtoVoiceAgent = models.OtoVoiceAgent || model("OtoVoiceAgent", OtoVoiceAgentSchema);
export default OtoVoiceAgent;
