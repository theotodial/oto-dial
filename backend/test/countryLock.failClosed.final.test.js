/**
 * Final remediation — country lock fail-closed posture.
 * SMS middleware must not skip the lock on infrastructure errors
 * (parity with validateCallCountryLock).
 */
import assert from "node:assert/strict";
import { describe, test, mock, afterEach } from "node:test";
import {
  validateCallCountryLock,
  validateSMSCountryLock,
} from "../src/middleware/countryLock.js";
import PhoneNumber from "../src/models/PhoneNumber.js";
import Call from "../src/models/Call.js";

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

afterEach(() => {
  mock.restoreAll();
});

describe("country lock fail-closed", () => {
  test("validateSMSCountryLock returns 500 and does not call next on PhoneNumber error", async () => {
    mock.method(PhoneNumber, "findOne", () => {
      throw new Error("simulated_db_down");
    });

    const req = {
      userId: "user-1",
      body: { to: "+15551234567", text: "hello" },
    };
    const res = mockRes();
    let nextCalled = false;

    await validateSMSCountryLock(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 500);
    assert.equal(res.body?.countryLocked, true);
    assert.match(String(res.body?.error || ""), /Country validation/i);
  });

  test("validateCallCountryLock returns 500 on Call lookup error when body has no destination", async () => {
    mock.method(PhoneNumber, "findOne", () => ({
      countryCode: "US",
      lockedCountry: true,
      status: "active",
    }));
    mock.method(Call, "findOne", () => {
      throw new Error("simulated_call_lookup_failure");
    });

    // Force lock enabled for this assertion path.
    const prev = process.env.TELECOM_SAME_COUNTRY_OUTBOUND_ONLY;
    process.env.TELECOM_SAME_COUNTRY_OUTBOUND_ONLY = "true";

    try {
      const req = {
        userId: "user-1",
        params: { id: "507f1f77bcf86cd799439011" },
        body: {},
        originalUrl: "/api/calls/507f1f77bcf86cd799439011/something",
      };
      const res = mockRes();
      let nextCalled = false;

      await validateCallCountryLock(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 500);
      assert.match(String(res.body?.error || ""), /Country validation/i);
    } finally {
      if (prev == null) delete process.env.TELECOM_SAME_COUNTRY_OUTBOUND_ONLY;
      else process.env.TELECOM_SAME_COUNTRY_OUTBOUND_ONLY = prev;
    }
  });
});
