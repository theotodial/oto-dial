/**
 * OTO DIAL leads + scheduled callbacks (Basic and Super).
 * Mounted at /api/leads behind authenticateUser + an active paid dialer plan. Team members are mapped
 * to the account owner by authenticateUser (req.userId = owner, req.actorUserId = the member), so every
 * query below is scoped by the owner's id. Nothing here places calls: "Call" in the UI opens the normal
 * dialer, which goes through the existing outbound path and all of its guards.
 */
import express from "express";
import mongoose from "mongoose";
import Contact from "../models/Contact.js";
import LeadMapping from "../models/LeadMapping.js";
import LeadCallback from "../models/LeadCallback.js";
import Call from "../models/Call.js";
import {
  LeadImportError,
  parseImportSource,
  importLeads,
  listAssignees,
  resolveAssignees,
  sanitizeCustomKey,
  LEAD_FIELDS,
} from "../services/leadImportService.js";
import { normalizeLeadPhone, localTimeInfo, timezoneForPhone, zonedWallTimeToUtc, isValidTimezone, PHONE_REASON_TEXT } from "../utils/leadPhone.js";

const router = express.Router();
const { ObjectId } = mongoose.Types;
const isId = (v) => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v);
const ownerOf = (req) => new ObjectId(String(req.userId));
const actorOf = (req) => String(req.actorUserId || req.userId);
const clean = (v, max = 500) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const last10 = (d) => String(d || "").replace(/\D/g, "").slice(-10);

function fail(res, err, fallback) {
  if (err instanceof LeadImportError || err?.name === "LeadImportError") {
    return res.status(err.status || 400).json({ success: false, code: err.code, error: err.message });
  }
  console.error("[leads]", fallback, err?.message || err);
  return res.status(500).json({ success: false, error: fallback });
}

function leadOut(c, assigneeNames = new Map(), extra = {}) {
  const tzInfo = localTimeInfo({ phone: c.phoneNumber, timezone: c.timezone });
  const custom = c.customFields instanceof Map ? Object.fromEntries(c.customFields) : c.customFields || {};
  return {
    _id: String(c._id),
    name: c.name,
    phoneNumber: c.phoneNumber,
    e164: normalizeLeadPhone(c.phoneNumber).e164 || null,
    email: c.email || "",
    notes: c.notes || "",
    productInterest: c.productInterest || "",
    city: c.city || "",
    state: c.state || "",
    customFields: custom,
    pipelineStage: c.pipelineStage || "new",
    assignedTo: c.assignedTo ? String(c.assignedTo) : null,
    assignedToName: c.assignedTo ? assigneeNames.get(String(c.assignedTo)) || null : null,
    source: c.source || null,
    createdAt: c.createdAt,
    local: tzInfo,
    ...extra,
  };
}

async function assigneeNameMap(ownerId) {
  const list = await listAssignees(ownerId);
  return { list, names: new Map(list.map((a) => [a.id, a.name])) };
}

// ---------------- team / import ----------------
router.get("/assignees", async (req, res) => {
  try {
    const list = await listAssignees(req.userId);
    res.json({ success: true, assignees: list, me: actorOf(req) });
  } catch (err) {
    fail(res, err, "Could not load your team.");
  }
});

router.post("/import/parse", async (req, res) => {
  try {
    const { kind, data, text, url } = req.body || {};
    const out = await parseImportSource({ kind, data, text, url });
    res.json({ success: true, ...out, fields: LEAD_FIELDS });
  } catch (err) {
    fail(res, err, "Could not read that file.");
  }
});

router.post("/import", async (req, res) => {
  try {
    const { rows, fields, customFields, duplicates, assign, saveMappingAs } = req.body || {};
    const result = await importLeads({ ownerId: req.userId, actorId: actorOf(req), rows, fields, customFields, duplicates: duplicates === "skip" ? "skip" : "update", assign });
    let mapping = null;
    const mname = clean(saveMappingAs, 80);
    if (mname) {
      const f = {};
      for (const k of LEAD_FIELDS) if (fields?.[k]) f[k] = clean(fields[k], 80);
      mapping = await LeadMapping.findOneAndUpdate(
        { userId: ownerOf(req), name: mname },
        { $set: { fields: f, customFields: (customFields || []).slice(0, 30).map((c) => ({ column: clean(c.column, 80), key: sanitizeCustomKey(c.key || c.column) })).filter((c) => c.column && c.key), createdBy: new ObjectId(actorOf(req)) } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).lean();
    }
    res.json({ success: true, ...result, mappingId: mapping ? String(mapping._id) : null });
  } catch (err) {
    fail(res, err, "Could not import the leads.");
  }
});

// ---------------- saved mappings ----------------
const mappingOut = (m) => ({ _id: String(m._id), name: m.name, fields: m.fields instanceof Map ? Object.fromEntries(m.fields) : m.fields || {}, customFields: m.customFields || [], updatedAt: m.updatedAt });

router.get("/mappings", async (req, res) => {
  try {
    const list = await LeadMapping.find({ userId: ownerOf(req) }).sort({ updatedAt: -1 }).limit(50).lean();
    res.json({ success: true, mappings: list.map(mappingOut) });
  } catch (err) {
    fail(res, err, "Could not load saved mappings.");
  }
});

router.post("/mappings", async (req, res) => {
  try {
    const name = clean(req.body?.name, 80);
    if (!name) return res.status(400).json({ success: false, error: "Give the mapping a name." });
    const f = {};
    for (const k of LEAD_FIELDS) if (req.body?.fields?.[k]) f[k] = clean(req.body.fields[k], 80);
    if (!f.phone) return res.status(400).json({ success: false, error: "A mapping needs a Phone column." });
    const cfs = (Array.isArray(req.body?.customFields) ? req.body.customFields : []).slice(0, 30).map((c) => ({ column: clean(c?.column, 80), key: sanitizeCustomKey(c?.key || c?.column) })).filter((c) => c.column && c.key);
    const m = await LeadMapping.findOneAndUpdate({ userId: ownerOf(req), name }, { $set: { fields: f, customFields: cfs, createdBy: new ObjectId(actorOf(req)) } }, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
    res.json({ success: true, mapping: mappingOut(m) });
  } catch (err) {
    fail(res, err, "Could not save the mapping.");
  }
});

router.delete("/mappings/:id", async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, error: "Mapping not found" });
    const r = await LeadMapping.deleteOne({ _id: req.params.id, userId: ownerOf(req) });
    if (!r.deletedCount) return res.status(404).json({ success: false, error: "Mapping not found" });
    res.json({ success: true });
  } catch (err) {
    fail(res, err, "Could not delete the mapping.");
  }
});

// ---------------- leads ----------------
router.get("/", async (req, res) => {
  try {
    const owner = ownerOf(req);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const filter = { userId: owner };
    const a = String(req.query.assigned || "all");
    if (a === "me") filter.assignedTo = new ObjectId(actorOf(req));
    else if (a === "unassigned") filter.assignedTo = null;
    else if (isId(a)) filter.assignedTo = new ObjectId(a);
    if (req.query.source === "import") filter.source = "import";
    const q = clean(req.query.q, 80);
    if (q) {
      const re = new RegExp(escapeRe(q), "i");
      const digits = q.replace(/\D/g, "");
      filter.$or = [{ name: re }, { email: re }, { productInterest: re }, { city: re }, { state: re }];
      if (digits.length >= 3) filter.$or.push({ phoneNumber: new RegExp(escapeRe(digits.length > 10 ? digits.slice(-10) : digits)) });
    }
    const [docs, total, { list, names }] = await Promise.all([
      Contact.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Contact.countDocuments(filter),
      assigneeNameMap(req.userId),
    ]);
    const ids = docs.map((d) => d._id);
    const next = ids.length
      ? await LeadCallback.aggregate([
          { $match: { userId: owner, contactId: { $in: ids }, status: "pending" } },
          { $group: { _id: "$contactId", nextAt: { $min: "$scheduledAt" } } },
        ])
      : [];
    const nextMap = new Map(next.map((n) => [String(n._id), n.nextAt]));
    res.json({
      success: true,
      leads: docs.map((d) => leadOut(d, names, { nextCallbackAt: nextMap.get(String(d._id)) || null })),
      assignees: list,
      me: actorOf(req),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    fail(res, err, "Could not load leads.");
  }
});

router.get("/local-time", (req, res) => {
  const info = localTimeInfo({ phone: req.query.phone, timezone: req.query.timezone });
  res.json({ success: true, ...info });
});

router.patch("/assign", async (req, res) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(isId).slice(0, 1000);
    if (!ids.length) return res.status(400).json({ success: false, error: "Select at least one lead." });
    const to = req.body?.userId ? (await resolveAssignees(req.userId, [req.body.userId]))[0] : null;
    const r = await Contact.updateMany({ _id: { $in: ids.map((i) => new ObjectId(i)) }, userId: ownerOf(req) }, { $set: { assignedTo: to } });
    res.json({ success: true, matched: r.matchedCount, updated: r.modifiedCount });
  } catch (err) {
    fail(res, err, "Could not assign the leads.");
  }
});

// ---------------- callbacks ----------------
function endOfTodayIn(tz, now = new Date()) {
  const zone = isValidTimezone(tz) ? tz : "UTC";
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const end = zonedWallTimeToUtc(ymd, "23:59", zone);
  return end ? new Date(end.getTime() + 59999) : new Date(now.getTime() + 86400000);
}

async function callbackOut(list, ownerId) {
  const { names } = await assigneeNameMap(ownerId);
  return list.map((cb) => ({
    _id: String(cb._id),
    contactId: cb.contactId ? String(cb.contactId) : null,
    phoneNumber: cb.phoneNumber,
    e164: normalizeLeadPhone(cb.phoneNumber).e164 || null,
    name: cb.name || "",
    scheduledAt: cb.scheduledAt,
    timezone: cb.timezone || null,
    note: cb.note || "",
    status: cb.status,
    assignedTo: cb.assignedTo ? String(cb.assignedTo) : null,
    assignedToName: cb.assignedTo ? names.get(String(cb.assignedTo)) || null : null,
    callId: cb.callId ? String(cb.callId) : null,
    completedAt: cb.completedAt || null,
    local: localTimeInfo({ phone: cb.phoneNumber, timezone: cb.timezone }),
    scheduledLocal: cb.timezone
      ? new Intl.DateTimeFormat("en-US", { timeZone: cb.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(cb.scheduledAt)
      : null,
  }));
}

router.get("/callbacks", async (req, res) => {
  try {
    const owner = ownerOf(req);
    const filter = { userId: owner, status: "pending" };
    if (String(req.query.scope || "mine") === "mine") filter.$or = [{ assignedTo: new ObjectId(actorOf(req)) }, { assignedTo: null, createdBy: new ObjectId(actorOf(req)) }];
    const list = await LeadCallback.find(filter).sort({ scheduledAt: 1 }).limit(500).lean();
    const now = new Date();
    const eod = endOfTodayIn(String(req.query.tz || ""), now);
    const out = await callbackOut(list, req.userId);
    const groups = { overdue: [], today: [], upcoming: [] };
    for (const cb of out) {
      const t = new Date(cb.scheduledAt).getTime();
      if (t < now.getTime()) groups.overdue.push(cb);
      else if (t <= eod.getTime()) groups.today.push(cb);
      else groups.upcoming.push(cb);
    }
    res.json({ success: true, ...groups, counts: { overdue: groups.overdue.length, today: groups.today.length, upcoming: groups.upcoming.length } });
  } catch (err) {
    fail(res, err, "Could not load callbacks.");
  }
});

router.get("/callbacks/due", async (req, res) => {
  try {
    const now = Date.now();
    const me = new ObjectId(actorOf(req));
    const list = await LeadCallback.find({
      userId: ownerOf(req),
      status: "pending",
      scheduledAt: { $lte: new Date(now + 60000), $gte: new Date(now - 24 * 3600000) },
      $or: [{ assignedTo: me }, { assignedTo: null, createdBy: me }],
    }).sort({ scheduledAt: 1 }).limit(20).lean();
    res.json({ success: true, due: await callbackOut(list, req.userId) });
  } catch (err) {
    fail(res, err, "Could not load due callbacks.");
  }
});

function resolveWhen(body, fallbackTz) {
  const tz = isValidTimezone(body?.timezone) ? body.timezone : fallbackTz;
  if (body?.date && body?.time) {
    if (!tz) return { error: "Pick the lead's time zone." };
    const at = zonedWallTimeToUtc(body.date, body.time, tz);
    if (!at) return { error: "Pick a valid date and time." };
    return { at, tz };
  }
  if (body?.scheduledAt) {
    const at = new Date(body.scheduledAt);
    if (Number.isNaN(at.getTime())) return { error: "Pick a valid date and time." };
    return { at, tz: tz || null };
  }
  return { error: "Pick a date and time." };
}

router.post("/callbacks", async (req, res) => {
  try {
    const owner = ownerOf(req);
    const b = req.body || {};
    let contact = null;
    if (b.contactId) {
      if (!isId(String(b.contactId))) return res.status(404).json({ success: false, error: "Lead not found" });
      contact = await Contact.findOne({ _id: b.contactId, userId: owner }).lean();
      if (!contact) return res.status(404).json({ success: false, error: "Lead not found" });
    }
    const ph = normalizeLeadPhone(contact ? contact.phoneNumber : b.phoneNumber);
    if (!ph.ok) return res.status(400).json({ success: false, error: PHONE_REASON_TEXT[ph.reason] || "Invalid phone number" });
    if (!contact) {
      const k = last10(ph.digits);
      contact = await Contact.findOne({ userId: owner, phoneNumber: { $regex: `${k}$` } }).lean();
    }
    const areaTz = (contact && isValidTimezone(contact.timezone) ? contact.timezone : null) || timezoneForPhone(ph.digits);
    const when = resolveWhen(b, areaTz);
    if (when.error) return res.status(400).json({ success: false, error: when.error });
    const now = Date.now();
    if (when.at.getTime() < now - 5 * 60000) return res.status(400).json({ success: false, error: "That time has already passed." });
    if (when.at.getTime() > now + 366 * 86400000) return res.status(400).json({ success: false, error: "Callbacks can be scheduled up to a year ahead." });
    const assignee = b.assignedTo ? (await resolveAssignees(req.userId, [b.assignedTo]))[0] : new ObjectId(actorOf(req));
    let callId = null;
    if (b.callId && isId(String(b.callId))) {
      const call = await Call.findOne({ _id: b.callId, user: owner }).select("_id").lean();
      callId = call ? call._id : null;
    }
    const cb = await LeadCallback.create({
      userId: owner,
      contactId: contact ? contact._id : null,
      phoneNumber: ph.digits,
      name: clean(b.name || contact?.name || "", 120),
      scheduledAt: when.at,
      timezone: when.tz || null,
      note: clean(b.note, 2000),
      assignedTo: assignee,
      createdBy: new ObjectId(actorOf(req)),
      callId,
    });
    const [out] = await callbackOut([cb.toObject()], req.userId);
    res.status(201).json({ success: true, callback: out });
  } catch (err) {
    fail(res, err, "Could not schedule the callback.");
  }
});

router.patch("/callbacks/:id", async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, error: "Callback not found" });
    const owner = ownerOf(req);
    const cb = await LeadCallback.findOne({ _id: req.params.id, userId: owner });
    if (!cb) return res.status(404).json({ success: false, error: "Callback not found" });
    const b = req.body || {};
    if (b.status !== undefined) {
      if (!["pending", "done", "canceled"].includes(b.status)) return res.status(400).json({ success: false, error: "Invalid status" });
      cb.status = b.status;
      cb.completedAt = b.status === "pending" ? null : new Date();
    }
    if (b.note !== undefined) cb.note = clean(b.note, 2000);
    if (b.snoozeMinutes !== undefined) {
      const m = Math.min(Math.max(parseInt(b.snoozeMinutes, 10) || 0, 1), 7 * 24 * 60);
      cb.scheduledAt = new Date(Date.now() + m * 60000);
      cb.status = "pending";
      cb.completedAt = null;
    } else if (b.date || b.scheduledAt) {
      const when = resolveWhen(b, cb.timezone || timezoneForPhone(cb.phoneNumber));
      if (when.error) return res.status(400).json({ success: false, error: when.error });
      cb.scheduledAt = when.at;
      if (when.tz) cb.timezone = when.tz;
    }
    if (b.assignedTo !== undefined) cb.assignedTo = b.assignedTo ? (await resolveAssignees(req.userId, [b.assignedTo]))[0] : null;
    await cb.save();
    const [out] = await callbackOut([cb.toObject()], req.userId);
    res.json({ success: true, callback: out });
  } catch (err) {
    fail(res, err, "Could not update the callback.");
  }
});

router.delete("/callbacks/:id", async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, error: "Callback not found" });
    const r = await LeadCallback.deleteOne({ _id: req.params.id, userId: ownerOf(req) });
    if (!r.deletedCount) return res.status(404).json({ success: false, error: "Callback not found" });
    res.json({ success: true });
  } catch (err) {
    fail(res, err, "Could not delete the callback.");
  }
});

// ---------------- single lead ----------------
router.get("/:id", async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, error: "Lead not found" });
    const owner = ownerOf(req);
    const c = await Contact.findOne({ _id: req.params.id, userId: owner }).lean();
    if (!c) return res.status(404).json({ success: false, error: "Lead not found" });
    const k = last10(c.phoneNumber);
    const variants = [`+1${k}`, `1${k}`, k];
    const [calls, cbs, { list, names }] = await Promise.all([
      Call.find({ user: owner, $or: [{ phoneNumber: { $in: variants } }, { toNumber: { $in: variants } }, { fromNumber: { $in: variants } }] })
        .sort({ createdAt: -1 }).limit(5).select("_id direction status durationSeconds createdAt fromNumber toNumber phoneNumber").lean(),
      LeadCallback.find({ userId: owner, $or: [{ contactId: c._id }, { phoneNumber: `1${k}` }] }).sort({ scheduledAt: -1 }).limit(10).lean(),
      assigneeNameMap(req.userId),
    ]);
    res.json({
      success: true,
      lead: leadOut(c, names),
      lastCalls: calls.map((x) => ({ _id: String(x._id), direction: x.direction, status: x.status, durationSeconds: x.durationSeconds || 0, createdAt: x.createdAt })),
      callbacks: await callbackOut(cbs, req.userId),
      assignees: list,
    });
  } catch (err) {
    fail(res, err, "Could not load the lead.");
  }
});

router.patch("/:id", async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ success: false, error: "Lead not found" });
    const owner = ownerOf(req);
    const b = req.body || {};
    const set = {};
    const unset = {};
    if (b.name !== undefined) { const n = clean(b.name, 120); if (!n) return res.status(400).json({ success: false, error: "Name can't be empty." }); set.name = n; }
    for (const k of ["email", "productInterest", "city", "state"]) if (b[k] !== undefined) set[k] = clean(b[k], 200);
    if (b.notes !== undefined) set.notes = clean(b.notes, 5000).replace(/ {2,}/g, " ");
    if (b.timezone !== undefined) {
      if (b.timezone && !isValidTimezone(b.timezone)) return res.status(400).json({ success: false, error: "Unknown time zone" });
      if (b.timezone) set.timezone = b.timezone; else unset.timezone = 1;
    }
    if (b.pipelineStage !== undefined && ["new", "contacted", "qualified", "closed"].includes(b.pipelineStage)) set.pipelineStage = b.pipelineStage;
    if (b.customFields && typeof b.customFields === "object") {
      const cf = {};
      for (const [k, v] of Object.entries(b.customFields).slice(0, 30)) { const key = sanitizeCustomKey(k); const val = clean(v, 500); if (key && val) cf[key] = val; }
      set.customFields = cf;
    }
    if (b.assignedTo !== undefined) set.assignedTo = b.assignedTo ? (await resolveAssignees(req.userId, [b.assignedTo]))[0] : null;
    const update = {};
    if (Object.keys(set).length) update.$set = set;
    if (Object.keys(unset).length) update.$unset = unset;
    const c = await Contact.findOneAndUpdate({ _id: req.params.id, userId: owner }, update, { new: true }).lean();
    if (!c) return res.status(404).json({ success: false, error: "Lead not found" });
    const { names } = await assigneeNameMap(req.userId);
    res.json({ success: true, lead: leadOut(c, names) });
  } catch (err) {
    fail(res, err, "Could not update the lead.");
  }
});

export default router;
