/** Public endpoints for accepting an OTO DIAL team invite (token from the invite link). */
import express from "express";
import { createRateLimiter } from "../middleware/simpleRateLimit.js";
import { acceptInvite, previewInvite } from "../services/dialerTeamService.js";

const router = express.Router();
const limiter = createRateLimiter({ windowMs: 15 * 60000, max: 30, message: "Too many attempts. Try again later." });

router.get("/invite", limiter, async (req, res) => {
  try {
    const invite = await previewInvite(String(req.query.token || ""));
    if (!invite) return res.status(410).json({ success: false, code: "INVITE_EXPIRED", error: "This invite link is invalid or has expired." });
    res.json({ success: true, invite });
  } catch (err) {
    res.status(500).json({ success: false, error: "Could not load the invite." });
  }
});

router.post("/accept", limiter, async (req, res) => {
  try {
    const out = await acceptInvite({ token: req.body?.token, password: req.body?.password, name: req.body?.name });
    res.json({ success: true, email: out.email });
  } catch (err) {
    res.status(Number(err?.status) || 500).json({ success: false, code: err?.code || "ERROR", error: err?.status ? err.message : "Could not accept the invite." });
  }
});

export default router;
