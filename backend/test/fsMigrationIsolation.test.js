import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import {
  normalizeNanpE164,
  checkNanpDestination,
  isNanpOnlyEnabled,
  isNanpE164,
} from "../src/utils/nanpPolicy.js";
import { enforceTelecomPolicy } from "../src/services/telecomPolicyService.js";
import Call from "../src/models/Call.js";
import dialerRoutes from "../src/routes/dialerRoutes.js";

test("normalizeNanpE164 accepts valid +1 US/CA forms", () => {
  assert.equal(normalizeNanpE164("+18334932923"), "+18334932923");
  assert.equal(normalizeNanpE164("18334932923"), "+18334932923");
  assert.equal(normalizeNanpE164("(206) 864-6336"), "+12068646336");
  assert.equal(normalizeNanpE164("+1 416 555 0199"), "+14165550199");
});

test("normalizeNanpE164 rejects non-+1, 011, short codes, sip and bad NANP", () => {
  for (const bad of [
    "+442079460000",
    "01144207946000",
    "0044207946000",
    "+1011234567",
    "+11234567890", // NPA starts with 1
    "+12061234567", // NXX starts with 1
    "18001",
    "12345",
    "sip:someone@example.com",
    "",
    null,
    "+5215512345678",
    "2068646336x",
  ]) {
    const r = normalizeNanpE164(bad);
    if (bad === "2068646336x") {
      assert.equal(r, "+12068646336");
      continue;
    }
    assert.equal(r, null, `expected reject for ${bad}`);
  }
});

test("checkNanpDestination honours TELECOM_NANP_ONLY escape hatch", () => {
  const prev = process.env.TELECOM_NANP_ONLY;
  try {
    delete process.env.TELECOM_NANP_ONLY;
    assert.equal(isNanpOnlyEnabled(), true);
    assert.equal(checkNanpDestination("+442079460000").allowed, false);
    assert.equal(checkNanpDestination("+12068646336").allowed, true);
    process.env.TELECOM_NANP_ONLY = "false";
    assert.equal(isNanpOnlyEnabled(), false);
    assert.equal(checkNanpDestination("+442079460000").allowed, true);
  } finally {
    if (prev === undefined) delete process.env.TELECOM_NANP_ONLY;
    else process.env.TELECOM_NANP_ONLY = prev;
  }
  assert.equal(isNanpE164("+12068646336"), true);
  assert.equal(isNanpE164("+442079460000"), false);
});

test("enforceTelecomPolicy blocks non-+1 call and sms before any DB lookup", async () => {
  for (const channel of ["call", "sms"]) {
    for (const dest of ["+442079460000", "01144207946000", "sip:x@y.z"]) {
      const r = await enforceTelecomPolicy({ userId: "000000000000000000000001", channel, destinationNumber: dest });
      assert.equal(r.allowed, false);
      assert.equal(r.countryRestricted, true);
      assert.equal(r.nanpBlocked, true);
    }
  }
});

async function withDialerServer(userId, fn) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; next(); });
  app.use("/api/dialer", dialerRoutes);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("dialer hangup refuses a callControlId that belongs to another tenant", async () => {
  const origFindOne = Call.findOne;
  const prevKey = process.env.TELNYX_API_KEY;
  const seen = [];
  Call.findOne = async (q) => { seen.push(q); return null; };
  process.env.TELNYX_API_KEY = "test-key-not-used";
  try {
    await withDialerServer("000000000000000000000abc", async (base) => {
      const res = await fetch(`${base}/api/dialer/hangup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callControlId: "v3:someone-elses-call" }),
      });
      assert.equal(res.status, 404);
      const body = await res.json();
      assert.equal(body.success, false);
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].user, "000000000000000000000abc");
    assert.ok(Array.isArray(seen[0].$or));
  } finally {
    Call.findOne = origFindOne;
    if (prevKey === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = prevKey;
  }
});

test("dialer hangup refuses a callId not owned by the user", async () => {
  const origFindOne = Call.findOne;
  const prevKey = process.env.TELNYX_API_KEY;
  Call.findOne = async () => null;
  process.env.TELNYX_API_KEY = "test-key-not-used";
  try {
    await withDialerServer("000000000000000000000abc", async (base) => {
      const res = await fetch(`${base}/api/dialer/hangup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: "000000000000000000000def" }),
      });
      assert.equal(res.status, 404);
    });
  } finally {
    Call.findOne = origFindOne;
    if (prevKey === undefined) delete process.env.TELNYX_API_KEY;
    else process.env.TELNYX_API_KEY = prevKey;
  }
});
