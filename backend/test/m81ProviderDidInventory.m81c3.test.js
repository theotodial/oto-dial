/**
 * M8.1-C3: app-only classification, mismatch canary block, DB identity, no provision.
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
  classifyApplicationOnlyNumber,
  describeResourceIdMismatch,
  evaluateCanaryEligibility,
  normalizeTelephonyCredentialStatus,
  reconcileProviderAndApplicationInventory,
} from "../src/services/m81ProviderDidInventory.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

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
  MONGODB_URI: "mongodb+srv://user:pass@cluster.example.net/otodial",
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "test-account-scope",
};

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

test("M8.1-C3 inventory source never provisions credentials", () => {
  const src = readFileSync(SRC, "utf8");
  assert.doesNotMatch(src, /ensureUserTelephonyCredential/);
  assert.doesNotMatch(src, /mintLoginTokenForUser/);
  assert.doesNotMatch(src, /telephonyCredentials\.create/);
  assert.match(src, /provisionsCredentials:\s*false/);
  assert.match(src, /canCloseM81:\s*false/);
});

test("M8.1-C3 app-only stays unknown without evidence; e164-as-id flagged", () => {
  const unk = classifyApplicationOnlyNumber({
    phoneNumber: "+15551110001",
    telnyxPhoneNumberId: "2994123456789012345",
    status: "active",
    isActive: true,
  });
  assert.equal(unk.cause, "unknown_insufficient_evidence");
  assert.ok(Array.isArray(unk.operatorEvidenceRequired));

  const bad = classifyApplicationOnlyNumber({
    phoneNumber: "+15551110001",
    telnyxPhoneNumberId: "+15551110001",
    status: "active",
  });
  assert.equal(bad.cause, "wrong_or_incomplete_provider_resource_id");
});

test("M8.1-C3 reconcile: app-only + provider-only + mismatch", () => {
  const userA = new mongoose.Types.ObjectId();
  const r = reconcileProviderAndApplicationInventory({
    providerFetch: {
      ok: true,
      evidenceSource: "telnyx_api_get_phone_numbers",
      fetchedAt: "2026-01-01T00:00:00.000Z",
      rows: [
        {
          id: "pn-provider-1",
          phone_number: "+15551110001",
          connection_id: "cred-conn-1",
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
        telnyxPhoneNumberId: "pn-STALE",
      },
      {
        _id: "app-2",
        phoneNumber: "+15552220002",
        userId: userA,
        status: "active",
        telnyxPhoneNumberId: "2994000000000000001",
      },
    ],
    credentials: [],
    env: baseEnv,
  });
  assert.equal(r.providerInventoryStatus, "available");
  assert.ok(r.totals.mismatch >= 1);
  assert.ok(r.totals.provider_only >= 1);
  assert.ok(r.totals.app_only >= 1);
  const appOnly = r.rows.find(
    (row) => row.discrepancyStatus === "app_only_missing_from_provider"
  );
  assert.equal(appOnly.providerClassification, "unknown");
  assert.equal(appOnly.applicationOnlyCause, "unknown_insufficient_evidence");
  assert.equal(appOnly.excludesFromCanary, true);
  const mm = r.rows.find(
    (row) => row.discrepancyStatus === "mismatch_provider_resource_id"
  );
  assert.ok(mm.resourceIdMismatch.excludesFromCanary);
  assert.ok(mm.applicationResourceIdRedacted);
  assert.ok(mm.providerResourceIdRedacted);
  assert.equal(JSON.stringify(r).includes("pn-STALE"), false);
});

test("M8.1-C3 missing provider inventory is unavailable not empty", () => {
  const r = reconcileProviderAndApplicationInventory({
    providerFetch: { ok: false, reason: "provider_read_not_enabled", rows: null },
    appNumbers: [{ phoneNumber: "+15551110001", userId: "u1" }],
    env: baseEnv,
  });
  assert.equal(r.providerInventoryStatus, "unavailable");
  assert.equal(r.totals, null);
});

test("M8.1-C3 mismatch and missing/pending/failed/revoked block canary", () => {
  const mm = evaluateCanaryEligibility({
    candidate: eligibleCandidate({
      discrepancyStatus: "mismatch_provider_resource_id",
      resourceIdMismatch: describeResourceIdMismatch({
        appResourceId: "a",
        providerResourceId: "b",
      }),
      excludesFromCanary: true,
    }),
    env: baseEnv,
  });
  assert.equal(mm.eligible, false);
  assert.ok(mm.blockers.includes("resource_id_consistent"));

  for (const st of ["missing", "pending", "failed", "revoked"]) {
    const blocked = evaluateCanaryEligibility({
      candidate: eligibleCandidate({
        telephonyCredentialStatus: st,
        telephonySipUsername: st === "ready" ? "gencredUserA" : null,
      }),
      env: baseEnv,
    });
    assert.equal(blocked.eligible, false, st);
    assert.ok(blocked.blockers.includes("telephony_credential_ready"), st);
  }

  assert.equal(normalizeTelephonyCredentialStatus(null), "missing");
  assert.equal(normalizeTelephonyCredentialStatus({ status: "pending" }), "pending");
  assert.equal(normalizeTelephonyCredentialStatus({ status: "failed" }), "failed");
  assert.equal(normalizeTelephonyCredentialStatus({ status: "revoked" }), "revoked");
  assert.equal(normalizeTelephonyCredentialStatus({ status: "ready" }), "ready");
});

test("M8.1-C3 ready requires valid gencred; env alone cannot pass", async () => {
  const badSip = evaluateCanaryEligibility({
    candidate: eligibleCandidate({
      telephonySipUsername: "shareduser",
    }),
    env: baseEnv,
  });
  assert.ok(badSip.blockers.includes("sip_username_valid_gencred"));

  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
    findActiveNumbers: async () => [],
    findCredentials: async () => [],
  });
  assert.equal(report.canary.eligible, false);
  assert.equal(report.provisionsCredentials, false);
  assert.equal(report.canCloseM81, false);
  assert.ok(report.database?.identity?.configured);
  assert.equal(report.database.identity.looksLocal, false);
  assert.ok(report.database.identity.hostRedacted.includes("example.net"));
  assert.equal(JSON.stringify(report).includes("user:pass"), false);
});

test("M8.1-C3 unavailable DB is not empty inventory", async () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
  });
  assert.equal(report.applicationInventoryStatus, "unavailable");
  assert.equal(report.applicationActiveNumberCount, null);
  assert.equal(
    report.database.note.includes("not an empty"),
    true
  );
});

test("M8.1-C3 mongo identity redacts secrets; local detected", () => {
  const atlas = describeMongoUriIdentity(
    "mongodb+srv://user:s3cret@cluster0.abc.mongodb.net/otodial"
  );
  assert.equal(atlas.configured, true);
  assert.equal(atlas.databaseName, "otodial");
  assert.equal(atlas.looksLocal, false);
  assert.equal(JSON.stringify(atlas).includes("s3cret"), false);

  const local = describeMongoUriIdentity("mongodb://127.0.0.1:27017/otodial");
  assert.equal(local.looksLocal, true);
  assert.equal(local.hostRedacted, "127.0.0.1");
});
