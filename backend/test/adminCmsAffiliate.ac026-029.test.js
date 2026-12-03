/**
 * AC-026…AC-029 — affiliate financial controls + CMS publish authz.
 */
import assert from "node:assert/strict";
import { describe, test, mock, afterEach } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...p) => join(__dirname, ...p);

describe("AC-026 affiliate pause/resume Stripe alignment", () => {
  test("source: pause uses Stripe pause_collection for linked subs", () => {
    const src = readFileSync(root("../src/routes/affiliateRoutes.js"), "utf8");
    const start = src.indexOf('router.post("/users/:userId/subscription/pause"');
    const block = src.slice(start, start + 3000);
    assert.match(block, /AC-026/);
    assert.match(block, /pause_collection/);
    assert.match(block, /affiliate_pause_stripe_failed/);
  });

  test("source: resume clears pause_collection; local-only grant path exists", () => {
    const src = readFileSync(root("../src/routes/affiliateRoutes.js"), "utf8");
    const start = src.indexOf('router.post("/users/:userId/subscription/resume"');
    const block = src.slice(start, start + 4500);
    assert.match(block, /affiliate_resume_local_grant/);
    assert.match(block, /pause_collection:\s*""/);
    assert.match(block, /affiliate_resume_stripe_unpause_failed/);
  });
});

describe("AC-027 self-referral forbidden", () => {
  afterEach(() => mock.restoreAll());

  test("source: attachAffiliateReferralToUser blocks same email / google link", () => {
    const src = readFileSync(root("../src/services/affiliateService.js"), "utf8");
    assert.match(src, /AC-027/);
    assert.match(src, /self_referral_forbidden/);
    assert.match(src, /googleLinkedUserId/);
  });

  test("behavioral: same-email referral rejected", async () => {
    const Affiliate = (await import("../src/models/Affiliate.js")).default;
    const originalFindOne = Affiliate.findOne;
    Affiliate.findOne = async () => ({
      _id: "aff1",
      email: "Owner@Example.com",
      googleLinkedUserId: null,
      affiliateCode: "AFFTEST",
      status: "approved",
    });
    try {
      const { attachAffiliateReferralToUser } = await import(
        "../src/services/affiliateService.js"
      );
      const user = {
        _id: "u1",
        email: "owner@example.com",
        referredByAffiliate: null,
        save: async () => {},
      };
      const result = await attachAffiliateReferralToUser({
        user,
        affiliateCode: "AFFTEST",
      });
      assert.equal(result.attached, false);
      assert.equal(result.reason, "self_referral_forbidden");
    } finally {
      Affiliate.findOne = originalFindOne;
    }
  });
});

describe("AC-028 paid referral requires payment evidence", () => {
  test("source: webhook marks paid only when isPaid", () => {
    const src = readFileSync(root("../src/routes/stripeWebhookRoutes.js"), "utf8");
    assert.match(src, /AC-028/);
    assert.match(src, /userId && isPaid/);
  });

  test("source: markAffiliateReferralPaid skips cancelled", () => {
    const src = readFileSync(root("../src/services/affiliateService.js"), "utf8");
    assert.match(src, /status: \{ \$in: \["signed_up", "paid"\] \}/);
  });
});

describe("AC-029 CMS privileged fields + status allowlist", () => {
  test("source: create/update reject author/publishedAt mass-assign", () => {
    const src = readFileSync(root("../src/routes/blogRoutes.js"), "utf8");
    assert.match(src, /cms_privileged_field_forbidden/);
    assert.match(src, /cms_invalid_status/);
    assert.match(src, /AC-029/);
  });

  test("source: unpublish clears publishedAt", () => {
    const src = readFileSync(root("../src/routes/blogRoutes.js"), "utf8");
    assert.match(src, /blog\.publishedAt = null/);
  });

  test("POST create rejects privileged author field", async () => {
    const blogRoute = await import("../src/routes/blogRoutes.js");
    const layer = blogRoute.default.stack.find(
      (l) => l?.route?.path === "/admin" && l.route.methods?.post
    );
    const handlers = layer?.route?.stack || [];
    const handler = handlers[handlers.length - 1]?.handle;
    assert.equal(typeof handler, "function");

    let statusCode = null;
    let body = null;
    const req = {
      userId: "507f1f77bcf86cd799439011",
      user: { name: "Admin" },
      body: {
        title: "T",
        content: "<p>Hello</p>",
        author: "507f1f77bcf86cd799439099",
      },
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
    assert.equal(body?.code, "cms_privileged_field_forbidden");
  });
});

describe("Admin live-feed authz contracts", () => {
  test("source: socket handshake fails closed; live room role gated", () => {
    const live = readFileSync(
      root("../src/services/adminLiveEventsService.js"),
      "utf8"
    );
    const access = readFileSync(root("../src/constants/adminAccess.js"), "utf8");
    assert.match(live, /authenticateAdminSocketHandshake/);
    assert.match(live, /canAdminSocketJoinLiveRooms/);
    assert.match(access, /ADMIN_LIVE_ROOM_ROLES/);
    assert.match(access, /canJoinAdminLiveRoom/);
  });
});
