import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const FOLLOWUP_STATUSES = [
  "needs_follow_up",
  "callback_scheduled",
  "sms_sent",
  "email_sent",
  "replied",
  "booked",
  "closed",
];

const OtoVoiceFollowUpSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    contactId: { type: Schema.Types.ObjectId, ref: "OtoVoiceContact", default: null },
    phone: { type: String, default: "", index: true },
    email: { type: String, default: "" },
    name: { type: String, default: "" },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent", default: null },
    agentName: { type: String, default: "" },
    lastCallId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCall", default: null },
    lastCallOutcome: { type: String, default: "" },
    lastCallAt: { type: Date },
    status: { type: String, enum: FOLLOWUP_STATUSES, default: "needs_follow_up", index: true },
    memo: { type: String, default: "" },
    callbackAt: { type: Date, default: null },
    bookingStatus: { type: String, default: "" },
    bookingEventId: { type: String, default: "" },
    bookingStart: { type: Date, default: null },
    smsSentCount: { type: Number, default: 0 },
    emailSentCount: { type: Number, default: 0 },
    lastSmsAt: { type: Date, default: null },
    lastEmailAt: { type: Date, default: null },
    lastReplyAt: { type: Date, default: null },
    missedTransfer: { type: Boolean, default: false },
    overdue: { type: Boolean, default: false },
  },
  { collection: "otovoice_followups", timestamps: true }
);

OtoVoiceFollowUpSchema.index({ userId: 1, phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: "string", $gt: "" } } });
OtoVoiceFollowUpSchema.index({ userId: 1, status: 1, updatedAt: -1 });
OtoVoiceFollowUpSchema.index({ userId: 1, callbackAt: 1 });

export const FOLLOWUP_STATUS_LIST = FOLLOWUP_STATUSES;
export const OtoVoiceFollowUp = models.OtoVoiceFollowUp || model("OtoVoiceFollowUp", OtoVoiceFollowUpSchema);
export default OtoVoiceFollowUp;
