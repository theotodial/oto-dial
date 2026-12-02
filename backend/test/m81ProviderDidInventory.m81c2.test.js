/**
 * M8.1-C2: read-only provider DID inventory / reconciliation / canary preflight.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import {
  buildM81ProviderInventoryReport,
  classifyProviderConnectionId,
  evaluateCanaryEligibility,
  fetchTelnyxPhoneNumberInventoryReadOnly,
  normalizeTelnyxPhoneNumberRow,
  reconcileProviderAndApplicationInventory,
} from "../src/services/m81ProviderDidInventory.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/services/m81ProviderDidInventory.js");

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
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "test-account-scope",
};

/** D1 binding fields required for an eligible canary candidate. */
function eligibleCandidate(overrides = {}) {
  return {
    e164: "+15551110001",
    e164Redacted: "+15…01",
    applicationPhoneNumberId: "n1",
    applicationOwnerId: "u1",
    applicationStatus: "active",
    applicationIsActive: true,
    telephonyCredentialStatus: "ready",
    telephonySipUsername: "gencredUserA",
    telephonyCredentialConnectionId: "cred-conn-1",
    credentialConnectionIdMatchesExpected: true,
    sharedSipUsernameForbidden: false,
    e164ExactMatch: true,
    ownerActive: true,
    ownerVoiceEnabled: true,
    ownerEvidencePresent: true,
    providerPhoneNumberId: "pn-1",
    providerConnectionId: "cc-app-1",
    providerClassification: "call_control",
    discrepancyStatus: "on_call_control",
    ...overrides,
  };
}

test("M8.1-C2 source: GET-only inventory; no PATCH/mutation helpers", () => {
  const src = readFileSync(SRC, "utf8");
  assert.match(src, /\/v2\/phone_numbers/);
  assert.match(src, /allowProviderRead/);
  assert.doesNotMatch(src, /axios\.patch/i);
  assert.doesNotMatch(src, /axios\.post/i);
  assert.doesNotMatch(src, /axios\.delete/i);
  assert.doesNotMatch(src, /connection_id:\s*String\(connectionId\)/);
  assert.match(src, /canCloseM81:\s*false/);
});

test("M8.1-C2 classifyProviderConnectionId", () => {
  assert.equal(classifyProviderConnectionId(null, baseEnv), "unassigned");
  assert.equal(classifyProviderConnectionId("", baseEnv), "unassigned");
  assert.equal(
    classifyProviderConnectionId("cred-conn-1", baseEnv),
    "credential_connection"
  );
  assert.equal(classifyProviderConnectionId("cc-app-1", baseEnv), "call_control");
  assert.equal(classifyProviderConnectionId("other-x", baseEnv), "other");
  assert.equal(classifyProviderConnectionId("x", {}), "unknown");
});

test("M8.1-C2 missing provider inventory is unavailable not empty", () => {
  const r = reconcileProviderAndApplicationInventory({
    providerFetch: { ok: false, reason: "missing_api_key", rows: null },
    appNumbers: [{ phoneNumber: "+15551110001", userId: "u1" }],
    env: baseEnv,
  });
  assert.equal(r.providerInventoryStatus, "unavailable");
  assert.equal(r.totals, null);
  assert.equal(r.rows.length, 0);
  assert.match(r.note, /not an empty DID list/i);
});

test("M8.1-C2 empty provider fetch is empty inventory (distinct from unavailable)", () => {
  const r = reconcileProviderAndApplicationInventory({
    providerFetch: {
      ok: true,
      rows: [],
      evidenceSource: "telnyx_api_get_phone_numbers",
    },
    appNumbers: [
      {
        _id: "n1",
        phoneNumber: "+15551110001",
        userId: "u1",
        status: "active",
      },
    ],
    credentials: [],
    env: baseEnv,
  });
  assert.equal(r.providerInventoryStatus, "available");
  assert.equal(r.totals.providerRows, 0);
  assert.equal(r.totals.app_only, 1);
  assert.equal(r.rows[0].providerClassification, "unknown");
  assert.equal(r.rows[0].discrepancyStatus, "app_only_missing_from_provider");
});

test("M8.1-C2 mismatch and classification flags", () => {
  const userA = new mongoose.Types.ObjectId();
  const r = reconcileProviderAndApplicationInventory({
    providerFetch: {
      ok: true,
      evidenceSource: "telnyx_api_get_phone_numbers",
      rows: [
        {
          id: "pn-telnyx-1",
          phone_number: "+15551110001",
          connection_id: "cred-conn-1",
        },
        {
          id: "pn-telnyx-2",
          phone_number: "+15552220002",
          connection_id: "cc-app-1",
        },
        {
          id: "pn-only",
          phone_number: "+15553330003",
          connection_id: "cc-app-1",
        },
      ],
    },
    appNumbers: [
      {
        _id: "app-1",
        phoneNumber: "+15551110001",
        userId: userA,
        status: "active",
        telnyxPhoneNumberId: "pn-WRONG",
      },
      {
        _id: "app-2",
        phoneNumber: "+15552220002",
        userId: userA,
        status: "active",
        telnyxPhoneNumberId: "pn-telnyx-2",
      },
    ],
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
      },
    ],
    env: baseEnv,
  });
  assert.equal(r.providerInventoryStatus, "available");
  assert.ok(r.totals.credential_connection >= 1);
  assert.ok(r.totals.call_control >= 1);
  assert.ok(r.totals.mismatch >= 1);
  assert.ok(r.totals.provider_only >= 1);
  const mismatched = r.rows.find(
    (row) => row.discrepancyStatus === "mismatch_provider_resource_id"
  );
  assert.ok(mismatched);
});

test("M8.1-C2 env alone cannot make canary eligible; unready credential blocks", () => {
  const blockedCred = evaluateCanaryEligibility({
    candidate: {
      e164: "+15551110001",
      e164Redacted: "+15…01",
      applicationPhoneNumberId: "n1",
      applicationStatus: "active",
      telephonyCredentialStatus: "pending",
      telephonySipUsername: null,
      providerPhoneNumberId: "pn-1",
      providerClassification: "call_control",
      discrepancyStatus: "on_call_control",
    },
    env: baseEnv,
  });
  assert.equal(blockedCred.eligible, false);
  assert.ok(blockedCred.blockers.includes("telephony_credential_ready"));

  const blockedShared = evaluateCanaryEligibility({
    candidate: {
      e164: "+15551110001",
      applicationPhoneNumberId: "n1",
      applicationStatus: "active",
      telephonyCredentialStatus: "ready",
      telephonySipUsername: "gencredUserA",
      providerPhoneNumberId: "pn-1",
      providerClassification: "call_control",
      discrepancyStatus: "on_call_control",
    },
    env: {
      ...baseEnv,
      TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "true",
    },
  });
  assert.ok(blockedShared.blockers.includes("shared_inbound_bind_flag_off"));

  const blockedWebhook = evaluateCanaryEligibility({
    candidate: {
      e164: "+15551110001",
      applicationPhoneNumberId: "n1",
      applicationStatus: "active",
      telephonyCredentialStatus: "ready",
      telephonySipUsername: "gencredUserA",
      providerPhoneNumberId: "pn-1",
      providerClassification: "call_control",
      discrepancyStatus: "on_call_control",
    },
    env: {
      TELNYX_CONNECTION_ID: "cred-conn-1",
      TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    },
  });
  assert.ok(blockedWebhook.blockers.includes("c3_webhook_public_key"));

  const stillOnCred = evaluateCanaryEligibility({
    candidate: {
      e164: "+15551110001",
      applicationPhoneNumberId: "n1",
      applicationStatus: "active",
      telephonyCredentialStatus: "ready",
      telephonySipUsername: "gencredUserA",
      providerPhoneNumberId: "pn-1",
      providerClassification: "credential_connection",
      discrepancyStatus: "on_shared_credential_connection",
    },
    env: baseEnv,
  });
  assert.equal(stillOnCred.eligible, false);
  assert.ok(stillOnCred.blockers.includes("not_on_shared_credential_for_live_canary"));
});

test("M8.1-C2 eligible when on Call Control with ready gencred + valid config", () => {
  const ok = evaluateCanaryEligibility({
    candidate: eligibleCandidate(),
    env: baseEnv,
  });
  assert.equal(ok.eligible, true);
  assert.equal(ok.status, "eligible");
  assert.equal(ok.canCloseM81, false);
  assert.equal(ok.notPermanentAuthorization, true);
});

test("M8.1-C2 fetch read-only: injected getPage never mutates; secrets redacted in report", async () => {
  const userA = new mongoose.Types.ObjectId();
  let methods = [];
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: true,
    env: { ...baseEnv, TELNYX_API_KEY: "sk-live-secret-key-value" },
    now: new Date().toISOString(),
    getPage: async ({ pageNumber }) => {
      methods.push("GET");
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
        isActive: true,
        telnyxPhoneNumberId: "pn-1",
      },
    ],
    findCredentials: async () => [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
      },
    ],
    findOwnersByIds: async () => [
      { _id: userA, status: "active", features: { voiceEnabled: true } },
    ],
  });
  assert.deepEqual(methods, ["GET"]);
  assert.equal(report.mutationsPerformed, false);
  assert.equal(report.canCloseM81, false);
  assert.equal(report.reconciliation.providerInventoryStatus, "available");
  assert.equal(report.canary.eligible, true);
  assert.equal(report.canary.authorization?.authorized, true);
  assert.equal(report.canary.authorization?.permanent, false);
  assert.equal(JSON.stringify(report).includes("sk-live-secret-key-value"), false);
});

test("M8.1-C2 default report does not call provider (opt-in required)", async () => {
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
    findActiveNumbers: async () => [],
    findCredentials: async () => [],
  });
  assert.equal(report.providerAccess, "none");
  assert.equal(report.reconciliation.providerInventoryStatus, "unavailable");
  assert.equal(report.canary.eligible, false);
  assert.ok(report.operatorPortalProcedure.apiReadOnly.includes("GET"));
});

test("M8.1-C2 normalizeTelnyxPhoneNumberRow", () => {
  const n = normalizeTelnyxPhoneNumberRow({
    id: "x",
    phone_number: "+1 (555) 111-0001",
    connection_id: "c1",
  });
  assert.equal(n.e164, "+15551110001");
  assert.equal(n.providerConnectionId, "c1");
});

test("M8.1-C2 fetch without key fails closed", async () => {
  const r = await fetchTelnyxPhoneNumberInventoryReadOnly({ apiKey: "" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "missing_api_key");
  assert.equal(r.rows, null);
});

test("M8.1-C2 canary reports credential blocker for call_control DID without ready gencred", async () => {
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
    findOwnersByIds: async () => [
      { _id: userA, status: "active", features: { voiceEnabled: true } },
    ],
  });
  assert.equal(report.canary.eligible, false);
  assert.ok(report.canary.blockers.includes("telephony_credential_ready"));
  assert.equal(report.canary.candidateE164Redacted, "+15…01");
});

test("M8.1-C2 mongoose not connected is app inventory unavailable (not empty)", async () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
    providerFetch: {
      ok: true,
      rows: [
        {
          id: "pn-1",
          phone_number: "+15551110001",
          connection_id: "cc-app-1",
        },
      ],
      evidenceSource: "telnyx_api_get_phone_numbers",
      fetchedAt: new Date().toISOString(),
    },
  });
  assert.equal(report.applicationInventoryStatus, "unavailable");
  assert.equal(report.applicationInventoryError, "mongoose_not_connected");
  assert.equal(report.applicationActiveNumberCount, null);
  assert.equal(report.reconciliation.providerInventoryStatus, "available");
  assert.equal(report.reconciliation.totals.provider_only, 1);
});
