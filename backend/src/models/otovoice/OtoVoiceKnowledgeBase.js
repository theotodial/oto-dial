import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceKnowledgeBaseSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    sources: [
      {
        type: { type: String, enum: ["pdf", "txt", "md", "faq", "url"], required: true },
        title: { type: String },
        url: { type: String },
        filename: { type: String },
        contentLength: { type: Number },
        chunkCount: { type: Number, default: 0 },
        lastSyncedAt: { type: Date },
        status: { type: String, default: "ready" },
        error: { type: String, default: "" },
      },
    ],
    chunkCount: { type: Number, default: 0 },
    status: { type: String, default: "ready" },
  },
  { collection: "otovoice_knowledge_bases", timestamps: true }
);

export const OtoVoiceKnowledgeBase =
  models.OtoVoiceKnowledgeBase ||
  model("OtoVoiceKnowledgeBase", OtoVoiceKnowledgeBaseSchema);
export default OtoVoiceKnowledgeBase;
