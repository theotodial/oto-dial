/**
 * M8.1-D10: Evidence manifest adversarial unit tests (no Atlas/Telnyx/prod).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  M81_EVIDENCE_MANIFEST_VERSION,
  M81_EVIDENCE_STATUSES,
  M81_EVIDENCE_DEPENDENCY_GRAPH,
  assessEvidenceEnvironmentSafety,
  classifyProviderInventoryEvidence,
  detectEvidenceContradictions,
  buildTenantABIsolationEvidenceChecklist,
  evaluateEvidenceDependencyGraph,
  detectCriticalEvidenceFieldChanges,
  buildM81EvidenceManifest,
  assertEvidenceAssessmentSafe,
  redactEvidenceSecrets,
  hashEvidencePayload,
} from "../src/services/m81EvidenceManifest.js";
import { buildCanaryEvidenceFingerprint } from "../src/services/m81CanaryGate.js";

const NOW = "2026-11-29T16:00:00.000Z";
const ENV = {
  M81_EVIDENCE_MODE: "read",
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d10",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function freshProvider(overrides = {}) {
  return {
    ok: true,
    rows: [
      {
        id: "pn-1",
        phone_number: "+15551110001",
        connection_id: "cc-app-1",
      },
    ],
    fetchedAt: "2026-11-29T15:30:00.000Z",
    complete: true,
    accountScope: "acct-d10",
    evidenceSource: "snapshot",
    pagination: { complete: true },
    ...overrides,
  };
}

function baseManifestInput(overrides = {}) {
  return {
    now: NOW,
    env: ENV,
    evidenceMode: "read",
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d10",
    mongoSourceHint: "test",
    localConfig: { ok: true, localConfigReadyForCanaryPrep: true, blocking: [], criteria: [] },
    deliveryPath: { blocking: [] },
    providerFetch: freshProvider(),
    applicationOwnership: { ok: true, activeNumbers: 1, ownershipConflicts: 0 },
    credentialReadiness: { ok: true, readyCount: 1, missingCount: 0 },
    tenantAB: { codeIsolationChecks: true },
    ...overrides,
  };
}

test("M8.1-D10 statuses + dependency graph shape", () => {
  assert.ok(M81_EVIDENCE_STATUSES.includes("verified"));
  assert.ok(M81_EVIDENCE_STATUSES.includes("contradictory"));
  assert.ok(M81_EVIDENCE_DEPENDENCY_GRAPH.inbound_call_control.includes("provider_inventory"));
  assert.ok(
    M81_EVIDENCE_DEPENDENCY_GRAPH.media_isolation_tenant_ab.includes("inbound_call_control")
  );
  assert.equal(M81_EVIDENCE_MANIFEST_VERSION, "m81-d10-v1");
});

test("M8.1-D10 environment gate rejects Atlas/ambiguous/missing mode", () => {
  const noMode = assessEvidenceEnvironmentSafety({
    mongoUri: "mongodb://127.0.0.1:27017/otodial-m81d10",
    evidenceMode: "",
  });
  assert.equal(noMode.ok, false);
  assert.ok(noMode.blockers.includes("evidence_mode_required"));

  const atlas = assessEvidenceEnvironmentSafety({
    mongoUri: "mongodb+srv://user:pass@cluster0.abc.mongodb.net/prod",
    evidenceMode: "read",
  });
  assert.equal(atlas.ok, false);
  assert.ok(
    atlas.blockers.some((b) => /atlas|srv|not_local|cloud/i.test(b)),
    String(atlas.blockers)
  );
  assert.equal(atlas.identity.hostRedacted?.includes("pass"), false);

  const local = assessEvidenceEnvironmentSafety({
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d10",
    evidenceMode: "read",
  });
  assert.equal(local.ok, true);
  assert.equal(local.canaryExecutionAllowed, false);
});

test("M8.1-D10 provider freshness: valid/stale/future/missing/invalid/scope", () => {
  const ok = classifyProviderInventoryEvidence(freshProvider(), {
    now: NOW,
    env: ENV,
  });
  assert.equal(ok.verificationResult, "verified");

  const stale = classifyProviderInventoryEvidence(
    freshProvider({ fetchedAt: "2026-11-28T10:00:00.000Z" }),
    { now: NOW, env: ENV }
  );
  assert.equal(stale.verificationResult, "stale");

  const future = classifyProviderInventoryEvidence(
    freshProvider({ fetchedAt: "2026-11-29T20:00:00.000Z" }),
    { now: NOW, env: ENV }
  );
  assert.equal(future.verificationResult, "invalid");

  const missingTs = classifyProviderInventoryEvidence(
    freshProvider({ fetchedAt: null }),
    { now: NOW, env: ENV }
  );
  assert.equal(missingTs.verificationResult, "invalid");

  const badTs = classifyProviderInventoryEvidence(
    freshProvider({ fetchedAt: "not-a-date" }),
    { now: NOW, env: ENV }
  );
  assert.equal(badTs.verificationResult, "invalid");

  const incomplete = classifyProviderInventoryEvidence(
    freshProvider({
      complete: false,
      pagination: { complete: false },
      truncatedIncomplete: true,
    }),
    { now: NOW, env: ENV }
  );
  assert.equal(incomplete.verificationResult, "incomplete");

  const wrongScope = classifyProviderInventoryEvidence(
    freshProvider({ accountScope: "other-acct" }),
    { now: NOW, env: ENV }
  );
  assert.notEqual(wrongScope.verificationResult, "verified");

  const missing = classifyProviderInventoryEvidence(null, { now: NOW, env: ENV });
  assert.equal(missing.verificationResult, "missing");
});

test("M8.1-D10 integrity: duplicates + fingerprint stability + critical field change", () => {
  const dup = classifyProviderInventoryEvidence(
    freshProvider({
      rows: [
        { id: "pn-1", phone_number: "+15551110001" },
        { id: "pn-1", phone_number: "+15551110002" },
      ],
    }),
    { now: NOW, env: ENV }
  );
  assert.equal(dup.verificationResult, "contradictory");

  const a = hashEvidencePayload({ z: 1, a: 2 });
  const b = hashEvidencePayload({ a: 2, z: 1 });
  assert.equal(a, b);

  const prior = {
    applicationPhoneNumberId: "app-1",
    ownerUserId: "owner-1",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerConnectionId: "cc-app-1",
    providerClassification: "call_control",
    credentialStatus: "ready",
    sipUsername: "userA",
    credentialConnectionId: "cred-conn-1",
    inventoryFetchedAt: "2026-11-29T15:30:00.000Z",
    accountScope: "acct-d10",
    featureDeliveryEnabled: true,
    inboundConnectionId: "cc-app-1",
  };
  const changed = detectCriticalEvidenceFieldChanges(prior, {
    ...prior,
    providerPhoneNumberId: "pn-CHANGED",
    ownerUserId: "owner-2",
  });
  assert.equal(changed.match, false);
  assert.ok(changed.changedFields.includes("providerPhoneNumberId"));
  assert.ok(changed.changedFields.includes("ownerUserId"));
  assert.equal(changed.compatibleWithReservationBinding, true);
  assert.equal(
    changed.priorFingerprint,
    buildCanaryEvidenceFingerprint(prior)
  );
});

test("M8.1-D10 contradictions fail readiness", () => {
  const r = detectEvidenceContradictions({
    providerRows: [
      {
        id: "pn-1",
        phone_number: "+15551110001",
        connection_id: "cc-app-1",
        providerClassification: "call_control",
      },
    ],
    applicationRows: [
      {
        applicationPhoneNumberId: "app-1",
        providerPhoneNumberId: "pn-1",
        e164: "+15551110001",
        providerClassification: "credential_connection",
        ownerUserId: "owner-a",
      },
    ],
    credentialRows: [
      {
        userId: "owner-a",
        status: "ready",
        ownerStatus: "disabled",
        connectionId: "wrong-conn",
        sipUsername: "shared-legacy",
      },
    ],
    env: ENV,
    providerSnapshotMeta: { claimsComplete: true, paginationComplete: false },
    claimsVerified: true,
  });
  assert.equal(r.ok, false);
  assert.ok(r.contradictionCount >= 3);
  const ids = r.contradictions.map((c) => c.id);
  assert.ok(ids.includes("connection_classification_mismatch"));
  assert.ok(ids.includes("credential_ready_owner_disabled"));
  assert.ok(ids.includes("completeness_claim_contradiction"));
});

test("M8.1-D10 dependency graph propagates upstream failure", () => {
  const graph = evaluateEvidenceDependencyGraph({
    environment_identity: { verificationResult: "verified", required: true },
    local_config: { verificationResult: "verified", required: true },
    delivery_path_contract: { verificationResult: "verified", required: true },
    provider_inventory: {
      verificationResult: "stale",
      required: true,
      reasonUnavailable: "provider_inventory_stale",
    },
    application_ownership: { verificationResult: "verified", required: true },
    per_user_credential: { verificationResult: "verified", required: true },
    inbound_call_control: { verificationResult: "verified", required: true },
    media_isolation_tenant_ab: { verificationResult: "verified", required: true },
    reservation_control_surface: { verificationResult: "verified", required: true },
    canary_execution_gate: { verificationResult: "verified", required: true },
  });
  assert.equal(graph.nodes.provider_inventory.pass, false);
  assert.equal(graph.nodes.inbound_call_control.pass, false);
  assert.equal(graph.nodes.inbound_call_control.depsFailed, true);
  assert.equal(graph.nodes.media_isolation_tenant_ab.pass, false);
  assert.ok(graph.blockers.some((b) => /dependency_failed:inbound/.test(b)));
  assert.equal(graph.allRequiredPass, false);

  // Deterministic blocker ordering
  const sorted = [...graph.blockers].sort();
  assert.deepEqual(graph.blockers, sorted);
});

test("M8.1-D10 tenant A/B checklist: mocks cannot prove media isolation", () => {
  const checklist = buildTenantABIsolationEvidenceChecklist({
    tenantAIdentified: true,
    tenantBIdentified: true,
    distinctCredentials: true,
    codeIsolationChecks: true,
    sandboxAToA: true,
    mediaNoCross: true,
    treatMocksAsSandboxProof: true,
    treatReadinessAsMediaProof: true,
    treatReservationAsMediaProof: true,
    treatJitAsMediaProof: true,
  });
  assert.equal(checklist.mediaIsolationProven, false);
  assert.equal(checklist.canaryExecutionAllowed, false);
  const media = checklist.items.filter(
    (i) => i.category === "sandbox_execution" || i.category === "media_observation"
  );
  assert.ok(media.every((i) => i.status === "missing" || i.status === "unverified"));
  assert.ok(checklist.requiredMissing > 0);
});

test("M8.1-D10 aggregate manifest fail-closed + redaction + no execution permit", () => {
  const MARKER = `d10secret_${"c".repeat(48)}_MARK`;
  const manifest = buildM81EvidenceManifest(
    baseManifestInput({
      providerFetch: freshProvider(),
      applicationRows: [
        {
          applicationPhoneNumberId: "app-1",
          providerPhoneNumberId: "pn-1",
          e164: "+15551110001",
          providerClassification: "call_control",
          ownerUserId: "owner-1",
        },
      ],
    })
  );

  assert.equal(manifest.canaryExecutionAllowed, false);
  assert.equal(manifest.canCloseM81, false);
  assert.equal(manifest.overallReady, false);
  assert.equal(manifest.overallReadiness, "not_ready");
  assert.equal(manifest.readOnly, true);
  assert.equal(manifest.executorExists, false);
  assert.equal(manifest.m81Status, "CRITICAL_OPEN");
  assertEvidenceAssessmentSafe(manifest);

  const leaked = redactEvidenceSecrets({
    ownerToken: MARKER,
    sipPassword: MARKER,
    apiKey: MARKER,
    nested: { accessToken: MARKER, ok: true },
  });
  const dump = JSON.stringify(leaked);
  assert.ok(!dump.includes(MARKER));
  assert.ok(dump.includes("[redacted]"));

  const fullDump = JSON.stringify(manifest);
  assert.ok(!fullDump.includes("ownerToken"));
  assert.ok(!/TELNYX_API_KEY":\s*"[^"]+"/.test(fullDump));
});

test("M8.1-D10 stale provider + missing app keep canaryExecutionAllowed false", () => {
  const manifest = buildM81EvidenceManifest(
    baseManifestInput({
      providerFetch: freshProvider({ fetchedAt: "2026-11-20T00:00:00.000Z" }),
      applicationOwnership: { ok: false, missing: true, reason: "missing" },
      credentialReadiness: { ok: false, missing: true, reason: "missing" },
    })
  );
  assert.equal(manifest.entries.provider_inventory.verificationResult, "stale");
  assert.equal(manifest.entries.application_ownership.verificationResult, "missing");
  assert.ok(manifest.staleEvidenceCount >= 1);
  assert.ok(manifest.requiredEvidenceMissingCount >= 1);
  assert.equal(manifest.canaryExecutionAllowed, false);
  assert.ok(manifest.dependencyFailures.length >= 1);
});

test("M8.1-D10 incomplete pagination classified incomplete", () => {
  const manifest = buildM81EvidenceManifest(
    baseManifestInput({
      providerFetch: freshProvider({
        complete: false,
        truncatedIncomplete: true,
        pagination: { complete: false, truncated: true },
      }),
    })
  );
  assert.equal(manifest.entries.provider_inventory.verificationResult, "incomplete");
  assert.equal(manifest.canaryExecutionAllowed, false);
});
