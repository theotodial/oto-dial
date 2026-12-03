/**
 * D55 — Stripe email webhook event claim + transactional send retry safety.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import fs from "node:fs";
import {
  __setTransactionalEmailSenderForTests,
  maybeSendInvoicePaymentSuccessEmail,
  maybeSendInvoicePaymentFailedEmail,
} from "../src/services/transactionalInvoiceEmailService.js";
import TransactionalEmailLog from "../src/models/TransactionalEmailLog.js";
import User from "../src/models/User.js";
import { stripeEmailWebhookClaimEventId } from "../src/routes/stripe-email-webhook.js";

let mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
afterEach(() => {
  __setTransactionalEmailSenderForTests(null);
  for (const m of mocks.splice(0)) {
    try {
      m.mock.restore();
    } catch {
      /* */
    }
  }
});

test("D55: email claim event ids are namespaced away from main webhook", () => {
  assert.equal(stripeEmailWebhookClaimEventId("evt_123"), "email:evt_123");
  assert.notEqual(stripeEmailWebhookClaimEventId("evt_123"), "evt_123");
});

test("D55: route uses D46 claim/complete/fail and no longer ACKs all errors as 200", () => {
  const src = fs.readFileSync(
    new URL("../src/routes/stripe-email-webhook.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /claimStripeWebhookEvent/);
  assert.match(src, /completeStripeWebhookEventClaim/);
  assert.match(src, /failStripeWebhookEventClaim/);
  assert.match(src, /email:\$\{/);
  assert.match(src, /status\(503\)/);
  assert.doesNotMatch(src, /catch \(error\) \{[\s\S]*sendStatus\(200\)/);
});

test("D55: invoice dedupe — second success email skipped", async () => {
  let creates = 0;
  track(
    mock.method(TransactionalEmailLog, "create", async () => {
      creates += 1;
      if (creates > 1) {
        const err = new Error("dup");
        err.code = 11000;
        throw err;
      }
      return { _id: "1" };
    })
  );
  track(mock.method(User, "findById", () => ({
    select() {
      return { lean: async () => null };
    },
  })));
  track(mock.method(User, "findOne", () => ({
    select() {
      return { lean: async () => ({ email: "a@b.com" }) };
    },
  })));
  let sends = 0;
  __setTransactionalEmailSenderForTests(async () => {
    sends += 1;
    return { ok: true };
  });

  const invoice = { id: "in_d55_1", customer_email: "a@b.com" };
  await maybeSendInvoicePaymentSuccessEmail({ invoice, userId: null });
  await maybeSendInvoicePaymentSuccessEmail({ invoice, userId: null });
  assert.equal(sends, 1);
});

test("D55: send failure releases invoice dedupe so retry can resend", async () => {
  let deleted = false;
  track(
    mock.method(TransactionalEmailLog, "create", async () => ({ _id: "1" }))
  );
  track(
    mock.method(TransactionalEmailLog, "deleteOne", async () => {
      deleted = true;
      return { deletedCount: 1 };
    })
  );
  track(mock.method(User, "findById", () => ({
    select() {
      return { lean: async () => null };
    },
  })));
  track(mock.method(User, "findOne", () => ({
    select() {
      return { lean: async () => ({ email: "a@b.com" }) };
    },
  })));
  __setTransactionalEmailSenderForTests(async () => null);

  await assert.rejects(
    () =>
      maybeSendInvoicePaymentSuccessEmail({
        invoice: { id: "in_d55_fail", customer_email: "a@b.com" },
        userId: null,
      }),
    /payment_success_email_send_failed/
  );
  assert.equal(deleted, true);
});

test("D55: payment_failed send failure releases dedupe", async () => {
  let deleted = false;
  track(
    mock.method(TransactionalEmailLog, "create", async () => ({ _id: "1" }))
  );
  track(
    mock.method(TransactionalEmailLog, "deleteOne", async () => {
      deleted = true;
      return { deletedCount: 1 };
    })
  );
  __setTransactionalEmailSenderForTests(async () => null);

  await assert.rejects(
    () =>
      maybeSendInvoicePaymentFailedEmail({
        invoice: { id: "in_d55_fail2" },
        toEmail: "x@y.com",
      }),
    /payment_failed_email_send_failed/
  );
  assert.equal(deleted, true);
});
