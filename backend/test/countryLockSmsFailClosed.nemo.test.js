import test from "node:test";
import assert from "node:assert/strict";
import * as lock from "../src/middleware/countryLock.js";

test("validateSMSCountryLock fails closed (500, no next) when validation throws", async () => {
  const req = { userId: "u1", get body() { throw new Error("boom"); }, headers: {}, query: {} };
  let status = null, body = null, nextCalled = false;
  const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
  const origErr = console.error; console.error = () => {};
  try { await lock.validateSMSCountryLock(req, res, () => { nextCalled = true; }); } finally { console.error = origErr; }
  assert.equal(nextCalled, false);
  assert.equal(status, 500);
  assert.equal(body.success, false);
});
