import mongoose from "mongoose";

const numberProvisioningLockSchema = new mongoose.Schema(
  {
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
    },
    phoneNumber: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["pending_order", "completed", "rolled_back", "orphan_quarantine"],
      default: "pending_order",
      index: true,
    },
    telnyxPhoneNumberId: {
      type: String,
      default: null,
    },
    error: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

numberProvisioningLockSchema.index(
  { tenantId: 1 },
  {
    unique: true,
    name: "tenant_pending_order_lock",
    partialFilterExpression: { status: "pending_order" },
  }
);

numberProvisioningLockSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, name: "tenant_idempotency_lock" }
);

export default mongoose.model("NumberProvisioningLock", numberProvisioningLockSchema);
