import mongoose from "mongoose";
import { mongoPerformancePlugin } from "../utils/mongoPerformancePlugin.js";

/**
 * Durable admin operation audit (M4).
 * Unique operationId scopes a single deliberate admin action (retries share the same id).
 */
const adminAuditLogSchema = new mongoose.Schema(
  {
    operationId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      maxlength: 64,
    },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    actionType: {
      type: String,
      required: true,
      enum: [
        "subscription_assign",
        "subscription_change_plan",
        "subscription_load_entitlements",
      ],
      index: true,
    },
    reason: {
      type: String,
      required: true,
      maxlength: 500,
    },
    status: {
      type: String,
      enum: ["completed", "failed"],
      default: "completed",
      index: true,
    },
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Plan",
      default: null,
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Subscription",
      default: null,
    },
    before: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    after: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    creditGrant: {
      amount: { type: Number, default: 0 },
      balanceBefore: { type: Number, default: null },
      balanceAfter: { type: Number, default: null },
      idempotencyKey: { type: String, default: null },
      ledgerId: { type: mongoose.Schema.Types.ObjectId, ref: "CreditLedger", default: null },
    },
    entitlements: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    requestMeta: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

adminAuditLogSchema.index({ targetUserId: 1, createdAt: -1 });
adminAuditLogSchema.index({ adminId: 1, createdAt: -1 });
adminAuditLogSchema.index({ actionType: 1, createdAt: -1 });

adminAuditLogSchema.plugin(mongoPerformancePlugin, { label: "admin_audit_log" });

export default mongoose.model("AdminAuditLog", adminAuditLogSchema);
