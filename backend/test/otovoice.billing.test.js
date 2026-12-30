import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import Stripe from "stripe";
import { buildPriceMap, publicCatalog, PLANS } from "../src/services/otovoice/billing/config.js";
import { computeCallCharge, preCallCheck, affordableSeconds, applyCallCharge, applySmsCharge, canProvisionNumber, voiceTierFor } from "../src/services/otovoice/billing/metering.js";
import { createOtoVoiceStripeWebhookHandler, otovoiceEventContext } from "../src/services/otovoice/billing/stripeWebhook.js";
import { createBillingRouter, validateCheckout } from "../src/routes/otovoiceBillingRoutes.js";
import { startPhoneCall } from "../src/services/otovoice/phone/telnyxPhone.js";

const ENV = {
  STRIPE_PRICE_STARTER_25: "price_starter", STRIPE_PRICE_PRO_99: "price_pro", STRIPE_PRICE_ELITE_299: "price_elite",
  STRIPE_PRICE_PAYG_15: "price_p15", STRIPE_PRICE_PAYG_10: "price_p10", STRIPE_PRICE_PAYG_25: "price_p25",
  STRIPE_PRICE_PAYG_50: "price_p50", STRIPE_PRICE_PAYG_100: "price_p100",
  STRIPE_PRICE_NUM_LOCAL: "price_nl", STRIPE_PRICE_NUM_TOLLFREE: "price_ntf",
  STRIPE_WEBHOOK_SECRET_OTOVOICE: "whsec_test_otovoice_secret",
  STRIPE_SECRET_KEY: "sk_test_dummy",
};
const USER = "6650f0f0f0f0f0f0f0f0f0f0";

/* ---------- tiny in-memory Mongo-ish model ---------- */
let seq = 0;
const get = (o, k) => k.split(".").reduce((a, p) => (a == null ? a : a[p]), o);
function matches(doc, filter = {}) {
  return Object.entries(filter).every(([k, v]) => {
    const dv = get(doc, k);
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      if ("$in" in v) return v.$in.some((x) => String(x ?? "") === String(dv ?? ""));
      if ("$type" in v) return typeof dv === v.$type;
    }
    return String(dv ?? "") === String(v ?? "");
  });
}
function applyUpdate(doc, update, inserting) {
  for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v;
  for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = Number(doc[k] || 0) + v;
  if (inserting) for (const [k, v] of Object.entries(update.$setOnInsert || {})) if (doc[k] === undefined) doc[k] = v;
  if (!update.$set && !update.$inc && !update.$setOnInsert) Object.assign(doc, update);
}
function makeModel({ unique = [], defaults = {} } = {}) {
  const rows = [];
  const wrap = (v) => { const p = Promise.resolve(v); p.lean = async () => (v ? structuredClone(v) : v); p.select = () => p; p.sort = () => p; p.limit = () => p; return p; };
  const checkUnique = (doc) => {
    for (const k of unique) if (doc[k] != null && rows.some((r) => r !== doc && r[k] != null && r[k] === doc[k])) { const e = new Error("dup"); e.code = 11000; throw e; }
  };
  return {
    rows,
    findOne: (f) => wrap(rows.find((r) => matches(r, f)) || null),
    findById: (id) => wrap(rows.find((r) => String(r._id) === String(id)) || null),
    find: (f) => wrap(rows.filter((r) => matches(r, f))),
    async create(d) { const doc = { _id: "id" + (++seq), ...defaults, ...structuredClone(d) }; for (const k of Object.keys(doc)) if (doc[k] === undefined) delete doc[k]; checkUnique(doc); rows.push(doc); return doc; },
    async findOneAndUpdate(f, u, o = {}) {
      let doc = rows.find((r) => matches(r, f));
      if (!doc && o.upsert) { doc = { _id: "id" + (++seq), ...defaults, ...Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v !== "object")) }; applyUpdate(doc, u, true); rows.push(doc); return doc; }
      if (!doc) return null;
      applyUpdate(doc, u, false); return doc;
    },
    async updateOne(f, u) { const doc = rows.find((r) => matches(r, f)); if (doc) applyUpdate(doc, u, false); return { modifiedCount: doc ? 1 : 0 }; },
    async deleteOne(f) { const i = rows.findIndex((r) => matches(r, f)); if (i >= 0) rows.splice(i, 1); return {}; },
  };
}
const walletDefaults = { balanceUsd: 0, plan: "none", subscriptionStatus: "none", completedPaygDeposits: 0, includedMinutesRemaining: 0, includedMinutesTotal: 0, includedNumbersQuota: 0, stripeCustomerId: "", stripeSubscriptionId: "", aiRoutingPaused: false };
function models() {
  return {
    OtoVoiceWallet: makeModel({ unique: ["userId"], defaults: walletDefaults }),
    OtoVoiceWalletLedger: makeModel({ unique: ["idempotencyKey"] }),
    OtoVoiceStripeEvent: makeModel({ unique: ["eventId"] }),
    OtoVoiceUsageLog: makeModel(),
  };
}

const stripe = new Stripe("sk_test_dummy");
function signedReq(event, secret = ENV.STRIPE_WEBHOOK_SECRET_OTOVOICE) {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  return { headers: { "stripe-signature": header }, body: Buffer.from(payload) };
}
function fakeRes() {
  const r = { statusCode: 200, body: null, headersSent: false };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; r.headersSent = true; return r; };
  r.end = () => { r.headersSent = true; return r; };
  return r;
}
const topupEvent = (id, priceId, amount, session = "cs_" + id) => ({
  id, type: "checkout.session.completed", object: "event",
  data: { object: { id: session, object: "checkout.session", mode: "payment", payment_status: "paid", amount_total: amount * 100, customer: "cus_ov1", metadata: { app: "otovoice", otovoiceUserId: USER, kind: "payg_topup", priceId } } },
});
const invoicePaid = (id, invoiceId, priceId, planKey) => ({
  id, type: "invoice.paid", object: "event",
  data: { object: { id: invoiceId, object: "invoice", paid: true, status: "paid", customer: "cus_ov1", amount_paid: 9999,
    parent: { subscription_details: { subscription: "sub_ov1", metadata: { app: "otovoice", otovoiceUserId: USER, planKey } } },
    lines: { data: [{ pricing: { price_details: { price: priceId } }, period: { start: 1798000000, end: 1800600000 } }] } } },
});

test("config maps every STRIPE_PRICE_* env name and exposes no secrets", () => {
  const map = buildPriceMap(ENV);
  assert.equal(map.size, 10);
  assert.equal(map.get("price_pro").planKey, "pro");
  assert.equal(map.get("price_p15").mode, "payment");
  const cat = JSON.stringify(publicCatalog(ENV));
  assert.ok(!cat.includes("whsec_") && !cat.includes("sk_test"));
  assert.equal(PLANS.elite.includedMinutes, 3000);
});

test("webhook rejects a bad or missing signature with 400 and accepts a valid one", async () => {
  const m = models();
  const handler = createOtoVoiceStripeWebhookHandler({ env: ENV, stripe, ...m });
  const ev = topupEvent("evt_sig", "price_p15", 15);
  let res = fakeRes();
  await handler({ headers: { "stripe-signature": "t=1,v1=deadbeef" }, body: Buffer.from(JSON.stringify(ev)) }, res);
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await handler(signedReq(ev, "whsec_wrong"), res);
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await handler({ headers: {}, body: Buffer.from("{}") }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(m.OtoVoiceWallet.rows.length, 0);
  res = fakeRes();
  await handler(signedReq(ev), res);
  assert.equal(res.statusCode, 200);
  assert.equal(m.OtoVoiceWallet.rows[0].balanceUsd, 15);
});

test("webhook returns 503 when the OTO Voice secret is not configured", async () => {
  const res = fakeRes();
  await createOtoVoiceStripeWebhookHandler({ env: { ...ENV, STRIPE_WEBHOOK_SECRET_OTOVOICE: "" }, stripe, ...models() })(signedReq(topupEvent("e", "price_p15", 15)), res);
  assert.equal(res.statusCode, 503);
});

test("duplicate events are idempotent (credited once, 200 duplicate)", async () => {
  const m = models();
  const handler = createOtoVoiceStripeWebhookHandler({ env: ENV, stripe, ...m });
  const ev = topupEvent("evt_dup", "price_p25", 25);
  const r1 = fakeRes(); await handler(signedReq(ev), r1);
  const r2 = fakeRes(); await handler(signedReq(ev), r2);
  assert.equal(r1.statusCode, 200);
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.body.duplicate, true);
  const w = m.OtoVoiceWallet.rows[0];
  assert.equal(w.balanceUsd, 25);
  assert.equal(w.completedPaygDeposits, 1);
  assert.equal(m.OtoVoiceWalletLedger.rows.filter((l) => l.type === "topup").length, 1);
  // Same checkout session re-sent under a different event id is still credited once (ledger key).
  const r3 = fakeRes(); await handler(signedReq(topupEvent("evt_dup2", "price_p25", 25, "cs_evt_dup")), r3);
  assert.equal(m.OtoVoiceWallet.rows[0].balanceUsd, 25);
});

test("non-OTO Voice (dialer) events are acknowledged and ignored", async () => {
  const m = models();
  const handler = createOtoVoiceStripeWebhookHandler({ env: ENV, stripe, ...m });
  const dialer = { id: "evt_dialer", type: "checkout.session.completed", data: { object: { id: "cs_d", mode: "subscription", metadata: { userId: USER, planId: "x" } } } };
  assert.equal(otovoiceEventContext(dialer, ENV), null);
  const res = fakeRes(); await handler(signedReq(dialer), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ignored, true);
  assert.equal(m.OtoVoiceStripeEvent.rows.length, 0);
  assert.equal(m.OtoVoiceWallet.rows.length, 0);
});

test("$10 reload is blocked for a new PAYG user, allowed after the $15 first deposit", async () => {
  const m = models();
  const blocked = validateCheckout({ priceId: "price_p10", mode: "payment", wallet: { completedPaygDeposits: 0 }, env: ENV });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.error, "first_deposit_required");
  assert.equal(blocked.requiredPriceId, "price_p15");
  assert.equal(validateCheckout({ priceId: "price_p15", mode: "payment", wallet: {}, env: ENV }).ok, true);
  assert.equal(validateCheckout({ priceId: "price_unknown", wallet: {}, env: ENV }).status, 400);
  assert.equal(validateCheckout({ priceId: "price_p15", mode: "subscription", wallet: {}, env: ENV }).error, "mode_mismatch");
  assert.equal(validateCheckout({ priceId: "price_nl", wallet: {}, env: ENV }).error, "use_numbers_page");

  // Through the HTTP route with a fake Stripe client.
  const created = [];
  const fakeStripe = {
    customers: { create: async () => ({ id: "cus_new" }) },
    checkout: { sessions: { create: async (p) => { created.push(p); return { id: "cs_x", url: "https://checkout.stripe.com/c/pay/cs_x" }; } } },
    billingPortal: { sessions: { create: async () => ({ url: "https://billing.stripe.com/p/session/x" }) } },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = USER; req.user = { email: "a@b.co" }; next(); });
  app.use("/api/billing", createBillingRouter({ ...m, env: ENV, getStripe: () => fakeStripe }));
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port + "/api/billing";
  const post = (p, body) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  try {
    let r = await post("/checkout-session", { priceId: "price_p10", mode: "payment" });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "first_deposit_required");
    r = await post("/portal");
    assert.equal(r.status, 400); // no billing account yet
    r = await post("/checkout-session", { priceId: "price_p15", mode: "payment" });
    assert.equal(r.status, 200);
    assert.equal(created[0].mode, "payment");
    assert.equal(created[0].customer, "cus_new");
    assert.equal(created[0].metadata.app, "otovoice");
    assert.equal(created[0].metadata.otovoiceUserId, USER);
    assert.equal(created[0].metadata.kind, "payg_topup");

    const handler = createOtoVoiceStripeWebhookHandler({ env: ENV, stripe, ...m });
    const res = fakeRes(); await handler(signedReq(topupEvent("evt_first", "price_p15", 15)), res);
    assert.equal(res.statusCode, 200);
    r = await post("/checkout-session", { priceId: "price_p10", mode: "payment" });
    assert.equal(r.status, 200);

    r = await post("/checkout-session", { priceId: "price_pro", mode: "subscription" });
    assert.equal(r.status, 200);
    const sub = created[created.length - 1];
    assert.equal(sub.mode, "subscription");
    assert.equal(sub.subscription_data.metadata.app, "otovoice");
    assert.equal(sub.subscription_data.metadata.isAddon, "true");
    r = await post("/portal");
    assert.equal(r.status, 200);
    // The page's static catalog checks out by key.
    r = await post("/checkout-session", { topup: "payg_25" });
    assert.equal(r.status, 200);
    assert.equal(created[created.length - 1].line_items[0].price, "price_p25");
    r = await post("/checkout-session", { plan: "elite" });
    assert.equal(r.status, 200);
    assert.equal(created[created.length - 1].line_items[0].price, "price_elite");
    assert.equal(created[created.length - 1].mode, "subscription");
    r = await post("/checkout-session", { plan: "platinum" });
    assert.equal(r.status, 400);
    const sum = await (await fetch(base + "/summary")).json();
    assert.equal(sum.wallet.balanceUsd, 15);
    assert.equal(sum.wallet.completedPaygDeposits, 1);
    assert.equal(sum.catalog.plans.length, 3);
  } finally {
    server.close();
  }
});

test("invoice.paid sets/resets included minutes and numbers for the cycle; usage draws minutes first", async () => {
  const m = models();
  const handler = createOtoVoiceStripeWebhookHandler({ env: ENV, stripe, ...m });
  let res = fakeRes(); await handler(signedReq(invoicePaid("evt_inv1", "in_1", "price_pro", "pro")), res);
  assert.equal(res.statusCode, 200);
  let w = m.OtoVoiceWallet.rows[0];
  assert.equal(w.plan, "pro");
  assert.equal(w.subscriptionStatus, "active");
  assert.equal(w.includedMinutesRemaining, 900);
  assert.equal(w.includedNumbersQuota, 1);

  const charge = await applyCallCharge({ WalletModel: m.OtoVoiceWallet, LedgerModel: m.OtoVoiceWalletLedger, userId: USER, callId: "call1", minutes: 10, tier: "cartesia" });
  assert.equal(charge.includedUsed, 10);
  assert.equal(charge.costUsd, 0);
  assert.equal(w.includedMinutesRemaining, 890);
  // Same call settled twice -> charged once.
  await applyCallCharge({ WalletModel: m.OtoVoiceWallet, LedgerModel: m.OtoVoiceWalletLedger, userId: USER, callId: "call1", minutes: 10, tier: "cartesia" });
  assert.equal(w.includedMinutesRemaining, 890);

  res = fakeRes(); await handler(signedReq(invoicePaid("evt_inv2", "in_2", "price_pro", "pro")), res);
  assert.equal(w.includedMinutesRemaining, 900);

  // Upgrade mid-cycle via portal: minutes already used count against the new allowance.
  await applyCallCharge({ WalletModel: m.OtoVoiceWallet, LedgerModel: m.OtoVoiceWalletLedger, userId: USER, callId: "call2", minutes: 100, tier: "standard" });
  res = fakeRes();
  await handler(signedReq({ id: "evt_up", type: "customer.subscription.updated", data: { object: { id: "sub_ov1", customer: "cus_ov1", status: "active", metadata: { app: "otovoice", otovoiceUserId: USER }, items: { data: [{ price: { id: "price_elite" } }] } } } }), res);
  assert.equal(w.plan, "elite");
  assert.equal(w.includedMinutesRemaining, 2900);
  assert.equal(w.includedNumbersQuota, 1);

  // Payment failure with empty wallet: entitlements removed and AI routing paused.
  res = fakeRes();
  await handler(signedReq({ id: "evt_fail", type: "invoice.payment_failed", data: { object: { id: "in_3", customer: "cus_ov1", parent: { subscription_details: { subscription: "sub_ov1", metadata: { app: "otovoice", otovoiceUserId: USER } } }, lines: { data: [] } } } }), res);
  assert.equal(w.subscriptionStatus, "past_due");
  assert.equal(w.includedMinutesRemaining, 0);
  assert.equal(w.aiRoutingPaused, true);
  assert.equal(preCallCheck(w, "standard").allowed, false);

  res = fakeRes();
  await handler(signedReq({ id: "evt_del", type: "customer.subscription.deleted", data: { object: { id: "sub_ov1", customer: "cus_ov1", status: "canceled", metadata: { app: "otovoice", otovoiceUserId: USER }, items: { data: [{ price: { id: "price_elite" } }] } } } }), res);
  assert.equal(w.plan, "none");
  assert.equal(w.stripeSubscriptionId, "");
});

test("metering rates: PAYG, Starter (Cartesia from wallet), Pro/Elite overage, SMS", async () => {
  assert.equal(computeCallCharge({ balanceUsd: 5 }, 3, "cartesia").costUsd, 0.36);
  assert.equal(computeCallCharge({ balanceUsd: 5 }, 3, "standard").costUsd, 0.27);
  const starter = { plan: "starter", subscriptionStatus: "active", includedMinutesRemaining: 2, balanceUsd: 5 };
  assert.deepEqual([computeCallCharge(starter, 3, "standard").includedUsed, computeCallCharge(starter, 3, "standard").costUsd], [2, 0.08]);
  assert.deepEqual([computeCallCharge(starter, 3, "cartesia").includedUsed, computeCallCharge(starter, 3, "cartesia").costUsd], [0, 0.33]);
  const elite = { plan: "elite", subscriptionStatus: "active", includedMinutesRemaining: 0, balanceUsd: 5 };
  assert.equal(computeCallCharge(elite, 10, "standard").costUsd, 0.7);
  assert.equal(computeCallCharge(elite, 10, "cartesia").costUsd, 1);
  const pro = { plan: "pro", subscriptionStatus: "past_due", includedMinutesRemaining: 500, balanceUsd: 5 };
  assert.equal(computeCallCharge(pro, 1, "cartesia").rateUsd, 0.12); // inactive plan -> PAYG
  assert.equal(affordableSeconds({ balanceUsd: 0.5 }, "standard"), 5 * 60);
  assert.equal(affordableSeconds({ plan: "pro", subscriptionStatus: "active", includedMinutesRemaining: 3, balanceUsd: 0.12 }, "cartesia"), 4 * 60);
  assert.equal(voiceTierFor({ voice: "aura-2-thalia-en" }, null, { cartesiaOn: true }), "standard");
  assert.equal(voiceTierFor({ voice: "x" }, { providers: { tts: { provider: "cartesia" } } }, { cartesiaOn: true }), "cartesia");
  assert.equal(voiceTierFor({ voice: "x" }, { providers: { tts: { provider: "cartesia" } } }, { cartesiaOn: false }), "standard");

  const m = models();
  await m.OtoVoiceWallet.create({ userId: USER, balanceUsd: 1 });
  const sms = await applySmsCharge({ WalletModel: m.OtoVoiceWallet, LedgerModel: m.OtoVoiceWalletLedger, userId: USER, segments: 3, ref: "msg1" });
  assert.equal(sms.costUsd, 0.06);
  assert.equal(Math.round(m.OtoVoiceWallet.rows[0].balanceUsd * 100) / 100, 0.94);
  assert.equal(canProvisionNumber({ plan: "elite", subscriptionStatus: "active", includedNumbersQuota: 1 }, 0).allowed, true);
  assert.equal(canProvisionNumber({ plan: "elite", subscriptionStatus: "active", includedNumbersQuota: 1 }, 1).allowed, false);
  assert.equal(canProvisionNumber({}, 0).allowed, false);
});

test("$0 balance blocks a billable AI call with a top-up prompt; test mode stays free", async () => {
  const gate = preCallCheck({ balanceUsd: 0 }, "standard");
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, "otovoice_plan_required");
  assert.equal(gate.code, "OTOVOICE_PLAN_REQUIRED");
  assert.equal(gate.topUpUrl, "/otovoice/billing");
  assert.match(gate.message, /OTO Voice/);
  assert.equal(preCallCheck({ balanceUsd: 0 }, "standard", { free: true }).allowed, true);
  assert.equal(preCallCheck({ plan: "starter", subscriptionStatus: "active", includedMinutesRemaining: 5, balanceUsd: 0 }, "standard").allowed, true);
  assert.equal(preCallCheck({ plan: "starter", subscriptionStatus: "active", includedMinutesRemaining: 5, balanceUsd: 0 }, "cartesia").allowed, false);

  const q = (v) => ({ lean: async () => v, select() { return this; } });
  let dialed = 0;
  const deps = (wallet) => ({
    config: { enabled: true, apiKey: "k", connectionId: "c1", publicBase: "https://otodial.com", maxConcurrent: 3, testCallsPerDay: 2, maxSeconds: 600 },
    OtoVoiceAgent: { findOne: () => q({ _id: "a".repeat(24), name: "Agent", callerId: "" }) },
    PhoneNumber: { find: () => q([{ phoneNumber: "+18334932923" }]) },
    OtoVoiceContact: { findOne: () => q(null) },
    OtoVoiceWallet: { findOne: () => q(wallet) },
    OtoVoiceCall: { countDocuments: async () => 0, create: async (doc) => ({ _id: "c".repeat(24), ...doc }), findByIdAndUpdate: async () => null, findById: () => q(null) },
    engineHealth: async () => ({ enabled: true, healthy: true }),
    prepareLive: async () => ({ integration: null }),
    forwardPrepare: async () => ({ status: 200, data: { ok: true } }),
    fetchImpl: async () => { dialed += 1; return { ok: true, status: 200, json: async () => ({ data: { call_control_id: "v3:x" } }) }; },
  });
  const blocked = await startPhoneCall({ userId: USER, agentId: "a".repeat(24), toNumber: "+14155552671", kind: "outbound" }, deps({ testMode: false, balanceUsd: 0 }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 402);
  assert.equal(blocked.error, "otovoice_plan_required");
  assert.match(blocked.message, /OTO Voice/);
  assert.equal(dialed, 0);
  const free = await startPhoneCall({ userId: USER, agentId: "a".repeat(24), toNumber: "+14155552671", kind: "test" }, deps({ testMode: true, balanceUsd: 0 }));
  assert.equal(free.ok, true);
  assert.equal(free.testCall, true);
});
