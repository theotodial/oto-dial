import { normalizePhone, detectTimezoneFromPhone } from "../memory/contacts.js";

const PHONE_ALIASES = new Set([
  "phone", "phone_number", "phonenumber", "mobile", "tel", "telephone", "cell",
]);
const FIRST_NAME_ALIASES = new Set([
  "first_name", "firstname", "first name", "name", "given_name",
]);
const COMPANY_ALIASES = new Set([
  "company", "organization", "org",
]);
const EMAIL_ALIASES = new Set([
  "email", "email_address", "e-mail",
]);
const TIMEZONE_ALIASES = new Set([
  "timezone", "tz", "time_zone",
]);

function aliasTarget(key) {
  const k = String(key).toLowerCase().trim();
  if (PHONE_ALIASES.has(k)) return "phone";
  if (FIRST_NAME_ALIASES.has(k)) return "firstName";
  if (COMPANY_ALIASES.has(k)) return "company";
  if (EMAIL_ALIASES.has(k)) return "email";
  if (TIMEZONE_ALIASES.has(k)) return "timezone";
  return null;
}

export function parseCsvText(rawText) {
  if (rawText == null) return { headers: [], rows: [] };
  const text = String(rawText).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (text.length === 0) return { headers: [], rows: [] };

  const records = [];
  let current = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      current.push(field);
      field = "";
    } else if (ch === "\n") {
      current.push(field);
      field = "";
      records.push(current);
      current = [];
    } else {
      field += ch;
    }
  }

  if (field !== "" || current.length > 0) {
    current.push(field);
    records.push(current);
  }

  if (records.length === 0) return { headers: [], rows: [] };

  const headers = records[0].map((h) => String(h ?? ""));
  const rows = [];

  for (let r = 1; r < records.length; r++) {
    const row = {};
    for (let c = 0; c < headers.length; c++) {
      row[headers[c]] = records[r][c] ?? "";
    }
    rows.push(row);
  }

  return { headers, rows };
}

export function inferColumnMapping(headers) {
  const mapping = {};
  for (const header of headers) {
    const target = aliasTarget(header);
    if (target) mapping[header] = target;
  }
  return mapping;
}

export function prepareCampaignLeads({ rawCsv = "", rows = null, mapping = null }) {
  let dataRows;
  let headers = [];

  if (Array.isArray(rows) && rows.length > 0) {
    dataRows = rows;
    headers = Object.keys(rows[0]);
  } else {
    const parsed = parseCsvText(rawCsv);
    headers = parsed.headers;
    dataRows = parsed.rows;
  }

  const colMapping = mapping || inferColumnMapping(headers);
  const mappedSources = new Set(Object.keys(colMapping));

  const leads = [];
  const seenPhones = new Set();
  let skippedInvalid = 0;
  let duplicatesRemoved = 0;

  for (const row of dataRows) {
    const lead = {
      phone: "",
      firstName: "",
      company: "",
      email: "",
      timezone: "",
      customVars: {},
    };

    for (const [sourceHeader, targetField] of Object.entries(colMapping)) {
      const value = row[sourceHeader] ?? "";
      const str = String(value).trim();
      if (targetField === "phone") lead.phone = str;
      else if (targetField === "firstName") lead.firstName = str;
      else if (targetField === "company") lead.company = str;
      else if (targetField === "email") lead.email = str;
      else if (targetField === "timezone") lead.timezone = str;
    }

    for (const [key, value] of Object.entries(row)) {
      if (!mappedSources.has(key)) {
        lead.customVars[key] = value ?? "";
      }
    }

    if (!lead.phone) {
      skippedInvalid++;
      continue;
    }

    let normalized;
    try {
      normalized = normalizePhone(lead.phone);
    } catch {
      normalized = null;
    }

    if (!normalized) {
      skippedInvalid++;
      continue;
    }

    const digitCount = (normalized.match(/\d/g) || []).length;
    if (digitCount < 8) {
      skippedInvalid++;
      continue;
    }

    lead.phone = normalized;

    if (seenPhones.has(normalized)) {
      duplicatesRemoved++;
      continue;
    }
    seenPhones.add(normalized);

    if (!lead.timezone) {
      try {
        const tz = detectTimezoneFromPhone(normalized);
        if (tz) lead.timezone = tz;
      } catch {
        // ignore detection failures
      }
    }

    leads.push(lead);
  }

  return { leads, skippedInvalid, duplicatesRemoved };
}
