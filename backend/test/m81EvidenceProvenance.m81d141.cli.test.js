/**
 * M8.1-D14.1: CLI trust-pin boundary — subprocess adversarial tests.
 * Executes the real provenance CLI. Ephemeral keys only; no Mongo/Telnyx/Redis.
 */
process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateEphemeralTestKeyPair,
  buildSignedEvidenceEnvelopeForTests,
  verifyEvidenceProvenance,
  hashProvenancePayload,
} from "../src/services/m81EvidenceProvenance.js";
import { buildTestTrustBundleFromKey } from "../src/services/m81EvidenceTrustPolicy.js";
import { mintTestHarnessTrustCapability } from "../src/services/m81EvidenceTrustCapability.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "../scripts/m81EvidenceProvenance.mjs");
const NOW_CAP = "2026-11-29T17:00:00.000Z";
const FP = hashProvenancePayload({ d141: true });

function sign(key) {
  return buildSignedEvidenceEnvelopeForTests({
    testSigningOnly: true,
    signingCapability: key.signingCapability,
    privateKeyPkcs8DerBase64: key._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "test-key-1",
    evidenceFingerprint: FP,
    captureId: "cap-d141",
    capturedAt: NOW_CAP,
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

function writeBundle(dir, key, { policyOverride = null, anchorsOverride = null } = {}) {
  const b = buildTestTrustBundleFromKey(key, {
    permittedScopes: ["fixture-d13", "fixture-d14"],
  });
  const envelope = sign(key);
  writeFileSync(join(dir, "envelope.json"), JSON.stringify(envelope));
  writeFileSync(
    join(dir, "anchors.json"),
    JSON.stringify({ trustAnchors: anchorsOverride || b.anchors })
  );
  writeFileSync(
    join(dir, "policy.json"),
    JSON.stringify(policyOverride || b.policy)
  );
  return b;
}

function runCli({ dir, env = {}, args = [] }) {
  const result = spawnSync(
    process.execPath,
    [
      CLI,
      "--evidence",
      "--envelope",
      join(dir, "envelope.json"),
      "--trust-anchors",
      join(dir, "anchors.json"),
      "--trust-policy",
      join(dir, "policy.json"),
      ...args,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        M81_EVIDENCE_MODE: "read",
        // Never inherit test signing into CLI (CLI refuses it).
        M81_PROVENANCE_ALLOW_TEST_SIGNING: undefined,
        M81_FORCE_MONGODB_URI: undefined,
        M81_ALLOW_PROVIDER_READ: undefined,
        M81_TRUST_POLICY_DIGEST: undefined,
        M81_TRUST_VERIFICATION_CONTEXT: undefined,
        ...env,
      },
      timeout: 30000,
    }
  );
  let json = null;
  try {
    json = JSON.parse(result.stdout || result.stderr || "{}");
  } catch {
    json = { parseError: true, stdout: result.stdout, stderr: result.stderr };
  }
  return { code: result.status, json, stdout: result.stdout, stderr: result.stderr };
}

test("M8.1-D14.1 A: env pin + policy/anchors/evidence → trusted test evidence via CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-a-"));
  try {
    const key = generateEphemeralTestKeyPair();
    const b = writeBundle(dir, key);
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: b.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.equal(json.trust, "trusted_source");
    assert.equal(json.trustBootstrap?.established, true);
    assert.equal(json.operationallyVerified, false);
    assert.equal(json.canaryExecutionAllowed, false);
    assert.equal(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 B: replaced evidence/anchors/policy; env pin unchanged → rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-b-"));
  try {
    const legit = generateEphemeralTestKeyPair();
    const attacker = generateEphemeralTestKeyPair();
    const legitBundle = buildTestTrustBundleFromKey(legit, {
      permittedScopes: ["fixture-d14"],
    });
    writeBundle(dir, attacker);
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: legitBundle.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.notEqual(json.trust, "trusted_source");
    assert.equal(json.trustBootstrap?.established, false);
    assert.equal(json.trustBootstrap?.status, "trust_root_mismatch");
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 C: matching --expected-policy-digest without env pin → rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-c-"));
  try {
    const key = generateEphemeralTestKeyPair();
    const b = writeBundle(dir, key);
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
      args: ["--expected-policy-digest", b.expectedPolicyDigest],
    });
    assert.notEqual(json.trust, "trusted_source");
    assert.equal(json.trustBootstrap?.established, false);
    assert.equal(json.diagnostics?.cliExpectedDigestArgIgnored, true);
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 D: CLI digest matches attacker policy; env pin differs → rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-d-"));
  try {
    const attacker = generateEphemeralTestKeyPair();
    const legit = generateEphemeralTestKeyPair();
    const attackerBundle = writeBundle(dir, attacker);
    const legitBundle = buildTestTrustBundleFromKey(legit, {
      permittedScopes: ["fixture-d14"],
    });
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: legitBundle.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
      args: ["--expected-policy-digest", attackerBundle.expectedPolicyDigest],
    });
    assert.notEqual(json.trust, "trusted_source");
    assert.equal(json.trustBootstrap?.established, false);
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 E: missing environment pin → nonzero, not trusted", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-e-"));
  try {
    const key = generateEphemeralTestKeyPair();
    writeBundle(dir, key);
    const { code, json } = runCli({
      dir,
      env: { M81_TRUST_VERIFICATION_CONTEXT: "test_only" },
    });
    assert.notEqual(json.trust, "trusted_source");
    assert.equal(json.diagnostics?.configuredPinPresent, false);
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 F: malformed environment pin → nonzero", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-f-"));
  try {
    const key = generateEphemeralTestKeyPair();
    writeBundle(dir, key);
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: "not-a-sha256",
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.notEqual(json.trust, "trusted_source");
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 G: policy digest mismatch against env pin → nonzero", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-g-"));
  try {
    const key = generateEphemeralTestKeyPair();
    writeBundle(dir, key);
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: "a".repeat(64),
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.equal(json.trustBootstrap?.status, "trust_root_mismatch");
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 H: evidence-embedded expected digest → rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-h-"));
  try {
    const key = generateEphemeralTestKeyPair();
    const b = writeBundle(dir, key);
    const envelope = JSON.parse(readFileSync(join(dir, "envelope.json"), "utf8"));
    envelope.expectedPolicyDigest = b.expectedPolicyDigest;
    writeFileSync(join(dir, "envelope.json"), JSON.stringify(envelope));
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: b.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.ok(
      json.error === "evidence_must_not_embed_policy_digest_pin" ||
        (json.blockers || []).includes("evidence_must_not_embed_policy_digest_pin") ||
        code !== 0
    );
    assert.notEqual(json.trust, "trusted_source");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 I: anchor-embedded expected digest → rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-i-"));
  try {
    const key = generateEphemeralTestKeyPair();
    const b = writeBundle(dir, key);
    writeFileSync(
      join(dir, "anchors.json"),
      JSON.stringify({
        trustAnchors: b.anchors,
        expectedPolicyDigest: b.expectedPolicyDigest,
      })
    );
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: b.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.ok(
      json.error === "anchors_must_not_embed_policy_digest_pin" || code !== 0
    );
    assert.notEqual(json.trust, "trusted_source");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 J: argv cannot enable test_only; test signing env refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-j-"));
  try {
    const key = generateEphemeralTestKeyPair();
    const b = writeBundle(dir, key);
    const viaArgv = runCli({
      dir,
      env: { M81_TRUST_POLICY_DIGEST: b.expectedPolicyDigest },
      args: ["--verification-context", "test_only"],
    });
    assert.notEqual(viaArgv.code, 0);
    assert.notEqual(viaArgv.json.trust, "trusted_source");

    const withSigningEnv = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: b.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
        M81_PROVENANCE_ALLOW_TEST_SIGNING: "1",
      },
    });
    assert.notEqual(withSigningEnv.code, 0);
    assert.ok(
      String(withSigningEnv.stderr || withSigningEnv.stdout).includes(
        "provenance_cli_refuses_test_signing_env"
      ) || withSigningEnv.json.error === "provenance_cli_refuses_test_signing_env"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 K: D14 trust-anchor replacement remains blocked", () => {
  const dir = mkdtempSync(join(tmpdir(), "m81d141-k-"));
  try {
    const key = generateEphemeralTestKeyPair();
    const other = generateEphemeralTestKeyPair();
    const b = buildTestTrustBundleFromKey(key, {
      permittedScopes: ["fixture-d14"],
    });
    writeFileSync(join(dir, "envelope.json"), JSON.stringify(sign(key)));
    writeFileSync(
      join(dir, "anchors.json"),
      JSON.stringify({
        trustAnchors: [
          {
            ...b.anchors[0],
            publicKeySpkiDerBase64: other.publicKeySpkiDerBase64,
            publicKeyFingerprint: other.publicKeyFingerprint,
          },
        ],
      })
    );
    writeFileSync(join(dir, "policy.json"), JSON.stringify(b.policy));
    const { code, json } = runCli({
      dir,
      env: {
        M81_TRUST_POLICY_DIGEST: b.expectedPolicyDigest,
        M81_TRUST_VERIFICATION_CONTEXT: "test_only",
      },
    });
    assert.equal(json.trustBootstrap?.established, false);
    assert.ok(
      json.trustBootstrap?.status === "unauthorized_key_replacement" ||
        (json.blockers || []).some((x) => /replacement|digest_mismatch/i.test(x))
    );
    assert.notEqual(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D14.1 L: D13 stateless replay classification unchanged", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, {
    permittedScopes: ["fixture-d14"],
  });
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    trustCapability: mintTestHarnessTrustCapability({
      configuredPolicyDigest: b.expectedPolicyDigest,
      verificationContext: "test_only",
    }),
    priorEnvelopes: null,
    now: "2026-11-29T18:00:00.000Z",
  });
  assert.equal(r.replay, "replay_detection_unavailable_stateless");
});

test("M8.1-D14.1 API: flat expectedPolicyDigest cannot establish trusted_source", () => {
  const key = generateEphemeralTestKeyPair();
  const b = buildTestTrustBundleFromKey(key, {
    permittedScopes: ["fixture-d14"],
  });
  const r = verifyEvidenceProvenance({
    envelope: sign(key),
    trustAnchors: b.anchors,
    trustPolicy: b.policy,
    expectedPolicyDigest: b.expectedPolicyDigest,
    verificationContext: "test_only",
    now: "2026-11-29T18:00:00.000Z",
  });
  assert.equal(r.signature, "signature_verified");
  assert.notEqual(r.trust, "trusted_source");
  assert.equal(r.trustBootstrap.established, false);
  assert.ok(
    r.blockers.includes("untrusted_caller_digest_not_authoritative") ||
      r.blockers.includes("configured_policy_digest_required") ||
      r.blockers.includes("plain_configured_policy_digest_not_authoritative")
  );
});
