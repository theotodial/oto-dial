import mongoose from "mongoose";

/**
 * Server-side session authority for gated cookie-session auth.
 * Not activated for production cutover by default.
 */
const authSessionSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    roleFamily: {
      type: String,
      enum: ["user", "admin", "affiliate"],
      required: true,
      index: true,
    },
    csrfSecret: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokeReason: { type: String, default: null },
    rotatedFrom: { type: String, default: null },
    userAgentHash: { type: String, default: null },
    ipHash: { type: String, default: null },
  },
  { timestamps: true }
);

authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.AuthSession ||
  mongoose.model("AuthSession", authSessionSchema);
