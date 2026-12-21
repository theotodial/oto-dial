import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceCampaignSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent", required: true },
    status: { type: String, enum: ["draft", "running", "paused", "stopped", "completed"], default: "draft", index: true },
    simulateMode: { type: Boolean, default: true },
    callingWindow: {
      startTime: { type: String, default: "08:30" },
      endTime: { type: String, default: "19:30" },
      daysOfWeek: { type: [Number], default: [1, 2, 3, 4, 5] },
    },
    maxConcurrency: { type: Number, default: 1, min: 1, max: 2 },
    retryConfig: {
      maxAttempts: { type: Number, default: 2, min: 0, max: 5 },
      delayMinutes: { type: Number, default: 240 },
      nextDay: { type: Boolean, default: false },
      retryOn: { type: [String], default: ["no_answer", "busy", "voicemail"] },
    },
    startedAt: { type: Date },
    pausedAt: { type: Date },
    stoppedAt: { type: Date },
    completedAt: { type: Date },
  },
  { collection: "otovoice_campaigns", timestamps: true }
);

export const OtoVoiceCampaign =
  models.OtoVoiceCampaign || model("OtoVoiceCampaign", OtoVoiceCampaignSchema);
export default OtoVoiceCampaign;
