import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { processOtoVoiceEvent } from "../src/services/otovoice/billing/stripeWebhook.js";
import { tryAcquireTenantLine, releaseSlot } from "../src/services/otovoice/billing/concurrency.js";
import { telnyxEmailWebhookAuthorized } from "../src/routes/otovoiceFollowupsRoutes.js";

const UID = "65a0000000000000000000aa";
const env = { STRIPE_PRICE_EXTRA_LINE: "price_extra", STRIPE_PRICE_PRO_99: "price_pro", STRIPE_PRICE_STARTER_25: "price_starter" };

function fakeW(docs) {
  const match = (d, q) => Object.entries(q).every(([k, v]) => String(d[k] ?? "") === String(v));
  return {
    docs,
    findOne: async (q) => docs.find((d) => match(d, q)) || null,
    findOneAndUpdate: async (q, u, o) => {
      let d = docs.find((x) => match(x, q));
      if (!d && o?.upsert) { d = { _id: "w" + docs.length, ...q, ...(u.$setOnInsert || {}) }; docs.push(d); }
      if (d) Object.assign(d, u.$set || {});
      return d;
    },
    updateOne: async (q, u) => { const d = docs.find((x) => (q._id ? x._id === q._id : match(x, q))); if (d) Object.assign(d, u.$set || {}); return {}; },
  };
}
const L = { create: async () => ({}), updateOne: async () => ({}) };
const sub = (id, status, items, meta = {}) => ({ id, object: "subscription", status, customer: "cus_1", metadata: meta, items: { data: items } });
const item = (id, price, quantity) => ({ id, price: { id: price }, quantity });
const ev = (type, object) => ({ id: "evt_" + Math.random().toString(36).slice(2), type, data: { object } });
const XM = { app: "otovoice", kind: "extra_line", otovoiceUserId: UID };

describe("OTO Voice extra concurrent line webhook lifecycle", () => {
  it("standalone add-on: purchase, quantity change, past_due, recovery, payment failure, cancel", async () => {
    const W = fakeW([{ _id: "w1", userId: UID, plan: "none", extraConcurrentLines: 0, stripeCustomerId: "cus_1" }]);
    const subs = { sub_x: sub("sub_x", "active", [item("si_x", "price_extra", 1)], XM) };
    const deps = { OtoVoiceWallet: W, OtoVoiceWalletLedger: L, env, stripe: { subscriptions: { retrieve: async (id) => subs[id] } } };
    const ctx = { userId: UID };
    const r = await processOtoVoiceEvent(ev("checkout.session.completed", { id: "cs_1", status: "complete", mode: "subscription", subscription: "sub_x", customer: "cus_1", metadata: XM }), ctx, deps);
    assert.equal(r.extraConcurrentLines, 1);
    assert.equal(W.docs[0].stripeExtraLineSubscriptionId, "sub_x");
    assert.equal(W.docs[0].stripeExtraLineItemId, "si_x");

    subs.sub_x = sub("sub_x", "active", [item("si_x", "price_extra", 2)], XM);
    await processOtoVoiceEvent(ev("customer.subscription.updated", subs.sub_x), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 2);

    await processOtoVoiceEvent(ev("customer.subscription.updated", sub("sub_x", "past_due", [item("si_x", "price_extra", 2)], XM)), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 0, "past_due drops paid lines");

    await processOtoVoiceEvent(ev("invoice.paid", { id: "in_1", customer: "cus_1", status: "paid", parent: { subscription_details: { subscription: "sub_x", metadata: XM } }, lines: { data: [{ price: { id: "price_extra" }, quantity: 2 }] } }), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 2, "paid invoice restores lines");

    await processOtoVoiceEvent(ev("invoice.payment_failed", { id: "in_2", customer: "cus_1", parent: { subscription_details: { subscription: "sub_x", metadata: { app: "otovoice", kind: "extra_line" } } }, lines: { data: [{ price: { id: "price_extra" }, quantity: 2 }] } }), { userId: "" }, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 0, "payment failure drops lines (wallet found by add-on subscription)");

    await processOtoVoiceEvent(ev("customer.subscription.deleted", sub("sub_x", "canceled", [item("si_x", "price_extra", 2)], XM)), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 0);
    assert.equal(W.docs[0].stripeExtraLineSubscriptionId, "");
    assert.equal(W.docs[0].stripeExtraLineItemId, "");
  });

  it("extra line on the plan subscription follows quantity down to zero and stops on cancel / payment failure", async () => {
    const W = fakeW([{ _id: "w1", userId: UID, plan: "pro", subscriptionStatus: "active", stripeSubscriptionId: "sub_p", stripeCustomerId: "cus_1", extraConcurrentLines: 0, includedMinutesTotal: 900, includedMinutesRemaining: 900 }]);
    const deps = { OtoVoiceWallet: W, OtoVoiceWalletLedger: L, env, stripe: { subscriptions: { retrieve: async () => null } } };
    const ctx = { userId: UID };
    const PM = { app: "otovoice", otovoiceUserId: UID };
    await processOtoVoiceEvent(ev("customer.subscription.updated", sub("sub_p", "active", [item("si_p", "price_pro", 1), item("si_e", "price_extra", 3)], PM)), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 3);
    assert.equal(W.docs[0].stripeExtraLineItemId, "si_e");
    assert.equal(W.docs[0].stripeExtraLineSubscriptionId, "sub_p");

    await processOtoVoiceEvent(ev("customer.subscription.updated", sub("sub_p", "active", [item("si_p", "price_pro", 1)], PM)), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 0, "removing the item removes the lines");
    assert.equal(W.docs[0].stripeExtraLineItemId, "");

    await processOtoVoiceEvent(ev("customer.subscription.updated", sub("sub_p", "active", [item("si_p", "price_pro", 1), item("si_e2", "price_extra", 1)], PM)), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 1);
    await processOtoVoiceEvent(ev("invoice.payment_failed", { id: "in_3", customer: "cus_1", parent: { subscription_details: { subscription: "sub_p", metadata: PM } }, lines: { data: [{ price: { id: "price_pro" } }, { price: { id: "price_extra" } }] } }), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 0, "plan payment failure drops extra lines");

    await processOtoVoiceEvent(ev("customer.subscription.deleted", sub("sub_p", "canceled", [item("si_p", "price_pro", 1), item("si_e2", "price_extra", 1)], PM)), ctx, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 0);
    assert.equal(W.docs[0].stripeExtraLineItemId, "");
    assert.equal(W.docs[0].stripeExtraLineSubscriptionId, "");
  });

  it("a plan subscription update never wipes lines held on a separate add-on subscription", async () => {
    const W = fakeW([{ _id: "w1", userId: UID, plan: "pro", subscriptionStatus: "active", stripeSubscriptionId: "sub_p", extraConcurrentLines: 2, stripeExtraLineSubscriptionId: "sub_x", stripeExtraLineItemId: "si_x" }]);
    const deps = { OtoVoiceWallet: W, OtoVoiceWalletLedger: L, env, stripe: { subscriptions: { retrieve: async () => null } } };
    await processOtoVoiceEvent(ev("customer.subscription.updated", sub("sub_p", "active", [item("si_p", "price_pro", 1)], { app: "otovoice", otovoiceUserId: UID })), { userId: UID }, deps);
    assert.equal(W.docs[0].extraConcurrentLines, 2);
    assert.equal(W.docs[0].stripeExtraLineSubscriptionId, "sub_x");
  });
});

describe("OTO Voice concurrency gate counts other calls only", () => {
  const wallet = { userId: UID, plan: "none" };
  const Wallet = { findOne: () => ({ lean: async () => wallet }) };
  const calls = [];
  const Call = { countDocuments: async (q) => calls.filter((c) => c.status !== "completed" && (!q._id || c._id !== q._id.$ne)).length };
  it("admits the first PAYG call although it is already saved as queued, rejects a second, frees the line after the call ends", async () => {
    calls.push({ _id: "65a0000000000000000000c1", status: "queued" });
    const a = await tryAcquireTenantLine({ userId: UID, callId: "65a0000000000000000000c1", Wallet, Call });
    assert.equal(a.ok, true);
    calls.push({ _id: "65a0000000000000000000c2", status: "queued" });
    const b = await tryAcquireTenantLine({ userId: UID, callId: "65a0000000000000000000c2", Wallet, Call });
    assert.equal(b.ok, false);
    assert.equal(b.max, 1);
    calls[0].status = "completed";
    calls.pop();
    releaseSlot(UID, "65a0000000000000000000c1");
    const c = await tryAcquireTenantLine({ userId: UID, callId: "65a0000000000000000000c3", Wallet, Call });
    assert.equal(c.ok, true, "line frees after the call ends");
    releaseSlot(UID, "65a0000000000000000000c3");
  });
});

describe("Telnyx Email webhook auth", () => {
  it("accepts a valid Ed25519 signature or the shared token, rejects everything else", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64");
    const e = { TELNYX_PUBLIC_KEY: raw, OTOVOICE_EMAIL_WEBHOOK_TOKEN: "tok_abcdefghijklmnop" };
    const body = Buffer.from(JSON.stringify({ data: { event_type: "email.delivered", payload: { id: "m1" } } }));
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto.sign(null, Buffer.concat([Buffer.from(ts + "|"), body]), privateKey).toString("base64");
    const req = (headers, query = {}) => ({ rawBody: body, query, headers, get: (n) => headers[n] });
    assert.equal(telnyxEmailWebhookAuthorized(req({ "telnyx-signature-ed25519": sig, "telnyx-timestamp": ts }), e), true);
    assert.equal(telnyxEmailWebhookAuthorized(req({}, { token: "tok_abcdefghijklmnop" }), e), true);
    assert.equal(telnyxEmailWebhookAuthorized(req({}, { token: "wrong" }), e), false);
    assert.equal(telnyxEmailWebhookAuthorized(req({ "telnyx-signature-ed25519": sig, "telnyx-timestamp": String(Number(ts) + 1) }), e), false);
    assert.equal(telnyxEmailWebhookAuthorized(req({}), { TELNYX_PUBLIC_KEY: raw }), false);
  });
});
