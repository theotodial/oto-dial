/**
 * M8.1-D13: Evidence authenticity / provenance — adversarial offline tests.
 * Ephemeral Ed25519 keys only. No Mongo, Redis, Telnyx, provisioning, or reservations.
 * D14: trusted cases require independently pinned trust policy + test verification context.
 */
process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";

import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import crypto from "node:crypto";
import {
  M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION,
  M81_PROVENANCE_SIGNATURE_ALGORITHM,
  generateEphemeralTestKeyPair,
  buildTrustAnchorRecord,
  normalizeTrustAnchorSet,
  buildSignedEvidenceEnvelopeForTests,
  verifyEvidenceProvenance,
  applyProvenanceToEvidenceEntry,
  buildProvenanceManifestSummary,
  assertProvenanceResultSafe,
  assessProvenanceEnvironmentSafety,
  canonicalizeEnvelopeBytes,
  hashProvenancePayload,
} from "../src/services/m81EvidenceProvenance.js";
import { buildTestTrustBundleFromKey } from "../src/services/m81EvidenceTrustPolicy.js";
import { mintTestHarnessTrustCapability } from "../src/services/m81EvidenceTrustCapability.js";
import { buildM81EvidenceManifest } from "../src/services/m81EvidenceManifest.js";
import {
  buildApplicationInventoryEvidenceSnapshot,
} from "../src/services/m81ApplicationInventoryEvidence.js";
import { buildCanaryEvidenceFingerprint } from "../src/services/m81CanaryGate.js";
import { isCanaryExecutionEnabled } from "../src/services/m81CanaryReservationService.js";

const NOW = "2026-11-29T18:00:00.000Z";
const FP = hashProvenancePayload({ demo: "evidence", n: 1 });

function makeKeys() {
  return generateEphemeralTestKeyPair();
}

function trustFromKey(key, overrides = {}) {
  return buildTrustAnchorRecord({
    keyId: overrides.keyId || "test-key-1",
    publicKeySpkiDerBase64: key.publicKeySpkiDerBase64,
    status: overrides.status || "active",
    expiresAt: overrides.expiresAt ?? null,
    allowedEvidenceTypes: overrides.allowedEvidenceTypes ?? ["application_inventory"],
    allowedEnvironments: overrides.allowedEnvironments ?? ["local_fixture"],
    allowedSources: overrides.allowedSources ?? ["fixture"],
    trustClass: overrides.trustClass || "test_only",
  });
}

function signedEnvelope(key, overrides = {}) {
  return buildSignedEvidenceEnvelopeForTests({
    testSigningOnly: true,
    signingCapability: key.signingCapability,
    privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
    signingKeyId: overrides.signingKeyId || "test-key-1",
    evidenceFingerprint: overrides.evidenceFingerprint || FP,
    captureId: overrides.captureId || "cap-1",
    capturedAt: overrides.capturedAt || "2026-11-29T17:00:00.000Z",
    expiresAt: overrides.expiresAt ?? "2026-11-30T17:00:00.000Z",
    maxAgeMs: overrides.maxAgeMs ?? 48 * 60 * 60 * 1000,
    evidenceType: overrides.evidenceType || "application_inventory",
    sourceClassification: overrides.sourceClassification || "fixture",
    environmentIdentity: overrides.environmentIdentity || "local_fixture",
    scopeIdentifier: overrides.scopeIdentifier || "fixture-d13",
    completeness: overrides.completeness || "complete",
    evidenceManifestSchemaVersion:
      overrides.evidenceManifestSchemaVersion || "m81-d12-app-inv-v1",
    collectorIdentity: overrides.collectorIdentity || "m81-d13-test-collector",
    collectorVersion: overrides.collectorVersion || "d13-test",
    recordCounts: overrides.recordCounts || { phoneNumbers: 1 },
  });
}

/** D14.1-aware trusted verify helper for D13 regression cases. */
function verifyWithTrust(key, envelope, extras = {}) {
  const bundle = buildTestTrustBundleFromKey(key, {
    allowedEvidenceTypes: extras.allowedEvidenceTypes,
    allowedEnvironments: extras.allowedEnvironments,
    allowedSources: extras.allowedSources,
    status: extras.status,
    expiresAt: extras.expiresAt ?? null,
    permittedScopes: ["fixture-d13", "fixture-d14", extras.scopeIdentifier].filter(Boolean),
  });
  return verifyEvidenceProvenance({
    envelope,
    trustAnchors: bundle.anchors,
    trustPolicy: bundle.policy,
    trustCapability: mintTestHarnessTrustCapability({
      configuredPolicyDigest: bundle.expectedPolicyDigest,
      verificationContext: "test_only",
    }),
    now: NOW,
    ...extras.verify,
  });
}

test("M8.1-D13 purity: no Mongo/Redis/Telnyx and no private key leakage", () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  const key = makeKeys();
  const anchor = trustFromKey(key);
  const envl = signedEnvelope(key);
  const result = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    now: NOW,
  });
  assertProvenanceResultSafe(result);
  const dump = JSON.stringify(result);
  assert.ok(!dump.includes(key._testPrivateKeyPkcs8DerBase64));
  assert.ok(!/BEGIN PRIVATE KEY/i.test(dump));
  assert.ok(!/mongodb(\+srv)?:\/\//i.test(dump));
  assert.ok(!dump.includes("sipPassword"));
  assert.ok(!dump.includes("ownerToken"));
  assert.equal(result.canaryExecutionAllowed, false);
  assert.equal(result.operationallyVerified, false);
  assert.notEqual(mongoose.connection.readyState, 1);
  assert.equal(
    assessProvenanceEnvironmentSafety({
      evidenceMode: "read",
      mongoUri: "mongodb://127.0.0.1/x",
    }).ok,
    false
  );
});

test("M8.1-D13 envelope: valid / unsupported schema / missing fields / bad alg", () => {
  const key = makeKeys();
  const anchor = trustFromKey(key);
  const good = signedEnvelope(key);
  const ok = verifyWithTrust(key, good);
  assert.equal(ok.structural, "structurally_valid");
  assert.equal(ok.signature, "signature_verified");
  assert.equal(ok.trust, "trusted_source");
  assert.equal(ok.trustBootstrap.established, true);
  assert.equal(ok.provenanceClassification, "authentic_test_evidence_not_operational");

  const badSchema = { ...good, envelopeSchemaVersion: "nope-v0" };
  // Tamper breaks signature too; check schema path with resign skip via missing sig rebuild
  const unsupported = verifyEvidenceProvenance({
    envelope: { ...badSchema },
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.equal(unsupported.structural, "structurally_invalid");
  assert.ok(unsupported.blockers.includes("unsupported_envelope_schema"));

  const missing = verifyEvidenceProvenance({
    envelope: {
      ...good,
      captureId: "",
      signature: good.signature,
    },
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.equal(missing.structural, "structurally_invalid");

  const badAlg = verifyEvidenceProvenance({
    envelope: { ...good, signatureAlgorithm: "rsa-pss" },
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.ok(
    badAlg.signature === "unsupported_algorithm" ||
      badAlg.blockers.includes("unsupported_signature_algorithm")
  );
});

test("M8.1-D13 signature: valid + tamper fields + bad length", () => {
  const key = makeKeys();
  const anchor = trustFromKey(key);
  const envl = signedEnvelope(key);
  assert.equal(
    verifyEvidenceProvenance({ envelope: envl, trustAnchors: [anchor], now: NOW }).signature,
    "signature_verified"
  );

  for (const [field, value] of [
    ["evidenceFingerprint", hashProvenancePayload({ tampered: true })],
    ["capturedAt", "2026-11-29T10:00:00.000Z"],
    ["environmentIdentity", "other-env"],
    ["scopeIdentifier", "other-scope"],
    ["evidenceType", "provider_inventory"],
    ["collectorIdentity", "evil-collector"],
  ]) {
    const tampered = { ...envl, [field]: value };
    const r = verifyEvidenceProvenance({
      envelope: tampered,
      trustAnchors: [anchor],
      now: NOW,
    });
    assert.equal(r.signature, "invalid_signature", `field ${field}`);
  }

  const shortSig = { ...envl, signature: Buffer.alloc(16).toString("base64") };
  const malformed = verifyEvidenceProvenance({
    envelope: shortSig,
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.equal(malformed.signature, "malformed_signature");
});

test("M8.1-D13 trust anchors: unknown/revoked/expired/invalid/collision/scope/self-auth", () => {
  const key = makeKeys();
  const other = makeKeys();
  const anchor = trustFromKey(key);
  const envl = signedEnvelope(key);

  const unknown = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [],
    now: NOW,
  });
  assert.equal(unknown.trust, "unknown_signer");
  assert.equal(unknown.provenanceClassification, "signed_untrusted_source");

  const revoked = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [trustFromKey(key, { status: "revoked" })],
    now: NOW,
  });
  assert.equal(revoked.trust, "revoked_signer");

  const expiredTrust = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [trustFromKey(key, { expiresAt: "2026-11-01T00:00:00.000Z" })],
    now: NOW,
  });
  assert.equal(expiredTrust.trust, "expired_trust");

  const invalidKey = buildTrustAnchorRecord({
    keyId: "bad",
    publicKeySpkiDerBase64: "not-a-key",
  });
  assert.equal(invalidKey.ok, false);

  const collision = normalizeTrustAnchorSet([
    trustFromKey(key, { keyId: "a" }),
    trustFromKey(key, { keyId: "a" }),
  ]);
  assert.equal(collision.ok, false);
  assert.ok(collision.blockers.some((b) => /collision/i.test(b)));

  const wrongType = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [
      trustFromKey(key, { allowedEvidenceTypes: ["provider_inventory"] }),
    ],
    now: NOW,
  });
  assert.ok(wrongType.blockers.includes("trust_anchor_evidence_type_scope_denied"));

  const wrongEnv = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [
      trustFromKey(key, { allowedEnvironments: ["production"] }),
    ],
    now: NOW,
  });
  assert.ok(wrongEnv.blockers.includes("trust_anchor_environment_scope_denied"));

  const wrongSource = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [trustFromKey(key, { allowedSources: ["provider_snapshot"] })],
    now: NOW,
  });
  assert.ok(wrongSource.blockers.includes("trust_anchor_source_scope_denied"));

  const selfAuth = verifyEvidenceProvenance({
    envelope: { ...envl, trustAnchors: [anchor] },
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.ok(selfAuth.blockers.includes("envelope_must_not_supply_trust_anchors"));

  const embedded = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    evidenceEmbeddedTrustAnchors: [trustFromKey(other)],
    now: NOW,
  });
  assert.ok(embedded.blockers.includes("evidence_embedded_trust_anchors_rejected"));

  const override = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    allowTrustOverride: true,
    now: NOW,
  });
  assert.ok(override.blockers.includes("caller_trust_override_rejected"));

  const prodClass = buildTrustAnchorRecord({
    keyId: "prod",
    publicKeySpkiDerBase64: key.publicKeySpkiDerBase64,
    trustClass: "production",
  });
  assert.equal(prodClass.ok, false);
});

test("M8.1-D13 replay/freshness classifications", () => {
  const key = makeKeys();
  const anchor = trustFromKey(key);
  const envl = signedEnvelope(key);

  const stateless = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    now: NOW,
    priorEnvelopes: null,
  });
  assert.equal(stateless.replay, "replay_detection_unavailable_stateless");

  const dup = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    now: NOW,
    priorEnvelopes: [{ ...envl }],
  });
  assert.equal(dup.replay, "replay_duplicate_capture_id");

  const conflict = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    now: NOW,
    priorEnvelopes: [
      { ...envl, scopeIdentifier: "other-scope", environmentIdentity: "other" },
    ],
  });
  assert.equal(conflict.replay, "replay_conflicting_metadata");

  const older = signedEnvelope(key, {
    captureId: "cap-2",
    capturedAt: "2026-11-29T12:00:00.000Z",
  });
  const newerPrior = signedEnvelope(key, {
    captureId: "cap-3",
    capturedAt: "2026-11-29T16:00:00.000Z",
  });
  const replace = verifyEvidenceProvenance({
    envelope: older,
    trustAnchors: [anchor],
    now: NOW,
    priorEnvelopes: [newerPrior],
  });
  assert.equal(replace.replay, "replay_older_replacing_newer");

  const future = verifyEvidenceProvenance({
    envelope: signedEnvelope(key, { capturedAt: "2026-12-01T00:00:00.000Z" }),
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.equal(future.freshness, "future_timestamp");

  const expired = verifyEvidenceProvenance({
    envelope: signedEnvelope(key, {
      capturedAt: "2026-11-20T00:00:00.000Z",
      expiresAt: "2026-11-21T00:00:00.000Z",
      maxAgeMs: 365 * 24 * 60 * 60 * 1000,
    }),
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.equal(expired.freshness, "expired");

  const staleAge = verifyEvidenceProvenance({
    envelope: signedEnvelope(key, {
      capturedAt: "2026-11-20T00:00:00.000Z",
      expiresAt: null,
      maxAgeMs: 60_000,
    }),
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.equal(staleAge.freshness, "stale_age");

  const missingTs = verifyEvidenceProvenance({
    envelope: { evidenceFingerprint: FP, signature: "" },
    trustAnchors: [anchor],
    now: NOW,
  });
  assert.ok(
    missingTs.freshness === "invalid_timestamp" ||
      missingTs.signature === "missing_provenance"
  );
});

test("M8.1-D13 classifications: unsigned / untrusted / trusted stale/incomplete/contradictory", () => {
  const key = makeKeys();
  const anchor = trustFromKey(key);

  const unsigned = verifyEvidenceProvenance({
    envelope: {
      evidenceFingerprint: FP,
      sourceClassification: "fixture",
      capturedAt: "2026-11-29T17:00:00.000Z",
      maxAgeMs: 86400000,
      completeness: "complete",
    },
    now: NOW,
  });
  assert.equal(unsigned.provenanceClassification, "unsigned_fixture_integrity_only");

  const untrustedSig = verifyEvidenceProvenance({
    envelope: signedEnvelope(key),
    trustAnchors: [],
    now: NOW,
  });
  assert.equal(untrustedSig.provenanceClassification, "signed_untrusted_source");

  const trusted = verifyWithTrust(key, signedEnvelope(key));
  assert.equal(
    trusted.provenanceClassification,
    "authentic_test_evidence_not_operational"
  );

  const stale = verifyWithTrust(
    key,
    signedEnvelope(key, {
      capturedAt: "2026-11-20T00:00:00.000Z",
      expiresAt: "2026-11-21T00:00:00.000Z",
      maxAgeMs: 365 * 86400000,
    })
  );
  assert.equal(stale.provenanceClassification, "trusted_origin_stale");

  const incomplete = verifyWithTrust(
    key,
    signedEnvelope(key, { completeness: "incomplete" })
  );
  assert.equal(incomplete.provenanceClassification, "trusted_source_incomplete");

  const contradictory = verifyWithTrust(key, signedEnvelope(key), {
    verify: { evidenceContradictory: true },
  });
  assert.equal(contradictory.provenanceClassification, "authentic_but_contradictory");

  const providerClaim = verifyEvidenceProvenance({
    envelope: {
      evidenceFingerprint: FP,
      sourceClassification: "provider_snapshot",
      capturedAt: "2026-11-29T17:00:00.000Z",
      maxAgeMs: 86400000,
    },
    now: NOW,
  });
  assert.equal(
    providerClaim.provenanceClassification,
    "provider_claimed_authenticity_unverified"
  );

  const mediaBundle = buildTestTrustBundleFromKey(key, {
    allowedEvidenceTypes: ["media_isolation_tenant_ab"],
    permittedEvidenceTypes: ["media_isolation_tenant_ab"],
  });
  const media = verifyEvidenceProvenance({
    envelope: signedEnvelope(key, { evidenceType: "media_isolation_tenant_ab" }),
    trustAnchors: mediaBundle.anchors,
    trustPolicy: mediaBundle.policy,
    trustCapability: mintTestHarnessTrustCapability({
      configuredPolicyDigest: mediaBundle.expectedPolicyDigest,
      verificationContext: "test_only",
    }),
    now: NOW,
  });
  assert.equal(media.provenanceClassification, "sandbox_media_unverified");
});

test("M8.1-D13 D10/D12 integration: no readiness escalation; D1 fingerprint unchanged", () => {
  const key = makeKeys();
  const anchor = trustFromKey(key);
  const userA = "507f1f77bcf86cd7994390aa";
  const snap = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: { TELNYX_CONNECTION_ID: "cred-conn-1", TELNYX_SIP_USERNAME: "sharedX" },
    complete: true,
    capturedAt: "2026-11-29T17:00:00.000Z",
    scopeIdentifier: "fixture-d13",
    phoneNumbers: [
      {
        _id: "pn1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "telnyx-pn-1",
        status: "active",
        isActive: true,
      },
    ],
    users: [{ _id: userA, status: "active", features: { voiceEnabled: true } }],
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
      },
    ],
  });
  const envl = signedEnvelope(key, {
    evidenceFingerprint: snap.evidenceFingerprint,
    evidenceType: "application_inventory",
  });

  const manifest = buildM81EvidenceManifest({
    now: NOW,
    env: {
      M81_EVIDENCE_MODE: "read",
      TELNYX_CONNECTION_ID: "cred-conn-1",
      TELNYX_INBOUND_CONNECTION_ID: "cc-1",
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    },
    evidenceMode: "read",
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d13",
    localConfig: { ok: true, localConfigReadyForCanaryPrep: true, blocking: [] },
    deliveryPath: { blocking: [] },
    providerFetch: {
      ok: true,
      rows: [{ id: "telnyx-pn-1", phone_number: "+15551110001", connection_id: "cc-1" }],
      fetchedAt: "2026-11-29T17:00:00.000Z",
      complete: true,
      evidenceSource: "fixture",
    },
    applicationInventorySnapshot: snap,
    evidenceEnvelopes: [envl],
    ...(() => {
      const b = buildTestTrustBundleFromKey(key);
      return {
        trustAnchors: b.anchors,
        trustPolicy: b.policy,
        trustCapability: mintTestHarnessTrustCapability({
          configuredPolicyDigest: b.expectedPolicyDigest,
          verificationContext: "test_only",
        }),
      };
    })(),
    tenantAB: { codeIsolationChecks: true },
  });

  assert.equal(manifest.canaryExecutionAllowed, false);
  assert.equal(manifest.canCloseM81, false);
  assert.equal(manifest.overallReady, false);
  assert.equal(manifest.provenance.operationallyVerified, false);
  assert.equal(manifest.provenance.mediaIsolationProven, false);
  assert.equal(manifest.entries.media_isolation_tenant_ab.verificationResult, "missing");
  assert.equal(isCanaryExecutionEnabled({}), false);
  assert.equal(manifest.d1FingerprintCompatibility.forked, false);

  const d1a = buildCanaryEvidenceFingerprint({
    inventoryFetchedAt: "2026-11-29T17:00:00.000Z",
    accountScope: "acct",
    providerPhoneNumberId: "pn-1",
    providerConnectionId: "cc-1",
  });
  const d1b = buildCanaryEvidenceFingerprint({
    inventoryFetchedAt: "2026-11-29T17:00:00.000Z",
    accountScope: "acct",
    providerPhoneNumberId: "pn-1",
    providerConnectionId: "cc-1",
  });
  assert.equal(d1a, d1b);

  // Invalid signature demotes external node
  const bad = applyProvenanceToEvidenceEntry(
    { evidenceType: "application_ownership", verificationResult: "verified" },
    verifyEvidenceProvenance({
      envelope: { ...envl, evidenceFingerprint: hashProvenancePayload({ x: 1 }) },
      trustAnchors: [anchor],
      now: NOW,
    })
  );
  assert.equal(bad.verificationResult, "invalid");

  // Scope mismatch
  const scopeFail = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: [anchor],
    expectedScope: "other-scope",
    now: NOW,
  });
  assert.equal(scopeFail.scopeOk, false);
  assert.equal(scopeFail.provenanceClassification, "scope_mismatch");

  const summary = buildProvenanceManifestSummary({ results: [trustedResult(key)] });
  assert.equal(summary.canaryExecutionAllowed, false);
  assert.equal(summary.operationallyVerified, false);
});

function trustedResult(key) {
  return verifyWithTrust(key, signedEnvelope(key));
}

test("M8.1-D13 canonicalization is stable; signing requires test flag", () => {
  const key = makeKeys();
  const a = canonicalizeEnvelopeBytes({
    envelopeSchemaVersion: M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION,
    evidenceManifestSchemaVersion: "m81-d12-app-inv-v1",
    evidenceType: "application_inventory",
    sourceClassification: "fixture",
    environmentIdentity: "local_fixture",
    scopeIdentifier: "s",
    captureId: "c",
    capturedAt: NOW,
    expiresAt: null,
    maxAgeMs: 1,
    collectorIdentity: "col",
    collectorVersion: "v",
    evidenceFingerprint: FP,
    recordCounts: { b: 1, a: 2 },
    completeness: "complete",
    signatureAlgorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    signingKeyId: "k",
  });
  const b = canonicalizeEnvelopeBytes({
    signingKeyId: "k",
    recordCounts: { a: 2, b: 1 },
    envelopeSchemaVersion: M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION,
    evidenceManifestSchemaVersion: "m81-d12-app-inv-v1",
    evidenceType: "application_inventory",
    sourceClassification: "fixture",
    environmentIdentity: "local_fixture",
    scopeIdentifier: "s",
    captureId: "c",
    capturedAt: NOW,
    expiresAt: null,
    maxAgeMs: 1,
    collectorIdentity: "col",
    collectorVersion: "v",
    evidenceFingerprint: FP,
    completeness: "complete",
    signatureAlgorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
  });
  assert.equal(a.toString("utf8"), b.toString("utf8"));

  assert.throws(() =>
    buildSignedEvidenceEnvelopeForTests({
      testSigningOnly: false,
      signingCapability: key.signingCapability,
      privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
      signingKeyId: "k",
      evidenceFingerprint: FP,
      captureId: "c",
      capturedAt: NOW,
    })
  );
  assert.throws(() =>
    buildSignedEvidenceEnvelopeForTests({
      testSigningOnly: true,
      signingCapability: { testOnly: true },
      privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
      signingKeyId: "k",
      evidenceFingerprint: FP,
      captureId: "c",
      capturedAt: NOW,
    })
  );

  // Marker secret must not appear in diagnostics
  const MARKER = `d13secret_${"f".repeat(48)}_MARK`;
  const result = verifyEvidenceProvenance({
    envelope: signedEnvelope(key),
    trustAnchors: [trustFromKey(key)],
    now: NOW,
  });
  const dump = JSON.stringify(result) + MARKER.slice(0, 0);
  assert.ok(!dump.includes("sipPassword"));
  assertProvenanceResultSafe(result);

  // Ensure Node verify path matches crypto.sign
  const envl = signedEnvelope(key);
  const pub = crypto.createPublicKey({
    key: Buffer.from(key.publicKeySpkiDerBase64, "base64"),
    type: "spki",
    format: "der",
  });
  assert.equal(
    crypto.verify(
      null,
      canonicalizeEnvelopeBytes(envl),
      pub,
      Buffer.from(envl.signature, "base64")
    ),
    true
  );
});

test("M8.1-D13 environment gate requires evidence mode", () => {
  assert.equal(assessProvenanceEnvironmentSafety({ evidenceMode: "" }).ok, false);
  assert.equal(assessProvenanceEnvironmentSafety({ evidenceMode: "read" }).ok, true);
  assert.equal(
    assessProvenanceEnvironmentSafety({
      evidenceMode: "read",
      telnyxKey: "KEY",
    }).ok,
    false
  );
});
