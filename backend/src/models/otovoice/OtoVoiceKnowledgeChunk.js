import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceKnowledgeChunkSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    kbId: { type: Schema.Types.ObjectId, ref: "OtoVoiceKnowledgeBase", required: true, index: true },
    sourceId: { type: String, default: "" },
    sourceTitle: { type: String, default: "" },
    sourceType: { type: String, default: "txt" },
    chunkIndex: { type: Number, default: 0 },
    text: { type: String, required: true },
    tokens: { type: [String], default: [] },
    tokenCount: { type: Number, default: 0 },
    tf: { type: Schema.Types.Mixed, default: {} },
    vector: { type: [Number], default: [] },
  },
  { collection: "otovoice_knowledge_chunks", timestamps: true }
);

export const OtoVoiceKnowledgeChunk =
  models.OtoVoiceKnowledgeChunk ||
  model("OtoVoiceKnowledgeChunk", OtoVoiceKnowledgeChunkSchema);
export default OtoVoiceKnowledgeChunk;
