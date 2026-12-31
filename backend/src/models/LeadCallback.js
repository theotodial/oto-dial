import mongoose from "mongoose";

/** Scheduled callback for an OTO DIAL lead or a number from call history (per account). */
const leadCallbackSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", default: null },
    phoneNumber: { type: String, required: true },
    name: { type: String, default: "", maxlength: 120 },
    scheduledAt: { type: Date, required: true },
    timezone: { type: String, default: null, maxlength: 64 },
    note: { type: String, default: "", maxlength: 2000 },
    status: { type: String, enum: ["pending", "done", "canceled"], default: "pending" },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    callId: { type: mongoose.Schema.Types.ObjectId, ref: "Call", default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "lead_callbacks" }
);
leadCallbackSchema.index({ userId: 1, status: 1, scheduledAt: 1 });
leadCallbackSchema.index({ userId: 1, assignedTo: 1, status: 1, scheduledAt: 1 });
leadCallbackSchema.index({ userId: 1, contactId: 1, scheduledAt: -1 });

export default mongoose.models.LeadCallback || mongoose.model("LeadCallback", leadCallbackSchema);
