/**
 * RT-041…RT-044 — push ownership, analytics ingest identity, push privacy.
 */
import assert from "node:assert/strict";
import { describe, test, before } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import {
  resolveIngestUserId,
  resolveOptionalBearerUserId,
  shouldApplyConversionSideEffect,
} from "../src/services/analytics/ingestIdentity.js";
import { ANALYTICS_EVENTS } from "../src/constants/analyticsEvents.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...p) => join(__dirname, ...p);

before(() => {
  process.env.JWT_SECRET =
    process.env.JWT_SECRET || "phase7-test-secret-at-least-32-chars!!";
});

describe("RT-041 push subscription exclusive ownership", () => {
  test("source: claim helper + unique endpoint index + unsubscribe", () => {
    const model = readFileSync(root("../src/models/PushSubscription.js"), "utf8");
    assert.match(model, /RT-041/);
    assert.match(model, /endpoint:\s*1.*unique:\s*true/s);
    const svc = readFileSync(
      root("../src/services/pushSubscriptionService.js"),
      "utf8"
    );
    assert.match(svc, /deleteMany/);
    assert.match(svc, /user:\s*\{\s*\$ne:\s*userId/);
    const routes = readFileSync(root("../src/routes/pushRoutes.js"), "utf8");
    assert.match(routes, /claimPushSubscriptionForUser/);
    assert.match(routes, /\/unsubscribe/);
    assert.match(routes, /authenticateUser/);
  });

  test("source: pushService prunes 404/410 endpoints", () => {
    const src = readFileSync(root("../src/services/pushService.js"), "utf8");
    assert.match(src, /status === 404 \|\| status === 410/);
    assert.match(src, /deleteOne/);
  });

  test("source: legacy notifications.js requires auth + claim", () => {
    const src = readFileSync(root("../src/routes/notifications.js"), "utf8");
    assert.match(src, /authenticateUser/);
    assert.match(src, /claimPushSubscriptionForUser/);
    assert.match(src, /NOT mounted/);
  });
});

describe("RT-042/043 analytics ingest identity binding", () => {
  test("forged payload.userId without Bearer is ignored", () => {
    const req = { headers: {} };
    const id = resolveIngestUserId(req, {
      userId: "507f1f77bcf86cd799439011",
    });
    assert.equal(id, null);
  });

  test("Bearer user wins; mismatched payload.userId rejected", () => {
    const secret = process.env.JWT_SECRET;
    const userId = "507f1f77bcf86cd799439011";
    const other = "507f1f77bcf86cd799439012";
    const token = jwt.sign({ userId, tv: 0 }, secret, { expiresIn: "1h" });
    const req = { headers: { authorization: `Bearer ${token}` } };
    assert.equal(resolveOptionalBearerUserId(req), userId);
    assert.equal(resolveIngestUserId(req, { userId }), userId);
    assert.equal(resolveIngestUserId(req, { userId: other }), null);
  });

  test("conversion side effects require authenticated userId", () => {
    assert.equal(
      shouldApplyConversionSideEffect(ANALYTICS_EVENTS.PURCHASE, null),
      false
    );
    assert.equal(
      shouldApplyConversionSideEffect(
        ANALYTICS_EVENTS.PURCHASE,
        "507f1f77bcf86cd799439011"
      ),
      true
    );
    assert.equal(
      shouldApplyConversionSideEffect("homepage_visit", null),
      false
    );
  });

  test("source: ingestionService + legacy track use resolveIngestUserId", () => {
    const ingest = readFileSync(
      root("../src/services/analytics/ingestionService.js"),
      "utf8"
    );
    assert.match(ingest, /RT-042/);
    assert.match(ingest, /resolveIngestUserId/);
    assert.match(ingest, /shouldApplyConversionSideEffect/);
    assert.doesNotMatch(ingest, /payload\.userId\)\s*\?\s*String\(payload\.userId\)/);
    const legacy = readFileSync(root("../src/routes/analyticsRoutes.js"), "utf8");
    assert.match(legacy, /RT-042\/043/);
    assert.match(legacy, /resolveIngestUserId\(req,\s*req\.body/);
  });
});

describe("RT-044 push payload privacy", () => {
  test("source: SMS webhook push omits phone and message body", () => {
    const src = readFileSync(root("../src/routes/webhooks/telnyxSms.js"), "utf8");
    assert.match(src, /RT-044/);
    assert.match(src, /You have a new SMS/);
    assert.doesNotMatch(
      src.slice(src.indexOf("sendPushToUser"), src.indexOf("sendPushToUser") + 500),
      /fromNumber|bodyPreview|Message from/
    );
  });
});

describe("WebRTC / realtime inventory contracts (preserved)", () => {
  test("source: webrtc token mounts behind auth and WA-011 spend gate", () => {
    const index = readFileSync(root("../index.js"), "utf8");
    assert.match(index, /app\.use\("\/api\/webrtc",\s*authenticateUser/);
    const webrtc = readFileSync(root("../src/routes/webrtcRoutes.js"), "utf8");
    assert.match(webrtc, /WA-011/);
    assert.match(webrtc, /isSubscriptionCreditSpendable/);
    assert.match(webrtc, /mintLoginTokenForUser\(req\.userId/);
  });

  test("source: user socket joins only private user room", () => {
    const src = readFileSync(root("../src/events/smsEvents.js"), "utf8");
    assert.match(src, /socket\.join\(userPrivateRoom\(socket\.userId\)\)/);
    assert.doesNotMatch(src, /socket\.on\(["']offer["']/);
    assert.doesNotMatch(src, /socket\.on\(["']join-room["']/);
  });
});
