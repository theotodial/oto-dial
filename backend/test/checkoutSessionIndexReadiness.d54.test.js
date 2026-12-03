/**
 * D54 — Checkout session unique index readiness (no production mutations).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import {
  CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
  CHECKOUT_SESSION_UNIQUE_INDEX_SPEC,
  assessCheckoutSessionIndexReadiness,
  findDuplicateCheckoutSessionGroups,
  isCheckoutSessionIdCoveredByUnique,
  isCheckoutSessionIdExcludedFromUnique,
  listCheckoutSessionIndexPresence,
} from "../src/services/checkoutSessionIndexReadinessService.js";

test("D54: partial unique covers only non-empty strings", () => {
  assert.equal(isCheckoutSessionIdExcludedFromUnique(null), true);
  assert.equal(isCheckoutSessionIdExcludedFromUnique(undefined), true);
  assert.equal(isCheckoutSessionIdExcludedFromUnique(""), true);
  assert.equal(isCheckoutSessionIdExcludedFromUnique(123), true);
  assert.equal(isCheckoutSessionIdCoveredByUnique("cs_abc"), true);
  assert.equal(isCheckoutSessionIdCoveredByUnique(""), false);
  assert.equal(isCheckoutSessionIdCoveredByUnique(null), false);
});

test("D54: schema index spec matches Subscription model declaration", () => {
  const src = fs.readFileSync(
    new URL("../src/models/Subscription.js", import.meta.url),
    "utf8"
  );
  assert.match(src, new RegExp(CHECKOUT_SESSION_UNIQUE_INDEX_NAME));
  assert.match(src, /partialFilterExpression/);
  assert.match(src, /\$type:\s*"string"/);
  assert.match(src, /\$gt:\s*""/);
  assert.deepEqual(CHECKOUT_SESSION_UNIQUE_INDEX_SPEC.partialFilterExpression, {
    checkoutSessionId: { $type: "string", $gt: "" },
  });
  assert.equal(CHECKOUT_SESSION_UNIQUE_INDEX_SPEC.unique, true);
});

test("D54: duplicate scanner finds colliding non-empty ids only", async () => {
  const docs = [
    { _id: "1", checkoutSessionId: "cs_dup" },
    { _id: "2", checkoutSessionId: "cs_dup" },
    { _id: "3", checkoutSessionId: "cs_ok" },
    { _id: "4", checkoutSessionId: null },
    { _id: "5", checkoutSessionId: "" },
  ];
  const collection = {
    aggregate(pipeline) {
      let rows = docs.filter(
        (d) => typeof d.checkoutSessionId === "string" && d.checkoutSessionId > ""
      );
      // apply group
      const groups = new Map();
      for (const r of rows) {
        const g = groups.get(r.checkoutSessionId) || {
          _id: r.checkoutSessionId,
          count: 0,
          sampleIds: [],
        };
        g.count += 1;
        g.sampleIds.push(r._id);
        groups.set(r.checkoutSessionId, g);
      }
      const out = [...groups.values()].filter((g) => g.count > 1);
      return { toArray: async () => out };
    },
  };
  const dups = await findDuplicateCheckoutSessionGroups(collection);
  assert.equal(dups.length, 1);
  assert.equal(dups[0]._id, "cs_dup");
  assert.equal(dups[0].count, 2);
});

test("D54: index presence detection", async () => {
  const present = await listCheckoutSessionIndexPresence({
    indexes: async () => [
      {
        name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
        unique: true,
        key: { checkoutSessionId: 1 },
      },
    ],
  });
  assert.equal(present.present, true);

  const missing = await listCheckoutSessionIndexPresence({
    indexes: async () => [{ name: "userId_1", key: { userId: 1 } }],
  });
  assert.equal(missing.present, false);
});

test("D54: assessment blocks build when duplicates exist", async () => {
  const collection = {
    aggregate() {
      return {
        toArray: async () => [{ _id: "cs_x", count: 2, sampleIds: ["a", "b"] }],
      };
    },
    indexes: async () => [],
  };
  const assessment = await assessCheckoutSessionIndexReadiness({
    collection,
    allowIndexBuild: true,
  });
  assert.equal(assessment.duplicateGroupCount, 1);
  assert.equal(assessment.readyToBuildIndex, false);
  assert.ok(assessment.blockerReasons.includes("duplicate_checkout_session_rows"));
  assert.ok(assessment.blockerReasons.includes("unique_index_missing"));
});

test("D54: assessment readyToBuildIndex only with allow flag and clean data", async () => {
  const collection = {
    aggregate() {
      return { toArray: async () => [] };
    },
    indexes: async () => [
      {
        name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
        unique: true,
        key: { checkoutSessionId: 1 },
      },
    ],
  };
  const denied = await assessCheckoutSessionIndexReadiness({
    collection,
    allowIndexBuild: false,
  });
  assert.equal(denied.readyToBuildIndex, false);
  assert.equal(denied.indexPresent, true);

  const allowed = await assessCheckoutSessionIndexReadiness({
    collection,
    allowIndexBuild: true,
  });
  assert.equal(allowed.readyToBuildIndex, true);
});

test("D54: createOrUpdateSubscription treats empty checkout id as non-keyed", async () => {
  const src = fs.readFileSync(
    new URL("../src/services/stripeSubscriptionService.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /const sessionKey = checkoutSessionId \? String\(checkoutSessionId\) : null/);
  assert.match(src, /checkout_session_owned_by_other_user/);
  assert.match(src, /err\?\.code === 11000 && sessionKey/);
});

test("D54: startup ensurePerformanceIndexes does not auto-build unique checkout index", async () => {
  const src = fs.readFileSync(
    new URL("../index.js", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(src, /checkoutSessionId_unique_partial/);
});
