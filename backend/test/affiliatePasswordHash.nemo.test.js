import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import bcrypt from "bcryptjs";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";
const { default: router } = await import("../src/routes/affiliateAuth.js");
const { default: Affiliate } = await import("../src/models/Affiliate.js");

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use("/api/affiliate/auth", router);
  const server = app.listen(0);
  try { return await fn("http://127.0.0.1:" + server.address().port + "/api/affiliate/auth"); }
  finally { server.close(); }
}
const post = (base, p, body) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function stubFindOne(doc) {
  const orig = Affiliate.findOne;
  Affiliate.findOne = () => ({ then: (r) => r(doc), select() { return this; }, lean() { return Promise.resolve(doc); }, exec: async () => doc, [Symbol.toStringTag]: "Q", catch() { return this; } });
  // also make awaiting work
  Affiliate.findOne = async () => doc;
  return () => { Affiliate.findOne = orig; };
}

test("legacy plaintext affiliate password still logs in and is upgraded to bcrypt", async () => {
  let saved = false;
  const doc = { _id: "a1", email: "a@x.com", password: "legacyPass1", status: "approved", save: async function () { saved = true; } };
  const restore = stubFindOne(doc);
  try {
    await withServer(async (base) => {
      const res = await post(base, "/login", { email: "a@x.com", password: "legacyPass1" });
      assert.notEqual(res.status, 401);
      assert.equal(saved, true);
      assert.match(doc.password, /^\$2[aby]\$/);
      assert.ok(await bcrypt.compare("legacyPass1", doc.password));
    });
  } finally { restore(); }
});

test("wrong password and legacy 'google-oauth' literal are rejected", async () => {
  const doc = { _id: "a2", email: "g@x.com", password: "google-oauth", status: "approved", save: async () => {} };
  const restore = stubFindOne(doc);
  try {
    await withServer(async (base) => {
      assert.equal((await post(base, "/login", { email: "g@x.com", password: "google-oauth" })).status, 401);
      assert.equal((await post(base, "/login", { email: "g@x.com", password: "nope" })).status, 401);
    });
  } finally { restore(); }
});

test("bcrypt affiliate password verifies", async () => {
  const hash = await bcrypt.hash("goodPass1", 4);
  const doc = { _id: "a3", email: "b@x.com", password: hash, status: "approved", save: async () => {} };
  const restore = stubFindOne(doc);
  try {
    await withServer(async (base) => {
      assert.equal((await post(base, "/login", { email: "b@x.com", password: "badPass" })).status, 401);
      assert.notEqual((await post(base, "/login", { email: "b@x.com", password: "goodPass1" })).status, 401);
    });
  } finally { restore(); }
});
