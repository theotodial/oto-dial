import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

// Self-learning knowledge gaps extracted after calls. Never live until the owner approves one.
const OtoVoiceKbSuggestionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent", required: true, index: true },
    callId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCall", default: null },
    kind: { type: String, enum: ["kb_update", "unanswered", "objection"], default: "kb_update" },
    question: { type: String, default: "" },
    answer: { type: String, default: "" },
    status: { type: String, enum: ["pending", "approved", "dismissed"], default: "pending", index: true },
    decidedAt: { type: Date, default: null },
  },
  { collection: "otovoice_kb_suggestions", timestamps: true }
);
OtoVoiceKbSuggestionSchema.index({ userId: 1, agentId: 1, status: 1, createdAt: -1 });

export const OtoVoiceKbSuggestion = models.OtoVoiceKbSuggestion || model("OtoVoiceKbSuggestion", OtoVoiceKbSuggestionSchema);
export default OtoVoiceKbSuggestion;
