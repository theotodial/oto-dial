import mongoose from "mongoose";

/** Native app installs that can receive FCM call pushes (one row per FCM registration token). */
const mobileDeviceSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, enum: ["android", "ios"], default: "android" },
    appVersion: { type: String, default: null },
    deviceName: { type: String, default: null },
    lastSeenAt: { type: Date, default: Date.now },
    lastPushAt: { type: Date, default: null },
    lastPushError: { type: String, default: null },
    disabledAt: { type: Date, default: null },
  },
  { timestamps: true }
);

mobileDeviceSchema.index({ user: 1, disabledAt: 1 });

export default mongoose.models.MobileDevice || mongoose.model("MobileDevice", mobileDeviceSchema);
