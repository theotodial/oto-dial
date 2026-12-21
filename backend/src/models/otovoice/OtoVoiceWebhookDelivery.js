import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceWebhookDeliverySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    callId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCall" },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent" },
    event: { type: String, default: "call.completed" },
    url: { type: String, required: true },
    status: { type: String, enum: ["pending", "delivered", "failed"], default: "pending" },
    attempts: { type: Number, default: 0 },
    lastHttpStatus: { type: Number, default: 0 },
    lastError: { type: String, default: "" },
    signature: { type: String, default: "" },
    payload: { type: Schema.Types.Mixed },
    deliveredAt: { type: Date },
  },
  { collection: "otovoice_webhook_deliveries", timestamps: true }
);

export const OtoVoiceWebhookDelivery =
  models.OtoVoiceWebhookDelivery || model("OtoVoiceWebhookDelivery", OtoVoiceWebhookDeliverySchema);
export default OtoVoiceWebhookDelivery;
