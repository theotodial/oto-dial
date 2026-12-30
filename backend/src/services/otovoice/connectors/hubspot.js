import { OtoVoiceIntegration, OtoVoiceCall } from "../../../models/otovoice/index.js";
import { decryptSecret, encryptSecret } from "../utils/crypto.js";

/**
 * HubSpot CRM (free CRM tier works): a private-app access token with crm.objects.contacts.read/write.
 * After each real call we find-or-create the contact (by phone, else email) and log a Call engagement with the
 * summary, outcome and extracted fields, associated to the contact. Test Lab browser tests are never pushed.
 */
export const HUBSPOT_API = "https://api.hubapi.com";
const CALL_TO_CONTACT = 194; // HubSpot-defined association type: call -> contact
const TOKEN_RE = /^pat-[a-z0-9]{2,4}-[a-f0-9-]{20,}$/i;

export function looksLikeHubspotToken(token) {
  return TOKEN_RE.test(String(token || "").trim());
}

async function hs(fetchImpl, token, method, path, body) {
  const res = await fetchImpl(HUBSPOT_API + path, {
    method,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const err = new Error((data && data.message ? String(data.message) : "HubSpot HTTP " + res.status).slice(0, 200));
    err.status = res.status;
    throw err;
  }
  return data || {};
}

/** Verifies the token can read contacts. Returns { ok, error }. */
export async function verifyHubspotToken(token, { fetchImpl = fetch } = {}) {
  try {
    await hs(fetchImpl, token, "GET", "/crm/v3/objects/contacts?limit=1");
    return { ok: true };
  } catch (err) {
    if (err.status === 401) return { ok: false, error: "HubSpot rejected this token. Create a private app token with contacts read/write scopes." };
    if (err.status === 403) return { ok: false, error: "This token is missing the contacts scopes (crm.objects.contacts.read and .write)." };
    return { ok: false, error: "Could not reach HubSpot: " + err.message };
  }
}

const pickField = (obj, names) => {
  if (!obj || typeof obj !== "object") return "";
  for (const [k, v] of Object.entries(obj)) {
    const key = k.toLowerCase().replace(/[^a-z]/g, "");
    if (names.includes(key) && v != null && String(v).trim()) return String(v).trim().slice(0, 200);
  }
  return "";
};

/** Contact details we can read from a finished call: phone (caller / dialed number), name and email from extracted fields. */
export function contactFromCall(call = {}) {
  const ex = call.extracted && typeof call.extracted === "object" ? call.extracted : {};
  const phone = String(call.mode === "phone_outbound" ? call.toNumber || "" : call.callerPhone || call.fromNumber || "").trim();
  const email = pickField(ex, ["email", "emailaddress", "calleremail", "contactemail"]);
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : "";
  const fullName = pickField(ex, ["name", "fullname", "callername", "contactname", "customername"]);
  let firstname = pickField(ex, ["firstname"]);
  let lastname = pickField(ex, ["lastname", "surname"]);
  if (!firstname && fullName) {
    const parts = fullName.split(/\s+/);
    firstname = parts[0];
    lastname = lastname || parts.slice(1).join(" ");
  }
  return { phone: /^\+?\d{7,15}$/.test(phone.replace(/[\s()-]/g, "")) ? phone.replace(/[\s()-]/g, "") : "", email: validEmail, firstname, lastname };
}

export function callBody(call = {}, agentName = "") {
  const lines = [];
  if (call.summary) lines.push(call.summary);
  lines.push("Outcome: " + (call.outcome || "neutral") + (agentName ? " · Agent: " + agentName : ""));
  const ex = call.extracted && typeof call.extracted === "object" ? call.extracted : null;
  if (ex && Object.keys(ex).length) {
    lines.push("Details:");
    for (const [k, v] of Object.entries(ex).slice(0, 30)) lines.push("- " + k + ": " + (typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 300));
  }
  if (call.qaResult?.score != null) lines.push("AI QA score: " + call.qaResult.score);
  lines.push("Logged by OTO Voice (call " + String(call._id || "") + ")");
  return lines.join("\n").slice(0, 60000);
}

const CHANNEL = { phone_inbound: "Inbound call", phone_outbound: "Outbound call", web_widget: "Website call" };

async function findOrCreateContact(fetchImpl, token, c) {
  for (const [prop, value] of [["phone", c.phone], ["email", c.email]]) {
    if (!value) continue;
    const found = await hs(fetchImpl, token, "POST", "/crm/v3/objects/contacts/search", {
      filterGroups: [{ filters: [{ propertyName: prop, operator: "EQ", value }] }], properties: ["firstname", "lastname", "email", "phone"], limit: 1,
    });
    const hit = found.results?.[0];
    if (hit?.id) return { id: String(hit.id), created: false };
  }
  if (!c.phone && !c.email) return null;
  const properties = {};
  if (c.phone) properties.phone = c.phone;
  if (c.email) properties.email = c.email;
  if (c.firstname) properties.firstname = c.firstname;
  if (c.lastname) properties.lastname = c.lastname;
  const made = await hs(fetchImpl, token, "POST", "/crm/v3/objects/contacts", { properties });
  return made?.id ? { id: String(made.id), created: true } : null;
}

/** Push one finished call. Never throws; records the result on the call (crmSync) and the connector (lastSyncAt / lastError). */
export async function pushCallToHubspot({ userId, call, agent = null, fetchImpl = fetch, IntegrationModel = OtoVoiceIntegration, CallModel = OtoVoiceCall } = {}) {
  if (!call || call.mode === "webrtc_test" || !IntegrationModel?.findOne) return null;
  const integration = await IntegrationModel.findOne({ userId }).lean?.() ?? null;
  const conn = integration?.connectors?.hubspot;
  if (!conn?.encryptedToken || conn.status !== "connected" || conn.pushCalls === false) return null;
  let token = "";
  try { token = decryptSecret(conn.encryptedToken); } catch { token = ""; }
  if (!token) return null;
  const result = { provider: "hubspot", at: new Date() };
  try {
    const c = contactFromCall(call);
    const contact = await findOrCreateContact(fetchImpl, token, c);
    const durationMs = Math.max(0, Math.round(Number(call.rawDurationSeconds || 0) * 1000));
    const properties = {
      hs_timestamp: new Date(call.startedAt || Date.now()).toISOString(),
      hs_call_title: (CHANNEL[call.mode] || "Call") + " · " + (agent?.name || call.agentName || "OTO Voice agent"),
      hs_call_body: callBody(call, agent?.name || call.agentName || ""),
      hs_call_duration: String(durationMs),
      hs_call_direction: call.mode === "phone_outbound" ? "OUTBOUND" : "INBOUND",
      hs_call_status: call.status === "failed" ? "FAILED" : "COMPLETED",
    };
    if (call.fromNumber) properties.hs_call_from_number = String(call.fromNumber);
    if (call.toNumber) properties.hs_call_to_number = String(call.toNumber);
    const body = { properties };
    if (contact) body.associations = [{ to: { id: contact.id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: CALL_TO_CONTACT }] }];
    const engagement = await hs(fetchImpl, token, "POST", "/crm/v3/objects/calls", body);
    Object.assign(result, { status: "synced", contactId: contact?.id || "", contactCreated: Boolean(contact?.created), engagementId: String(engagement?.id || "") });
  } catch (err) {
    Object.assign(result, { status: "failed", error: String(err.message || "push failed").slice(0, 200) });
  }
  await CallModel?.updateOne?.({ _id: call._id }, { $set: { crmSync: result } }).catch?.(() => {});
  await IntegrationModel.updateOne?.({ userId }, { $set: { "connectors.hubspot.lastSyncAt": result.at, "connectors.hubspot.lastError": result.error || "" } })?.catch?.(() => {});
  return result;
}

export function publicHubspot(integration) {
  const h = integration?.connectors?.hubspot || {};
  return {
    status: h.encryptedToken && h.status === "connected" ? "connected" : "not_configured",
    pushCalls: h.pushCalls !== false,
    portalHint: h.tokenHint || "",
    connectedAt: h.connectedAt || null,
    lastSyncAt: h.lastSyncAt || null,
    lastError: h.lastError || "",
  };
}

export async function saveHubspotToken({ userId, token, IntegrationModel = OtoVoiceIntegration, fetchImpl = fetch }) {
  const t = String(token || "").trim();
  if (!looksLikeHubspotToken(t)) return { ok: false, status: 400, error: "Paste a HubSpot private app access token (it starts with pat-)." };
  const check = await verifyHubspotToken(t, { fetchImpl });
  if (!check.ok) return { ok: false, status: 400, error: check.error };
  const doc = await IntegrationModel.findOneAndUpdate(
    { userId },
    { $set: { "connectors.hubspot.status": "connected", "connectors.hubspot.encryptedToken": encryptSecret(t), "connectors.hubspot.tokenHint": "pat-…" + t.slice(-4), "connectors.hubspot.connectedAt": new Date(), "connectors.hubspot.lastError": "" } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return { ok: true, hubspot: publicHubspot(doc) };
}
