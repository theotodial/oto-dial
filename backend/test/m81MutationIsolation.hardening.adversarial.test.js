/**
 * M8.1 isolation hardening — adversarial protocol, credential boundary, no fallback.
 */
import assert from "node:assert/strict";
import { describe, test, beforeEach } from "node:test";
import jwt from "jsonwebtoken";
import {
  assertAppProcessCredentialBoundary,
  assertInProcessM81MutationAllowed,
  assertProductionIsolationDeploymentGuard,
  classifyMongoUriSafety,
  fingerprintMongoEndpoint,
  handleIsolationFrame,
  signIsolationRequest,
  mintIsolationNonce,
  stableStringify,
  verifyIsolationRequest,
  verifyAndNormalizeIsolationAttestation,
  __resetIsolationReplayGuardForTests,
  configureIsolationReplayDurableStore,
  claimIsolationReplayKey,
  describeCredentialOwnershipMatrix,
  M81_ISOLATION_MAX_FRAME_BYTES,
  resolveWorkerMongoUri,
  __forceM81PrivilegeGateForTests,
  __resetM81PrivilegeGateForTests,
} from "../src/services/m81MutationIsolation/index.js";
import { acquireCanaryReservation } from "../src/services/m81CanaryReservationService.js";
import { assertM81ReservationModelWriteAllowed } from "../src/services/m81CanaryReservationModelWriteGuard.js";
import { M81_RESERVATION_AUTHORITY_SOURCES } from "../src/services/m81CanaryReservationMutationAuthority.seal.js";
import { M81_CANARY_RESERVATION_ADMIN_ROLE } from "../src/services/m81CanaryReservationMutationAuthority.validators.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SECRET = "d-critical-gate-isolation-hmac-secret-32b!";
const JWT_SECRET = "test-jwt-secret-for-isolation-actor-proof!!";

beforeEach(() => {
  __resetIsolationReplayGuardForTests();
  __resetM81PrivilegeGateForTests();
});

function signedFrame(body, secret = SECRET) {
  return { body, signature: signIsolationRequest(body, secret) };
}

describe("credential separation", () => {
  test("app process must not hold M81_MUTATION_MONGO_URI in required mode", () => {
    const bad = assertAppProcessCredentialBoundary({
      M81_MUTATION_ISOLATION_MODE: "required",
      M81_MUTATION_MONGO_URI: "mongodb://127.0.0.1:27017/priv",
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "app_process_must_not_hold_m81_mutation_mongo_uri");

    const ok = assertAppProcessCredentialBoundary({
      M81_MUTATION_ISOLATION_MODE: "required",
      MONGODB_URI: "mongodb://127.0.0.1:27017/app",
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.canCloseM81, false);
  });

  test("acquire refuses when app holds mutation URI under required mode", async () => {
    const result = await acquireCanaryReservation({
      env: {
        M81_MUTATION_ISOLATION_MODE: "required",
        M81_MUTATION_MONGO_URI: "mongodb://127.0.0.1:27017/priv",
        M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET,
        NODE_ENV: "test",
      },
      operationId: "iso-cred-block",
      reason: "x",
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "app_process_must_not_hold_m81_mutation_mongo_uri");
  });

  test("credential matrix keeps canCloseM81 false", () => {
    assert.equal(describeCredentialOwnershipMatrix().canCloseM81, false);
  });

  test("model write guard refuses in app under required mode", () => {
    const gate = assertM81ReservationModelWriteAllowed({
      env: { M81_MUTATION_ISOLATION_MODE: "required" },
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.reason, "m81_isolation_required_model_write_refused");
  });
});

describe("Atlas URI safety guard", () => {
  test("refuses atlas without explicit allow", () => {
    const r = classifyMongoUriSafety(
      "mongodb+srv://u:p@cluster0.abc.mongodb.net/db"
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, "atlas_uri_requires_explicit_allow");
  });

  test("allows atlas only with matching fingerprint", () => {
    const uri = "mongodb+srv://u:p@cluster0.abc.mongodb.net/db";
    const fp = fingerprintMongoEndpoint(uri);
    const ok = classifyMongoUriSafety(uri, {
      M81_MUTATION_ALLOW_ATLAS: "1",
      M81_MUTATION_EXPLICIT_ENDPOINT_FINGERPRINT: fp,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.class, "atlas_explicitly_authorized");

    const bad = classifyMongoUriSafety(uri, {
      M81_MUTATION_ALLOW_ATLAS: "1",
      M81_MUTATION_EXPLICIT_ENDPOINT_FINGERPRINT: "a".repeat(64),
    });
    assert.equal(bad.ok, false);
  });

  test("resolveWorkerMongoUri prefers dedicated URI", () => {
    const r = resolveWorkerMongoUri({
      M81_MUTATION_MONGO_URI: "mongodb://127.0.0.1:27017/m81",
      MONGODB_URI: "mongodb://127.0.0.1:27017/app",
    });
    assert.equal(r.ok, true);
    assert.equal(r.source, "M81_MUTATION_MONGO_URI");
  });
});

describe("HMAC canonicalization and tamper resistance", () => {
  test("stableStringify sorts nested keys", () => {
    assert.equal(
      stableStringify({ b: 1, a: { d: 2, c: 3 } }),
      stableStringify({ a: { c: 3, d: 2 }, b: 1 })
    );
  });

  test("altered payload fails signature", () => {
    const body = {
      v: 1,
      action: "health",
      ts: Date.now(),
      nonce: mintIsolationNonce(),
      operationId: null,
      payload: { x: 1 },
    };
    const sig = signIsolationRequest(body, SECRET);
    const tampered = { ...body, payload: { x: 2 } };
    const v = verifyIsolationRequest(tampered, sig, SECRET);
    assert.equal(v.ok, false);
    assert.equal(v.reason, "signature_mismatch");
  });

  test("expired / skewed timestamp fails", () => {
    const body = {
      v: 1,
      action: "health",
      ts: Date.now() - 120_000,
      nonce: mintIsolationNonce(),
      operationId: null,
      payload: {},
    };
    const frame = signedFrame(body);
    return handleIsolationFrame(frame, {
      env: { M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET },
      executors: {},
    }).then((res) => {
      assert.equal(res.ok, false);
      assert.equal(res.reason, "timestamp_skew");
    });
  });
});

describe("HTTP actor proof for isolation", () => {
  test("Bearer token preferred; minted proof verifies at worker attestation", async () => {
    const { resolveHttpActorProofJwt } = await import(
      "../src/services/m81CanaryReservationHttpControl.js"
    );
    const bearer = jwt.sign(
      {
        userId: "admin-proof-1",
        adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
      },
      JWT_SECRET,
      { expiresIn: "5m" }
    );
    const fromBearer = resolveHttpActorProofJwt(
      { headers: { authorization: `Bearer ${bearer}` } },
      {
        principal: {
          userId: "admin-proof-1",
          adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
        },
        env: { JWT_SECRET },
      }
    );
    assert.equal(fromBearer.ok, true);
    assert.equal(fromBearer.source, "authorization_bearer");

    const minted = resolveHttpActorProofJwt(
      { headers: {} },
      {
        principal: {
          userId: "admin-proof-1",
          adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
        },
        env: { JWT_SECRET },
      }
    );
    assert.equal(minted.ok, true);
    assert.equal(minted.source, "minted_from_admin_principal");

    const ok = verifyAndNormalizeIsolationAttestation({
      attestation: {
        actorAdminId: "admin-proof-1",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
      },
      actorProofJwt: minted.actorProofJwt,
      env: { JWT_SECRET },
    });
    assert.equal(ok.ok, true);
  });
});

describe("actor attestation authorization", () => {
  test("rejects privilege expansion and missing proof for http_admin", () => {
    const forged = verifyAndNormalizeIsolationAttestation({
      attestation: {
        actorAdminId: "admin-1",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
        adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE, "super"],
        allowedActions: ["acquire", "drop_database"],
      },
      env: { JWT_SECRET },
    });
    assert.equal(forged.ok, false);
    assert.equal(forged.reason, "actor_proof_jwt_required");
  });

  test("accepts http_admin only with matching JWT proof + role", () => {
    const proof = jwt.sign(
      {
        userId: "admin-1",
        adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
      },
      JWT_SECRET,
      { expiresIn: "5m" }
    );
    const ok = verifyAndNormalizeIsolationAttestation({
      attestation: {
        actorAdminId: "admin-1",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
        adminRoles: ["evil"],
        allowedActions: ["acquire", "evil"],
      },
      actorProofJwt: proof,
      env: { JWT_SECRET },
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.material.allowedActions.includes("evil"), false);
    assert.ok(ok.material.adminRoles.includes(M81_CANARY_RESERVATION_ADMIN_ROLE));
  });

  test("rejects generic admin JWT without reservation role (no widening)", () => {
    const proof = jwt.sign(
      { userId: "admin-1", adminRoles: ["admin"], role: "admin" },
      JWT_SECRET,
      { expiresIn: "5m" }
    );
    const bad = verifyAndNormalizeIsolationAttestation({
      attestation: {
        actorAdminId: "admin-1",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
      },
      actorProofJwt: proof,
      env: { JWT_SECRET },
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "actor_proof_missing_reservation_admin_role");
  });

  test("rejects subject mismatch and internal_service over IPC", () => {
    const proof = jwt.sign({ userId: "other", adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE] }, JWT_SECRET);
    const mismatch = verifyAndNormalizeIsolationAttestation({
      attestation: {
        actorAdminId: "admin-1",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
      },
      actorProofJwt: proof,
      env: { JWT_SECRET },
    });
    assert.equal(mismatch.reason, "actor_proof_subject_mismatch");

    const internal = verifyAndNormalizeIsolationAttestation({
      attestation: {
        actorAdminId: "m81-jit-revalidate",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE,
      },
      env: {},
    });
    assert.ok(
      [
        "reserved_service_actor_not_attestable_over_ipc",
        "internal_service_attestation_forbidden_over_ipc",
      ].includes(internal.reason)
    );
  });

  test("handleIsolationFrame refuses mutation without valid attestation", async () => {
    const body = {
      v: 1,
      action: "acquire",
      ts: Date.now(),
      nonce: mintIsolationNonce(),
      operationId: "op-1",
      payload: {},
    };
    const res = await handleIsolationFrame(signedFrame(body), {
      env: { M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET, JWT_SECRET },
      executors: { acquire: async () => ({ ok: true }) },
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "attestation_missing");
  });
});

describe("replay across restart (durable store)", () => {
  test("replay detected after reloading durable store", () => {
    const file = path.join(
      os.tmpdir(),
      `m81-replay-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`
    );
    const cfg = configureIsolationReplayDurableStore(file);
    assert.equal(cfg.ok, true);
    const key = "acquire:nonce-abc-12345678:op-z";
    assert.equal(claimIsolationReplayKey(key).ok, true);
    __resetIsolationReplayGuardForTests();
    configureIsolationReplayDurableStore(file);
    assert.equal(claimIsolationReplayKey(key).ok, false);
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
  });

  test("durable store unavailability fails closed", () => {
    const impossible = path.join(
      os.tmpdir(),
      `m81-replay-nope-${Date.now()}`,
      "nested",
      "not-a-dir-as-file"
    );
    // Create a FILE where a directory is required so mkdir of parent of leaf fails
    // after we place a file at the parent path.
    const blocker = path.join(os.tmpdir(), `m81-replay-block-${Date.now()}`);
    fs.writeFileSync(blocker, "x");
    const badPath = path.join(blocker, "child.jsonl");
    const cfg = configureIsolationReplayDurableStore(badPath);
    assert.equal(cfg.ok, false);
    assert.equal(cfg.reason, "isolation_replay_durable_store_unavailable");
    const claim = claimIsolationReplayKey("acquire:nonce-failclosed-01:op");
    assert.equal(claim.ok, false);
    assert.equal(claim.reason, "isolation_replay_durable_store_unavailable");
    try {
      fs.unlinkSync(blocker);
    } catch {
      /* ignore */
    }
    void impossible;
  });
});

describe("no same-process fallback", () => {
  test("required mode in-process gate refuses", () => {
    const g = assertInProcessM81MutationAllowed({
      M81_MUTATION_ISOLATION_MODE: "required",
    });
    assert.equal(g.ok, false);
  });

  test("worker unavailable fails closed (no local mutate)", async () => {
    // Privilege gate assumed verified so this case reaches IPC fail-closed.
    __forceM81PrivilegeGateForTests({ ok: true, profile: "application" });
    const result = await acquireCanaryReservation({
      env: {
        M81_MUTATION_ISOLATION_MODE: "required",
        M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET,
        M81_MUTATION_ISOLATION_HOST: "127.0.0.1",
        M81_MUTATION_ISOLATION_PORT: "27998",
        M81_MUTATION_ISOLATION_TIMEOUT_MS: "400",
        NODE_ENV: "test",
      },
      operationId: "no-fallback",
      reason: "x",
    });
    assert.equal(result.ok, false);
    assert.ok(
      ["isolation_worker_unavailable", "isolation_worker_timeout"].includes(
        result.reason
      )
    );
  });

  test("required mode refuses when privilege gate not verified (no fallback)", async () => {
    __resetM81PrivilegeGateForTests();
    const result = await acquireCanaryReservation({
      env: {
        M81_MUTATION_ISOLATION_MODE: "required",
        M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET,
        NODE_ENV: "test",
      },
      operationId: "priv-gate-block",
      reason: "x",
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "privilege_gate_not_verified");
  });
});

describe("production deployment guard", () => {
  test("production forbids MODE=off by default (no silent legacy)", () => {
    const g = assertProductionIsolationDeploymentGuard({
      NODE_ENV: "production",
      M81_MUTATION_ISOLATION_MODE: "off",
    });
    assert.equal(g.ok, false);
    assert.equal(g.reason, "production_isolation_mode_off_forbidden");
  });

  test("production allows required mode; explicit opt-out disables enforce", () => {
    const ok = assertProductionIsolationDeploymentGuard({
      NODE_ENV: "production",
      M81_MUTATION_ISOLATION_MODE: "required",
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.enforced, true);

    const optedOut = assertProductionIsolationDeploymentGuard({
      NODE_ENV: "production",
      M81_MUTATION_ISOLATION_MODE: "off",
      M81_ISOLATION_ENFORCE_PRODUCTION_GUARD: "0",
    });
    assert.equal(optedOut.ok, true);
    assert.equal(optedOut.enforced, false);
  });

  test("non-production still requires explicit enforce flag", () => {
    const g = assertProductionIsolationDeploymentGuard({
      NODE_ENV: "test",
      M81_MUTATION_ISOLATION_MODE: "off",
      M81_ISOLATION_ENFORCE_PRODUCTION_GUARD: "1",
    });
    // Flag set but not production → enforced flag true, mode off allowed for non-prod
    assert.equal(g.ok, true);
  });
});

describe("health IPC", () => {
  test("repeated health checks do not trip replay_detected", async () => {
    const env = { M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET };
    const mk = () => {
      const body = {
        v: 1,
        action: "health",
        ts: Date.now(),
        nonce: null,
        operationId: null,
        payload: {},
      };
      return signedFrame(body);
    };
    const a = await handleIsolationFrame(mk(), { env, executors: {} });
    const b = await handleIsolationFrame(mk(), { env, executors: {} });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(b.reason === "replay_detected", false);
  });
});

describe("frame limits", () => {
  test("oversized raw frame rejected", async () => {
    const body = {
      v: 1,
      action: "health",
      ts: Date.now(),
      nonce: mintIsolationNonce(),
      operationId: null,
      payload: {},
    };
    const frame = signedFrame(body);
    frame.__rawByteLength = M81_ISOLATION_MAX_FRAME_BYTES + 1;
    const res = await handleIsolationFrame(frame, {
      env: { M81_MUTATION_ISOLATION_HMAC_SECRET: SECRET },
      executors: {},
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "frame_too_large");
  });
});
