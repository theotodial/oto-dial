/**
 * M8.1-D22: Checkpoint trust-anchor governance & substitution resistance.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  symlinkSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import {
  buildAuditCheckpointCandidate,
  signAuditCheckpointForTests,
  verifyAuditCheckpointEnvelope,
  assessCheckpointMonotonicity,
  generateEphemeralCheckpointTestKeyPair,
  buildCheckpointTrustAnchor,
  redactCheckpointEnvelope,
  M81_AUDIT_CHECKPOINT_COMPARE,
  M81_AUDIT_CHECKPOINT_EXIT,
} from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import {
  buildCheckpointTrustPolicyForTests,
  checkpointPolicyKeyFromTestKeyPair,
  anchorFromTestKeyPair,
  authenticateCheckpointTrustMaterial,
  computeCheckpointTrustPolicyDigest,
  resolveCheckpointTrustPolicyPin,
  loadCheckpointTrustAnchorsFile,
  assessCheckpointTrustPolicyMonotonicity,
  M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
  M81_CHECKPOINT_KEY_AUTH,
  M81_CHECKPOINT_TRUST_POLICY_SCHEMA,
} from "../src/services/m81CanaryReservationAuditCheckpointTrust.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "../scripts/m81CanaryReservationAuditCheckpoint.mjs");
const NOW = new Date();
const HMAC_KEY = "d22-hmac-integrity-key-32chars-min!";

function envBase(overrides = {}) {
  return {
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: HMAC_KEY,
    M81_PROVENANCE_ALLOW_TEST_SIGNING: "1",
    M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
    M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
    M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d22",
    M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
    TELNYX_CONNECTION_ID: "cred-conn-1",
    TELNYX_INBOUND_CONNECTION_ID: "cc-1",
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
    ...overrides,
  };
}

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d22",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    providerAccountScope: "acct-d22",
    e164: "+15551110222",
    providerPhoneNumberId: "pn-d22",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d22",
    ownerUserId: "owner-d22",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d22",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

function stores() {
  return {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
}

function makeBundle({ keyId = "d22-signer", status = "active", policyOverrides = {}, keyExtras = {} } = {}) {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const allowedEnvironments = keyExtras.allowedEnvironments || ["local_disposable"];
  const allowedSlotKeys = keyExtras.allowedSlotKeys || ["m81-canary"];
  const policyKey = checkpointPolicyKeyFromTestKeyPair(kp, keyId, {
    status,
    allowedEnvironments,
    allowedSlotKeys,
    expiresAt: keyExtras.expiresAt || null,
    ...keyExtras,
  });
  const policy = buildCheckpointTrustPolicyForTests({
    permittedEnvironments: allowedEnvironments,
    permittedSlotKeys: allowedSlotKeys,
    keys: [policyKey],
    ...policyOverrides,
  });
  const anchor = buildCheckpointTrustAnchor({
    keyId,
    publicKeySpkiDerBase64: kp.publicKeySpkiDerBase64,
    status,
    allowedEnvironments,
    allowedSlotKeys,
    expiresAt: keyExtras.expiresAt || null,
  });
  assert.equal(anchor.ok, true);
  const pinEnv = { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: policy.policyDigest };
  return {
    kp,
    keyId,
    policy,
    anchors: [anchor],
    pinEnv,
    verifyOpts: { trustAnchors: [anchor], trustPolicy: policy, env: pinEnv },
  };
}

async function seedAndSign(bundle, envOverrides = {}) {
  const env = envBase(envOverrides);
  const s = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d22",
    reason: "d22-seed",
    binding: binding(),
    now: NOW,
    env,
    ...s,
  });
  assert.equal(a.ok, true);
  await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    actorAdminId: "admin-d22",
    reason: "d22-renew",
    now: NOW,
    env,
    ...s,
  });
  const built = await buildAuditCheckpointCandidate({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env,
    environmentIdentity: "local_disposable",
    databaseScope: { hostRedacted: "127.0.0.1", databaseName: "otodial-d22" },
  });
  assert.equal(built.ok, true, JSON.stringify(built));
  const signed = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: bundle.kp.signingCapability,
    privateKeyPkcs8DerBase64: bundle.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: bundle.keyId,
  });
  assert.equal(signed.ok, true, signed.reason);
  return { ...s, a, env, envelope: signed.envelope, built };
}

let prev;
before(() => {
  prev = { ...process.env };
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";
});
after(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in prev)) delete process.env[k];
  }
  Object.assign(process.env, prev);
});

// 1. Valid checkpoint with correctly pinned key
test("M8.1-D22 valid checkpoint with correctly pinned key", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  const v = verifyAuditCheckpointEnvelope({
    envelope,
    ...bundle.verifyOpts,
    expectedEnvironmentIdentity: "local_disposable",
  });
  assert.equal(v.ok, true);
  assert.equal(v.trusted, true);
  assert.equal(v.signatureValid, true);
  assert.equal(v.authorization, M81_CHECKPOINT_KEY_AUTH.CURRENT);
  assert.equal(v.canaryExecutionAllowed, false);
  assert.equal(v.operationallyVerified, false);
});

// 2. Correctly signed with unpinned key
test("M8.1-D22 correctly signed checkpoint with unpinned key rejected", async () => {
  const pinned = makeBundle({ keyId: "pinned" });
  const unpinned = generateEphemeralCheckpointTestKeyPair();
  const { built } = await seedAndSign(pinned);
  const signed = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: unpinned.signingCapability,
    privateKeyPkcs8DerBase64: unpinned._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "attacker-key",
  });
  // Auth fails first if attacker key not in anchors; add substituted anchor without policy match
  const attackerAnchor = buildCheckpointTrustAnchor({
    keyId: "attacker-key",
    publicKeySpkiDerBase64: unpinned.publicKeySpkiDerBase64,
  });
  const v = verifyAuditCheckpointEnvelope({
    envelope: signed.envelope,
    trustAnchors: [...pinned.anchors, attackerAnchor],
    trustPolicy: pinned.policy,
    env: pinned.pinEnv,
  });
  assert.equal(v.ok, false);
  assert.equal(v.trusted, false);
  assert.ok(
    v.findings?.some((f) => /unauthorized_key_addition/.test(f)) ||
      /unpinned|unknown|authentication/.test(v.reason)
  );
});

// 3. Trust-anchor public-key substitution
test("M8.1-D22 trust-anchor public-key substitution rejected", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  const other = generateEphemeralCheckpointTestKeyPair();
  const substituted = [
    {
      ...bundle.anchors[0],
      publicKeySpkiDerBase64: other.publicKeySpkiDerBase64,
      publicKeyFingerprint: other.publicKeyFingerprint,
    },
  ];
  const v = verifyAuditCheckpointEnvelope({
    envelope,
    trustAnchors: substituted,
    trustPolicy: bundle.policy,
    env: bundle.pinEnv,
  });
  assert.equal(v.ok, false);
  assert.ok(
    v.findings?.some((f) => /unauthorized_key_replacement/.test(f)) ||
      v.reason === "checkpoint_trust_authentication_failed" ||
      v.reason === "trust_root_mismatch"
  );
});

// 4–5. Trust-anchor file replacement + trust-policy digest substitution
test("M8.1-D22 trust-policy digest substitution / wrong pin rejected", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  const wrongPin = {
    [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: "a".repeat(64),
  };
  const v = verifyAuditCheckpointEnvelope({
    envelope,
    trustAnchors: bundle.anchors,
    trustPolicy: bundle.policy,
    env: wrongPin,
  });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "trust_root_mismatch");
});

// 6. CLI expected-digest override attempt
test("M8.1-D22 CLI expected-policy-digest override refused", () => {
  const r = spawnSync(
    process.execPath,
    [CLI, "--verify", "--checkpoint", "x.json", "--expected-policy-digest", "abc"],
    { encoding: "utf8", env: { ...process.env } }
  );
  assert.equal(r.status, M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
  assert.ok(/cli_expected_policy_digest_override_rejected/.test(r.stderr + r.stdout));
});

test("M8.1-D22 programmatic expectedPolicyDigest override rejected", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  const v = verifyAuditCheckpointEnvelope({
    envelope,
    ...bundle.verifyOpts,
    expectedPolicyDigest: bundle.policy.policyDigest,
  });
  assert.equal(v.ok, false);
  assert.ok(/caller_expected_policy_digest_override_rejected/.test(v.reason) ||
    v.findings?.includes("caller_expected_policy_digest_override_rejected"));
});

// 7. Environment pin missing or malformed
test("M8.1-D22 env pin missing or malformed", () => {
  assert.equal(resolveCheckpointTrustPolicyPin({}).ok, false);
  assert.equal(
    resolveCheckpointTrustPolicyPin({
      [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: "not-hex",
    }).ok,
    false
  );
  const auth = authenticateCheckpointTrustMaterial({
    trustPolicy: { schemaVersion: M81_CHECKPOINT_TRUST_POLICY_SCHEMA },
    trustAnchors: [],
    env: {},
  });
  assert.equal(auth.ok, false);
  assert.equal(auth.reason, "missing_checkpoint_trust_policy_digest");
});

// 8–9. Duplicate key IDs / fingerprints
test("M8.1-D22 duplicate key ids and fingerprints rejected", () => {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const k = checkpointPolicyKeyFromTestKeyPair(kp, "dup");
  assert.throws(() =>
    buildCheckpointTrustPolicyForTests({ keys: [k, { ...k }] })
  );
  const kp2 = generateEphemeralCheckpointTestKeyPair();
  assert.throws(() =>
    buildCheckpointTrustPolicyForTests({
      keys: [
        checkpointPolicyKeyFromTestKeyPair(kp, "a"),
        {
          ...checkpointPolicyKeyFromTestKeyPair(kp2, "b"),
          publicKeyFingerprint: kp.publicKeyFingerprint,
        },
      ],
    })
  );
});

// 10–12. Unknown / revoked / expired
test("M8.1-D22 unknown, revoked, expired signing keys", async () => {
  const active = makeBundle();
  const { envelope, built } = await seedAndSign(active);

  let v = verifyAuditCheckpointEnvelope({
    envelope: {
      ...envelope,
      checkpoint: { ...envelope.checkpoint, signingKeyId: "nope" },
    },
    ...active.verifyOpts,
  });
  // tampered key id → signature fails or unknown
  assert.equal(v.ok, false);

  const revoked = makeBundle({ status: "revoked" });
  const signedR = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: revoked.kp.signingCapability,
    privateKeyPkcs8DerBase64: revoked.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: revoked.keyId,
  });
  v = verifyAuditCheckpointEnvelope({
    envelope: signedR.envelope,
    ...revoked.verifyOpts,
  });
  assert.equal(v.signatureValid, true);
  assert.equal(v.trusted, false);
  assert.equal(v.status, M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED);
  assert.equal(v.mayBeNewestTrusted, false);

  const expired = makeBundle({
    keyExtras: { expiresAt: new Date(NOW.getTime() - 60_000).toISOString() },
  });
  const signedE = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: expired.kp.signingCapability,
    privateKeyPkcs8DerBase64: expired.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: expired.keyId,
  });
  v = verifyAuditCheckpointEnvelope({
    envelope: signedE.envelope,
    ...expired.verifyOpts,
    now: NOW,
  });
  assert.equal(v.signatureValid, true);
  assert.equal(v.trusted, false);
  assert.equal(v.status, M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_EXPIRED);
});

// 13. Wrong environment / database scope
test("M8.1-D22 wrong environment and database scope", async () => {
  const bundle = makeBundle({
    keyExtras: { allowedEnvironments: ["local_disposable"] },
    policyOverrides: {
      permittedEnvironments: ["local_disposable"],
      permittedDatabaseNames: ["otodial-d22"],
    },
  });
  // Rebuild policy keys after permittedDatabaseNames — makeBundle already set keys
  const { envelope } = await seedAndSign(bundle);
  let v = verifyAuditCheckpointEnvelope({
    envelope,
    ...bundle.verifyOpts,
    expectedEnvironmentIdentity: "other-env",
  });
  assert.equal(v.ok, false);
  v = verifyAuditCheckpointEnvelope({
    envelope,
    ...bundle.verifyOpts,
    expectedDatabaseScope: { databaseName: "wrong-db" },
  });
  assert.equal(v.ok, false);
});

// 14. Wrong signature algorithm
test("M8.1-D22 wrong signature algorithm rejected", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  envelope.checkpoint.signatureAlgorithm = "rsa-pss";
  const v = verifyAuditCheckpointEnvelope({ envelope, ...bundle.verifyOpts });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "checkpoint_signature_algorithm_unsupported");
});

// 15. Malformed public-key encoding
test("M8.1-D22 malformed public-key encoding rejected", () => {
  const auth = authenticateCheckpointTrustMaterial({
    trustPolicy: makeBundle().policy,
    trustAnchors: [
      {
        keyId: "d22-signer",
        publicKeySpkiDerBase64: "%%%not-base64%%%",
      },
    ],
    env: makeBundle().pinEnv,
  });
  // pin won't match because new makeBundle — use consistent
  const b = makeBundle();
  const a = authenticateCheckpointTrustMaterial({
    trustPolicy: b.policy,
    trustAnchors: [{ keyId: b.keyId, publicKeySpkiDerBase64: "not!!valid" }],
    env: b.pinEnv,
  });
  assert.equal(a.ok, false);
});

// 16. Trust-policy rollback
test("M8.1-D22 trust-policy rollback detectable with retained newer digest", () => {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const k = checkpointPolicyKeyFromTestKeyPair(kp, "k1");
  const v1 = buildCheckpointTrustPolicyForTests({
    policyVersion: "2",
    keys: [k],
  });
  const v0 = buildCheckpointTrustPolicyForTests({
    policyVersion: "1",
    keys: [k],
  });
  const mono = assessCheckpointTrustPolicyMonotonicity({
    previousPolicy: v1,
    nextPolicy: v0,
    retainedNewerPolicyDigest: v1.policyDigest,
  });
  assert.equal(mono.ok, false);
  assert.ok(/rollback|regressed/.test(mono.reason));
});

// 17. Old trust-anchor archive restored after rotation
test("M8.1-D22 old trust-anchor archive after rotation fails pin", async () => {
  const oldKp = generateEphemeralCheckpointTestKeyPair();
  const newKp = generateEphemeralCheckpointTestKeyPair();
  const oldPolicy = buildCheckpointTrustPolicyForTests({
    policyVersion: "1",
    keys: [checkpointPolicyKeyFromTestKeyPair(oldKp, "old")],
  });
  const newPolicy = buildCheckpointTrustPolicyForTests({
    policyVersion: "2",
    previousPolicyDigest: oldPolicy.policyDigest,
    keys: [
      checkpointPolicyKeyFromTestKeyPair(oldKp, "old", { status: "historical" }),
      checkpointPolicyKeyFromTestKeyPair(newKp, "new", { status: "active" }),
    ],
  });
  // Deployment pin is new policy; restoring old anchors-only without new key fails
  const oldAnchors = [anchorFromTestKeyPair(oldKp, "old", { status: "historical" })];
  const auth = authenticateCheckpointTrustMaterial({
    trustPolicy: newPolicy,
    trustAnchors: oldAnchors,
    env: { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: newPolicy.policyDigest },
  });
  assert.equal(auth.ok, false);
  assert.ok(auth.blockers.some((b) => /unauthorized_key_removal:new/.test(b)));
});

// 18. Historical checkpoint under permitted historical policy
test("M8.1-D22 historical checkpoint verification under permitted historical key", async () => {
  const hist = makeBundle({ status: "historical" });
  const { envelope } = await seedAndSign(hist);
  const v = verifyAuditCheckpointEnvelope({ envelope, ...hist.verifyOpts });
  assert.equal(v.ok, true);
  assert.equal(v.trusted, false);
  assert.equal(v.signatureValid, true);
  assert.equal(v.status, M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_HISTORICAL);
  assert.equal(v.mayBeNewestTrusted, false);
});

// 19. Historical checkpoint signed by revoked key
test("M8.1-D22 historical checkpoint signed by revoked key explicit class", async () => {
  const rev = makeBundle({ status: "revoked" });
  const { envelope } = await seedAndSign(rev);
  const v = verifyAuditCheckpointEnvelope({ envelope, ...rev.verifyOpts });
  assert.equal(v.trusted, false);
  assert.equal(v.signatureValid, true);
  assert.equal(v.explicitClassification, "signature_valid_key_revoked");
});

// 20. Checkpoint replay under older trust policy
test("M8.1-D22 checkpoint replay under older trust policy fails current pin", async () => {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const oldPolicy = buildCheckpointTrustPolicyForTests({
    policyVersion: "1",
    keys: [checkpointPolicyKeyFromTestKeyPair(kp, "d22-signer")],
  });
  const newPolicy = buildCheckpointTrustPolicyForTests({
    policyVersion: "2",
    previousPolicyDigest: oldPolicy.policyDigest,
    keys: [
      checkpointPolicyKeyFromTestKeyPair(kp, "d22-signer", { status: "historical" }),
    ],
  });
  const bundle = {
    kp,
    keyId: "d22-signer",
    policy: oldPolicy,
    anchors: [anchorFromTestKeyPair(kp, "d22-signer")],
    pinEnv: { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: oldPolicy.policyDigest },
  };
  const { envelope } = await seedAndSign(bundle);
  // Current deployment pin is newPolicy — old policy file + old pin attempt fails
  const v = verifyAuditCheckpointEnvelope({
    envelope,
    trustAnchors: bundle.anchors,
    trustPolicy: oldPolicy,
    env: { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: newPolicy.policyDigest },
  });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "trust_root_mismatch");
});

// 21. Symlink handling
test("M8.1-D22 symlink trust-anchor file rejected where supported", () => {
  const dir = mkdtempSync(join(tmpdir(), "d22-sym-"));
  try {
    const real = join(dir, "anchors.json");
    const link = join(dir, "anchors.link.json");
    writeFileSync(real, JSON.stringify([]));
    try {
      symlinkSync(real, link);
    } catch (err) {
      // Windows without symlink privilege
      if (err.code === "EPERM" || err.code === "EACCES") {
        assert.ok(true, "symlink privilege unavailable — skip assertion");
        return;
      }
      throw err;
    }
    const loaded = loadCheckpointTrustAnchorsFile(link);
    assert.equal(loaded.ok, false);
    assert.ok(loaded.blockers.includes("trust_anchors_symlink_rejected"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 22. Oversized / malformed trust-anchor files
test("M8.1-D22 oversized and malformed trust-anchor files", () => {
  const dir = mkdtempSync(join(tmpdir(), "d22-big-"));
  try {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{not-json");
    let loaded = loadCheckpointTrustAnchorsFile(bad);
    assert.equal(loaded.ok, false);

    const big = join(dir, "big.json");
    writeFileSync(big, "x".repeat(300 * 1024));
    loaded = loadCheckpointTrustAnchorsFile(big);
    assert.equal(loaded.ok, false);
    assert.ok(loaded.blockers.includes("trust_anchors_file_too_large"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 23. Working-directory / path substitution — empty path
test("M8.1-D22 empty trust-anchors path rejected", () => {
  const loaded = loadCheckpointTrustAnchorsFile("   ");
  assert.equal(loaded.ok, false);
});

// 24. Candidate incorrectly presented as trusted
test("M8.1-D22 unsigned candidate never trusted", async () => {
  const bundle = makeBundle();
  const { built } = await seedAndSign(bundle);
  const v = verifyAuditCheckpointEnvelope({
    envelope: {
      checkpoint: built.candidate,
      signed: false,
      trusted: true, // attacker claim
    },
    ...bundle.verifyOpts,
  });
  assert.equal(v.ok, false);
  assert.equal(v.trusted, false);
  assert.ok(/unsigned_candidate|signature_missing/.test(v.reason));
});

// CLI subprocess: public-key rejected
test("M8.1-D22 CLI public-key override refused", () => {
  const r = spawnSync(
    process.execPath,
    [CLI, "--verify", "--public-key", "abc"],
    { encoding: "utf8" }
  );
  assert.equal(r.status, M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
});

// CLI subprocess: missing pin
test("M8.1-D22 CLI verify without env pin fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "d22-cli-"));
  try {
    const bundle = makeBundle();
    const cp = join(dir, "cp.json");
    const anchors = join(dir, "anchors.json");
    const policy = join(dir, "policy.json");
    writeFileSync(cp, JSON.stringify({ checkpoint: { schemaVersion: "x" }, signatureBase64: "aa" }));
    writeFileSync(anchors, JSON.stringify(bundle.anchors));
    writeFileSync(policy, JSON.stringify(bundle.policy));
    const env = { ...process.env };
    delete env[M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV];
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        "--verify",
        "--checkpoint",
        cp,
        "--trust-anchors",
        anchors,
        "--trust-policy",
        policy,
      ],
      { encoding: "utf8", env }
    );
    assert.equal(r.status, M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);
    assert.ok(/missing_checkpoint_trust_policy_digest/.test(r.stderr + r.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// End-to-end CLI verify success
test("M8.1-D22 CLI verify with pin + policy + anchors succeeds", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  const dir = mkdtempSync(join(tmpdir(), "d22-ok-"));
  try {
    const cp = join(dir, "cp.json");
    const anchors = join(dir, "anchors.json");
    const policy = join(dir, "policy.json");
    writeFileSync(cp, JSON.stringify(envelope));
    writeFileSync(anchors, JSON.stringify(bundle.anchors));
    writeFileSync(policy, JSON.stringify(bundle.policy));
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        "--verify",
        "--checkpoint",
        cp,
        "--trust-anchors",
        anchors,
        "--trust-policy",
        policy,
        "--environment",
        "local_disposable",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: bundle.policy.policyDigest,
        },
      }
    );
    assert.equal(r.status, 0, r.stderr + r.stdout);
    // loadEnv may print non-JSON banners on stdout — extract the result object
    const jsonStart = r.stdout.indexOf("{");
    assert.ok(jsonStart >= 0, r.stdout);
    const out = JSON.parse(r.stdout.slice(jsonStart));
    assert.equal(out.trusted, true);
    assert.equal(out.pinSource, M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 25–27 regression hygiene + redaction
test("M8.1-D22 redaction and secret-leakage checks", async () => {
  const bundle = makeBundle();
  const { envelope } = await seedAndSign(bundle);
  const red = redactCheckpointEnvelope(envelope);
  const dump = JSON.stringify(red) + JSON.stringify(
    authenticateCheckpointTrustMaterial({
      ...bundle.verifyOpts,
      trustPolicy: bundle.policy,
      trustAnchors: bundle.anchors,
      env: bundle.pinEnv,
    })
  );
  assert.ok(!dump.includes(HMAC_KEY));
  assert.ok(!dump.includes(bundle.kp._testPrivateKeyPkcs8DerBase64));
  assert.ok(!dump.includes(envelope.signatureBase64));
});

test("M8.1-D22 source hygiene: pin env, no canClose, CLI refuses overrides", () => {
  const trustSrc = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationAuditCheckpointTrust.js"),
    "utf8"
  );
  const cpSrc = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationAuditCheckpoint.js"),
    "utf8"
  );
  const cli = readFileSync(CLI, "utf8");
  assert.ok(trustSrc.includes("M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST"));
  assert.ok(trustSrc.includes("m81-d22-checkpoint-trust-policy-v1"));
  assert.ok(cpSrc.includes("authenticateCheckpointTrustMaterial"));
  assert.ok(!cpSrc.includes("canCloseM81: true"));
  assert.ok(cli.includes("cli_expected_policy_digest_override_rejected"));
  assert.ok(!cli.includes("canaryExecutionAllowed: true"));
});

// Monotonicity: revoked next cannot become newest trusted
test("M8.1-D22 monotonicity refuses revoked next as newest trusted", async () => {
  const active = makeBundle({ keyId: "d22-signer" });
  const { envelope: prevEnv, built } = await seedAndSign(active);
  const revoked = makeBundle({ keyId: "d22-signer", status: "revoked" });
  // Same key material as active but policy marks revoked — use active kp with revoked policy
  const revPolicy = buildCheckpointTrustPolicyForTests({
    keys: [
      checkpointPolicyKeyFromTestKeyPair(active.kp, "d22-signer", {
        status: "revoked",
      }),
    ],
  });
  const nextCand = structuredClone(built.candidate);
  nextCand.checkpointId = "00000000-0000-4000-8000-000000000022";
  nextCand.highestIntegritySequence =
    Number(built.candidate.highestIntegritySequence) + 1;
  nextCand.latestRecordDigest = "d".repeat(64);
  const nextSigned = signAuditCheckpointForTests({
    candidate: nextCand,
    testSigningOnly: true,
    signingCapability: active.kp.signingCapability,
    privateKeyPkcs8DerBase64: active.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "d22-signer",
  });
  const mono = assessCheckpointMonotonicity({
    previousEnvelope: prevEnv,
    nextEnvelope: nextSigned.envelope,
    trustAnchors: active.anchors,
    trustPolicy: revPolicy,
    env: { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: revPolicy.policyDigest },
  });
  assert.equal(mono.ok, false);
  assert.ok(
    mono.status === M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED ||
      /not_authorized_as_newest/.test(mono.reason)
  );
});

test("M8.1-D22 policy digest is deterministic", () => {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const keys = [checkpointPolicyKeyFromTestKeyPair(kp, "k")];
  const a = buildCheckpointTrustPolicyForTests({ keys, issuedAt: "2026-01-01T00:00:00.000Z" });
  const b = buildCheckpointTrustPolicyForTests({ keys, issuedAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(a.policyDigest, b.policyDigest);
  assert.equal(a.policyDigest, computeCheckpointTrustPolicyDigest(a));
});
