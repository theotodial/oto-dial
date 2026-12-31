import express from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import Call from "../models/Call.js";

const router = express.Router();

/**
 * POST /api/dialer/funnel/first-call
 * Additive analytics helper for the OTO DIAL "first_call" event.
 * Claims a per-user flag exactly once when the user has at least one successful
 * (answered or connected) outbound or inbound OTO DIAL call.
 * Returns { first: true } only to the first claim, and only if that first successful
 * call happened after FEATURE_START (existing customers are claimed silently).
 */
const FEATURE_START = new Date(process.env.OTODIAL_FIRST_CALL_SINCE || "2026-12-31T19:00:00.000Z");

router.post("/first-call", async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id || req.userId;
    if (!userId || !mongoose.isValidObjectId(userId)) return res.status(401).json({ error: "unauthorized" });
    const existing = await User.findById(userId).select("otodialFirstCallAt").lean();
    if (!existing) return res.status(401).json({ error: "unauthorized" });
    if (existing.otodialFirstCallAt) return res.json({ first: false, already: true });
    const successFilter = {
      user: userId,
      $or: [
        { callAnsweredAt: { $ne: null } },
        { durationSeconds: { $gt: 0 } },
        { status: { $in: ["answered", "in-progress"] } },
      ],
    };
    const firstCall = await Call.findOne(successFilter).sort({ createdAt: 1 }).select("createdAt direction").lean();
    if (!firstCall) return res.json({ first: false, already: false });
    const claimed = await User.findOneAndUpdate(
      { _id: userId, $or: [{ otodialFirstCallAt: null }, { otodialFirstCallAt: { $exists: false } }] },
      { $set: { otodialFirstCallAt: new Date() } },
      { new: true }
    ).select("_id").lean();
    if (!claimed) return res.json({ first: false, already: true });
    const isNew = new Date(firstCall.createdAt) >= FEATURE_START;
    return res.json({ first: isNew, already: !isNew, direction: firstCall.direction || "outbound" });
  } catch (e) {
    return res.status(500).json({ error: "first_call_check_failed" });
  }
});

export default router;
