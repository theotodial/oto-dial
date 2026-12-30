import test from "node:test";
import assert from "node:assert/strict";
import { contactFromCall, callBody, pushCallToHubspot, verifyHubspotToken, looksLikeHubspotToken, saveHubspotToken } from "../src/services/otovoice/connectors/hubspot.js";
import { encryptSecret } from "../src/services/otovoice/utils/crypto.js";
import { dispatchCallWebhook } from "../src/services/otovoice/webhooks/dispatcher.js";

// Fake test token, assembled at runtime so secret scanners do not mistake it for a real one.
const TOKEN = ["pat", "na1", "0123abcd-4567-89ef-0123-456789abcdef"].join("-");

function fakeHubspot(responses = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const path = url.replace("https://api.hubapi.com", "");
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path, body, auth: init.headers?.Authorization });
    const key = init.method + " " + path.split("?")[0];
    const r = responses[key] ?? { status: 200, data: {} };
    const out = typeof r === "function" ? r(body) : r;
    return { ok: out.status < 300, status: out.status, json: async () => out.data };
  };
  return { calls, fetchImpl };
}

function integrationModel(hubspot) {
  const updates = [];
  return {
    updates,
    findOne: () => ({ lean: () => ({ connectors: { hubspot } }) }),
    updateOne: async (q, u) => { updates.push(u); return {}; },
  };
}

const callModel = () => { const u = []; return { u, updateOne: async (q, x) => { u.push(x); return {}; } }; };

test("contactFromCall: inbound caller phone, outbound dialed number, name/email from extracted fields", () => {
  assert.deepEqual(contactFromCall({ mode: "phone_inbound", callerPhone: "+1 (415) 555-0100", extracted: { "Full Name": "Maria Lopez Diaz", email: "Maria@Example.com" } }),
    { phone: "+14155550100", email: "maria@example.com", firstname: "Maria", lastname: "Lopez Diaz" });
  assert.equal(contactFromCall({ mode: "phone_outbound", toNumber: "+14155550111", callerPhone: "+1999" }).phone, "+14155550111");
  assert.deepEqual(contactFromCall({ mode: "web_widget", extracted: { email: "not-an-email" } }), { phone: "", email: "", firstname: "", lastname: "" });
  const body = callBody({ _id: "c1", summary: "Booked a demo.", outcome: "booked", extracted: { date: "Friday" }, qaResult: { score: 88 } }, "Ava");
  assert.match(body, /Booked a demo\.\nOutcome: booked · Agent: Ava\nDetails:\n- date: Friday\nAI QA score: 88/);
  assert.equal(looksLikeHubspotToken(TOKEN), true);
  assert.equal(looksLikeHubspotToken("sk_live_x"), false);
});

test("push: existing contact found by phone, call logged with association 194", async () => {
  const hsApi = fakeHubspot({
    "POST /crm/v3/objects/contacts/search": { status: 200, data: { results: [{ id: "501" }] } },
    "POST /crm/v3/objects/calls": { status: 201, data: { id: "9001" } },
  });
  const I = integrationModel({ status: "connected", encryptedToken: encryptSecret(TOKEN) });
  const C = callModel();
  const out = await pushCallToHubspot({ userId: "u1", call: { _id: "c1", mode: "phone_inbound", callerPhone: "+14155550100", summary: "Asked about pricing", outcome: "success", rawDurationSeconds: 65, startedAt: "2026-12-30T10:00:00Z" }, agent: { name: "Ava" }, fetchImpl: hsApi.fetchImpl, IntegrationModel: I, CallModel: C });
  assert.equal(out.status, "synced");
  assert.equal(out.contactId, "501");
  assert.equal(out.engagementId, "9001");
  assert.equal(hsApi.calls[0].auth, "Bearer " + TOKEN);
  const logged = hsApi.calls.find((c) => c.path === "/crm/v3/objects/calls").body;
  assert.equal(logged.properties.hs_call_duration, "65000");
  assert.equal(logged.properties.hs_call_direction, "INBOUND");
  assert.equal(logged.associations[0].to.id, "501");
  assert.equal(logged.associations[0].types[0].associationTypeId, 194);
  assert.equal(C.u[0].$set.crmSync.status, "synced");
  assert.equal(hsApi.calls.filter((c) => c.path === "/crm/v3/objects/contacts").length, 0);
});

test("push: new contact is created when no match; website call without contact info logs an unassociated call", async () => {
  const hsApi = fakeHubspot({
    "POST /crm/v3/objects/contacts/search": { status: 200, data: { results: [] } },
    "POST /crm/v3/objects/contacts": { status: 201, data: { id: "777" } },
    "POST /crm/v3/objects/calls": { status: 201, data: { id: "9002" } },
  });
  const I = integrationModel({ status: "connected", encryptedToken: encryptSecret(TOKEN) });
  const out = await pushCallToHubspot({ userId: "u1", call: { _id: "c2", mode: "phone_outbound", toNumber: "+14155550123", extracted: { name: "Sam Lee" } }, fetchImpl: hsApi.fetchImpl, IntegrationModel: I, CallModel: callModel() });
  assert.equal(out.contactId, "777");
  assert.equal(out.contactCreated, true);
  assert.deepEqual(hsApi.calls.find((c) => c.path === "/crm/v3/objects/contacts").body.properties, { phone: "+14155550123", firstname: "Sam", lastname: "Lee" });
  const hs2 = fakeHubspot({ "POST /crm/v3/objects/calls": { status: 201, data: { id: "9003" } } });
  const out2 = await pushCallToHubspot({ userId: "u1", call: { _id: "c3", mode: "web_widget" }, fetchImpl: hs2.fetchImpl, IntegrationModel: I, CallModel: callModel() });
  assert.equal(out2.status, "synced");
  assert.equal(out2.contactId, "");
  assert.equal(hs2.calls.length, 1);
  assert.equal(hs2.calls[0].body.associations, undefined);
});

test("push: skipped for Test Lab calls, when not connected or paused; HubSpot errors are recorded, never thrown", async () => {
  const hsApi = fakeHubspot({ "POST /crm/v3/objects/contacts/search": { status: 401, data: { message: "Authentication credentials not found" } } });
  const on = integrationModel({ status: "connected", encryptedToken: encryptSecret(TOKEN) });
  assert.equal(await pushCallToHubspot({ userId: "u", call: { _id: "x", mode: "webrtc_test" }, fetchImpl: hsApi.fetchImpl, IntegrationModel: on, CallModel: callModel() }), null);
  assert.equal(await pushCallToHubspot({ userId: "u", call: { _id: "x", mode: "phone_inbound" }, fetchImpl: hsApi.fetchImpl, IntegrationModel: integrationModel({ status: "not_configured" }), CallModel: callModel() }), null);
  assert.equal(await pushCallToHubspot({ userId: "u", call: { _id: "x", mode: "phone_inbound" }, fetchImpl: hsApi.fetchImpl, IntegrationModel: integrationModel({ status: "connected", encryptedToken: encryptSecret(TOKEN), pushCalls: false }), CallModel: callModel() }), null);
  const out = await pushCallToHubspot({ userId: "u", call: { _id: "x", mode: "phone_inbound", callerPhone: "+14155550100" }, fetchImpl: hsApi.fetchImpl, IntegrationModel: on, CallModel: callModel() });
  assert.equal(out.status, "failed");
  assert.match(out.error, /Authentication/);
  assert.equal(on.updates.at(-1).$set["connectors.hubspot.lastError"], out.error);
});

test("verify + save: bad tokens rejected with a clear message, good token stored encrypted", async () => {
  assert.equal((await verifyHubspotToken(TOKEN, { fetchImpl: fakeHubspot({ "GET /crm/v3/objects/contacts": { status: 403, data: {} } }).fetchImpl })).ok, false);
  const bad = await saveHubspotToken({ userId: "u", token: "hello", IntegrationModel: {} });
  assert.equal(bad.status, 400);
  let saved = null;
  const M = { findOneAndUpdate: (q, u) => { saved = u; return { lean: async () => ({ connectors: { hubspot: { status: "connected", encryptedToken: "x", tokenHint: "pat-…cdef" } } }) }; } };
  const ok = await saveHubspotToken({ userId: "u", token: TOKEN, IntegrationModel: M, fetchImpl: fakeHubspot().fetchImpl });
  assert.equal(ok.ok, true);
  assert.equal(ok.hubspot.status, "connected");
  assert.notEqual(saved.$set["connectors.hubspot.encryptedToken"], TOKEN);
  assert.ok(!JSON.stringify(ok).includes(TOKEN));
});

test("dispatchCallWebhook triggers the CRM push even with no webhook configured", async () => {
  let pushed = null;
  const I = { findOne: () => ({ lean: async () => null }) };
  const out = await dispatchCallWebhook({ userId: "u", call: { _id: "c9", mode: "phone_inbound" }, IntegrationModel: I, crmPush: async (x) => { pushed = x; } });
  assert.equal(out, null);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(pushed.call._id, "c9");
});
