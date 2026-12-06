import express from "express";
import Contact from "../models/Contact.js";

const router = express.Router();

// This router is also mounted at the public /api/contact (no auth). Never touch req.user there.
router.use((req, res, next) => {
  if (!req.user?._id) return res.status(400).json({ success: false, error: "Sign in to manage contacts" });
  return next();
});

/**
 * GET /api/contacts
 * Get all contacts for the authenticated user
 */
router.get("/", async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const skip = (page - 1) * limit;

    const [contacts, total] = await Promise.all([
      Contact.find({ userId: req.user._id })
        .sort({ name: 1 })
        .select("-__v")
        .skip(skip)
        .limit(limit)
        .lean(),
      Contact.countDocuments({ userId: req.user._id })
    ]);

    return res.json({
      success: true,
      contacts,
      pagination: {
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    console.error("GET /contacts error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/**
 * GET /api/contacts/lookup?phone=
 * Resolve a saved contact by phone (digits) for CRM sidebar / chat context.
 */
router.get("/lookup", async (req, res) => {
  try {
    const raw = String(req.query.phone || "").trim();
    const digits = raw.replace(/\D/g, "");
    if (!digits || digits.length < 10) {
      return res.json({ success: true, contact: null });
    }
    let contact = await Contact.findOne({
      userId: req.user._id,
      phoneNumber: digits,
    })
      .select("-__v")
      .lean();
    if (!contact) {
      // Saved as "2068646336" vs looked up as "12068646336" (or the reverse).
      contact = await Contact.findOne({
        userId: req.user._id,
        phoneNumber: { $regex: `${digits.slice(-10)}$` },
      })
        .select("-__v")
        .lean();
    }
    return res.json({ success: true, contact: contact || null });
  } catch (err) {
    console.error("GET /contacts/lookup error:", err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

/**
 * POST /api/contacts
 * Create a new contact
 */
router.post("/", async (req, res) => {
  try {
    const { name, phoneNumber, email, notes, labels, pipelineStage, leadScore } = req.body;

    if (!name || !phoneNumber) {
      return res.status(400).json({ error: "Name and phone number are required" });
    }

    // Check if contact already exists
    const existing = await Contact.findOne({
      userId: req.user._id,
      phoneNumber: phoneNumber.replace(/\D/g, '') // Normalize phone number
    });

    if (existing) {
      return res.status(400).json({ error: "Contact with this phone number already exists" });
    }

    const labelArr = Array.isArray(labels)
      ? [...new Set(labels.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 20)
      : [];

    const stages = new Set(["new", "contacted", "qualified", "closed"]);
    const stage =
      pipelineStage !== undefined && stages.has(String(pipelineStage))
        ? String(pipelineStage)
        : "new";
    const score =
      leadScore !== undefined && Number.isFinite(Number(leadScore))
        ? Math.max(0, Math.min(999999, Math.floor(Number(leadScore))))
        : 0;

    const contact = new Contact({
      userId: req.user._id,
      name,
      phoneNumber: phoneNumber.replace(/\D/g, ''),
      email: email || "",
      notes: notes || "",
      labels: labelArr,
      pipelineStage: stage,
      leadScore: score,
    });

    await contact.save();

    return res.json({
      success: true,
      contact
    });
  } catch (err) {
    console.error("POST /contacts error:", err);
    if (err.code === 11000) {
      return res.status(400).json({ error: "Contact with this phone number already exists" });
    }
    res.status(500).json({ error: "Server error" });
  }
});

/**
 * POST /api/contacts/import
 * Bulk upsert from a phone's address book (web Contact Picker / Android app).
 * Body: { contacts: [{ name, phoneNumber }] }. Matches existing contacts on the last
 * 10 digits so "+1 206…" and "206…" don't create duplicates; existing names are updated.
 * (The web dialer called this route but it only existed on an unmounted router → 404.)
 */
router.post("/import", async (req, res) => {
  try {
    const list = Array.isArray(req.body?.contacts) ? req.body.contacts.slice(0, 2000) : [];
    if (list.length === 0) {
      return res.status(400).json({ success: false, error: "contacts array required" });
    }
    const existing = await Contact.find({ userId: req.user._id }).select("_id phoneNumber name").lean();
    const byKey = new Map(existing.map((c) => [String(c.phoneNumber || "").replace(/\D/g, "").slice(-10), c]));
    let created = 0;
    let updated = 0;
    let skipped = 0;
    for (const item of list) {
      const name = String(item?.name || item?.displayName || "").trim().slice(0, 120);
      const digits = String(item?.phoneNumber || item?.phone || item?.tel || "").replace(/\D/g, "");
      if (!name || digits.length < 7 || digits.length > 15) {
        skipped += 1;
        continue;
      }
      const key = digits.slice(-10);
      const hit = byKey.get(key);
      if (hit) {
        if (hit.name !== name) {
          await Contact.updateOne({ _id: hit._id, userId: req.user._id }, { $set: { name } });
          updated += 1;
        } else {
          skipped += 1;
        }
        continue;
      }
      try {
        const doc = await Contact.create({ userId: req.user._id, name, phoneNumber: digits });
        byKey.set(key, { _id: doc._id, phoneNumber: digits, name });
        created += 1;
      } catch (e) {
        if (e?.code === 11000) skipped += 1;
        else throw e;
      }
    }
    return res.json({ success: true, imported: created + updated, created, updated, skipped });
  } catch (err) {
    console.error("POST /contacts/import error:", err);
    res.status(500).json({ success: false, error: "Failed to import contacts" });
  }
});

/**
 * POST /api/contacts/engagement
 * Increment lead score from tracked links (click / open). Contact must exist.
 */
router.post("/engagement", async (req, res) => {
  try {
    const phone = String(req.body?.phoneNumber || "").replace(/\D/g, "");
    const kind = String(req.body?.kind || "").toLowerCase();
    if (!phone || phone.length < 10) {
      return res.status(400).json({ error: "phoneNumber required" });
    }
    const inc = kind === "click" ? 20 : kind === "open" ? 5 : 0;
    if (!inc) {
      return res.status(400).json({ error: "kind must be click or open" });
    }
    const result = await Contact.updateOne(
      { userId: req.user._id, phoneNumber: phone },
      { $inc: { leadScore: inc } }
    );
    if (result.matchedCount === 0) {
      return res.status(404).json({ error: "Contact not found for this number" });
    }
    return res.json({ success: true });
  } catch (err) {
    console.error("POST /contacts/engagement error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/**
 * PUT /api/contacts/:id
 * Update a contact
 */
router.put("/:id", async (req, res) => {
  try {
    const { name, email, notes, labels, pipelineStage, leadScore } = req.body;

    const contact = await Contact.findOne({
      _id: req.params.id,
      userId: req.user._id
    });

    if (!contact) {
      return res.status(404).json({ error: "Contact not found" });
    }

    if (name !== undefined) contact.name = name;
    if (email !== undefined) contact.email = email;
    if (notes !== undefined) contact.notes = notes;
    if (labels !== undefined) {
      contact.labels = Array.isArray(labels)
        ? [...new Set(labels.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 20)
        : [];
    }
    if (pipelineStage !== undefined) {
      const stages = new Set(["new", "contacted", "qualified", "closed"]);
      const s = String(pipelineStage);
      if (stages.has(s)) contact.pipelineStage = s;
    }
    if (leadScore !== undefined && Number.isFinite(Number(leadScore))) {
      contact.leadScore = Math.max(0, Math.min(999999, Math.floor(Number(leadScore))));
    }

    await contact.save();

    return res.json({
      success: true,
      contact
    });
  } catch (err) {
    console.error("PUT /contacts/:id error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

/**
 * DELETE /api/contacts/:id
 * Delete a contact
 */
router.delete("/:id", async (req, res) => {
  try {
    const contact = await Contact.findOneAndDelete({
      _id: req.params.id,
      userId: req.user._id
    });

    if (!contact) {
      return res.status(404).json({ error: "Contact not found" });
    }

    return res.json({
      success: true,
      message: "Contact deleted successfully"
    });
  } catch (err) {
    console.error("DELETE /contacts/:id error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

export default router;
