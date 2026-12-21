import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceApiKeySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    label: { type: String, default: "Default Workspace Key" },
    keyPrefix: { type: String, required: true },
    keyHash: { type: String, required: true, unique: true, index: true },
    active: { type: Boolean, default: true },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date },
  },
  { collection: "otovoice_api_keys", timestamps: true }
);

export const OtoVoiceApiKey =
  models.OtoVoiceApiKey || model("OtoVoiceApiKey", OtoVoiceApiKeySchema);
export default OtoVoiceApiKey;
