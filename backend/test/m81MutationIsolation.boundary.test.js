/**
 * M8.1 mutation isolation boundary — fail-closed + HMAC + replay.
 * Does not close canCloseM81; proves service entrypoints refuse when required
 * without a worker, and verifies signature/replay guards.
 */
import assert from "node:assert/strict";
import { describe, test, beforeEach } from "node:test";
import {
  assertInProcessM81MutationAllowed,
  describeSameProcessRawMongoResidual,
  handleIsolationFrame,
  signIsolationRequest,
  mintIsolationNonce,
  __resetIsolationReplayGuardForTests,
  resolveIsolationMode,
  isIsolationRequired,
  __forceM81PrivilegeGateForTests,
  __resetM81PrivilegeGateForTests,
} from "../src/services/m81MutationIsolation/index.js";
import { acquireCanaryReservation } from "../src/services/m81CanaryReservationService.js";

const SECRET = "d-critical-gate-isolation-hmac-secret-32b!";

beforeEach(() => {
  __resetIsolationReplayGuardForTests();
  __resetM81PrivilegeGateForTests();
  __forceM81PrivilegeGateForTests({ ok: true, profile: "application" });
});

describe("M8.1 isolation mode resolution", () => {
  test("default mode is off", () => {
    assert.equal(resolveIsolationMode({}), "off");
    assert.equal(isIsolationRequired({}), false);
  });

  test("required mode fails closed for in-process mutations", () => {
    const env = { M81_MUTATION_ISOLATION_MODE: "required" };
    const gate = assertInProcessM81MutationAllowed(env, { action: "acquire" });
    assert.equal(gate.ok, false);
    assert.equal(gate.reason, "m81_isolation_required_in_process_mutation_refused");
    assert.equal(gate.canaryExecutionAllowed, false);
  });

  test("worker process is allowed under required mode", () => {
    const env = {
      M81_MUTATION_ISOLATION_MODE: "required",
      M81_MUTATION_ISOLATION_WORKER: "1",
    };
    const gate = assertInProcessM81MutationAllowed(env);
    assert.equal(gate.ok, true);
    assert.equal(gate.mode, "worker");
  });
});

describe("M8.1 isolation public acquire routing", () => {
  test("acquire fails closed when isolation required and worker unavailable", async () => {
    const env = {
      M81_MUTATION_ISOLATION_MODE: "required",
      M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET,
      M81_MUTATION_ISOLATION_HOST: "127.0.0.1",
      M81_MUTATION_ISOLATION_PORT: "27999",
      M81_MUTATION_ISOLATION_TIMEOUT_MS: "500",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
      NODE_ENV: "test",
    };
    const result = await acquireCanaryReservation({
      env,
      operationId: "iso-acq-no-worker",
      actorAdminId: "admin-x",
      reason: "isolation-test",
    });
    assert.equal(result.ok, false);
    assert.ok(
      ["isolation_worker_unavailable", "isolation_worker_timeout"].includes(
        result.reason
      ),
      JSON.stringify(result)
    );
    assert.equal(result.canaryExecutionAllowed, false);
  });

  test("acquire fails closed when isolation secret missing", async () => {
    const result = await acquireCanaryReservation({
      env: {
        M81_MUTATION_ISOLATION_MODE: "required",
        M81_MUTATION_ISOLATION_HMAC_SECRET: "short",
        NODE_ENV: "test",
      },
      operationId: "iso-acq-no-secret",
      reason: "isolation-test",
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "isolation_hmac_secret_missing_or_short");
  });
});

describe("M8.1 isolation frame authz", () => {
  test("rejects bad signature and accepts valid once; replay denied", async () => {
    const env = { M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET };
    const body = {
      v: 1,
      action: "health",
      ts: Date.now(),
      nonce: mintIsolationNonce(),
      operationId: "op-health-1",
      payload: {},
    };
    const bad = await handleIsolationFrame(
      { body, signature: "nope" },
      { env, executors: {} }
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "signature_mismatch");

    const sig = signIsolationRequest(body, SECRET);
    const ok1 = await handleIsolationFrame(
      { body, signature: sig },
      { env, executors: {} }
    );
    assert.equal(ok1.ok, true);
    assert.equal(ok1.worker, true);
    assert.equal(ok1.canCloseM81 ?? false, false);

    const replay = await handleIsolationFrame(
      { body, signature: sig },
      { env, executors: {} }
    );
    assert.equal(replay.ok, false);
    assert.equal(replay.reason, "replay_detected");
  });

  test("skewed timestamp rejected", async () => {
    const env = { M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET };
    const body = {
      v: 1,
      action: "health",
      ts: Date.now() - 10 * 60 * 1000,
      nonce: mintIsolationNonce(),
      operationId: null,
      payload: {},
    };
    const signature = signIsolationRequest(body, SECRET);
    const res = await handleIsolationFrame(
      { body, signature },
      { env, executors: {} }
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, "timestamp_skew");
  });
});

describe("M8.1 residual honesty", () => {
  test("same-process raw Mongo residual remains documented open", () => {
    const r = describeSameProcessRawMongoResidual();
    assert.equal(r.canCloseM81, false);
    assert.ok(r.privilegeBoundaryCheck);
    assert.ok(
      Array.isArray(r.notMitigatedUntilOpsProvisionsDistinctRoles) ||
        Array.isArray(r.notMitigated)
    );
  });
});
