import assert from "node:assert/strict";
import { test } from "node:test";
import { assertBillingUniquenessIndexesReady } from "../src/services/billingIndexGate.js";

test("billing index gate fails closed when enforced and DB unavailable", async () => {
  const res = await assertBillingUniquenessIndexesReady({
    mongooseConnection: null,
    env: {
      NODE_ENV: "test",
      BILLING_INDEX_GATE_ENFORCE: "1",
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "billing_uniqueness_indexes_not_ready");
  assert.ok(Array.isArray(res.blockers) && res.blockers.length >= 1);
});

test("billing index gate bypass for tests", async () => {
  const res = await assertBillingUniquenessIndexesReady({
    mongooseConnection: null,
    env: {
      NODE_ENV: "test",
      BILLING_INDEX_GATE_ENFORCE: "1",
      BILLING_INDEX_GATE_BYPASS_FOR_TESTS: "1",
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.bypass, true);
});
