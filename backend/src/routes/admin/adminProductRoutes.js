import express from "express";
import requireAdmin from "../../middleware/requireAdmin.js";
import {
  assignDialerPlan,
  assignOtoVoicePlan,
  creditDialerWallet,
  creditOtoVoiceWallet,
  getAdminProductSnapshot,
  grantDialerTrial,
  grantOtoVoiceTrial,
  listAuditLogs,
  releaseAdminNumber,
  setDialerAccess,
  setDialerAutoRenew,
  setOtoVoiceAccess,
  setOtoVoiceAutoRenew,
  setOtoVoiceNumberLimit,
} from "../../services/adminProductControlService.js";

const router = express.Router();

function adminId(req) {
  return req.user?._id || req.userId;
}

function sendErr(res, err) {
  const status = err.status || 500;
  return res.status(status).json({ success: false, error: err.message || "Admin action failed" });
}

router.get("/products/:userId", requireAdmin, async (req, res) => {
  try {
    const snapshot = await getAdminProductSnapshot(req.params.userId);
    res.json({ success: true, ...snapshot });
  } catch (err) {
    sendErr(res, err);
  }
});

router.get("/products/:userId/audit", requireAdmin, async (req, res) => {
  try {
    const audit = await listAuditLogs(req.params.userId, req.query.limit);
    res.json({ success: true, audit });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otodial/plan", requireAdmin, async (req, res) => {
  try {
    const result = await assignDialerPlan({
      adminId: adminId(req),
      userId: req.params.userId,
      planKey: String(req.body?.planKey || "").toLowerCase(),
      autoRenew: req.body?.autoRenew !== false,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otodial/trial", requireAdmin, async (req, res) => {
  try {
    const result = await grantDialerTrial({
      adminId: adminId(req),
      userId: req.params.userId,
      days: req.body?.days,
      planKey: req.body?.planKey,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otodial/auto-renew", requireAdmin, async (req, res) => {
  try {
    const result = await setDialerAutoRenew({
      adminId: adminId(req),
      userId: req.params.userId,
      autoRenew: Boolean(req.body?.autoRenew),
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otodial/wallet", requireAdmin, async (req, res) => {
  try {
    const result = await creditDialerWallet({
      adminId: adminId(req),
      userId: req.params.userId,
      amountUsd: req.body?.amountUsd,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otodial/access", requireAdmin, async (req, res) => {
  try {
    const result = await setDialerAccess({
      adminId: adminId(req),
      userId: req.params.userId,
      mode: req.body?.mode,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otovoice/plan", requireAdmin, async (req, res) => {
  try {
    const result = await assignOtoVoicePlan({
      adminId: adminId(req),
      userId: req.params.userId,
      planKey: String(req.body?.planKey || "").toLowerCase(),
      autoRenew: req.body?.autoRenew !== false,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otovoice/trial", requireAdmin, async (req, res) => {
  try {
    const result = await grantOtoVoiceTrial({
      adminId: adminId(req),
      userId: req.params.userId,
      days: req.body?.days,
      planKey: req.body?.planKey,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otovoice/auto-renew", requireAdmin, async (req, res) => {
  try {
    const result = await setOtoVoiceAutoRenew({
      adminId: adminId(req),
      userId: req.params.userId,
      autoRenew: Boolean(req.body?.autoRenew),
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otovoice/wallet", requireAdmin, async (req, res) => {
  try {
    const result = await creditOtoVoiceWallet({
      adminId: adminId(req),
      userId: req.params.userId,
      amountUsd: req.body?.amountUsd,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otovoice/access", requireAdmin, async (req, res) => {
  try {
    const result = await setOtoVoiceAccess({
      adminId: adminId(req),
      userId: req.params.userId,
      mode: req.body?.mode,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/otovoice/number-limit", requireAdmin, async (req, res) => {
  try {
    const result = await setOtoVoiceNumberLimit({
      adminId: adminId(req),
      userId: req.params.userId,
      limit: req.body?.limit,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

router.post("/products/:userId/numbers/release", requireAdmin, async (req, res) => {
  try {
    const result = await releaseAdminNumber({
      adminId: adminId(req),
      userId: req.params.userId,
      product: req.body?.product,
      numberId: req.body?.numberId,
      reason: req.body?.reason,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    sendErr(res, err);
  }
});

export default router;
