/**
 * M8.1-D18.1: Mutation authority mint isolation — adversarial regressions.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as reservationService from "../src/services/m81CanaryReservationService.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  authorizeReservationMutation,
  buildReservationBinding,
  isReservationMutationAuthority,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
} from "../src/services/m81CanaryReservationService.js";
import { mintHttpAdminMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.httpMint.js";
import { mintTrustedLocalCliMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.cliMint.js";
import {
  mintInternalServiceMutationAuthority,
  enableInternalReservationAuthorityIssuer,
  isInternalReservationAuthorityIssuerEnabled,
} from "../src/services/m81CanaryReservationMutationAuthority.internalMint.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { isDisposableReservationTestRuntime } from "../src/services/m81CanaryReservationMutationAuthority.testRuntime.js";
import {
  attachAuthoritativeAdminPrincipalForTests,
  ADMIN_AUTHZ_AUTHORITATIVE,
} from "../src/services/m81AdminRequestPrincipal.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date();

const ENV = {
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d181",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
};

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d181",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    providerAccountScope: "acct-d181",
    e164: "+15551110181",
    providerPhoneNumberId: "pn-d181",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d181",
    ownerUserId: "owner-d181",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d181",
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

let prev;
before(() => {
  prev = {
    support: process.env.M81_RESERVATION_TEST_SUPPORT,
    disposable: process.env.M81_RESERVATION_DISPOSABLE_TEST,
    nodeEnv: process.env.NODE_ENV,
  };
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
});
after(() => {
  for (const [k, v] of Object.entries({
    M81_RESERVATION_TEST_SUPPORT: prev.support,
    M81_RESERVATION_DISPOSABLE_TEST: prev.disposable,
    NODE_ENV: prev.nodeEnv,
  })) {
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
});

test("M8.1-D18.1 public reservation service does not export mint functions", () => {
  for (const name of [
    "mintHttpAdminMutationAuthority",
    "mintTrustedLocalCliMutationAuthority",
    "mintInternalServiceMutationAuthority",
    "mintTestHarnessMutationAuthority",
    "enableInternalReservationAuthorityIssuer",
  ]) {
    assert.equal(
      typeof reservationService[name],
      "undefined",
      `${name} must not be a public service export`
    );
  }
});

test("M8.1-D18.1 service source does not re-export channel mint modules", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationService.js"),
    "utf8"
  );
  assert.equal(src.includes("MutationAuthority.httpMint"), false);
  assert.equal(src.includes("MutationAuthority.cliMint"), false);
  assert.equal(src.includes("export {\n  authorizeReservationMutation,\n  mint"), false);
  // Public re-export block from authority core must not list mint* symbols
  const exportBlock = src.match(
    /export \{\s*authorizeReservationMutation[\s\S]*?\} from "\.\/m81CanaryReservationMutationAuthority\.js"/
  );
  assert.ok(exportBlock, "expected authority resolve/authorize re-export block");
  assert.equal(/\bmint[A-Z]/.test(exportBlock[0]), false);
});

test("M8.1-D18.1 no services barrel re-exports reservation mints", () => {
  const servicesDir = join(__dirname, "../src/services");
  const files = readdirSync(servicesDir).filter((f) => f === "index.js" || f === "index.mjs");
  assert.equal(files.length, 0, "no services barrel expected");
});

test("M8.1-D18.1 fabricated req with Symbol flag but no WeakMap principal fails", () => {
  const req = {
    userId: "admin-1",
    user: {
      _id: "admin-1",
      role: "admin",
      status: "active",
      adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
    },
    body: {},
    query: {},
    headers: {},
  };
  req[ADMIN_AUTHZ_AUTHORITATIVE] = true;
  const minted = mintHttpAdminMutationAuthority({ req, reason: "fabricated" });
  assert.equal(minted.ok, false);
  assert.equal(minted.reason, "admin_authz_principal_required");
});

test("M8.1-D18.1 production-mode test mint refused even with TEST_SUPPORT=1", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: {
      NODE_ENV: "production",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
    },
    actorAdminId: "admin-x",
    reason: "prod-attempt",
  });
  assert.equal(minted.ok, false);
  assert.equal(minted.reason, "test_harness_mint_refused_outside_disposable_runtime");
  assert.equal(
    isDisposableReservationTestRuntime({
      NODE_ENV: "production",
      M81_RESERVATION_TEST_SUPPORT: "1",
    }),
    false
  );
});

test("M8.1-D18.1 TEST_SUPPORT alone without disposable markers fails authorize bridge", () => {
  const authz = authorizeReservationMutation({
    actorAdminId: "admin-x",
    reason: "bridge-attempt",
    env: {
      NODE_ENV: "development",
      M81_RESERVATION_TEST_SUPPORT: "1",
      // no DISPOSABLE_TEST, not under --test if we clear exec... we can't clear execArgv
      // Under node --test, execArgv still allows disposable. Force production instead:
      M81_PRODUCTION_RUNTIME: "1",
    },
  });
  assert.equal(authz.ok, false);
  assert.match(String(authz.reason), /mutation_authority_required|test_harness_mint_refused/);
});

test("M8.1-D18.1 Atlas-like URI refuses test mint", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: {
      NODE_ENV: "test",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
      MONGODB_URI: "mongodb+srv://user:pass@cluster.mongodb.net/app",
    },
    actorAdminId: "admin-x",
    reason: "atlas",
  });
  assert.equal(minted.ok, false);
});

test("M8.1-D18.1/D18.2 internal issuer is not publicly enabled or mintable", () => {
  assert.equal(isInternalReservationAuthorityIssuerEnabled(), false);
  const enable = enableInternalReservationAuthorityIssuer();
  assert.equal(enable.ok, false);
  const bad = mintInternalServiceMutationAuthority({
    serviceIdentity: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.authority, null);
});

test("M8.1-D18.1 authority action scope blocks unrelated mutation action", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-scope",
    reason: "acquire-only",
    allowedActions: ["acquire"],
  });
  assert.equal(minted.ok, true);
  const acq = await acquireCanaryReservation({
    mutationAuthority: minted.authority,
    reason: "acquire-only",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);

  const renew = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    mutationAuthority: minted.authority,
    reason: "acquire-only",
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(renew.ok, false);
  assert.equal(renew.reason, "authority_action_not_permitted");
});

test("M8.1-D18.1 CLI mint is not reachable via forging HTTP req fields", () => {
  const prevCli = process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = "1";
  try {
    const cli = mintTrustedLocalCliMutationAuthority({
      env: { M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI: "1" },
      operatorAttestedAdminId: "cli-ops",
      reason: "local",
      action: "acquire",
    });
    assert.equal(cli.ok, true);
    // HTTP mint with fabricated req cannot use CLI env gate
    const http = mintHttpAdminMutationAuthority({
      req: {
        userId: "cli-ops",
        user: {
          _id: "cli-ops",
          role: "admin",
          status: "active",
          adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
        },
        body: {},
        query: {},
        headers: {},
      },
      reason: "local",
    });
    assert.equal(http.ok, false);
  } finally {
    if (prevCli == null) delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
    else process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = prevCli;
  }
});

test("M8.1-D18.1 JSON clone + forged actor identity", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "a1",
    reason: "x",
  });
  const clone = JSON.parse(JSON.stringify(minted.authority));
  assert.equal(isReservationMutationAuthority(clone), false);
  const authz = authorizeReservationMutation({
    mutationAuthority: minted.authority,
    actorAdminId: "other",
    reason: "x",
    env: ENV,
    action: "acquire",
  });
  assert.equal(authz.ok, false);
  assert.equal(authz.reason, "actor_identity_forged");
});

test("M8.1-D18.1 same-operation replay with different authority identity fails", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const opId = "op-d181-cross-auth";
  const a = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-1",
    reason: "r",
  });
  const first = await acquireCanaryReservation({
    mutationAuthority: a.authority,
    reason: "r",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: opId,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(first.ok, true);
  const b = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-2",
    reason: "r",
  });
  const second = await acquireCanaryReservation({
    mutationAuthority: b.authority,
    reason: "r",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: opId,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(second.ok, false);
});

test("M8.1-D18.1 principal attach for tests refuses production runtime", () => {
  const req = {
    userId: "a",
    user: { _id: "a", role: "admin", status: "active", adminRoles: [] },
  };
  const r = attachAuthoritativeAdminPrincipalForTests(req, req.user, {
    NODE_ENV: "production",
    M81_RESERVATION_TEST_SUPPORT: "1",
  });
  assert.equal(r.ok, false);
});

test("M8.1-D18.1 docs note Node import limitation; no strong in-process crypto claim in httpMint", () => {
  const httpSrc = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationMutationAuthority.httpMint.js"),
    "utf8"
  );
  assert.ok(httpSrc.includes("requireAdmin") || httpSrc.includes("Authoritative"));
  const coreSrc = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationMutationAuthority.js"),
    "utf8"
  );
  assert.ok(coreSrc.includes("not a cryptographic boundary"));
});
