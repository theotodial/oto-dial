/**
 * M8.1-D24: Production / disposable test-environment isolation.
 * Subprocess + programmatic — no Mongo required for most cases.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAuditIntegrityKeyring } from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  assertLocalDisposableMongoUri,
  buildDisposableChildProcessEnv,
  snapshotEnvKeys,
  isProductionNodeEnv,
} from "../src/services/m81DisposableTestEnv.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "../scripts/m81CanaryReservationAuditCheckpoint.mjs");
const TEST_KEY = "d24-disposable-integrity-key-32ch!";

test("M8.1-D24 production + ALLOW_TEST_KEYS still rejects test-only keys", () => {
  const ring = resolveAuditIntegrityKeyring({
    NODE_ENV: "production",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: TEST_KEY,
  });
  assert.equal(ring.ok, false);
  assert.ok(
    ring.findings.some((f) => /test_key_in_production/.test(f)),
    JSON.stringify(ring.findings)
  );
});

test("M8.1-D24 non-production without ALLOW_TEST_KEYS rejects disposable keys", () => {
  const ring = resolveAuditIntegrityKeyring({
    NODE_ENV: "development",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: TEST_KEY,
  });
  assert.equal(ring.ok, false);
  assert.ok(ring.findings.some((f) => /test_key_not_permitted|test_key_in_production/.test(f)));
});

test("M8.1-D24 disposable child env permits test keys when not production", () => {
  const ring = resolveAuditIntegrityKeyring({
    NODE_ENV: "test",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: TEST_KEY,
  });
  assert.equal(ring.ok, true, JSON.stringify(ring.findings));
});

test("M8.1-D24 missing NODE_ENV does not enable production; still needs ALLOW for test keys", () => {
  assert.equal(isProductionNodeEnv({}), false);
  const ring = resolveAuditIntegrityKeyring({
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: TEST_KEY,
  });
  assert.equal(ring.ok, false);
});

test("M8.1-D24 URI gate refuses Atlas before child env construction", () => {
  const gate = assertLocalDisposableMongoUri(
    "mongodb+srv://u:p@cluster0.example.mongodb.net/prod",
    { expectedDatabaseName: "prod" }
  );
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, "non_local_mongo_refused");
  assert.throws(() =>
    buildDisposableChildProcessEnv({ localUriOk: false, overrides: {} })
  );
});

test("M8.1-D24 URI gate refuses unexpected database / replica set", () => {
  const uri = "mongodb://127.0.0.1:27039/otodial-m81d23?replicaSet=rsD23";
  assert.equal(
    assertLocalDisposableMongoUri(uri, {
      expectedDatabaseName: "wrong-db",
      expectedReplicaSet: "rsD23",
    }).ok,
    false
  );
  assert.equal(
    assertLocalDisposableMongoUri(uri, {
      expectedDatabaseName: "otodial-m81d23",
      expectedReplicaSet: "rsOther",
    }).ok,
    false
  );
  assert.equal(
    assertLocalDisposableMongoUri(uri, {
      expectedDatabaseName: "otodial-m81d23",
      expectedReplicaSet: "rsD23",
    }).ok,
    true
  );
});

test("M8.1-D24 buildDisposableChildProcessEnv does not mutate parent process.env", () => {
  const before = snapshotEnvKeys(process.env);
  const child = buildDisposableChildProcessEnv({
    localUriOk: true,
    allowTestSigning: true,
    integrityKey: TEST_KEY,
    overrides: { M81_D24_PROBE: "1" },
  });
  assert.equal(child.NODE_ENV, "test");
  assert.equal(child.M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS, "1");
  assert.equal(child.M81_PROVENANCE_ALLOW_TEST_SIGNING, "1");
  const after = snapshotEnvKeys(process.env);
  assert.deepEqual(after, before);
  assert.equal(process.env.M81_D24_PROBE, undefined);
});

test("M8.1-D24 production CLI does not rewrite NODE_ENV or inject test-key permission", () => {
  const before = { ...process.env };
  const r = spawnSync(
    process.execPath,
    [CLI, "--verify", "--public-key", "x"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "production",
        // Explicitly absent — CLI must not inject
        M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: undefined,
      },
      cwd: join(__dirname, ".."),
    }
  );
  // Safety refused for public-key; must not have flipped parent
  assert.equal(r.status, 6);
  assert.equal(process.env.NODE_ENV, before.NODE_ENV);
  assert.ok(!/M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS=1/.test(r.stdout + r.stderr));
});

test("M8.1-D24 production CLI verify path rejects disposable integrity keyring", () => {
  const dir = mkdtempSync(join(tmpdir(), "d24-cli-"));
  try {
    const cp = join(dir, "cp.json");
    writeFileSync(
      cp,
      JSON.stringify({
        checkpoint: { schemaVersion: "m81-reservation-audit-checkpoint-v1" },
        signatureBase64: "aa",
      })
    );
    const r = spawnSync(
      process.execPath,
      [
        CLI,
        "--verify",
        "--checkpoint",
        cp,
        "--trust-policy",
        cp,
        "--trust-anchors",
        cp,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_ENV: "production",
          M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
          M81_RESERVATION_AUDIT_INTEGRITY_KEY: TEST_KEY,
          // Missing pin → fails closed before/aside from keyring; still must not trust
        },
        cwd: join(__dirname, ".."),
      }
    );
    assert.notEqual(r.status, 0);
    const dump = r.stdout + r.stderr;
    assert.ok(!/\"trusted\":\s*true/.test(dump));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M8.1-D24 programmatic production verification cannot use test keys", () => {
  const ring = resolveAuditIntegrityKeyring({
    NODE_ENV: "production",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
      { id: "v1", key: TEST_KEY, testOnly: true },
    ]),
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v1",
  });
  assert.equal(ring.ok, false);
  assert.equal(ring.activeKeyId, null);
});

test("M8.1-D24 production signing path rejects disposable integrity key material", () => {
  const ring = resolveAuditIntegrityKeyring({
    NODE_ENV: "production",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: TEST_KEY,
  });
  assert.equal(ring.ok, false);
  assert.ok(ring.findings.some((f) => /test_key_in_production/.test(f)));
});

test("M8.1-D24 runner refuses unexpected replica set before child env", () => {
  const gate = assertLocalDisposableMongoUri(
    "mongodb://127.0.0.1:27043/otodial-m81d24?replicaSet=rsWrong",
    { expectedDatabaseName: "otodial-m81d24", expectedReplicaSet: "rsD24" }
  );
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, "unexpected_replica_set");
  assert.throws(() =>
    buildDisposableChildProcessEnv({ localUriOk: gate.ok, overrides: {} })
  );
});

test("M8.1-D24 subprocess child gets test env; parent snapshot unchanged", () => {
  const before = snapshotEnvKeys(process.env);
  const script = `
    import { spawnSync } from "node:child_process";
    const r = spawnSync(process.execPath, ["-e", "console.log(process.env.NODE_ENV+'|'+process.env.M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS)"], {
      env: {
        ...process.env,
        NODE_ENV: "test",
        M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
      },
      encoding: "utf8",
    });
    if (r.status !== 0) process.exit(r.status || 1);
    const line = String(r.stdout || "").trim();
    if (line !== "test|1") {
      console.error("child_env_mismatch:"+line);
      process.exit(2);
    }
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env },
    cwd: join(__dirname, ".."),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snapshotEnvKeys(process.env), before);
});

test("M8.1-D24 D20/D21/D22 test keys cannot become trusted production keys", () => {
  for (const key of [
    "d20-disposable-hmac-key-32chars!!",
    "d21-disposable-hmac-key-32chars!!",
    "d23-disposable-hmac-key-32chars!!",
    TEST_KEY,
  ]) {
    const ring = resolveAuditIntegrityKeyring({
      NODE_ENV: "production",
      M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
      M81_RESERVATION_AUDIT_INTEGRITY_KEY: key,
    });
    assert.equal(ring.ok, false, key);
  }
});

test("M8.1-D24 D13/D14 test signing forbidden in production even with ALLOW", async () => {
  const prevNode = process.env.NODE_ENV;
  const prevAllow = process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING;
  process.env.NODE_ENV = "production";
  process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";
  try {
    const { mintTestHarnessTrustCapability } = await import(
      "../src/services/m81EvidenceTrustCapability.js"
    );
    assert.throws(
      () =>
        mintTestHarnessTrustCapability({
          configuredPolicyDigest: "a".repeat(64),
        }),
      /forbidden_in_production/
    );
  } finally {
    if (prevNode == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNode;
    if (prevAllow == null) delete process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING;
    else process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = prevAllow;
  }
});
