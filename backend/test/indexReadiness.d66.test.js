/**
 * D66 — Index readiness definition matching, status taxonomy, topology fail-closed.
 */
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import {
  CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
  CHECKOUT_SESSION_UNIQUE_INDEX_SPEC,
  assessCheckoutSessionIndexReadiness,
  classifyCheckoutSessionReadinessStatus,
  indexKeysEqual,
  listCheckoutSessionIndexPresence,
} from "../src/services/checkoutSessionIndexReadinessService.js";
import {
  assessAddonPurchaseGrantIndexReadiness,
  classifyAddonGrantReadinessStatus,
  listAddonGrantIdempotencyIndexPresence,
  redactAddonGrantDuplicateGroups,
} from "../src/services/addonPurchaseGrantReadinessService.js";

const correctCheckoutIndex = {
  name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
  unique: true,
  key: { checkoutSessionId: 1 },
  partialFilterExpression:
    CHECKOUT_SESSION_UNIQUE_INDEX_SPEC.partialFilterExpression,
};

describe("D66 checkout definition matching", () => {
  test("indexKeysEqual requires order", () => {
    assert.equal(indexKeysEqual({ a: 1, b: 1 }, { a: 1, b: 1 }), true);
    assert.equal(indexKeysEqual({ b: 1, a: 1 }, { a: 1, b: 1 }), false);
  });

  test("correct index → ready", async () => {
    const collection = {
      indexes: async () => [correctCheckoutIndex],
      aggregate: () => ({ toArray: async () => [] }),
    };
    const a = await assessCheckoutSessionIndexReadiness({ collection });
    assert.equal(a.readinessState, "ready");
    assert.equal(a.readinessStatus, "ready");
    assert.equal(a.indexPresent, true);
    assert.equal(a.definitionMatch, true);
    assert.equal(a.indexPresence.definitionMatch, true);
  });

  test("wrong unique flag → index_mismatch (not ready)", async () => {
    const presence = await listCheckoutSessionIndexPresence({
      indexes: async () => [
        { ...correctCheckoutIndex, unique: false },
      ],
    });
    assert.equal(presence.present, true);
    assert.equal(presence.uniqueMatch, false);
    assert.equal(presence.definitionMatch, false);
    assert.equal(presence.reason, "found_unique_mismatch");

    const a = await assessCheckoutSessionIndexReadiness({
      collection: {
        indexes: async () => [{ ...correctCheckoutIndex, unique: false }],
        aggregate: () => ({ toArray: async () => [] }),
      },
    });
    assert.equal(a.readinessState, "not_ready");
    assert.equal(a.readinessStatus, "index_mismatch");
    assert.equal(a.definitionMatch, false);
    assert.ok(a.blockerReasons.includes("unique_index_unique_flag_mismatch"));
  });

  test("wrong key order / compound → index_mismatch", async () => {
    const presence = await listCheckoutSessionIndexPresence({
      indexes: async () => [
        {
          name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
          unique: true,
          key: { userId: 1, checkoutSessionId: 1 },
          partialFilterExpression:
            CHECKOUT_SESSION_UNIQUE_INDEX_SPEC.partialFilterExpression,
        },
      ],
    });
    assert.equal(presence.keyMatch, false);
    assert.equal(presence.definitionMatch, false);
  });

  test("wrong partial filter → index_mismatch", async () => {
    const a = await assessCheckoutSessionIndexReadiness({
      collection: {
        indexes: async () => [
          {
            ...correctCheckoutIndex,
            partialFilterExpression: { checkoutSessionId: { $exists: true } },
          },
        ],
        aggregate: () => ({ toArray: async () => [] }),
      },
    });
    assert.equal(a.readinessStatus, "index_mismatch");
    assert.ok(
      a.blockerReasons.includes("unique_index_partial_filter_mismatch")
    );
  });

  test("missing index → required_index_missing", async () => {
    const a = await assessCheckoutSessionIndexReadiness({
      collection: {
        indexes: async () => [],
        aggregate: () => ({ toArray: async () => [] }),
      },
    });
    assert.equal(a.readinessStatus, "required_index_missing");
  });

  test("duplicates → duplicate_data; redacted", async () => {
    const a = await assessCheckoutSessionIndexReadiness({
      collection: {
        indexes: async () => [correctCheckoutIndex],
        aggregate: () => ({
          toArray: async () => [
            {
              _id: "cs_live_abcdefghijklmnop",
              count: 3,
              sampleIds: ["a", "b", "c"],
            },
          ],
        }),
      },
    });
    assert.equal(a.readinessStatus, "duplicate_data");
    assert.equal(a.duplicateGroups[0].checkoutSessionId.endsWith("…"), true);
    assert.equal(a.duplicateGroups[0].sampleIds, undefined);
  });

  test("null/empty/malformed excluded from coverage helpers", async () => {
    const { isCheckoutSessionIdExcludedFromUnique, isCheckoutSessionIdCoveredByUnique } =
      await import("../src/services/checkoutSessionIndexReadinessService.js");
    assert.equal(isCheckoutSessionIdExcludedFromUnique(null), true);
    assert.equal(isCheckoutSessionIdExcludedFromUnique(""), true);
    assert.equal(isCheckoutSessionIdExcludedFromUnique(12), true);
    assert.equal(isCheckoutSessionIdCoveredByUnique("cs_1"), true);
  });

  test("incomplete scan → scan_incomplete / unknown", async () => {
    const a = await assessCheckoutSessionIndexReadiness({
      collection: {
        indexes: async () => [correctCheckoutIndex],
        aggregate() {
          throw new Error("maxTimeMS exceeded");
        },
      },
    });
    assert.equal(a.readinessState, "unknown");
    assert.equal(a.readinessStatus, "scan_incomplete");
  });

  test("database unavailable / unsupported topology", async () => {
    const none = await assessCheckoutSessionIndexReadiness({});
    assert.equal(none.readinessStatus, "database_unavailable");

    const shard = await assessCheckoutSessionIndexReadiness({
      collection: {
        indexes: async () => [correctCheckoutIndex],
        aggregate: () => ({ toArray: async () => [] }),
      },
      topology: { kind: "sharded", supported: false },
    });
    assert.equal(shard.readinessStatus, "unsupported_topology");
    assert.equal(shard.readinessState, "not_ready");
  });

  test("concurrent readiness queries are independent", async () => {
    const collection = {
      indexes: async () => [correctCheckoutIndex],
      aggregate: () => ({ toArray: async () => [] }),
    };
    const results = await Promise.all([
      assessCheckoutSessionIndexReadiness({ collection }),
      assessCheckoutSessionIndexReadiness({ collection }),
      assessCheckoutSessionIndexReadiness({
        collection,
        topology: { kind: "sharded" },
      }),
    ]);
    assert.equal(results[0].readinessStatus, "ready");
    assert.equal(results[1].readinessStatus, "ready");
    assert.equal(results[2].readinessStatus, "unsupported_topology");
  });

  test("classify never maps scan error to ready", () => {
    assert.equal(
      classifyCheckoutSessionReadinessStatus({
        duplicateScanError: "x",
        indexPresence: { present: true, definitionMatch: true },
      }),
      "scan_incomplete"
    );
  });
});

describe("D66 addon grant readiness", () => {
  test("wrong unique flag not ready", async () => {
    const presence = await listAddonGrantIdempotencyIndexPresence({
      indexes: async () => [
        { name: "idempotencyKey_1", unique: false, key: { idempotencyKey: 1 } },
      ],
    });
    assert.equal(presence.definitionMatch, false);
    assert.equal(presence.reason, "found_unique_mismatch");
  });

  test("ready when definition matches and no dups", async () => {
    const a = await assessAddonPurchaseGrantIndexReadiness({
      collection: {
        indexes: async () => [
          { name: "idempotencyKey_1", unique: true, key: { idempotencyKey: 1 } },
        ],
        aggregate: () => ({ toArray: async () => [] }),
      },
    });
    assert.equal(a.readinessState, "ready");
    assert.equal(a.readinessStatus, "ready");
  });

  test("duplicate report redacted", () => {
    const red = redactAddonGrantDuplicateGroups([
      { _id: "addon:cs_live_secret_key_value", count: 2 },
    ]);
    assert.equal(red[0].idempotencyKeyPrefix.endsWith("…"), true);
    assert.doesNotMatch(red[0].idempotencyKeyPrefix, /secret_key_value/);
  });

  test("sharded topology fail closed", async () => {
    const a = await assessAddonPurchaseGrantIndexReadiness({
      collection: {
        indexes: async () => [
          { name: "idempotencyKey_1", unique: true, key: { idempotencyKey: 1 } },
        ],
        aggregate: () => ({ toArray: async () => [] }),
      },
      topology: { kind: "sharded" },
    });
    assert.equal(a.readinessStatus, "unsupported_topology");
  });

  test("scan incomplete not ready", async () => {
    const a = await assessAddonPurchaseGrantIndexReadiness({
      collection: {
        indexes: async () => [
          { name: "idempotencyKey_1", unique: true, key: { idempotencyKey: 1 } },
        ],
        aggregate() {
          throw new Error("db down");
        },
      },
    });
    assert.equal(a.readinessState, "unknown");
    assert.equal(a.readinessStatus, "scan_incomplete");
    assert.equal(
      classifyAddonGrantReadinessStatus({
        duplicateScanError: "db down",
        indexPresence: { present: true, definitionMatch: true },
      }),
      "scan_incomplete"
    );
  });
});
