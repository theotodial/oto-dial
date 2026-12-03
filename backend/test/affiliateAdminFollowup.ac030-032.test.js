/**
 * AC-030…AC-032 — follow-up from Phase 5 affiliate/admin audits.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canJoinAdminLiveRoom } from "../src/constants/adminAccess.js";
import { affiliateCreditGrantIdempotencyKey } from "../src/services/planInitialCreditGrantService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...p) => join(__dirname, ...p);

describe("AC-030 affiliate Google OAuth sentinel password", () => {
  test("source: verify rejects google-oauth; create uses unusable hash", () => {
    const src = readFileSync(root("../src/routes/affiliateAuth.js"), "utf8");
    assert.match(src, /AC-030/);
    assert.match(src, /stored === "google-oauth"\) return false/);
    assert.match(src, /unusableAffiliatePasswordHash/);
    assert.doesNotMatch(
      src,
      /password:\s*"google-oauth"/
    );
  });
});

describe("AC-031 affiliate assign-unlimited complimentary + stable idempotency", () => {
  test("idempotency key is user+plan scoped", () => {
    const a = affiliateCreditGrantIdempotencyKey("u1", "p1");
    const b = affiliateCreditGrantIdempotencyKey("u1", "p1");
    const c = affiliateCreditGrantIdempotencyKey("u1", "p2");
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(a, /user:u1:plan:p1/);
  });

  test("source: assign clears stripe price ids and marks complimentary", () => {
    const src = readFileSync(
      root("../src/services/planInitialCreditGrantService.js"),
      "utf8"
    );
    assert.match(src, /AC-031/);
    assert.match(src, /complimentary:\s*true/);
    assert.match(src, /created\.stripePriceId = null/);
  });
});

describe("AC-032 live-room roles match REST live-activity", () => {
  test("notifications/oto_agents/system_health denied; dashboard/calls allowed", () => {
    assert.equal(
      canJoinAdminLiveRoom({ role: "admin", adminRoles: ["notifications"] }),
      false
    );
    assert.equal(
      canJoinAdminLiveRoom({ role: "admin", adminRoles: ["oto_agents", "system_health"] }),
      false
    );
    assert.equal(
      canJoinAdminLiveRoom({ role: "admin", adminRoles: ["dashboard"] }),
      true
    );
    assert.equal(
      canJoinAdminLiveRoom({ role: "admin", adminRoles: ["sms", "analytics"] }),
      true
    );
  });

  test("source: ADMIN_LIVE_ROOM_ROLES excludes over-broad modules", () => {
    const src = readFileSync(root("../src/constants/adminAccess.js"), "utf8");
    assert.match(src, /AC-032/);
    const start = src.indexOf("ADMIN_LIVE_ROOM_ROLES");
    const block = src.slice(start, start + 280);
    assert.match(block, /dashboard/);
    assert.doesNotMatch(block, /"notifications"/);
    assert.doesNotMatch(block, /"oto_agents"/);
    assert.doesNotMatch(block, /"system_health"/);
  });
});
