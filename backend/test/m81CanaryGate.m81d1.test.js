/**
 * M8.1-D1: Adversarial canary gate — freshness, binding, TOCTOU, exclusivity, CLI safety.
 * Mocks / isolated only. No provider API. No canary execution.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";

import {
  assessProviderInventoryEvidence,
  resolveInventoryMaxAgeMs,
  buildCanaryEvidenceFingerprint,
  selectExclusiveCanaryCandidate,
  issueCanaryAuthorizationDecision,
  revalidateCanaryAuthorization,
  tryClaimSingleCanarySlot,
  resetCanarySlotClaimsForTests,
  assertCanarySummaryConsistent,
  M81_INVENTORY_MAX_AGE_MS_DEFAULT,
} from "../src/services/m81CanaryGate.js";
import {
  buildM81ProviderInventoryReport,
  evaluateCanaryEligibility,
  fetchTelnyxPhoneNumberInventoryReadOnly,
} from "../src/services/m81ProviderDidInventory.js";

const { publicKey } = crypto.generateKeyPairSync("ed25519");
const VALID_PUBLIC_KEY_B64 = publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-32)
  .toString("base64");

const NOW = "2026-11-29T00:00:00.000Z";
const FRESH = "2026-11-28T23:00:00.000Z"; // 1h old
const STALE = "2026-11-28T20:00:00.000Z"; // 4h old vs 2h default
const FUTURE = "2026-11-29T01:00:00.000Z";

const baseEnv = {
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-scope-1",
  MONGODB_URI: "mongodb+srv://user:pass@cluster.example.net/otodial",
};

function freshFetch(overrides = {}) {
  return {
    ok: true,
    reason: "snapshot",
    rows: overrides.rows || [
      {
        id: "pn-1",
        phone_number: "+15551110001",
        connection_id: "cc-app-1",
      },
    ],
    fetchedAt: FRESH,
    evidenceSource: "provider_snapshot_file",
    complete: true,
    truncatedIncomplete: false,
    accountScope: "acct-scope-1",
    httpMethod: "GET",
    ...overrides,
  };
}

function eligibleCandidate(overrides = {}) {
  return {
    e164: "+15551110001",
    e164Redacted: "+15…01",
    applicationPhoneNumberId: "app-1",
    applicationOwnerId: "owner-1",
    applicationStatus: "active",
    applicationIsActive: true,
    applicationResourceId: "pn-1",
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

test("M8.1-D1 stale provider inventory blocks canary", () => {
  const ev = assessProviderInventoryEvidence(freshFetch({ fetchedAt: STALE }), {
    now: NOW,
    env: baseEnv,
  });
  assert.equal(ev.ok, false);
  assert.ok(ev.blockers.includes("provider_inventory_stale"));
});

test("M8.1-D1 future/invalid timestamp blocks canary", () => {
  const future = assessProviderInventoryEvidence(freshFetch({ fetchedAt: FUTURE }), {
    now: NOW,
    env: baseEnv,
  });
  assert.ok(future.blockers.includes("provider_inventory_timestamp_future"));

  const missing = assessProviderInventoryEvidence(
    freshFetch({ fetchedAt: null }),
    { now: NOW, env: baseEnv }
  );
  assert.ok(missing.blockers.includes("provider_inventory_timestamp_missing"));

  const invalid = assessProviderInventoryEvidence(
    freshFetch({ fetchedAt: "not-a-date" }),
    { now: NOW, env: baseEnv }
  );
  assert.ok(invalid.blockers.includes("provider_inventory_timestamp_invalid"));

  const badCfg = resolveInventoryMaxAgeMs({
    M81_PROVIDER_INVENTORY_MAX_AGE_MS: "999999999999",
  });
  assert.equal(badCfg, null);
  assert.equal(resolveInventoryMaxAgeMs({}), M81_INVENTORY_MAX_AGE_MS_DEFAULT);
});

test("M8.1-D1 partial pagination blocks canary", async () => {
  const pages = [];
  const result = await fetchTelnyxPhoneNumberInventoryReadOnly({
    apiKey: "unused",
    pageSize: 2,
    maxPages: 1,
    getPage: async ({ pageNumber }) => {
      pages.push(pageNumber);
      return {
        data: [
          { id: "a", phone_number: "+15551110001", connection_id: "cc-app-1" },
          { id: "b", phone_number: "+15551110002", connection_id: "cc-app-1" },
        ],
        meta: { total_pages: 5 },
      };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.complete, false);
  assert.equal(result.truncatedIncomplete, true);

  const ev = assessProviderInventoryEvidence(
    { ...result, accountScope: "acct-scope-1", fetchedAt: FRESH },
    { now: NOW, env: baseEnv }
  );
  assert.ok(ev.blockers.includes("provider_inventory_incomplete"));
});

test("M8.1-D1 provider API error blocks canary", () => {
  const ev = assessProviderInventoryEvidence(
    {
      ok: false,
      reason: "telnyx_http_500",
      rows: null,
      fetchedAt: FRESH,
      evidenceSource: "telnyx_api_get_phone_numbers",
    },
    { now: NOW, env: baseEnv }
  );
  assert.equal(ev.ok, false);
  assert.ok(ev.blockers.includes("provider_inventory_unavailable"));
  assert.ok(ev.blockers.includes("provider_api_error"));
});

test("M8.1-D1 wrong account/subaccount scope blocks canary", () => {
  const mismatch = assessProviderInventoryEvidence(
    freshFetch({ accountScope: "other-account" }),
    { now: NOW, env: baseEnv }
  );
  assert.ok(mismatch.blockers.includes("provider_account_scope_mismatch"));

  const undeclared = assessProviderInventoryEvidence(freshFetch(), {
    now: NOW,
    env: { ...baseEnv, M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "" },
  });
  assert.ok(undeclared.blockers.includes("provider_account_scope_undeclared"));
});

test("M8.1-D1 DID connection / resource-id / E.164 / owner mismatches block", () => {
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ providerClassification: "other" }),
      env: baseEnv,
    }).blockers.includes("did_on_call_control_connection")
  );
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({
        discrepancyStatus: "mismatch_provider_resource_id",
        excludesFromCanary: true,
      }),
      env: baseEnv,
    }).blockers.includes("resource_id_consistent")
  );
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ e164ExactMatch: false }),
      env: baseEnv,
    }).blockers.includes("e164_exact_match")
  );
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ applicationOwnerId: null, applicationPhoneNumberId: null }),
      env: baseEnv,
    }).blockers.includes("application_owner_present")
  );
});

test("M8.1-D1 missing/pending/failed/revoked credential and invalid SIP block", () => {
  for (const st of ["missing", "pending", "failed", "revoked"]) {
    const r = evaluateCanaryEligibility({
      candidate: eligibleCandidate({
        telephonyCredentialStatus: st,
        telephonySipUsername: null,
      }),
      env: baseEnv,
    });
    assert.ok(r.blockers.includes("telephony_credential_ready"), st);
  }
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ telephonySipUsername: "notgencred" }),
      env: baseEnv,
    }).blockers.includes("sip_username_valid_gencred")
  );
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ sharedSipUsernameForbidden: true }),
      env: { ...baseEnv, TELNYX_SIP_USERNAME: "shared" },
    }).blockers.includes("shared_sip_username_forbidden")
  );
});

test("M8.1-D1 disabled/voice-ineligible owner blocks canary", () => {
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ ownerActive: false }),
      env: baseEnv,
    }).blockers.includes("owner_active")
  );
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({ ownerVoiceEnabled: false }),
      env: baseEnv,
    }).blockers.includes("owner_voice_enabled")
  );
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({
        ownerActive: null,
        ownerVoiceEnabled: null,
        ownerEvidencePresent: false,
      }),
      env: baseEnv,
    }).blockers.includes("owner_active")
  );
});

test("M8.1-D1 changed evidence after preflight invalidates prior approval", () => {
  const fp1 = buildCanaryEvidenceFingerprint({
    applicationPhoneNumberId: "app-1",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    credentialStatus: "ready",
    inventoryFetchedAt: FRESH,
  });
  const prior = issueCanaryAuthorizationDecision({
    eligible: true,
    blockers: [],
    exclusivity: { ok: true, blockers: [] },
    inventoryEvidence: assessProviderInventoryEvidence(freshFetch(), {
      now: NOW,
      env: baseEnv,
    }),
    fingerprint: fp1,
    applicationPhoneNumberId: "app-1",
    now: NOW,
    env: baseEnv,
  });
  assert.equal(prior.authorized, true);
  assert.equal(prior.permanent, false);

  const fp2 = buildCanaryEvidenceFingerprint({
    applicationPhoneNumberId: "app-1",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    credentialStatus: "revoked",
    inventoryFetchedAt: FRESH,
  });
  const re = revalidateCanaryAuthorization(prior, {
    evidenceFingerprint: fp2,
    eligible: false,
    now: NOW,
    applicationPhoneNumberId: "app-1",
    inventoryEvidence: assessProviderInventoryEvidence(freshFetch(), {
      now: NOW,
      env: baseEnv,
    }),
  });
  assert.equal(re.valid, false);
  assert.ok(re.blockers.includes("evidence_fingerprint_changed"));
});

test("M8.1-D1 two simultaneous canary claims cannot authorize two DIDs", () => {
  resetCanarySlotClaimsForTests();
  const a = tryClaimSingleCanarySlot("m81-canary", {
    applicationPhoneNumberId: "app-1",
    ownerUserId: "u1",
  });
  const b = tryClaimSingleCanarySlot("m81-canary", {
    applicationPhoneNumberId: "app-2",
    ownerUserId: "u2",
  });
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.ok(b.blockers.includes("concurrent_canary_claim_rejected"));

  const multi = selectExclusiveCanaryCandidate([
    {
      applicationPhoneNumberId: "app-1",
      providerClassification: "call_control",
      discrepancyStatus: "on_call_control",
    },
    {
      applicationPhoneNumberId: "app-2",
      providerClassification: "call_control",
      discrepancyStatus: "on_call_control",
    },
  ]);
  assert.equal(multi.ok, false);
  assert.ok(multi.blockers.includes("multiple_canary_candidates"));
});

test("M8.1-D1 unknown/mismatched classifications and summary integrity", () => {
  assert.ok(
    evaluateCanaryEligibility({
      candidate: eligibleCandidate({
        discrepancyStatus: "app_only_missing_from_provider",
        providerClassification: "unknown",
      }),
      env: baseEnv,
    }).blockers.includes("not_app_only_unknown_provider")
  );

  const badSummary = assertCanarySummaryConsistent({
    eligible: true,
    authorized: true,
    blockers: ["x"],
    inventoryEvidenceOk: false,
  });
  assert.equal(badSummary.ok, false);
  assert.ok(badSummary.issues.includes("success_with_blockers"));
});

test("M8.1-D1 wrong DB / disconnected Mongo fails closed; secrets redacted", async () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
    now: NOW,
  });
  assert.equal(report.applicationInventoryStatus, "unavailable");
  assert.equal(report.canary.eligible, false);
  assert.equal(report.canary.authorization?.authorized, false);
  assert.equal(report.canCloseM81, false);
  assert.equal(report.canaryExecutionAllowed, false);
  assert.equal(JSON.stringify(report).includes("user:pass"), false);
});

test("M8.1-D1 full report: fresh scoped exclusive candidate can authorize ephemerally", async () => {
  const userA = new mongoose.Types.ObjectId();
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
    now: NOW,
    providerFetch: freshFetch(),
    requestedApplicationPhoneNumberId: "app-1",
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
        sipUsername: "gencredOwnerA",
        connectionId: "cred-conn-1",
      },
    ],
    findOwnersByIds: async () => [
      { _id: userA, status: "active", features: { voiceEnabled: true } },
    ],
  });
  assert.equal(report.providerInventoryEvidence.ok, true);
  assert.equal(report.canary.eligible, true);
  assert.equal(report.canary.authorization.authorized, true);
  assert.equal(report.canary.authorization.permanent, false);
  assert.equal(report.canary.notPermanentAuthorization, true);
  assert.equal(report.canary.summaryIntegrity.ok, true);
  assert.ok(report.canary.authorization.evidenceFingerprint);

  // Stale prior C2 timestamp must not authorize
  const staleReport = await buildM81ProviderInventoryReport({
    allowProviderRead: false,
    env: baseEnv,
    now: NOW,
    providerFetch: freshFetch({ fetchedAt: "2026-11-28T21:13:21.575Z" }),
    requestedApplicationPhoneNumberId: "app-1",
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
        sipUsername: "gencredOwnerA",
        connectionId: "cred-conn-1",
      },
    ],
    findOwnersByIds: async () => [
      { _id: userA, status: "active", features: { voiceEnabled: true } },
    ],
  });
  assert.equal(staleReport.canary.eligible, false);
  assert.ok(
    staleReport.canary.blockers.includes("provider_inventory_stale") ||
      staleReport.providerInventoryEvidence.blockers.includes("provider_inventory_stale")
  );
});
