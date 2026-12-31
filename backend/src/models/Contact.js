import mongoose from "mongoose";
import { mongoPerformancePlugin } from "../utils/mongoPerformancePlugin.js";

const contactSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    name: {
      type: String,
      required: true
    },
    phoneNumber: {
      type: String,
      required: true
    },
    email: {
      type: String,
      default: ""
    },
    notes: {
      type: String,
      default: ""
    },
    labels: {
      type: [String],
      default: [],
    },
    leadScore: {
      type: Number,
      default: 0,
      min: 0,
    },
    pipelineStage: {
      type: String,
      enum: ["new", "contacted", "qualified", "closed"],
      default: "new",
    },
    // ---- OTO DIAL leads (import, assignment, callbacks). All optional; old contacts are unaffected.
    productInterest: { type: String, default: undefined, maxlength: 200 },
    city: { type: String, default: undefined, maxlength: 120 },
    state: { type: String, default: undefined, maxlength: 120 },
    /** IANA zone override; otherwise derived from the area code. */
    timezone: { type: String, default: undefined, maxlength: 64 },
    customFields: { type: Map, of: String, default: undefined },
    /** Team member (or the account owner) this lead is assigned to. Always within the same account. */
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    source: { type: String, default: undefined, maxlength: 40 },
    importBatchId: { type: String, default: undefined },
    importedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: undefined },
    lastCallAt: { type: Date, default: undefined },
  },
  { timestamps: true }
);

// Ensure unique phone number per user
contactSchema.index({ userId: 1, phoneNumber: 1 }, { unique: true });
contactSchema.index({ userId: 1, name: 1 });
contactSchema.index({ userId: 1, assignedTo: 1, createdAt: -1 });
contactSchema.plugin(mongoPerformancePlugin, { label: "contacts" });

export default mongoose.model("Contact", contactSchema);
