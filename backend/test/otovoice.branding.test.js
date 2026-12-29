import test from "node:test";
import assert from "node:assert/strict";
import { setCallerName, cleanCallerName, numberTrust } from "../src/services/otovoice/numbers/provisioning.js";

const env = { TELNYX_API_KEY: "k", OTOVOICE_NUMBER_CONNECTION_ID: "c" };
function model(doc) {
  const updates = [];
  return { updates, findById: () => ({ lean: async () => doc }), updateOne: async (q, u) => { updates.push(u.$set); return {}; } };
}

test("cleanCallerName enforces the 15-char CNAM rules", () => {
  assert.equal(cleanCallerName(" oto  dial "), "OTO DIAL");
  assert.equal(cleanCallerName("OTODIAL HEALTHCARE"), "");
  assert.equal(cleanCallerName("O'Neil & Co"), "");
});

test("setCallerName PATCHes the Telnyx CNAM listing and marks it pending", async () => {
  const N = model({ _id: "n1", status: "active", numberType: "local", phoneNumber: "+14155550123", telnyxPhoneNumberId: "tn1" });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ data: {} }) }; };
  const r = await setCallerName("n1", "otodial", { OtoVoiceNumber: N, env, fetchImpl });
  assert.equal(r.ok, true);
  assert.match(calls[0].url, /\/phone_numbers\/tn1\/voice$/);
  assert.equal(calls[0].init.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[0].init.body), { cnam_listing: { cnam_listing_enabled: true, cnam_listing_details: "OTODIAL" } });
  assert.equal(N.updates[0].callerName, "OTODIAL");
  assert.equal(N.updates[0].callerNameStatus, "pending");
});

test("setCallerName refuses toll-free, inactive and invalid names without calling the carrier", async () => {
  let hit = 0;
  const fetchImpl = async () => { hit += 1; return { ok: true, json: async () => ({}) }; };
  assert.equal((await setCallerName("n", "OTO", { OtoVoiceNumber: model({ status: "active", numberType: "toll_free" }), env, fetchImpl })).error, "toll_free_no_cnam");
  assert.equal((await setCallerName("n", "OTO", { OtoVoiceNumber: model({ status: "released", numberType: "local" }), env, fetchImpl })).error, "not_active");
  assert.equal((await setCallerName("n", "way too long a caller name", { OtoVoiceNumber: model({ status: "active", numberType: "local" }), env, fetchImpl })).error, "invalid_name");
  assert.equal(hit, 0);
});

test("carrier rejection is reported and stored", async () => {
  const N = model({ _id: "n1", status: "active", numberType: "local", phoneNumber: "+14155550123", telnyxPhoneNumberId: "tn1" });
  const fetchImpl = async () => ({ ok: false, status: 422, json: async () => ({ errors: [{ code: "10700", detail: "The CNAM caller data provided is invalid." }] }) });
  const r = await setCallerName("n1", "OTO", { OtoVoiceNumber: N, env, fetchImpl });
  assert.equal(r.error, "carrier_rejected");
  assert.equal(N.updates[0].callerNameStatus, "failed");
});

test("numberTrust reports STIR/SHAKEN A and caller-name progress", () => {
  const t = numberTrust({ status: "active", numberType: "local", callerName: "OTODIAL", callerNameStatus: "pending", callerNameUpdatedAt: new Date(Date.now() - 80 * 3600 * 1000) });
  assert.deepEqual(t, { stirShaken: "A", callerName: "OTODIAL", callerNameStatus: "live", cnamSupported: true });
  assert.equal(numberTrust({ status: "active", numberType: "toll_free" }).cnamSupported, false);
});
