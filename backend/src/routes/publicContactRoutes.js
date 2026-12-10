/**
 * Public marketing contact / lead form (unauthenticated) — POST /api/contact.
 * Creates a SupportTicket so the submission shows up in Admin > Support.
 * Accepts `phone` (what the web form sends) and `phoneNumber` (alias).
 * Distinct from the authenticated CRM `/api/contacts` (Contact model).
 */
import express from "express";
import jwt from "jsonwebtoken";
import SupportTicket from "../models/SupportTicket.js";
import User from "../models/User.js";
import { createRateLimiter } from "../middleware/simpleRateLimit.js";
import { createAdminNotification } from "../services/adminNotificationService.js";

const router = express.Router();

const contactFormLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 10,
  message: "Too many contact submissions. Please try again later.",
});

const clean = (value, max) => String(value ?? "").trim().slice(0, max);

async function optionalUserId(req) {
  const h = req.headers.authorization;
  if (!h || !h.startsWith("Bearer ") || !process.env.JWT_SECRET) return null;
  try {
    const decoded = jwt.verify(h.split(" ")[1], process.env.JWT_SECRET);
    if (!decoded?.userId || !/^[a-f0-9]{24}$/i.test(String(decoded.userId))) return null;
    const u = await User.findById(decoded.userId).select("_id").lean();
    return u?._id || null;
  } catch {
    return null;
  }
}

router.post("/", contactFormLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    // Honeypot (hidden field; bots fill it). Pretend success, store nothing.
    if (clean(b.website, 200) || clean(b.company_url, 200)) {
      return res.status(201).json({ success: true, message: "Contact request submitted" });
    }
    const name = clean(b.name, 200);
    const email = clean(b.email, 320).toLowerCase();
    const phone = clean(b.phone ?? b.phoneNumber, 40);
    const businessCategory = clean(b.businessCategory, 120);
    const businessDescription = clean(b.businessDescription, 4000);
    const serviceRequest = clean(b.serviceRequest, 4000);
    const isUrgent = b.isUrgent === true || b.isUrgent === "true";

    if (!name) return res.status(400).json({ success: false, error: "Name is required" });
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: "A valid email is required" });
    }
    if (!serviceRequest && !businessDescription) {
      return res.status(400).json({ success: false, error: "Please describe your request" });
    }

    const messageParts = [];
    if (serviceRequest) messageParts.push(serviceRequest);
    if (businessDescription) messageParts.push(`Business: ${businessDescription}`);
    if (phone) messageParts.push(`Phone: ${phone}`);

    const ticket = await SupportTicket.create({
      user: await optionalUserId(req),
      name,
      email,
      phone,
      subject: `Contact form${businessCategory ? ` · ${businessCategory}` : ""}${isUrgent ? " · URGENT" : ""}`,
      issueType: "general",
      message: messageParts.join("\n\n"),
      priority: isUrgent ? "urgent" : "medium",
      businessCategory,
      businessDescription,
      serviceRequest,
      isUrgent,
      replies: [],
    });

    setImmediate(() => {
      createAdminNotification({
        type: "support",
        title: isUrgent ? "New URGENT contact request" : "New contact request",
        message: `${email} submitted the contact form`,
        sourceModel: "SupportTicket",
        sourceId: ticket._id,
        dedupeKey: `contact_form:${ticket._id}`,
        data: { ticketId: String(ticket._id), email, isUrgent },
      }).catch((e) => console.warn("[public-contact] admin notification failed:", e?.message || e));
    });

    return res.status(201).json({
      success: true,
      message: "Contact request submitted",
      id: ticket._id,
      ticket: { id: ticket._id },
    });
  } catch (err) {
    console.error("[public-contact] POST failed:", err?.message || err);
    return res.status(500).json({ success: false, error: "Failed to submit contact request" });
  }
});

export default router;
