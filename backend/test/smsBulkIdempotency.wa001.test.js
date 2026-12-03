/**
 * WA-001: bulk SMS must not invent time-based idempotency keys.
 */
import assert from "node:assert/strict";
import { describe, test, mock, afterEach } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SMS_ROUTE_SRC = join(__dirname, "../src/routes/smsRoutes.js");
const CAMPAIGN_SRC = join(
  __dirname,
  "../../frontend/src/components/campaign/CampaignProLayout.jsx"
);

describe("WA-001 bulk SMS idempotency", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  test("source: bulk path requires client idempotency (no Date.now invent)", () => {
    const src = readFileSync(SMS_ROUTE_SRC, "utf8");
    assert.match(src, /sms_bulk_idempotency_required/);
    assert.match(src, /Bulk SMS requires an idempotencyKey/);
    assert.doesNotMatch(src, /bulk-\$\{Date\.now\(\)\}/);
    assert.doesNotMatch(src, /idempotencyKey \|\| `bulk-/);
  });

  test("source: campaign bulk UI sends idempotencyKey", () => {
    const src = readFileSync(CAMPAIGN_SRC, "utf8");
    assert.match(src, /bulkSmsIdempotencyKeyRef/);
    assert.match(src, /idempotencyKey/);
  });

  test("resolveSmsSendIdempotencyKey reads body and headers", async () => {
    const { resolveSmsSendIdempotencyKey } = await import(
      "../src/routes/smsRoutes.js"
    );
    assert.equal(resolveSmsSendIdempotencyKey({ body: {}, headers: {} }), null);
    assert.equal(
      resolveSmsSendIdempotencyKey({
        body: { idempotencyKey: "  abc  " },
        headers: {},
      }),
      "abc"
    );
    assert.equal(
      resolveSmsSendIdempotencyKey({
        body: {},
        headers: { "x-idempotency-key": "hdr-1" },
      }),
      "hdr-1"
    );
  });

  test("POST /send bulk without key returns 400 before outbound", async () => {
    const smsRoute = await import("../src/routes/smsRoutes.js");
    const handler = smsRoute.default.stack.find(
      (l) => l?.route?.path === "/send" && l.route.methods?.post
    )?.route?.stack?.[0]?.handle;
    assert.equal(typeof handler, "function");

    let statusCode = null;
    let body = null;
    const req = {
      userId: "507f1f77bcf86cd799439011",
      body: { recipients: ["+15551110001", "+15551110002"], text: "hi" },
      headers: {},
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    await handler(req, res);
    assert.equal(statusCode, 400);
    assert.equal(body?.code, "sms_bulk_idempotency_required");
  });
});
