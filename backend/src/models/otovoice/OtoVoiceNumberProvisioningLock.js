import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    idempotencyKey: { type: String, required: true },
    phoneNumber: { type: String, required: true },
    status: {
      type: String,
      enum: ["pending_order", "completed", "rolled_back", "orphan_quarantine"],
      default: "pending_order",
      index: true,
    },
    telnyxPhoneNumberId: { type: String, default: null },
    error: { type: String, default: null },
  },
  { collection: "otovoice_number_provisioning_locks", timestamps: true }
);

schema.index(
  { tenantId: 1 },
  { unique: true, name: "otovoice_tenant_pending_order_lock", partialFilterExpression: { status: "pending_order" } }
);
schema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true, name: "otovoice_tenant_idempotency_lock" });

export default mongoose.models.OtoVoiceNumberProvisioningLock ||
  mongoose.model("OtoVoiceNumberProvisioningLock", schema);
