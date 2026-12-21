import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceContactSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    phone: { type: String, required: true, trim: true, index: true },
    name: { type: String, default: "" },
    company: { type: String, default: "" },
    email: { type: String, default: "" },
    timezone: { type: String, default: "" },
    callCount: { type: Number, default: 0 },
    lastCallAt: { type: Date },
    lastOutcome: { type: String, default: "" },
    summary: { type: String, default: "" },
    keyFacts: { type: [String], default: [] },
    objections: { type: [String], default: [] },
    nextBestAction: { type: String, default: "" },
    dnc: { type: Boolean, default: false, index: true },
    dncAt: { type: Date },
    dncReason: { type: String, default: "" },
  },
  { collection: "otovoice_contacts", timestamps: true }
);

OtoVoiceContactSchema.index({ userId: 1, workspaceId: 1, phone: 1 }, { unique: true });

export const OtoVoiceContact =
  models.OtoVoiceContact || model("OtoVoiceContact", OtoVoiceContactSchema);
export default OtoVoiceContact;
