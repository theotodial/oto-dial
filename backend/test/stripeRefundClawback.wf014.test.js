/**
 * WF-014 / WF-017: full charge refunds claw back ledger/addon grants.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  processChargeEconomicReversal,
  __test,
} from "../src/services/stripeRefundClawbackService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEBHOOK_SRC = join(__dirname, "../src/routes/stripeWebhookRoutes.js");
const SERVICE_SRC = join(
  __dirname,
  "../src/services/stripeRefundClawbackService.js"
);
const LEDGER_SRC = join(__dirname, "../src/models/CreditLedger.js");

describe("WF-014 stripe refund clawback", () => {
  test("source: webhook handles charge.refunded and dispute funds_withdrawn", () => {
    const src = readFileSync(WEBHOOK_SRC, "utf8");
    assert.match(src, /charge\.refunded/);
    assert.match(src, /charge\.dispute\.funds_withdrawn/);
    assert.match(src, /processChargeEconomicReversal/);
  });

  test("source: CreditLedger allows refund_clawback and pregrant strip types", () => {
    const src = readFileSync(LEDGER_SRC, "utf8");
    assert.match(src, /subscription_pregrant_strip/);
    assert.match(src, /refund_clawback/);
  });

  test("isFullChargeReversal requires full amount", () => {
    assert.equal(
      __test.isFullChargeReversal({ amount: 1000, amount_refunded: 500 }),
      false
    );
    assert.equal(
      __test.isFullChargeReversal({ amount: 1000, amount_refunded: 1000 }),
      true
    );
    assert.equal(
      __test.isFullChargeReversal({ amount: 1000, refunded: true, amount_refunded: 0 }),
      true
    );
  });

  test("partial refund skips clawback without mutating billing", async () => {
    let billingCalls = 0;
    const out = await processChargeEconomicReversal({
      charge: {
        id: "ch_partial",
        customer: "cus_x",
        amount: 1999,
        amount_refunded: 500,
        invoice: "in_1",
      },
      eventType: "charge.refunded",
      billingApply: async () => {
        billingCalls += 1;
        return { ok: true };
      },
    });
    assert.equal(out.success, true);
    assert.equal(out.skipped, true);
    assert.equal(out.reason, "partial_refund_no_auto_clawback");
    assert.equal(billingCalls, 0);
  });

  test("source: clawback service uses refund_clawback idempotency keys", () => {
    const src = readFileSync(SERVICE_SRC, "utf8");
    assert.match(src, /clawback:charge:/);
    assert.match(src, /refund_clawback/);
    assert.match(src, /status = "refunded"/);
  });
});
