import mongoose from "mongoose";

/**
 * H11 — Durable outbox when Redis Streams cannot accept a user-socket revoke.
 * Narrow security redrive only; not a generic job framework.
 */
const userSocketRevokeOutboxSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    reason: {
      type: String,
      default: "authz_change",
    },
    status: {
      type: String,
      enum: ["pending", "recorded", "failed"],
      default: "pending",
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    lastError: {
      type: String,
      default: null,
    },
    streamEntryId: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

userSocketRevokeOutboxSchema.index({ status: 1, createdAt: 1 });

export default mongoose.models.UserSocketRevokeOutbox ||
  mongoose.model("UserSocketRevokeOutbox", userSocketRevokeOutboxSchema);
