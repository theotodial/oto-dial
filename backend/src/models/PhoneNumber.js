import mongoose from "mongoose";

const phoneNumberSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },

    phoneNumber: {
      type: String,
      required: true,
      unique: true,
      index: true
    },

    status: {
      type: String,
      enum: ["active", "released", "pending_order", "orphan_quarantine"],
      default: "active"
    },

    isActive: {
      type: Boolean,
      default: true,
      index: true
    },

    telnyxPhoneNumberId: {
      type: String,
      required: true,
      default: "pending"
    },

    messagingProfileId: {
      type: String,
      default: null
    },

    numberType: {
      type: String,
      enum: ["local", "toll_free", "unknown"],
      default: "unknown"
    },

    smsVerificationStatus: {
      type: String,
      enum: ["verified", "pending", "unverified", "rejected"],
      default: "unverified",
      index: true
    },

    smsVerificationReason: { type: String, default: null },
    tollFreeVerificationId: { type: String, default: null },
    reservedInternal: { type: Boolean, default: false },
    lastSmsCarrierError: { type: String, default: null },
    lastSmsCarrierErrorAt: { type: Date, default: null },

    // Set when the number is released (admin release, or reconcile found it gone from Telnyx)
    releasedAt: { type: Date, default: null },
    releasedReason: { type: String, default: null },

    // Region information from Telnyx
    country: {
      type: String,
      default: "United States"
    },

    // Country metadata for global support
    countryCode: {
      type: String,
      default: "US"
    },

    countryName: {
      type: String,
      default: "United States"
    },

    iso2: {
      type: String,
      default: "US"
    },

    lockedCountry: {
      type: Boolean,
      default: false
    },

    state: {
      type: String,
      default: null
    },

    city: {
      type: String,
      default: null
    },

    regionInformation: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },

    // Enhanced cost tracking
    monthlyCost: {
      type: Number,
      default: 0
    },

    oneTimeFees: {
      type: Number,
      default: 0
    },

    carrierGroup: {
      type: String,
      default: null
    },

    extraFees: {
      type: Number,
      default: 0
    },

    purchaseDate: {
      type: Date,
      default: Date.now
    },

    // Cost sync tracking
    costPending: {
      type: Boolean,
      default: false
    },

    costSyncError: {
      type: String,
      default: null
    },

    costSyncedAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

phoneNumberSchema.index({ userId: 1, status: 1 });
phoneNumberSchema.index({ phoneNumber: 1 }, { unique: true, name: "phoneNumber_unique_isolation" });

phoneNumberSchema.pre("save", function syncStatusAndActive(next) {
  if (this.isModified("status") && !this.isModified("isActive")) {
    this.isActive = this.status === "active";
  } else if (this.isModified("isActive") && !this.isModified("status")) {
    this.status = this.isActive ? "active" : "released";
  }
  next();
});

export default mongoose.model("PhoneNumber", phoneNumberSchema);
