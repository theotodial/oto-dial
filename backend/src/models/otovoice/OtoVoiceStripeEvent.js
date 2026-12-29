import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

/** Processed Stripe webhook events for OTO Voice billing (unique by event id = idempotency). */
const OtoVoiceStripeEventSchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    type: { type: String, default: "" },
    status: { type: String, enum: ["processing", "processed", "ignored"], default: "processing" },
    userId: { type: String, default: "" },
    note: { type: String, default: "" },
  },
  { collection: "otovoice_stripe_events", timestamps: true }
);

export const OtoVoiceStripeEvent = models.OtoVoiceStripeEvent || model("OtoVoiceStripeEvent", OtoVoiceStripeEventSchema);
export default OtoVoiceStripeEvent;
