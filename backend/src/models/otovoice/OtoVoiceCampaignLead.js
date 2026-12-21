import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceCampaignLeadSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCampaign", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    phone: { type: String, required: true, trim: true, index: true },
    firstName: { type: String, default: "" },
    company: { type: String, default: "" },
    email: { type: String, default: "" },
    timezone: { type: String, default: "" },
    customVars: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ["queued", "calling", "completed", "booked", "voicemail", "no_answer", "busy", "failed", "dnc"], default: "queued", index: true },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now, index: true },
    leaseExpiresAt: { type: Date, default: null },
    workerId: { type: String, default: "" },
    lastCallId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCall" },
    outcome: { type: String, default: "" },
    lastError: { type: String, default: "" },
    lastDialedAt: { type: Date },
  },
  { collection: "otovoice_campaign_leads", timestamps: true }
);

OtoVoiceCampaignLeadSchema.index({ campaignId: 1, phone: 1 }, { unique: true });

export const OtoVoiceCampaignLead =
  models.OtoVoiceCampaignLead || model("OtoVoiceCampaignLead", OtoVoiceCampaignLeadSchema);
export default OtoVoiceCampaignLead;
