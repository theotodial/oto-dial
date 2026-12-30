import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { searchNumbers, provisionNumber, releaseNumber, toNanpE164 } from "../src/services/otovoice/numbers/provisioning.js";
import { createNumbersRouter } from "../src/routes/otovoiceNumbersRoutes.js";
import { isNumberAddonEvent, processOtoVoiceEvent } from "../src/services/otovoice/billing/stripeWebhook.js";
import { validateCheckout } from "../src/routes/otovoiceBillingRoutes.js";

const ENV = { TELNYX_API_KEY: "k", OTOVOICE_TELNYX_CONNECTION_ID: "conn-ai", STRIPE_PRICE_NUM_LOCAL: "price_nl", STRIPE_PRICE_NUM_TOLLFREE: "price_nt", STRIPE_PRICE_PRO_99: "price_pro" };
const q = (v) => ({ lean: async () => v, select() { return this; } });
const UID = "a".repeat(24);

function memNumbers() {
  const docs = [];
  let n = 0;
  const match = (d, f) => Object.entries(f).every(([k, v]) => {
    if (v && typeof v === "object" && "$in" in v) return v.$in.includes(d[k]);
    if (v && typeof v === "object" && "$ne" in v) return d[k] !== v.$ne;
    if (v && typeof v === "object" && "$gte" in v) return true;
    return String(d[k]) === String(v);
  });
  const M = {
    docs,
    create: async (d) => { const doc = { _id: String(++n).padStart(24, "0"), createdAt: new Date(), ...d }; docs.push(doc); return { ...doc, toObject: () => ({ ...doc }) }; },
    findById: (id) => q(docs.find((d) => d._id === String(id)) || null),
    findOne: (f) => q(docs.find((d) => match(d, f)) || null),
    find: (f) => ({ sort: () => ({ lean: async () => docs.filter((d) => match(d, f)) }) }),
    countDocuments: async (f) => docs.filter((d) => match(d, f)).length,
    updateOne: async (f, u) => { const d = docs.find((x) => match(x, f)); if (d) Object.assign(d, u.$set || {}); return {}; },
    findOneAndUpdate: async (f, u) => { const d = docs.find((x) => match(x, f)); if (d) Object.assign(d, u.$set || {}); return d || null; },
  };
  return M;
}

function telnyxFake({ orderOk = true } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    const u = new URL(url);
    if (u.pathname.endsWith("/available_phone_numbers")) return { ok: true, status: 200, json: async () => ({ data: [
      { phone_number: "+14155550111", phone_number_type: "local", features: [{ name: "voice" }, { name: "sms" }], cost_information: { monthly_cost: "1.0", upfront_cost: "1.0" }, region_information: [{ region_type: "location", region_name: "SAN FRANCISCO" }, { region_type: "state", region_name: "CA" }] },
      { phone_number: "+14155550222", phone_number_type: "local", features: [{ name: "voice" }], cost_information: { monthly_cost: "9.0", upfront_cost: "1.0" } },
      { phone_number: "+14155550333", phone_number_type: "local", features: [{ name: "sms" }], cost_information: { monthly_cost: "1.0", upfront_cost: "1.0" } },
    ] }) };
    if (u.pathname.endsWith("/number_orders")) return orderOk ? { ok: true, status: 200, json: async () => ({ data: { id: "ord_1" } }) } : { ok: false, status: 422, json: async () => ({ errors: [{ detail: "Number not available" }] }) };
    if (u.pathname.endsWith("/phone_numbers") && (init.method || "GET") === "GET") return { ok: true, status: 200, json: async () => ({ data: [{ id: "pn_1" }] }) };
    if (u.pathname.includes("/phone_numbers/")) return { ok: true, status: 200, json: async () => ({}) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { calls, fetchImpl };
}

test("search keeps voice numbers within the cost cap and labels the region", async () => {
  const t = telnyxFake();
  const out = await searchNumbers({ country: "US", type: "local", areaCode: "415" }, { env: ENV, fetchImpl: t.fetchImpl });
  assert.equal(out.ok, true);
  assert.deepEqual(out.numbers.map((n) => n.phoneNumber), ["+14155550111"]);
  assert.equal(out.numbers[0].region, "San Francisco, CA");
  assert.match(t.calls[0].url, /filter%5Bnational_destination_code%5D=415/);
  assert.equal((await searchNumbers({}, { env: {} })).error, "carrier_not_configured");
  assert.equal(toNanpE164("+923001234567"), "");
});

test("provisioning orders onto the AI connection, creates the PhoneNumber and routes the agent", async () => {
  const N = memNumbers();
  const pn = []; const routes = [];
  const P = { findOne: () => q(null), findOneAndUpdate: async (f, u) => { pn.push({ f, u }); return {}; }, updateOne: async () => ({}) };
  const I = { findOneAndUpdate: async (f, u) => { routes.push(u); return {}; }, updateOne: async () => ({}) };
  const doc = await N.create({ userId: UID, phoneNumber: "+14155550111", countryCode: "US", numberType: "local", source: "plan", status: "provisioning", agentId: "b".repeat(24) });
  const t = telnyxFake();
  const r = await provisionNumber(doc._id, { OtoVoiceNumber: N, PhoneNumber: P, OtoVoiceIntegration: I, env: ENV, fetchImpl: t.fetchImpl, lookupDelayMs: 0 });
  assert.equal(r.ok, true);
  const order = t.calls.find((c) => c.url.endsWith("/number_orders"));
  assert.equal(order.body.connection_id, "conn-ai");
  assert.equal(order.body.phone_numbers[0].phone_number, "+14155550111");
  assert.equal(pn[0].u.$set.telnyxPhoneNumberId, "pn_1");
  assert.equal(N.docs[0].status, "active");
  assert.ok(routes.some((u) => u.$push?.numberRoutes?.agentId === "b".repeat(24)));
  // idempotent
  assert.equal((await provisionNumber(doc._id, { OtoVoiceNumber: N, PhoneNumber: P, OtoVoiceIntegration: I, env: ENV, fetchImpl: t.fetchImpl })).already, true);
});

test("a Mongo save error after Telnyx success rolls the number back", async () => {
  const N = memNumbers();
  const P = { findOne: () => q(null), findOneAndUpdate: async () => { throw new Error("mongo_save_failed"); } };
  const doc = await N.create({ userId: UID, phoneNumber: "+14155550111", countryCode: "US", source: "plan", status: "provisioning" });
  const t = telnyxFake();
  const r = await provisionNumber(doc._id, {
    OtoVoiceNumber: N, PhoneNumber: P, env: ENV, fetchImpl: t.fetchImpl, lookupDelayMs: 0, persistFail: true,
    rollbackFailedOtoVoiceNumberPurchase: async () => ({ released: true, quarantined: false }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, "persist_failed");
  assert.equal(r.rolledBack, true);
  assert.ok(t.calls.some((c) => c.url.endsWith("/number_orders")));
});

test("a carrier order failure marks the number failed without creating a PhoneNumber", async () => {
  const N = memNumbers();
  let created = false;
  const P = { findOne: () => q(null), findOneAndUpdate: async () => { created = true; } };
  const doc = await N.create({ userId: UID, phoneNumber: "+14155550111", source: "plan", status: "provisioning" });
  const r = await provisionNumber(doc._id, { OtoVoiceNumber: N, PhoneNumber: P, env: ENV, fetchImpl: telnyxFake({ orderOk: false }).fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(N.docs[0].status, "failed");
  assert.equal(created, false);
});

test("release deletes the Telnyx number and marks it released", async () => {
  const N = memNumbers();
  const doc = await N.create({ userId: UID, phoneNumber: "+14155550111", source: "addon", status: "active", telnyxPhoneNumberId: "pn_1" });
  const t = telnyxFake();
  const P = { updateOne: async () => ({}) };
  const I = { updateOne: async () => ({}) };
  const r = await releaseNumber(doc._id, { OtoVoiceNumber: N, PhoneNumber: P, OtoVoiceIntegration: I, env: ENV, fetchImpl: t.fetchImpl });
  assert.equal(r.ok, true);
  assert.ok(t.calls.some((c) => c.method === "DELETE" && c.url.endsWith("/phone_numbers/pn_1")));
  assert.equal(N.docs[0].status, "released");
});

async function call(router, method, path, body, userId = UID) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; req.user = { email: "o@x.com" }; next(); });
  app.use(router);
  const server = app.listen(0);
  try {
    const res = await fetch("http://127.0.0.1:" + server.address().port + path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  } finally { server.close(); }
}

function routerRig({ wallet = {}, stripe = null } = {}) {
  const N = memNumbers();
  const provisioned = [];
  const router = createNumbersRouter({
    OtoVoiceNumber: N,
    OtoVoiceWallet: { findOne: () => q(wallet), findOneAndUpdate: async () => ({ _id: "w", ...wallet }), updateOne: async () => ({}) },
    OtoVoiceAgent: { findOne: () => q(null) },
    env: ENV, numbersEnabled: () => true, getStripe: () => stripe,
    confirmAvailable: async (num) => (num === "+14155550111" ? { phoneNumber: num, region: "San Francisco, CA" } : null),
    acquireOtoVoiceNumberLock: async () => ({ lock: { _id: "lock1" } }),
    releaseOtoVoiceNumberLock: async () => ({}),
    countOccupiedOtoVoiceNumbers: async (userId, N) => N.countDocuments({ userId, status: { $in: ["pending_payment", "provisioning", "active", "past_due"] } }),
    provisionNumber: async (id) => { provisioned.push(id); const d = N.docs.find((x) => x._id === String(id)); d.status = "active"; return { ok: true }; },
    releaseNumber: async (id) => { const d = N.docs.find((x) => x._id === String(id)); d.status = "released"; return { ok: true }; },
  });
  return { N, router, provisioned };
}

test("plan-included number is bought immediately; a second number is rejected before Telnyx", async () => {
  const sessions = [];
  const stripe = { customers: { create: async () => ({ id: "cus_1" }) }, checkout: { sessions: { create: async (p) => { sessions.push(p); return { id: "cs_1", url: "https://checkout.stripe.com/x" }; } } }, subscriptions: { cancel: async () => ({}) } };
  const rig = routerRig({ wallet: { plan: "pro", subscriptionStatus: "active", includedNumbersQuota: 1, stripeCustomerId: "cus_1" }, stripe });
  const first = await call(rig.router, "POST", "/numbers/purchase", { phoneNumber: "+14155550111", type: "local" });
  assert.equal(first.status, 200);
  assert.equal(first.body.included, true);
  assert.equal(rig.provisioned.length, 1);
  const second = await call(rig.router, "POST", "/numbers/purchase", { phoneNumber: "+14155550111", type: "local" });
  assert.equal(second.status, 409);
  assert.equal(second.body.code, "OTOVOICE_NUMBER_LIMIT");
  assert.equal(sessions.length, 0);
  assert.equal(rig.provisioned.length, 1);
});

test("no plan and no add-on price: purchase refused with a clear message; unavailable number is 409", async () => {
  const locked = routerRig({ wallet: { plan: "none" }, stripe: null });
  const r = await call(locked.router, "POST", "/numbers/purchase", { phoneNumber: "+14155550111" });
  assert.equal(r.status, 402);
  assert.equal(r.body.code, "OTOVOICE_PLAN_REQUIRED");
  const rig = routerRig({ wallet: { plan: "pro", subscriptionStatus: "active", includedNumbersQuota: 1 }, stripe: null });
  assert.equal((await call(rig.router, "POST", "/numbers/purchase", { phoneNumber: "+14155550999" })).status, 409);
  assert.equal((await call(rig.router, "POST", "/numbers/purchase", { phoneNumber: "+923001234567" })).status, 400);
});

test("release cancels the add-on subscription and only works on your own number", async () => {
  const cancelled = [];
  const stripe = { subscriptions: { cancel: async (id) => { cancelled.push(id); } } };
  const rig = routerRig({ wallet: {}, stripe });
  const d = await rig.N.create({ userId: UID, phoneNumber: "+14155550111", source: "addon", status: "active", stripeSubscriptionId: "sub_9" });
  assert.equal((await call(rig.router, "DELETE", "/numbers/" + d._id, null, "c".repeat(24))).status, 404);
  const ok = await call(rig.router, "DELETE", "/numbers/" + d._id);
  assert.equal(ok.status, 200);
  assert.deepEqual(cancelled, ["sub_9"]);
  assert.equal(rig.N.docs[0].status, "released");
});

test("Stripe: number add-on events never touch the plan wallet; paid checkout provisions, cancel releases", async () => {
  const ev = (type, object) => ({ id: "evt_" + type, type, data: { object } });
  const checkout = ev("checkout.session.completed", { mode: "subscription", payment_status: "paid", subscription: "sub_9", metadata: { app: "otovoice", kind: "number_addon", otovoiceUserId: UID, otovoiceNumberId: "1".padStart(24, "0") } });
  assert.equal(isNumberAddonEvent(checkout, ENV), true);
  const deleted = ev("customer.subscription.deleted", { id: "sub_9", metadata: { app: "otovoice", kind: "number_addon" }, items: { data: [{ price: { id: "price_nl" } }] } });
  assert.equal(isNumberAddonEvent(deleted, ENV), true);
  const planDeleted = ev("customer.subscription.deleted", { id: "sub_p", metadata: { app: "otovoice" }, items: { data: [{ price: { id: "price_pro" } }] } });
  assert.equal(isNumberAddonEvent(planDeleted, ENV), false);
  const N = memNumbers();
  await N.create({ userId: UID, phoneNumber: "+14155550111", source: "addon", status: "pending_payment" });
  const walletTouched = { findOneAndUpdate: async () => { throw new Error("wallet must not change"); }, updateOne: async () => { throw new Error("wallet must not change"); }, findOne: () => q(null) };
  let provisioned = 0; let released = 0;
  const deps = { env: ENV, OtoVoiceNumber: N, OtoVoiceWallet: walletTouched, provisionNumber: async () => { provisioned += 1; return { ok: true }; }, releaseNumber: async () => { released += 1; return { ok: true }; } };
  const r1 = await processOtoVoiceEvent(checkout, { userId: UID }, deps);
  assert.equal(r1.numberProvisioned, true);
  assert.equal(N.docs[0].stripeSubscriptionId, "sub_9");
  N.docs[0].status = "active";
  const r2 = await processOtoVoiceEvent(deleted, { userId: "" }, deps);
  assert.equal(r2.numberReleased, true);
  assert.equal(provisioned, 1); assert.equal(released, 1);
  assert.equal(validateCheckout({ priceId: "price_nl", wallet: {}, env: ENV }).error, "use_numbers_page");
});
