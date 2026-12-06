/**
 * Native app (Android) endpoints. Mounted at /api/mobile behind authenticateUser.
 * Purely additive: nothing here is used by the web app.
 */
import express from "express";
import MobileDevice from "../models/MobileDevice.js";
import { isFcmConfigured } from "../services/push/fcmPushService.js";
import { declineInboundCallForUser, refreshPushFlagForUser } from "../services/freeswitch/fsTelephonyService.js";

const router = express.Router();

const cleanToken = (t) => {
  const s = String(t || "").trim();
  return s.length >= 20 && s.length <= 4096 && /^[\w:\-.]+$/.test(s) ? s : null;
};

/** GET /api/mobile/config — what the app can rely on. */
router.get("/config", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, push: isFcmConfigured() });
});

/** POST /api/mobile/devices { token, platform, appVersion, deviceName } — register / refresh an FCM token. */
router.post("/devices", async (req, res) => {
  try {
    const token = cleanToken(req.body?.token);
    if (!token) return res.status(400).json({ success: false, error: "invalid token" });
    const platform = req.body?.platform === "ios" ? "ios" : "android";
    // A token belongs to one install: re-point it to whoever is logged in now.
    await MobileDevice.findOneAndUpdate(
      { token },
      {
        $set: {
          user: req.userId,
          platform,
          appVersion: String(req.body?.appVersion || "").slice(0, 40) || null,
          deviceName: String(req.body?.deviceName || "").slice(0, 80) || null,
          lastSeenAt: new Date(),
          disabledAt: null,
          lastPushError: null,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    refreshPushFlagForUser(req.userId).catch(() => {});
    return res.json({ success: true, push: isFcmConfigured() });
  } catch (e) {
    console.error("[MOBILE] register device failed", e?.message);
    return res.status(500).json({ success: false, error: "Could not register device" });
  }
});

/** DELETE /api/mobile/devices { token } — on logout. */
router.delete("/devices", async (req, res) => {
  try {
    const token = cleanToken(req.body?.token);
    if (token) await MobileDevice.updateOne({ token, user: req.userId }, { $set: { disabledAt: new Date() } });
    refreshPushFlagForUser(req.userId).catch(() => {});
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ success: false });
  }
});

/** POST /api/mobile/calls/decline { uuid } — Decline tapped on the phone: reject the inbound call (all devices). */
router.post("/calls/decline", async (req, res) => {
  try {
    const uuid = String(req.body?.uuid || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(uuid)) return res.status(400).json({ success: false, error: "invalid uuid" });
    const r = await declineInboundCallForUser(uuid, req.userId);
    return res.status(r.ok ? 200 : r.status || 409).json({ success: r.ok, reason: r.reason || null });
  } catch (e) {
    return res.status(500).json({ success: false });
  }
});

export default router;
