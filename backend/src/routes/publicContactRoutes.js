/**
 * Public marketing contact / lead form (unauthenticated).
 * Distinct from authenticated CRM `/api/contacts` (Contact model).
 */
import express from "express";
import ContactRequest from "../models/ContactRequest.js";
import { createRateLimiter } from "../middleware/simpleRateLimit.js";
import { createAdminNotification } from "../services/adminNotificationService.js";

const router = express.Router();

const contactFormLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 20,
  message: "Too many contact submissions. Please try again later.",
});

function sanitizeText(value, max) {
  const s = String(value ?? "").trim();
  if (!s) return "";
  return s.slice(0, max);
}

/**
 * POST /api/contact
 * body: businessCategory, name, email, phone, businessDescription, serviceRequest, isUrgent
 */
router.post("/", contactFormLimiter, async (req, res) => {
  try {
    const name = sanitizeText(req.body?.name, 200);
    const email = sanitizeText(req.body?.email, 320).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 40);
    const businessCategory = sanitizeText(req.body?.businessCategory, 120);
    const businessDescription = sanitizeText(req.body?.businessDescription, 4000);
    const serviceRequest = sanitizeText(req.body?.serviceRequest, 4000);
    const isUrgent = req.body?.isUrgent === true || req.body?.isUrgent === "true";

    if (!name || !email) {
      return res.status(400).json({
        success: false,
        error: "Name and email are required",
      });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        error: "A valid email is required",
      });
    }

    const lead = await ContactRequest.create({
      name,
      email,
      phone,
      businessCategory,
      businessDescription,
      serviceRequest,
      isUrgent,
    });

    // Best-effort admin bell; never block the public form response.
    setImmediate(() => {
      createAdminNotification({
        type: "support",
        title: "New public contact request",
        message: `${email} submitted the contact form`,
        sourceModel: "ContactRequest",
        sourceId: lead._id,
        dedupeKey: `contact_request:${lead._id}`,
        data: {
          contactRequestId: String(lead._id),
          email,
          isUrgent,
        },
      }).catch((notifyErr) => {
        console.warn(
          "[public-contact] admin notification failed:",
          notifyErr?.message || notifyErr
        );
      });
    });

    return res.status(201).json({
      success: true,
      message: "Contact request submitted",
      id: lead._id,
    });
  } catch (err) {
    console.error("[public-contact] POST failed:", err?.message || err);
    return res.status(500).json({
      success: false,
      error: "Failed to submit contact request",
    });
  }
});

export default router;
