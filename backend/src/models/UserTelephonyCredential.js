import mongoose from "mongoose";

/**
 * M8.1-A: Server-managed per-user Telnyx telephony credential binding.
 * Stores provider credential id + non-secret SIP username only — never API keys
 * or the legacy shared Credential Connection password.
 */
const userTelephonyCredentialSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },

    /** Telnyx telephony credential resource id (used to mint JWTs). */
    telnyxCredentialId: {
      type: String,
      default: null,
    },

    /** Telnyx-generated SIP username (gencred…); metadata only. */
    sipUsername: {
      type: String,
      default: null,
    },

    /** Credential Connection id the telephony credential was created under. */
    connectionId: {
      type: String,
      default: null,
    },

    status: {
      type: String,
      enum: ["pending", "ready", "failed", "revoked"],
      default: "pending",
      index: true,
    },

    lastError: {
      type: String,
      default: null,
    },

    /** Soft lock so concurrent /token callers do not double-create at Telnyx. */
    provisionLockUntil: {
      type: Date,
      default: null,
    },

    provisionedAt: {
      type: Date,
      default: null,
    },

    lastMintedAt: {
      type: Date,
      default: null,
    },

    revokedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

userTelephonyCredentialSchema.index(
  { telnyxCredentialId: 1 },
  {
    unique: true,
    sparse: true,
    name: "telnyxCredentialId_unique_isolation",
  }
);

export default mongoose.model(
  "UserTelephonyCredential",
  userTelephonyCredentialSchema
);
