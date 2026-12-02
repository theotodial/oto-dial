/**
 * M8.1-D15: Programmatic trust configuration capability isolation.
 * Ephemeral keys only. No Mongo/Telnyx/Redis/HTTP mutations.
 */
process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateEphemeralTestKeyPair,
  buildSignedEvidenceEnvelopeForTests,
  verifyEvidenceProvenance,
  hashProvenancePayload,
} from "../src/services/m81EvidenceProvenance.js";
import { buildTestTrustBundleFromKey } from "../src/services/m81EvidenceTrustPolicy.js";
import {
  mintTestHarnessTrustCapability,
  mintDeploymentTrustCapability,
  resolveTrustVerifierCapability,
  isTrustVerifierCapability,
  detectUntrustedTrustConfigSmuggling,
} from "../src/services/m81EvidenceTrustCapability.js";
import { buildM81EvidenceManifest } from "../src/services/m81EvidenceManifest.js";
import { buildApplicationInventoryEvidenceSnapshot } from "../src/services/m81ApplicationInventoryEvidence.js";
import { buildCanaryEvidenceFingerprint } from "../src/services/m81CanaryGate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = "2026-11-29T18:00:00.000Z";
const FP = hashProvenancePayload({ d15: true });

function sign(key) {
  return buildSignedEvidenceEnvelopeForTests({
    testSigningOnly: true,
    signingCapability: key.signingCapability,
    privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "test-key-1",
    evidenceFingerprint: FP,
    captureId: "cap-d15",
    capturedAt: "2026-11-29T17:00:00.000Z",
    expiresAt: "2026-12-31T00:00:00.000Z",
    maxAgeMs: 365 * 86400000,
    evidenceType: "application_inventory",
    sourceClassification: "fixture",
    environmentIdentity: "local_fixture",
    scopeIdentifier: "fixture-d14",
    completeness: "complete",
    recordCounts: { phoneNumbers: 1 },
  });
}

function cap(digest, ctx = "test_only") {
  return mintTestHarnessTrustCapability({
    configuredPolicyDigest: digest,
    verificationContext: ctx,
  });
}

test("M8.1-D15 A: plain object with matching configuredPolicyDigest rejected", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, { permittedScopes: ["fixture-d14"] });
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    configuredPolicyDigest: b.expectedPolicyDigest,
    trustedVerifierConfig: {
      configuredPolicyDigest: b.expectedPolicyDigest,
      verificationContext: "test_only",
    },
    now: NOW,
  });
  assert.equal(r.signature, "signature_verified");
  assert.notEqual(r.trust, "trusted_source");
  assert.equal(r.trustBootstrap.established, false);
  assert.ok(r.blockers.includes("plain_configured_policy_digest_not_authoritative"));
});

test("M8.1-D15 B: serialized/deserialized capability rejected", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, { permittedScopes: ["fixture-d14"] });
  const real = cap(b.expectedPolicyDigest);
  const cloned = JSON.parse(JSON.stringify(real));
  assert.equal(isTrustVerifierCapability(real), true);
  assert.equal(isTrustVerifierCapability(cloned), false);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: cloned,
    now: NOW,
  });
  assert.notEqual(r.trust, "trusted_source");
  assert.ok(r.blockers.includes("forged_or_serialized_trust_capability"));
});

test("M8.1-D15 C/D/E: evidence/anchors/policy cannot supply capability", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, { permittedScopes: ["fixture-d14"] });
  const real = cap(b.expectedPolicyDigest);
  const envl = { ...sign(key), trustCapability: real };
  const c = verifyEvidenceProvenance({
    envelope: envl,
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: real,
    now: NOW,
  });
  assert.ok(c.blockers.includes("evidence_must_not_embed_policy_digest_pin"));

  const d = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: [{ ...b.anchors[0], trustCapability: real }],
    trustPolicy: b.policy,
    trustCapability: real,
    now: NOW,
  });
  assert.ok(d.blockers.includes("anchors_must_not_embed_policy_digest_pin"));

  const e = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: { ...b.policy, trustCapability: real },
    trustCapability: real,
    now: NOW,
  });
  assert.ok(e.blockers.includes("policy_must_not_embed_trust_capability_or_pin"));
});

test("M8.1-D15 F: user-controlled CLI arguments cannot mint capability", () => {
  const digest = "a".repeat(64);
  // Subprocess: digest present only on argv; mint reads process.env only.
  const mintProbe = spawnSync(
    process.execPath,
    [
      "-e",
      `import { mintDeploymentTrustCapability } from './src/services/m81EvidenceTrustCapability.js';
       const m = mintDeploymentTrustCapability(process.env);
       console.log(JSON.stringify({
         ok: m.ok,
         hasCap: Boolean(m.capability),
         argvHadDigest: process.argv.includes(${JSON.stringify(digest)}),
       }));`,
      digest,
    ],
    {
      cwd: join(__dirname, ".."),
      encoding: "utf8",
      env: {
        ...process.env,
        M81_TRUST_POLICY_DIGEST: undefined,
        M81_PROVENANCE_ALLOW_TEST_SIGNING: undefined,
      },
    }
  );
  const out = JSON.parse(mintProbe.stdout || "{}");
  assert.equal(out.argvHadDigest, true);
  assert.equal(out.ok, false);
  assert.equal(out.hasCap, false);

  // Real CLI: --expected-policy-digest alone must not produce trusted_source.
  const dir = join(__dirname, "..");
  const cli = spawnSync(
    process.execPath,
    [
      join(dir, "scripts/m81EvidenceProvenance.mjs"),
      "--evidence",
      "--envelope",
      join(dir, "test/fixtures/.missing-envelope-for-d15.json"),
      "--expected-policy-digest",
      digest,
    ],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        M81_EVIDENCE_MODE: "read",
        M81_TRUST_POLICY_DIGEST: undefined,
        M81_PROVENANCE_ALLOW_TEST_SIGNING: undefined,
      },
      timeout: 15000,
    }
  );
  // CLI must fail closed (non-zero or JSON without trusted_source).
  const combined = `${cli.stdout || ""}${cli.stderr || ""}`;
  assert.ok(!/"trust"\s*:\s*"trusted_source"/.test(combined));
  assert.ok(
    cli.status !== 0 ||
      /expected-policy-digest|M81_TRUST_POLICY_DIGEST|trustCapability|missing|required|refused|unauthorized/i.test(
        combined
      )
  );
});

test("M8.1-D15 G: HTTP/request-shaped input cannot mint capability", () => {
  const smuggled = detectUntrustedTrustConfigSmuggling({
    body: {
      configuredPolicyDigest: "a".repeat(64),
      trustedVerifierConfig: { configuredPolicyDigest: "a".repeat(64) },
      trustCapability: { kind: "m81-d15-trust-verifier-capability", v: 1 },
    },
    query: { expectedPolicyDigest: "a".repeat(64) },
  });
  assert.ok(smuggled.some((b) => /untrusted_trust_config|forged_or_plain|query_untrusted/.test(b)));
  assert.equal(isTrustVerifierCapability({ kind: "m81-d15-trust-verifier-capability", v: 1 }), false);
});

test("M8.1-D15 H: routes do not import privileged mint factory", () => {
  const routesDir = join(__dirname, "../src/routes");
  const hits = [];
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs|ts)$/.test(ent.name)) {
        const text = readFileSync(p, "utf8");
        if (
          /m81EvidenceTrustCapability|mintDeploymentTrustCapability|mintTestHarnessTrustCapability|verifyEvidenceProvenance/.test(
            text
          )
        ) {
          hits.push(p);
        }
      }
    }
  }
  walk(routesDir);
  assert.deepEqual(hits, []);
});

test("M8.1-D15 I: valid internally bootstrapped capability verifies correctly", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, { permittedScopes: ["fixture-d14"] });
  const capability = cap(b.expectedPolicyDigest);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: capability,
    now: NOW,
  });
  assert.equal(r.signature, "signature_verified");
  assert.equal(r.trust, "trusted_source");
  assert.equal(r.trustBootstrap.established, true);
  assert.equal(r.operationallyVerified, false);
  assert.equal(r.canaryExecutionAllowed, false);
});

test("M8.1-D15 J: expired/invalid policy still fails with valid capability", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, {
    permittedScopes: ["fixture-d14"],
    expiresAt: "2026-11-01T00:00:00.000Z",
  });
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: cap(b.expectedPolicyDigest),
    now: NOW,
  });
  assert.equal(r.trust, "expired_trust");
  assert.notEqual(r.trust, "trusted_source");
});

test("M8.1-D15 K: capability cannot authorize a different policy digest", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, { permittedScopes: ["fixture-d14"] });
  const other = "b".repeat(64);
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: cap(other),
    now: NOW,
  });
  assert.equal(r.trustBootstrap.status, "trust_root_mismatch");
  assert.notEqual(r.trust, "trusted_source");
});

test("M8.1-D15 L: D14.1 CLI env-pin path still uses deployment mint (subprocess)", () => {
  const r = spawnSync(
    process.execPath,
    [
      "-e",
      `
      import { mintDeploymentTrustCapability } from './src/services/m81EvidenceTrustCapability.js';
      const digest = 'c'.repeat(64);
      const m = mintDeploymentTrustCapability({
        M81_TRUST_POLICY_DIGEST: digest,
        M81_TRUST_VERIFICATION_CONTEXT: 'test_only',
      });
      const resolved = m.ok;
      console.log(JSON.stringify({
        ok: m.ok,
        pinSource: resolved ? 'M81_TRUST_POLICY_DIGEST' : null,
        digestMatch: m.configuredPolicyDigest === digest,
      }));
      `,
    ],
    { cwd: join(__dirname, ".."), encoding: "utf8" }
  );
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.digestMatch, true);
});

test("M8.1-D15 M: D13 stateless replay limitation unchanged", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, { permittedScopes: ["fixture-d14"] });
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: cap(b.expectedPolicyDigest),
    priorEnvelopes: null,
    now: NOW,
  });
  assert.equal(r.replay, "replay_detection_unavailable_stateless");
});

test("M8.1-D15 N: D1 fingerprint compatibility unchanged", () => {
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

test("M8.1-D15 O: D10/D12 authenticity demotion remains", () => {
  const userA = "507f1f77bcf86cd7994390aa";
  const snap = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: { TELNYX_CONNECTION_ID: "cred-conn-1" },
    complete: true,
    capturedAt: "2026-11-29T17:00:00.000Z",
    scopeIdentifier: "fixture-d15",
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
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d15",
    localConfig: { ok: true, localConfigReadyForCanaryPrep: true, blocking: [] },
    deliveryPath: { blocking: [] },
    applicationInventorySnapshot: snap,
    // plain digest must not promote authenticity
    configuredPolicyDigest: snap.evidenceFingerprint,
    tenantAB: { codeIsolationChecks: true },
  });
  assert.equal(manifest.entries.application_ownership.verificationResult, "unverified");
  assert.equal(manifest.canaryExecutionAllowed, false);
  assert.equal(manifest.overallReady, false);
});

test("M8.1-D15 capability resolve rejects JSON clones; mint requires env gate", () => {
  assert.throws(() => {
    const prev = process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING;
    process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "0";
    try {
      mintTestHarnessTrustCapability({ configuredPolicyDigest: "a".repeat(64) });
    } finally {
      process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = prev;
    }
  });
  const c = cap("d".repeat(64));
  assert.equal(resolveTrustVerifierCapability(c)?.configuredPolicyDigest, "d".repeat(64));
  assert.equal(resolveTrustVerifierCapability(null), null);
});
