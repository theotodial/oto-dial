import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceAgentSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    language: { type: String, default: "en-US" },
    firstMessage: { type: String, default: "" },
    voice: { type: String, default: "en-US-AriaNeural" },
    systemPrompt: { type: String, default: "" },
    variables: [{ type: String }],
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

