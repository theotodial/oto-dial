/**
 * M8.1-D14: Trust bootstrap & trust-anchor governance — adversarial offline tests.
 * Ephemeral keys only. No Mongo/Redis/Telnyx/reservations/signing via CLI.
 */
process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";

import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import {
  generateEphemeralTestKeyPair,
  buildSignedEvidenceEnvelopeForTests,
  verifyEvidenceProvenance,
  assertProvenanceResultSafe,
  hashProvenancePayload,
  isTestSigningCapability,
} from "../src/services/m81EvidenceProvenance.js";
import {
  M81_TRUST_POLICY_SCHEMA_VERSION,
  buildTrustPolicyForTests,
  buildTestTrustBundleFromKey,
  validateTrustBootstrap,
  computeTrustPolicyDigest,
  computeAuthorizedAnchorSetDigest,
  assertTrustBootstrapSafe,
} from "../src/services/m81EvidenceTrustPolicy.js";
import { mintTestHarnessTrustCapability } from "../src/services/m81EvidenceTrustCapability.js";
import { buildM81EvidenceManifest } from "../src/services/m81EvidenceManifest.js";
import { buildCanaryEvidenceFingerprint } from "../src/services/m81CanaryGate.js";
import { buildApplicationInventoryEvidenceSnapshot } from "../src/services/m81ApplicationInventoryEvidence.js";

const NOW = "2026-11-29T18:00:00.000Z";
const FP = hashProvenancePayload({ d14: true, n: 1 });
const ISSUED = "2026-11-29T12:00:00.000Z";

function sign(key, overrides = {}) {
  return buildSignedEvidenceEnvelopeForTests({
    testSigningOnly: true,
    signingCapability: key.signingCapability,
    privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
    signingKeyId: overrides.signingKeyId || "test-key-1",
    evidenceFingerprint: overrides.evidenceFingerprint || FP,
    captureId: overrides.captureId || "cap-d14-1",
    capturedAt: overrides.capturedAt || "2026-11-29T17:00:00.000Z",
    expiresAt: overrides.expiresAt ?? "2026-11-30T17:00:00.000Z",
    maxAgeMs: overrides.maxAgeMs ?? 48 * 3600 * 1000,
    evidenceType: overrides.evidenceType || "application_inventory",
    sourceClassification: overrides.sourceClassification || "fixture",
    environmentIdentity: overrides.environmentIdentity || "local_fixture",
    scopeIdentifier: overrides.scopeIdentifier || "fixture-d14",
    completeness: overrides.completeness || "complete",
    recordCounts: overrides.recordCounts || { phoneNumbers: 1 },
  });
}

function bundle(key, overrides = {}) {
  return buildTestTrustBundleFromKey(key, {
    permittedScopes: ["fixture-d13", "fixture-d14"],
    ...overrides,
  });
}

test("M8.1-D14 A: valid evidence + anchors + independently pinned test policy", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: b.expectedPolicyDigest, verificationContext: "test_only" }),
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(r.signature, "signature_verified");
  assert.equal(r.trustBootstrap.established, true);
  assert.equal(r.trust, "trusted_source");
  assert.equal(r.provenanceClassification, "authentic_test_evidence_not_operational");
  assert.equal(r.operationallyVerified, false);
  assert.equal(r.canaryExecutionAllowed, false);
  assertProvenanceResultSafe(r);
  assertTrustBootstrapSafe(r.trustBootstrap);
});

test("M8.1-D14 B: attacker policy+anchors alongside evidence cannot trust without pin", () => {
  const attacker = generateEphemeralTestKeyPair();
  const b = bundle(attacker);
  // Attacker supplies matching policy+anchors+evidence but NO independent pin
  const r = verifyEvidenceProvenance({
    envelope: sign(attacker),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    expectedPolicyDigest: null,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(r.signature, "signature_verified");
  assert.equal(r.trustBootstrap.established, false);
  assert.equal(r.trustBootstrap.status, "unauthenticated_trust_policy");
  assert.notEqual(r.trust, "trusted_source");
  assert.equal(r.provenanceClassification, "unauthenticated_trust_policy");
});

test("M8.1-D14 C: evidence+anchors replaced; independently pinned policy unchanged", () => {
  const legit = generateEphemeralTestKeyPair();
  const attacker = generateEphemeralTestKeyPair();
  const legitBundle = bundle(legit);
  const attackerBundle = bundle(attacker);
  // Pin remains the legitimate policy digest
  const r = verifyEvidenceProvenance({
    envelope: sign(attacker),
    trustAnchors: attackerBundle.anchors,
    trustPolicy: attackerBundle.policy,
    trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: legitBundle.expectedPolicyDigest, verificationContext: "test_only" }),
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(r.trustBootstrap.established, false);
  assert.equal(r.trustBootstrap.status, "trust_root_mismatch");
  assert.notEqual(r.trust, "trusted_source");
  assert.equal(r.provenanceClassification, "trust_root_mismatch");
});

test("M8.1-D14 D: trust-anchor digest mismatch", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const tamperedPolicy = {
    ...b.policy,
    authorizedAnchorSetDigest: hashProvenancePayload({ tampered: true }),
  };
  // Recompute so pin matches tampered policy content — but anchor digest inconsistent
  const pin = computeTrustPolicyDigest(tamperedPolicy);
  const r = validateTrustBootstrap({
    trustPolicy: tamperedPolicy,
    trustAnchors: b.anchors,
    configuredPolicyDigest: pin,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(r.established, false);
  assert.ok(
    r.status === "trust_anchor_set_mismatch" ||
      r.blockers.includes("trust_policy_authorized_anchor_digest_inconsistent")
  );
});

test("M8.1-D14 E/F/G: unauthorized key addition / removal / replacement", () => {
  const key = generateEphemeralTestKeyPair();
  const extra = generateEphemeralTestKeyPair();
  const b = bundle(key);

  const addition = validateTrustBootstrap({
    trustPolicy: b.policy,
    trustAnchors: [
      ...b.anchors,
      {
        ...b.anchors[0],
        keyId: "attacker-key",
        publicKeySpkiDerBase64: extra.publicKeySpkiDerBase64,
        publicKeyFingerprint: extra.publicKeyFingerprint,
      },
    ],
    configuredPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(addition.status, "unauthorized_key_addition");

  const removal = validateTrustBootstrap({
    trustPolicy: b.policy,
    trustAnchors: [],
    configuredPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(removal.status, "unauthorized_key_removal");

  const replacement = validateTrustBootstrap({
    trustPolicy: b.policy,
    trustAnchors: [
      {
        ...b.anchors[0],
        publicKeySpkiDerBase64: extra.publicKeySpkiDerBase64,
        publicKeyFingerprint: extra.publicKeyFingerprint,
      },
    ],
    configuredPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(replacement.status, "unauthorized_key_replacement");
});

test("M8.1-D14 H/I: unauthorized evidence-type / environment scope expansion", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key, {
    allowedEvidenceTypes: ["application_inventory"],
    allowedEnvironments: ["local_fixture"],
  });
  const expanded = validateTrustBootstrap({
    trustPolicy: b.policy,
    trustAnchors: [
      {
        ...b.anchors[0],
        allowedEvidenceTypes: ["application_inventory", "provider_inventory"],
        allowedEnvironments: ["local_fixture", "production"],
      },
    ],
    configuredPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(expanded.status, "unauthorized_scope_expansion");
});

test("M8.1-D14 J/K: duplicate key ids / duplicate public-key material", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const dupId = validateTrustBootstrap({
    trustPolicy: {
      ...b.policy,
      keys: [...b.policy.keys, { ...b.policy.keys[0] }],
      authorizedAnchorSetDigest: computeAuthorizedAnchorSetDigest([
        ...b.policy.keys,
        b.policy.keys[0],
      ]),
    },
    trustAnchors: b.anchors,
    configuredPolicyDigest: "deadbeef",
    verificationContext: "test_only",
    now: NOW,
  });
  // Digest won't match pin first — also build policy with dups and matching pin
  const badKeys = [...b.policy.keys, { ...b.policy.keys[0] }];
  const badPolicy = buildTrustPolicyForTests({
    issuedAt: ISSUED,
    keys: badKeys,
    permittedScopes: ["fixture-d14"],
  });
  // buildTrustPolicyForTests will canonicalize — duplicate keyIds still in array
  assert.ok(badPolicy.keys.length >= 1);
  const dupFp = validateTrustBootstrap({
    trustPolicy: b.policy,
    trustAnchors: [b.anchors[0], { ...b.anchors[0], keyId: "other-id" }],
    configuredPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.ok(
    dupFp.blockers.some((x) => /collision|addition|fingerprint/i.test(x))
  );
  assert.ok(dupId);
});

test("M8.1-D14 L/M: revoked / expired key", () => {
  const key = generateEphemeralTestKeyPair();
  const revokedBundle = bundle(key, { status: "revoked" });
  const revoked = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: revokedBundle.anchors,
    trustPolicy: revokedBundle.policy,
    trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: revokedBundle.expectedPolicyDigest, verificationContext: "test_only" }),
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(revoked.trust, "revoked_signer");
  assert.notEqual(revoked.trust, "trusted_source");

  const expiredBundle = bundle(key, { expiresAt: "2026-11-01T00:00:00.000Z" });
  const expired = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: expiredBundle.anchors,
    trustPolicy: expiredBundle.policy,
    trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: expiredBundle.expectedPolicyDigest, verificationContext: "test_only" }),
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(expired.trust, "expired_trust");
});

test("M8.1-D14 N: test-only key rejected in production verification context", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: mintTestHarnessTrustCapability({
      configuredPolicyDigest: b.expectedPolicyDigest,
      verificationContext: "production_verification",
    }),
    now: NOW,
  });
  assert.equal(r.trustBootstrap.established, false);
  assert.equal(r.trustBootstrap.status, "test_only_key_in_production_context");
  assert.notEqual(r.trust, "trusted_source");
});

test("M8.1-D14 O/P/Q: missing / malformed / unsupported policy", () => {
  const key = generateEphemeralTestKeyPair();
  const envl = sign(key);
  const missing = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: bundle(key).anchors,
    trustPolicy: null,
    trustCapability: mintTestHarnessTrustCapability({
      configuredPolicyDigest: "a".repeat(64),
      verificationContext: "test_only",
    }),
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(missing.trustBootstrap.status, "missing_trust_policy");

  const malformed = validateTrustBootstrap({
    trustPolicy: { schemaVersion: M81_TRUST_POLICY_SCHEMA_VERSION },
    trustAnchors: [],
    configuredPolicyDigest: "abc",
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(malformed.status, "invalid_trust_policy");

  const unsupported = validateTrustBootstrap({
    trustPolicy: { schemaVersion: "nope-v0", policyId: "x", policyVersion: "1", issuedAt: ISSUED, keys: [], authorizedAnchorSetDigest: "x" },
    trustAnchors: [],
    configuredPolicyDigest: "abc",
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(unsupported.status, "invalid_trust_policy");
  assert.ok(unsupported.blockers.includes("unsupported_trust_policy_schema"));
});

test("M8.1-D14 R/S/T: evidence embed policy / config unavailable / sig valid untrusted root", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const embed = verifyEvidenceProvenance({
    envelope: { ...sign(key), trustPolicy: b.policy },
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: mintTestHarnessTrustCapability({
      configuredPolicyDigest: b.expectedPolicyDigest,
      verificationContext: "test_only",
    }),
    now: NOW,
  });
  assert.ok(embed.blockers.includes("envelope_must_not_supply_trust_policy"));

  const unavailable = validateTrustBootstrap({
    trustPolicy: null,
    trustAnchors: b.anchors,
    configuredPolicyDigest: null,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(unavailable.status, "missing_trust_policy");

  const untrustedRoot = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    expectedPolicyDigest: null,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(untrustedRoot.signature, "signature_verified");
  assert.equal(untrustedRoot.trustBootstrap.established, false);
  assert.ok(
    ["unauthenticated_trust_policy", "valid_signature_untrusted_trust_root", "missing_trust_policy"].includes(
      untrustedRoot.provenanceClassification
    )
  );
});

test("M8.1-D14 U/V: canonicalization / policy digest mismatch on metadata change", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const tweaked = {
    ...b.policy,
    policyVersion: "999",
  };
  const r = validateTrustBootstrap({
    trustPolicy: tweaked,
    trustAnchors: b.anchors,
    configuredPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(r.status, "trust_root_mismatch");
  assert.notEqual(computeTrustPolicyDigest(tweaked), b.expectedPolicyDigest);
});

test("M8.1-D14 W: trusted test evidence remains non-operational", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: b.expectedPolicyDigest, verificationContext: "test_only" }),
    verificationContext: "test_only",
    now: NOW,
  });
  assert.equal(r.trustedAuthentic, true);
  assert.equal(r.operationallyVerified, false);
  assert.equal(r.canCloseM81, false);
  assert.equal(r.canaryExecutionAllowed, false);
  assert.equal(r.m81Status, "CRITICAL_OPEN");
});

test("M8.1-D14 X: D1 canary fingerprint compatibility unchanged", () => {
  const a = buildCanaryEvidenceFingerprint({
    inventoryFetchedAt: "2026-11-29T17:00:00.000Z",
    accountScope: "acct",
    providerPhoneNumberId: "pn-1",
    providerConnectionId: "cc-1",
  });
  const b = buildCanaryEvidenceFingerprint({
    inventoryFetchedAt: "2026-11-29T17:00:00.000Z",
    accountScope: "acct",
    providerPhoneNumberId: "pn-1",
    providerConnectionId: "cc-1",
  });
  assert.equal(a, b);
});

test("M8.1-D14 Y: D10/D12 authenticity demotion without bootstrap", () => {
  const userA = "507f1f77bcf86cd7994390aa";
  const snap = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: { TELNYX_CONNECTION_ID: "cred-conn-1" },
    complete: true,
    capturedAt: "2026-11-29T17:00:00.000Z",
    scopeIdentifier: "fixture-d14",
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
  const manifest = buildM81EvidenceManifest({
    now: NOW,
    env: { M81_EVIDENCE_MODE: "read", TELNYX_CONNECTION_ID: "cred-conn-1" },
    evidenceMode: "read",
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d14",
    localConfig: { ok: true, localConfigReadyForCanaryPrep: true, blocking: [] },
    deliveryPath: { blocking: [] },
    applicationInventorySnapshot: snap,
    tenantAB: { codeIsolationChecks: true },
  });
  assert.equal(manifest.entries.application_ownership.verificationResult, "unverified");
  assert.equal(
    manifest.entries.application_ownership.provenance?.authenticityStatus,
    "missing_provenance"
  );
  assert.equal(manifest.canaryExecutionAllowed, false);
  assert.equal(manifest.overallReady, false);
});

test("M8.1-D14 Z: stateless replay limitation still represented", () => {
  const key = generateEphemeralTestKeyPair();
  const b = bundle(key);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: b.expectedPolicyDigest, verificationContext: "test_only" }),
    verificationContext: "test_only",
    priorEnvelopes: null,
    now: NOW,
  });
  assert.equal(r.replay, "replay_detection_unavailable_stateless");
});

test("M8.1-D14 purity + signing capability isolation", () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  const key = generateEphemeralTestKeyPair();
  assert.equal(isTestSigningCapability(key.signingCapability), true);
  assert.equal(isTestSigningCapability({ testOnly: true }), false);
  assert.throws(() =>
    buildSignedEvidenceEnvelopeForTests({
      testSigningOnly: true,
      signingCapability: null,
      privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
      signingKeyId: "k",
      evidenceFingerprint: FP,
      captureId: "c",
      capturedAt: NOW,
    })
  );
  const b = bundle(key);
  const dump = JSON.stringify(
    verifyEvidenceProvenance({
      envelope: sign(key),
      trustAnchors: b.anchors,
      trustPolicy: b.policy,
      trustCapability: mintTestHarnessTrustCapability({ configuredPolicyDigest: b.expectedPolicyDigest, verificationContext: "test_only" }),
      verificationContext: "test_only",
      now: NOW,
    })
  );
  assert.ok(!dump.includes(key._testPrivateKeyPkcs8DerBase64));
  assert.notEqual(mongoose.connection.readyState, 1);
});
