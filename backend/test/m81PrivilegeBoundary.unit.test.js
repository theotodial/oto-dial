/**
 * M8.1 MongoDB privilege boundary — pure evaluation + gate lifecycle unit tests.
 * No Atlas / production. Fail-closed semantics.
 */
import assert from "node:assert/strict";
import { describe, test, beforeEach } from "node:test";
import {
  classifyPrivilegeResourceScope,
  verifyM81MongoPrivilegesFromAuthInfo,
  evaluateEffectivePrivileges,
  describeProtectedResourceInventory,
  describeM81PermissionMatrices,
  buildM81RoleProvisioningCommands,
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  __resetM81PrivilegeGateForTests,
  __forceM81PrivilegeGateForTests,
  assertM81PrivilegeGateReady,
  describeM81PrivilegeBoundaryForHealth,
  assertIsolationReadyForAppMutation,
  getM81PrivilegeGateState,
} from "../src/services/m81MutationIsolation/index.js";

const DB = "otodial_m81_priv_test";

function authInfo(privileges, users = [{ user: "u", db: DB }]) {
  return {
    authenticatedUsers: users,
    authenticatedUserRoles: [],
    authenticatedUserPrivileges: privileges,
  };
}

beforeEach(() => {
  __resetM81PrivilegeGateForTests();
});

describe("protected resource inventory", () => {
  test("canonical collections match live mongoose + tip names", () => {
    const inv = describeProtectedResourceInventory();
    assert.deepEqual(inv.canonicalCollections, [
      "m81canaryreservations",
      "m81canaryreservationoperations",
      "m81canaryreservationaudits",
      "m81_canary_reservation_audit_chain_tips",
    ]);
    assert.equal(inv.canCloseM81, false);
  });

  test("permission matrices keep canCloseM81 false", () => {
    assert.equal(describeM81PermissionMatrices(DB).canCloseM81, false);
  });

  test("role provisioning commands are collection-scoped", () => {
    const cmds = buildM81RoleProvisioningCommands({
      dbName: DB,
      appPassword: "app-pass-disposable",
      workerPassword: "worker-pass-disposable",
      appUnrelatedWriteCollections: ["users"],
    });
    assert.ok(cmds.roles.length >= 2);
    const worker = cmds.roles.find((r) => r.createRole.includes("worker"));
    for (const p of worker.privileges) {
      assert.ok(p.resource.collection);
      assert.notEqual(p.resource.collection, "");
    }
  });
});

describe("resource scope classification", () => {
  const protectedCollections = new Set(M81_PROTECTED_COLLECTIONS_CANONICAL);

  test("collection-specific protected", () => {
    const s = classifyPrivilegeResourceScope(
      { db: DB, collection: "m81canaryreservations" },
      { dbName: DB, protectedCollections }
    );
    assert.equal(s.kind, "collection");
  });

  test("db wildcard", () => {
    const s = classifyPrivilegeResourceScope(
      { db: DB, collection: "" },
      { dbName: DB, protectedCollections }
    );
    assert.equal(s.kind, "db_wildcard");
  });

  test("cluster / anyResource", () => {
    assert.equal(
      classifyPrivilegeResourceScope(
        { anyResource: true },
        { dbName: DB, protectedCollections }
      ).kind,
      "cluster"
    );
    assert.equal(
      classifyPrivilegeResourceScope(
        { cluster: true },
        { dbName: DB, protectedCollections }
      ).kind,
      "cluster"
    );
  });

  test("malformed fails closed", () => {
    assert.equal(
      classifyPrivilegeResourceScope(null, {
        dbName: DB,
        protectedCollections,
      }).kind,
      "malformed"
    );
  });
});

describe("application privilege evaluation", () => {
  test("accepts find-only on protected collections", () => {
    const privileges = M81_PROTECTED_COLLECTIONS_CANONICAL.map((collection) => ({
      resource: { db: DB, collection },
      actions: ["find", "listIndexes"],
    }));
    const r = verifyM81MongoPrivilegesFromAuthInfo("application", authInfo(privileges), {
      dbName: DB,
    });
    assert.equal(r.ok, true);
    assert.equal(r.canCloseM81, false);
  });

  test("rejects insert/update/remove on protected", () => {
    for (const action of ["insert", "update", "remove"]) {
      const privileges = [
        {
          resource: { db: DB, collection: "m81canaryreservations" },
          actions: ["find", action],
        },
        ...M81_PROTECTED_COLLECTIONS_CANONICAL.slice(1).map((collection) => ({
          resource: { db: DB, collection },
          actions: ["find"],
        })),
      ];
      const r = evaluateEffectivePrivileges("application", authInfo(privileges), {
        dbName: DB,
      });
      assert.equal(r.ok, false, action);
      assert.equal(r.reason, "app_has_protected_mutation_privileges");
    }
  });

  test("rejects db-wide readWrite (wildcard bypass)", () => {
    const r = evaluateEffectivePrivileges(
      "application",
      authInfo([
        {
          resource: { db: DB, collection: "" },
          actions: ["find", "insert", "update", "remove"],
        },
      ]),
      { dbName: DB }
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, "app_has_protected_mutation_privileges");
  });

  test("rejects createIndex / dropCollection on protected", () => {
    const r = evaluateEffectivePrivileges(
      "application",
      authInfo([
        {
          resource: { db: DB, collection: "m81canaryreservations" },
          actions: ["find", "createIndex"],
        },
        ...M81_PROTECTED_COLLECTIONS_CANONICAL.slice(1).map((c) => ({
          resource: { db: DB, collection: c },
          actions: ["find"],
        })),
      ]),
      { dbName: DB }
    );
    assert.equal(r.ok, false);
  });

  test("inherited-style expanded privileges still catch insert", () => {
    // connectionStatus expands inherited roles into authenticatedUserPrivileges
    const r = evaluateEffectivePrivileges(
      "application",
      authInfo([
        {
          resource: { db: DB, collection: "m81canaryreservationaudits" },
          actions: ["find", "insert"],
        },
        ...M81_PROTECTED_COLLECTIONS_CANONICAL.filter(
          (c) => c !== "m81canaryreservationaudits"
        ).map((c) => ({
          resource: { db: DB, collection: c },
          actions: ["find"],
        })),
      ]),
      { dbName: DB }
    );
    assert.equal(r.ok, false);
  });

  test("fails closed on missing auth / empty privileges / malformed", () => {
    assert.equal(
      evaluateEffectivePrivileges("application", {}, { dbName: DB }).reason,
      "privilege_no_authenticated_user"
    );
    assert.equal(
      evaluateEffectivePrivileges(
        "application",
        { authenticatedUsers: [{ user: "u", db: DB }] },
        { dbName: DB }
      ).reason,
      "privilege_list_unavailable"
    );
    assert.equal(
      evaluateEffectivePrivileges(
        "application",
        authInfo([]),
        { dbName: DB }
      ).reason,
      "privilege_list_empty"
    );
    assert.equal(
      evaluateEffectivePrivileges(
        "application",
        authInfo([{ resource: { db: DB, collection: "m81canaryreservations" } }]),
        { dbName: DB }
      ).reason,
      "privilege_metadata_malformed"
    );
  });

  test("allows unrelated collection writes", () => {
    const privileges = [
      ...M81_PROTECTED_COLLECTIONS_CANONICAL.map((collection) => ({
        resource: { db: DB, collection },
        actions: ["find"],
      })),
      {
        resource: { db: DB, collection: "users" },
        actions: ["find", "insert", "update", "remove"],
      },
    ];
    const r = evaluateEffectivePrivileges("application", authInfo(privileges), {
      dbName: DB,
    });
    assert.equal(r.ok, true);
  });
});

describe("worker privilege evaluation", () => {
  function workerOkPrivileges() {
    return M81_PROTECTED_COLLECTIONS_CANONICAL.map((collection) => ({
      resource: { db: DB, collection },
      actions: [
        "find",
        "insert",
        "update",
        "remove",
        "createIndex",
        "createCollection",
        "dropIndex",
        "listIndexes",
      ],
    }));
  }

  test("accepts least-privilege collection-scoped worker", () => {
    const r = evaluateEffectivePrivileges(
      "worker",
      authInfo(workerOkPrivileges()),
      { dbName: DB }
    );
    assert.equal(r.ok, true);
  });

  test("rejects missing required action", () => {
    const privileges = workerOkPrivileges().map((p) => ({
      ...p,
      actions: p.actions.filter((a) => a !== "insert"),
    }));
    const r = evaluateEffectivePrivileges("worker", authInfo(privileges), {
      dbName: DB,
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "worker_missing_required_privileges");
  });

  test("rejects db-wide mutation scope", () => {
    const r = evaluateEffectivePrivileges(
      "worker",
      authInfo([
        {
          resource: { db: DB, collection: "" },
          actions: [
            "find",
            "insert",
            "update",
            "remove",
            "createIndex",
            "createCollection",
          ],
        },
      ]),
      { dbName: DB }
    );
    assert.equal(r.ok, false);
  });

  test("rejects clusterAdmin-like actions", () => {
    const privileges = [
      ...workerOkPrivileges(),
      {
        resource: { cluster: true },
        actions: ["dropDatabase"],
      },
    ];
    const r = evaluateEffectivePrivileges("worker", authInfo(privileges), {
      dbName: DB,
    });
    assert.equal(r.ok, false);
  });
});

describe("privilege gate lifecycle", () => {
  test("required mode fails closed until verified", () => {
    const env = { M81_MUTATION_ISOLATION_MODE: "required" };
    assert.equal(assertM81PrivilegeGateReady(env).ok, false);
    const health = describeM81PrivilegeBoundaryForHealth(env);
    assert.equal(health.ok, false);
    assert.equal(health.canCloseM81, false);
  });

  test("forced verification unlocks gate; flags stay false", () => {
    const env = { M81_MUTATION_ISOLATION_MODE: "required" };
    __forceM81PrivilegeGateForTests({ ok: true, profile: "application" });
    const ready = assertM81PrivilegeGateReady(env);
    assert.equal(ready.ok, true);
    assert.equal(getM81PrivilegeGateState().canCloseM81, false);
    assert.equal(getM81PrivilegeGateState().canaryExecutionAllowed, false);
    assert.equal(getM81PrivilegeGateState().operationallyVerified, false);
  });

  test("assertIsolationReadyForAppMutation requires privilege gate", () => {
    const env = { M81_MUTATION_ISOLATION_MODE: "required" };
    assert.equal(assertIsolationReadyForAppMutation(env).ok, false);
    __forceM81PrivilegeGateForTests({ ok: true });
    // worker process not set — in-process mutation still refused
    assert.equal(assertIsolationReadyForAppMutation(env).ok, false);
  });

  test("MODE=off health reports not a safe rollback", () => {
    const h = describeM81PrivilegeBoundaryForHealth({
      M81_MUTATION_ISOLATION_MODE: "off",
    });
    assert.equal(h.enforced, false);
    assert.match(String(h.note || h.reason), /not a safe rollback|mode_off/i);
  });
});
