import { decryptSecret } from "../utils/crypto.js";
import { ensureValidAccessToken } from "./googleCalendar.js";

export const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

export function sheetCsvUrl({ spreadsheetId = "", csvUrl = "", gid = "0" } = {}) {
  const explicit = String(csvUrl || "").trim();
  if (explicit) return explicit;
  const id = String(spreadsheetId || "").trim();
  if (!id) return "";
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/export?format=csv&gid=${encodeURIComponent(gid || "0")}`;
}

export function parseCsvText(text) {
  const raw = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quoted) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}

export function rowsToObjects(rows) {
  if (!rows.length) return [];
  const headers = rows[0].map((h, i) => String(h || `col_${i + 1}`).trim() || `col_${i + 1}`);
  return rows.slice(1).map((row) => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = row[i] == null ? "" : String(row[i]);
    });
    return obj;
  });
}

export function formatSheetContext(records, { limit = 12 } = {}) {
  const list = Array.isArray(records) ? records.slice(0, limit) : [];
  if (!list.length) return "";
  return list
    .map((row, idx) => {
      const parts = Object.entries(row)
        .filter(([, v]) => String(v || "").trim())
        .map(([k, v]) => `${k}: ${v}`);
      return `${idx + 1}. ${parts.join("; ")}`;
    })
    .join("\n");
}

function calendarTokens(integration) {
  const enc = integration?.connectors?.googleCalendar?.encryptedCredentials;
  if (!enc) return null;
  try {
    return JSON.parse(decryptSecret(enc));
  } catch {
    return null;
  }
}

export function resolveSheetConfig(agent, integration) {
  const fromAgent = agent?.sheets || {};
  const fromConn = integration?.connectors?.googleSheets || {};
  return {
    spreadsheetId: String(fromAgent.spreadsheetId || fromConn.spreadsheetId || "").trim(),
    csvUrl: String(fromAgent.csvUrl || fromConn.csvUrl || "").trim(),
    range: String(fromAgent.range || fromConn.range || "Sheet1").trim() || "Sheet1",
    gid: String(fromAgent.gid || fromConn.gid || "0").trim() || "0",
    appendEnabled: fromAgent.appendEnabled !== false && fromConn.appendEnabled !== false,
  };
}

export async function readSheetRecords({
  spreadsheetId,
  csvUrl,
  range = "Sheet1",
  gid = "0",
  integration = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const tokens = calendarTokens(integration);
  if (tokens?.access_token && spreadsheetId) {
    try {
      const { accessToken } = await ensureValidAccessToken(tokens, { fetchImpl });
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.ok) {
        const data = await res.json();
        return { ok: true, mode: "live", records: rowsToObjects(data.values || []) };
      }
    } catch {
      // fall through to CSV
    }
  }

  const url = sheetCsvUrl({ spreadsheetId, csvUrl, gid });
  if (!url) return { ok: false, mode: "none", records: [] };
  const res = await fetchImpl(url);
  if (!res.ok) return { ok: false, mode: "csv", records: [], error: `CSV HTTP ${res.status}` };
  const text = await res.text();
  return { ok: true, mode: "csv", records: rowsToObjects(parseCsvText(text)) };
}

export async function appendSheetRow({
  spreadsheetId,
  range = "Sheet1",
  values = [],
  integration = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const tokens = calendarTokens(integration);
  if (!spreadsheetId || !tokens?.access_token) {
    return { ok: false, skipped: true, reason: "sheets_credentials_missing" };
  }
  const { accessToken } = await ensureValidAccessToken(tokens, { fetchImpl });
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values: [values] }),
  });
  if (!res.ok) {
    const text = await res.text();
    return { ok: false, error: `append failed: ${res.status} ${text.slice(0, 180)}` };
  }
  return { ok: true, mode: "live" };
}

export function calendarTokensFromIntegration(integration) {
  return calendarTokens(integration);
}
