/**
 * D61 — Checkout index scanner accuracy / safety (extends D54).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import {
  CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
  CHECKOUT_SESSION_UNIQUE_INDEX_SPEC,
  assessCheckoutSessionIndexReadiness,
  isCheckoutSessionIdCoveredByUnique,
  isCheckoutSessionIdExcludedFromUnique,
  listCheckoutSessionIndexPresence,
} from "../src/services/checkoutSessionIndexReadinessService.js";

test("D61: wrong-type and empty values excluded from unique coverage", () => {
  assert.equal(isCheckoutSessionIdExcludedFromUnique(null), true);
  assert.equal(isCheckoutSessionIdExcludedFromUnique(""), true);
  assert.equal(isCheckoutSessionIdExcludedFromUnique(0), true);
  assert.equal(isCheckoutSessionIdExcludedFromUnique({}), true);
  assert.equal(isCheckoutSessionIdCoveredByUnique("cs_x"), true);
});

test("D61: detects partial filter mismatch", async () => {
  const presence = await listCheckoutSessionIndexPresence({
    indexes: async () => [
      {
        name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
        unique: true,
        key: { checkoutSessionId: 1 },
        partialFilterExpression: { checkoutSessionId: { $exists: true } },
      },
    ],
  });
  assert.equal(presence.present, true);
  assert.equal(presence.filterMatch, false);
  assert.equal(presence.reason, "found_filter_mismatch");
});

test("D61: readinessState unknown on scan error; redacts sample ids", async () => {
  const collection = {
    aggregate() {
      throw new Error("timeout");
    },
    indexes: async () => [
      {
        name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
        unique: true,
        key: { checkoutSessionId: 1 },
        partialFilterExpression:
          CHECKOUT_SESSION_UNIQUE_INDEX_SPEC.partialFilterExpression,
      },
    ],
  };
  const a = await assessCheckoutSessionIndexReadiness({ collection });
  assert.equal(a.readinessState, "unknown");
  assert.equal(a.mutatesData, false);
  assert.equal(a.buildsIndexes, false);
});

test("D61: duplicate report redacts full checkout ids and sample ObjectIds", async () => {
  const collection = {
    aggregate() {
      return {
        toArray: async () => [
          {
            _id: "cs_live_secret_session_abcdef",
            count: 2,
            sampleIds: ["507f1f77bcf86cd799439011", "507f1f77bcf86cd799439012"],
          },
        ],
      };
    },
    indexes: async () => [],
  };
  const a = await assessCheckoutSessionIndexReadiness({ collection });
  assert.equal(a.duplicateGroupCount, 1);
  assert.equal(a.duplicateGroups[0].checkoutSessionId.endsWith("…"), true);
  assert.equal(a.duplicateGroups[0].sampleCount, 2);
  assert.equal(a.duplicateGroups[0].sampleIds, undefined);
  assert.equal(a.readinessState, "not_ready");
});

test("D61: service source never mutates or builds indexes", () => {
  const src = fs.readFileSync(
    new URL("../src/services/checkoutSessionIndexReadinessService.js", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(src, /createIndex|dropIndex|deleteMany|updateMany|findOneAndDelete/);
  assert.match(src, /mutatesData:\s*false/);
  assert.match(src, /buildsIndexes:\s*false/);
});
