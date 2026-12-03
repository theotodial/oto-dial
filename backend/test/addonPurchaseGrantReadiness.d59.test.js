/**
 * D59 — AddonPurchaseGrant durability / index readiness / atomicity contracts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import {
  ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC,
  assessAddonPurchaseGrantIndexReadiness,
  findDuplicateAddonGrantKeys,
  listAddonGrantIdempotencyIndexPresence,
} from "../src/services/addonPurchaseGrantReadinessService.js";

test("D59: unique index spec is idempotencyKey unique", () => {
  assert.equal(ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC.unique, true);
  assert.deepEqual(ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC.key, {
    idempotencyKey: 1,
  });
});

test("D59: index presence detection", async () => {
  const present = await listAddonGrantIdempotencyIndexPresence({
    indexes: async () => [
      { name: "idempotencyKey_1", unique: true, key: { idempotencyKey: 1 } },
    ],
  });
  assert.equal(present.present, true);
  const missing = await listAddonGrantIdempotencyIndexPresence({
    indexes: async () => [{ name: "userId_1", key: { userId: 1 } }],
  });
  assert.equal(missing.present, false);
});

test("D59: duplicate scanner", async () => {
  const docs = [
    { idempotencyKey: "addon:cs_1:a" },
    { idempotencyKey: "addon:cs_1:a" },
    { idempotencyKey: "addon:cs_2:a" },
  ];
  const collection = {
    aggregate() {
      const groups = new Map();
      for (const d of docs) {
        const g = groups.get(d.idempotencyKey) || {
          _id: d.idempotencyKey,
          count: 0,
        };
        g.count += 1;
        groups.set(d.idempotencyKey, g);
      }
      return {
        toArray: async () => [...groups.values()].filter((g) => g.count > 1),
      };
    },
  };
  const dups = await findDuplicateAddonGrantKeys(collection);
  assert.equal(dups.length, 1);
});

test("D59: assessment blocks build when index missing or dups exist", async () => {
  const collection = {
    indexes: async () => [],
    aggregate() {
      return {
        toArray: async () => [{ _id: "k", count: 2 }],
      };
    },
  };
  const a = await assessAddonPurchaseGrantIndexReadiness({
    collection,
    allowIndexBuild: true,
  });
  assert.equal(a.readyToBuildIndex, false);
  assert.ok(a.blockerReasons.includes("duplicate_idempotency_keys"));
  assert.ok(a.blockerReasons.includes("unique_idempotency_index_missing"));
});

test("D59: applyAddon minutes/SMS grant-before-bump and txn fail-closed", () => {
  const src = fs.readFileSync(
    new URL("../src/services/stripeSubscriptionService.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /recordAddonPurchaseGrant/);
  assert.match(src, /isAddonGrantDuplicateKeyError/);
  assert.match(src, /ADDON_GRANT_TXN_UNSUPPORTED|add_on_grant_transaction_unsupported/);
  assert.match(src, /getAuthoritativeSubscription/);
  // Grant create precedes minutes/sms bump inside applyNonCreditBucketInSession
  const nonCredit = src.slice(
    src.indexOf("applyNonCreditBucketInSession"),
    src.indexOf("applyCreditPackInSession")
  );
  assert.ok(
    nonCredit.indexOf("recordAddonPurchaseGrant") <
      nonCredit.indexOf('addonType === "minutes"')
  );
});

test("D59: model declares unique idempotencyKey without duplicate index:true", () => {
  const src = fs.readFileSync(
    new URL("../src/models/AddonPurchaseGrant.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /unique:\s*true/);
  assert.doesNotMatch(
    src,
    /idempotencyKey:[\s\S]{0,120}unique:\s*true,[\s\S]{0,40}index:\s*true/
  );
});
