import mongoose from "mongoose";

const adminAuditLogSchema = new mongoose.Schema(
  {
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    product: { type: String, enum: ["otodial", "otovoice"], required: true, index: true },
    action: { type: String, required: true, index: true },
    amountUsd: { type: Number, default: 0 },
    stripeInvoiceId: { type: String, default: "" },
    stripeCustomerId: { type: String, default: "" },
    reason: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { collection: "admin_audit_logs", timestamps: { createdAt: true, updatedAt: false } }
);

adminAuditLogSchema.index({ targetUserId: 1, createdAt: -1 });
adminAuditLogSchema.index({ adminId: 1, createdAt: -1 });

adminAuditLogSchema.pre(["updateOne", "updateMany", "findOneAndUpdate", "deleteOne", "deleteMany"], function blockMutation() {
  throw new Error("admin_audit_logs is immutable");
});

export default mongoose.models.AdminAuditLog || mongoose.model("AdminAuditLog", adminAuditLogSchema);
