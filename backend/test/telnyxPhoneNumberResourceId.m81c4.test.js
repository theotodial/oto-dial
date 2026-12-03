/**
 * M8.1-C4: phone_numbers.id provenance — never order.id / E.164 / ambiguous nested ids.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import mongoose from "mongoose";

import {
  assertTelnyxPhoneNumberResourceId,
  extractPhoneNumberResourceIdFromNumberOrder,
  extractPhoneNumberResourceIdFromPhoneNumbersResource,
  maybePhoneNumberResourceIdFromUpdateOrRetrieve,
  resolveVerifiedTelnyxPhoneNumberResourceId,
  TelnyxPhoneNumberResourceIdError,
} from "../src/utils/telnyxPhoneNumberResourceId.js";
import {
  evaluateCanaryEligibility,
  buildM81ProviderInventoryReport,
} from "../src/services/m81ProviderDidInventory.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADMIN_ACTIONS = join(__dirname, "../src/routes/admin/adminActions.js");
const TELNYX_NUMBERS = join(__dirname, "../src/routes/telnyxNumbers.js");
const WEBRTC = join(__dirname, "../src/routes/webrtcRoutes.js");
const CRED_SVC = join(__dirname, "../src/services/userTelephonyCredentialService.js");

const { publicKey } = crypto.generateKeyPairSync("ed25519");
const VALID_PUBLIC_KEY_B64 = publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-32)
  .toString("base64");

const baseEnv = {
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

test("M8.1-C4 source: admin buy/assign and purchase no longer store order.data.id / E.164 fallback", () => {
  const admin = readFileSync(ADMIN_ACTIONS, "utf8");
  const numbers = readFileSync(TELNYX_NUMBERS, "utf8");
  assert.doesNotMatch(admin, /telnyxPhoneNumberId:\s*order\.data\.id/);
  assert.doesNotMatch(admin, /telnyxPhoneNumberId:\s*telnyxNumberId\s*\|\|\s*phoneNumber/);
  assert.doesNotMatch(numbers, /telnyxPhoneNumberId:\s*order\.data\.id/);
  // Admin buy uses C5 durable purchase service (which applies C4 verification).
  assert.match(admin, /executeAdminNumberPurchase|resolveVerifiedTelnyxPhoneNumberResourceId/);
  assert.match(admin, /extractPhoneNumberResourceIdFromPhoneNumbersResource/);
  assert.match(numbers, /resolveVerifiedTelnyxPhoneNumberResourceId/);
  assert.match(numbers, /telnyx_phone_number_id_pending/);
});

test("M8.1-C4 stores verified phone_numbers.id from resource payload", () => {
  const got = extractPhoneNumberResourceIdFromPhoneNumbersResource(
    { id: "3045828740757063451", phone_number: "+15551110001" },
    { phoneNumberE164: "+15551110001" }
  );
  assert.equal(got.ok, true);
  assert.equal(got.id, "3045828740757063451");
  assert.equal(got.source, "phone_numbers.resource.id");
});

test("M8.1-C4 rejects order id mistaken as phone-number id", () => {
  assert.throws(
    () =>
      assertTelnyxPhoneNumberResourceId("order-abc-1", {
        orderId: "order-abc-1",
        phoneNumberE164: "+15551110001",
      }),
    (err) =>
      err instanceof TelnyxPhoneNumberResourceIdError &&
      err.code === "order_id_not_phone_number_id"
  );

  const fromOrder = extractPhoneNumberResourceIdFromNumberOrder(
    {
      id: "ORDER-ROOT-ID",
      phone_numbers: [{ phone_number: "+15551110001", status: "success" }],
    },
    { phoneNumberE164: "+15551110001" }
  );
  assert.equal(fromOrder.ok, false);
  assert.equal(fromOrder.orderId, "ORDER-ROOT-ID");
});

test("M8.1-C4 rejects ambiguous nested id equal to order id or E.164", () => {
  const e164AsId = extractPhoneNumberResourceIdFromNumberOrder(
    {
      id: "ORDER-1",
      phone_numbers: [
        { id: "+15551110001", phone_number: "+15551110001", status: "success" },
      ],
    },
    { phoneNumberE164: "+15551110001" }
  );
  assert.equal(e164AsId.ok, false);

  const orderIdEcho = extractPhoneNumberResourceIdFromNumberOrder(
    {
      id: "ORDER-1",
      phone_numbers: [{ id: "ORDER-1", phone_number: "+15551110001" }],
    },
    { phoneNumberE164: "+15551110001" }
  );
  assert.equal(orderIdEcho.ok, false);
});

test("M8.1-C4 missing provider phone-number id fails closed", () => {
  const missing = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: { id: "ORDER-1", phone_numbers: [] },
    phoneNumbersResource: null,
    phoneNumberE164: "+15551110001",
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.id, null);
});

test("M8.1-C4 order completion before phone-number resource id exists", () => {
  const pending = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: {
      id: "ORDER-PENDING",
      status: "pending",
      phone_numbers: [{ phone_number: "+15551110001", status: "pending" }],
    },
    phoneNumbersResource: null,
    phoneNumberE164: "+15551110001",
  });
  assert.equal(pending.ok, false);
  assert.match(pending.reason, /missing|unavailable|order_missing/i);
});

test("M8.1-C4 retry after recoverable missing-ID: retrieve supplies phone_numbers.id", () => {
  const afterRetry = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: {
      id: "ORDER-1",
      phone_numbers: [{ phone_number: "+15551110001", status: "success" }],
    },
    phoneNumbersResource: {
      id: "3045828740757063451",
      phone_number: "+15551110001",
    },
    phoneNumberE164: "+15551110001",
  });
  assert.equal(afterRetry.ok, true);
  assert.equal(afterRetry.id, "3045828740757063451");
  assert.equal(afterRetry.source, "phone_numbers.resource.id");
});

test("M8.1-C4 prefers nested phone_number_id over order.root id", () => {
  const ok = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: {
      id: "ORDER-ROOT",
      phone_numbers: [
        {
          phone_number_id: "2995006873721112259",
          phone_number: "+15551110001",
          status: "success",
        },
      ],
    },
    phoneNumberE164: "+15551110001",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.id, "2995006873721112259");
  assert.match(ok.source, /phone_number_id/);
});

test("M8.1-C4 duplicate/replay: existing valid purchase uses verified id only", () => {
  // Simulates second completion payload still carrying order id + nested phone id.
  const first = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: {
      id: "ORDER-DUP",
      phone_numbers: [
        { id: "2875799815248151951", phone_number: "+15551110001" },
      ],
    },
    phoneNumberE164: "+15551110001",
  });
  const second = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: {
      id: "ORDER-DUP",
      phone_numbers: [
        { id: "2875799815248151951", phone_number: "+15551110001" },
      ],
    },
    phoneNumberE164: "+15551110001",
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.id, second.id);
  assert.notEqual(first.id, "ORDER-DUP");
});

test("M8.1-C4 maybePhoneNumberResourceIdFromUpdateOrRetrieve ignores empty", () => {
  assert.equal(maybePhoneNumberResourceIdFromUpdateOrRetrieve(null), null);
  assert.equal(maybePhoneNumberResourceIdFromUpdateOrRetrieve({}), null);
  assert.equal(
    maybePhoneNumberResourceIdFromUpdateOrRetrieve(
      { id: "+15551110001" },
      { phoneNumberE164: "+15551110001" }
    ),
    null
  );
  assert.equal(
    maybePhoneNumberResourceIdFromUpdateOrRetrieve({ id: "3045828740757063451" }),
    "3045828740757063451"
  );
});

test("M8.1-C4 canary exclusion for mismatched resource ids", () => {
  const blocked = evaluateCanaryEligibility({
    candidate: {
      e164: "+15551110001",
      applicationPhoneNumberId: "n1",
      applicationStatus: "active",
      telephonyCredentialStatus: "ready",
      telephonySipUsername: "gencredUserA",
      providerPhoneNumberId: "pn-1",
      providerClassification: "call_control",
      discrepancyStatus: "mismatch_provider_resource_id",
      resourceIdMismatch: { excludesFromCanary: true },
    },
    env: baseEnv,
  });
  assert.equal(blocked.eligible, false);
  assert.ok(blocked.blockers.includes("resource_id_consistent"));
});

test("M8.1-C4 readiness/canary blocked without ready per-user credential", async () => {
  const userA = new mongoose.Types.ObjectId();
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: true,
    env: baseEnv,
    getPage: async ({ pageNumber }) => {
      if (pageNumber > 1) return { data: [] };
      return {
        data: [
          {
            id: "pn-1",
            phone_number: "+15551110001",
            connection_id: "cc-app-1",
          },
        ],
      };
    },
    findActiveNumbers: async () => [
      {
        _id: "app-1",
        phoneNumber: "+15551110001",
        userId: userA,
        status: "active",
        telnyxPhoneNumberId: "pn-1",
      },
    ],
    findCredentials: async () => [],
  });
  assert.equal(report.canary.eligible, false);
  assert.ok(report.canary.blockers.includes("telephony_credential_ready"));
  assert.equal(report.canCloseM81, false);
  assert.equal(report.provisionsCredentials, false);
});

test("M8.1-C4 credential boundary: token route still sole lazy provision; owner from auth", () => {
  const webrtc = readFileSync(WEBRTC, "utf8");
  const cred = readFileSync(CRED_SVC, "utf8");
  assert.match(webrtc, /mintLoginTokenForUser\(req\.userId/);
  assert.match(webrtc, /client_credential_id_ignored/);
  assert.match(cred, /ensureUserTelephonyCredential/);
  assert.match(cred, /sip_password/);
  assert.match(cred, /Intentionally ignore sip_password/);
  assert.doesNotMatch(webrtc, /mintLoginTokenForUser\(req\.(body|query)/);
});
