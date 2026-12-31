/**
 * OTO DIAL lead import: parse CSV / Excel / Google Sheets, map columns, validate US/CA numbers,
 * dedupe by phone and upsert into the account's existing Contact collection.
 * Every query is scoped to the account owner's userId (tenant isolation).
 */
import mongoose from "mongoose";
import axios from "axios";
import crypto from "node:crypto";
import Contact from "../models/Contact.js";
import User from "../models/User.js";
import { normalizeLeadPhone, PHONE_REASON_TEXT, isValidTimezone } from "../utils/leadPhone.js";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_COLUMNS = 60;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const LEAD_FIELDS = ["name", "firstName", "lastName", "phone", "email", "productInterest", "city", "state", "notes"];

export class LeadImportError extends Error {
  constructor(message, status = 400, code = "LEAD_IMPORT_ERROR") {
    super(message);
    this.name = "LeadImportError";
    this.status = status;
    this.code = code;
  }
}

const clean = (v, max = 500) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

/** RFC 4180 CSV parser with delimiter detection (comma, semicolon, tab). */
export function parseCsvText(text) {
  let s = String(text || "");
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const firstLine = s.slice(0, s.search(/\r?\n/) >= 0 ? s.search(/\r?\n/) : s.length);
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let q = false;
  for (const ch of firstLine) {
    if (ch === '"') q = !q;
    else if (!q && ch in counts) counts[ch] += 1;
  }
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0 ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ",";
  const rows = [];
  let row = [];
  let field = "";
  let inQ = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 1; } else inQ = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQ = true;
    else if (ch === delim) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      rows.push(row); row = [];
      if (rows.length > MAX_IMPORT_ROWS + 1) break;
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

function cellText(v) {
  if (v == null) return "";
  if (typeof v === "object") {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
    if (v.text != null) return String(v.text);
    if (v.result != null) return String(v.result);
    if (v.hyperlink) return String(v.hyperlink).replace(/^(tel|mailto):/i, "");
    return "";
  }
  if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) >= 1e9) return String(Math.round(v));
  return String(v);
}

export async function parseXlsxBuffer(buf) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf);
  } catch {
    throw new LeadImportError("That file isn't a readable Excel (.xlsx) workbook.");
  }
  const ws = wb.worksheets.find((w) => w.actualRowCount > 0) || wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    if (rows.length > MAX_IMPORT_ROWS + 1) return;
    const vals = [];
    for (let i = 1; i <= Math.min(r.cellCount, MAX_COLUMNS); i += 1) vals.push(cellText(r.getCell(i).value));
    if (vals.some((x) => x.trim() !== "")) rows.push(vals);
  });
  return rows;
}

/** Turn a Google Sheets share / edit / published link into its CSV export URL. Only docs.google.com. */
export function googleSheetCsvUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    throw new LeadImportError("Paste a valid Google Sheets link.");
  }
  if (u.protocol !== "https:" || u.hostname !== "docs.google.com" || !u.pathname.startsWith("/spreadsheets/")) {
    throw new LeadImportError("Only Google Sheets links (https://docs.google.com/spreadsheets/...) are supported.");
  }
  const pub = /^\/spreadsheets\/d\/e\/([A-Za-z0-9_-]+)\//.exec(u.pathname);
  if (pub) {
    const gid = u.searchParams.get("gid");
    return `https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gid ? `&gid=${encodeURIComponent(gid)}` : ""}`;
  }
  const m = /^\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(u.pathname);
  if (!m) throw new LeadImportError("That Google Sheets link doesn't include a sheet ID.");
  const gid = u.searchParams.get("gid") || (/gid=(\d+)/.exec(u.hash || "") || [])[1];
  return `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gid ? `&gid=${encodeURIComponent(gid)}` : ""}`;
}

export async function fetchGoogleSheetRows(link, { http = axios } = {}) {
  const url = googleSheetCsvUrl(link);
  let res;
  try {
    res = await http.get(url, { responseType: "text", timeout: 15000, maxContentLength: MAX_FILE_BYTES, maxRedirects: 5, transformResponse: (d) => d, validateStatus: () => true });
  } catch {
    throw new LeadImportError("Couldn't download that Google Sheet. Try again or upload a CSV.");
  }
  const type = String(res.headers?.["content-type"] || "");
  if (res.status !== 200 || /text\/html/i.test(type)) {
    throw new LeadImportError("That Google Sheet isn't public. In Google Sheets choose Share > Anyone with the link (Viewer), or File > Share > Publish to web > CSV, then paste the link again.", 400, "SHEET_NOT_PUBLIC");
  }
  return parseCsvText(String(res.data || ""));
}

/** Normalize a parsed table into { headers, rows: [{header: value}] }. */
export function tableToRows(table) {
  if (!Array.isArray(table) || table.length === 0) throw new LeadImportError("The file is empty.");
  const rawHeaders = table[0].slice(0, MAX_COLUMNS).map((h, i) => clean(h, 80) || `Column ${i + 1}`);
  const seen = new Map();
  const headers = rawHeaders.map((h) => {
    const n = (seen.get(h) || 0) + 1;
    seen.set(h, n);
    return n > 1 ? `${h} (${n})` : h;
  });
  const body = table.slice(1);
  if (body.length === 0) throw new LeadImportError("The file has a header row but no leads.");
  if (body.length > MAX_IMPORT_ROWS) throw new LeadImportError(`Up to ${MAX_IMPORT_ROWS.toLocaleString("en-US")} leads per import. Split the file and import it in parts.`);
  const rows = body.map((r) => Object.fromEntries(headers.map((h, i) => [h, clean(r[i], 1000)])));
  return { headers, rows };
}

const GUESS = {
  name: [/^(full ?name|name|contact( name)?|lead( name)?|customer( name)?|client( name)?)$/i],
  firstName: [/^(first ?name|first|fname|given ?name)$/i],
  lastName: [/^(last ?name|last|lname|surname|family ?name)$/i],
  phone: [/^(phone|phone ?number|mobile|cell|telephone|tel|primary phone|mobile phone|cell phone|number|contact number)$/i, /phone|mobile|cell/i],
  email: [/^(e-?mail|e-?mail address)$/i, /mail/i],
  productInterest: [/^(product|product interest|interest|interested in|policy( type)?|coverage|plan|service)$/i, /product|interest|policy|coverage/i],
  city: [/^(city|town)$/i],
  state: [/^(state|province|region|st)$/i],
  notes: [/^(notes?|comments?|remarks?|description)$/i],
};

/** Best-effort automatic column mapping from header names. */
export function guessMapping(headers) {
  const out = {};
  const used = new Set();
  for (const f of LEAD_FIELDS) {
    for (const re of GUESS[f] || []) {
      const h = headers.find((x) => !used.has(x) && re.test(x.trim()));
      if (h) { out[f] = h; used.add(h); break; }
    }
  }
  if (out.name && (out.firstName || out.lastName)) delete out.firstName, delete out.lastName;
  return out;
}

export async function parseImportSource({ kind, data, text, url }) {
  let table;
  if (kind === "gsheet") table = await fetchGoogleSheetRows(url);
  else if (kind === "csv") {
    const body = text != null ? String(text) : Buffer.from(String(data || ""), "base64").toString("utf8");
    if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new LeadImportError("File is too large (5 MB max).");
    table = parseCsvText(body);
  } else if (kind === "xlsx") {
    const buf = Buffer.from(String(data || ""), "base64");
    if (!buf.length) throw new LeadImportError("The file is empty.");
    if (buf.length > MAX_FILE_BYTES) throw new LeadImportError("File is too large (5 MB max).");
    table = await parseXlsxBuffer(buf);
  } else throw new LeadImportError("Choose a CSV, Excel (.xlsx) file or a Google Sheets link.");
  const { headers, rows } = tableToRows(table);
  return { headers, rows, suggestedMapping: guessMapping(headers), totalRows: rows.length };
}

export function sanitizeCustomKey(k) {
  return clean(k, 40).replace(/[.$]/g, "_").replace(/^_+/, "");
}

/** Owner + active team members of this account (who leads/callbacks can be assigned to). */
export async function listAssignees(ownerId) {
  const oid = new mongoose.Types.ObjectId(String(ownerId));
  const [owner, members] = await Promise.all([
    User.findById(oid).select("_id name email").lean(),
    User.find({ accountOwnerId: oid, teamRole: "member", teamStatus: "active", status: "active" }).select("_id name email").lean(),
  ]);
  const out = [];
  if (owner) out.push({ id: String(owner._id), name: owner.name || owner.email || "Account owner", email: owner.email || "", role: "owner" });
  for (const m of members) out.push({ id: String(m._id), name: m.name || m.email || "Team member", email: m.email || "", role: "member" });
  return out;
}

/** Resolve requested assignee ids; throws if any is not on this account. */
export async function resolveAssignees(ownerId, ids) {
  const list = [...new Set((ids || []).map((x) => String(x || "")).filter(Boolean))];
  if (!list.length) return [];
  const allowed = new Map((await listAssignees(ownerId)).map((a) => [a.id, a]));
  for (const id of list) {
    if (!allowed.has(id)) throw new LeadImportError("You can only assign leads to people on your team.", 403, "ASSIGNEE_NOT_ON_TEAM");
  }
  return list.map((id) => new mongoose.Types.ObjectId(id));
}

function buildLead(row, fields, customFields) {
  const g = (f) => (fields[f] ? clean(row[fields[f]] ?? "", f === "notes" ? 2000 : 200) : "");
  let name = g("name");
  if (!name) name = [g("firstName"), g("lastName")].filter(Boolean).join(" ").trim();
  const custom = {};
  for (const cf of customFields || []) {
    const key = sanitizeCustomKey(cf.key || cf.column);
    const v = clean(row[cf.column] ?? "", 500);
    if (key && v) custom[key] = v;
  }
  return { name: name.slice(0, 120), phoneRaw: fields.phone ? row[fields.phone] : "", email: g("email").toLowerCase(), productInterest: g("productInterest"), city: g("city"), state: g("state"), notes: g("notes"), custom };
}

const last10 = (d) => String(d || "").replace(/\D/g, "").slice(-10);

/**
 * Import mapped rows into the owner's contacts.
 * duplicates: "update" (fill/refresh fields on the existing lead) or "skip".
 * assign: { mode: "none" | "single" | "round_robin", userIds: [] }
 */
export async function importLeads({ ownerId, actorId, rows, fields, customFields = [], duplicates = "update", assign = {}, source = "import" }) {
  if (!Array.isArray(rows) || rows.length === 0) throw new LeadImportError("No rows to import.");
  if (rows.length > MAX_IMPORT_ROWS) throw new LeadImportError(`Up to ${MAX_IMPORT_ROWS} leads per import.`);
  const f = {};
  for (const k of LEAD_FIELDS) if (fields?.[k]) f[k] = String(fields[k]).slice(0, 80);
  if (!f.phone) throw new LeadImportError("Map a column to Phone before importing.");
  const cfs = (Array.isArray(customFields) ? customFields : []).slice(0, 30).filter((c) => c && c.column).map((c) => ({ column: String(c.column).slice(0, 80), key: sanitizeCustomKey(c.key || c.column) })).filter((c) => c.key);
  const mode = ["single", "round_robin"].includes(assign?.mode) ? assign.mode : "none";
  const assignees = mode === "none" ? [] : await resolveAssignees(ownerId, mode === "single" ? (assign.userIds || []).slice(0, 1) : assign.userIds);
  if (mode !== "none" && assignees.length === 0) throw new LeadImportError("Pick who to assign the leads to.");

  const owner = new mongoose.Types.ObjectId(String(ownerId));
  const existing = await Contact.find({ userId: owner }).select("_id phoneNumber name notes").lean();
  const byKey = new Map(existing.map((c) => [last10(c.phoneNumber), c]));
  const batchId = crypto.randomUUID();
  const seenInFile = new Set();
  const invalid = [];
  const toInsert = [];
  const updates = [];
  let duplicatesInFile = 0;
  let skippedExisting = 0;
  let rr = 0;
  const nextAssignee = () => (assignees.length ? assignees[rr++ % assignees.length] : null);

  rows.forEach((row, idx) => {
    const lead = buildLead(row || {}, f, cfs);
    const ph = normalizeLeadPhone(lead.phoneRaw);
    if (!ph.ok) {
      if (invalid.length < 200) invalid.push({ row: idx + 2, phone: clean(lead.phoneRaw, 40), reason: PHONE_REASON_TEXT[ph.reason] || "Invalid number" });
      else invalid.push(null);
      return;
    }
    const key = last10(ph.digits);
    if (seenInFile.has(key)) { duplicatesInFile += 1; return; }
    seenInFile.add(key);
    const hit = byKey.get(key);
    const assignee = nextAssignee();
    if (hit) {
      if (duplicates !== "update") { skippedExisting += 1; return; }
      const set = {};
      if (lead.name) set.name = lead.name;
      for (const k of ["email", "productInterest", "city", "state"]) if (lead[k]) set[k] = lead[k];
      for (const [k, v] of Object.entries(lead.custom)) set[`customFields.${k}`] = v;
      if (lead.notes && !String(hit.notes || "").includes(lead.notes)) set.notes = (hit.notes ? `${hit.notes}\n${lead.notes}` : lead.notes).slice(0, 5000);
      if (assignee) set.assignedTo = assignee;
      if (Object.keys(set).length) updates.push({ updateOne: { filter: { _id: hit._id, userId: owner }, update: { $set: set } } });
      else skippedExisting += 1;
      return;
    }
    toInsert.push({
      userId: owner,
      name: lead.name || ph.e164,
      phoneNumber: ph.digits,
      email: lead.email || "",
      notes: lead.notes || "",
      productInterest: lead.productInterest || undefined,
      city: lead.city || undefined,
      state: lead.state || undefined,
      customFields: Object.keys(lead.custom).length ? lead.custom : undefined,
      assignedTo: assignee,
      source,
      importBatchId: batchId,
      importedBy: actorId ? new mongoose.Types.ObjectId(String(actorId)) : undefined,
    });
  });

  let created = 0;
  for (let i = 0; i < toInsert.length; i += 500) {
    try {
      const docs = await Contact.insertMany(toInsert.slice(i, i + 500), { ordered: false });
      created += docs.length;
    } catch (e) {
      if (e?.code === 11000 || e?.writeErrors) {
        created += e.insertedDocs?.length ?? e.result?.insertedCount ?? e.result?.nInserted ?? 0;
        skippedExisting += (e.writeErrors || []).length;
      } else throw e;
    }
  }
  let updated = 0;
  for (let i = 0; i < updates.length; i += 500) {
    const r = await Contact.bulkWrite(updates.slice(i, i + 500), { ordered: false });
    updated += r.modifiedCount ?? r.nModified ?? 0;
  }
  return {
    batchId,
    total: rows.length,
    created,
    updated,
    duplicatesInFile,
    skippedExisting,
    invalidCount: invalid.length,
    invalid: invalid.filter(Boolean).slice(0, 50),
  };
}

export function cleanTimezone(tz) {
  return isValidTimezone(tz) ? tz : undefined;
}

export default { parseCsvText, parseXlsxBuffer, googleSheetCsvUrl, fetchGoogleSheetRows, parseImportSource, guessMapping, importLeads, listAssignees, resolveAssignees };
