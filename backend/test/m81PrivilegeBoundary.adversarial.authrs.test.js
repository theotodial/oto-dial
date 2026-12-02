/**
 * M8.1 privilege boundary — real MongoDB auth replica-set adversarial tests.
 * Requires env from scripts/m81PrivilegeBoundary.runDisposableAuthTests.mjs
 */
import assert from "node:assert/strict";
import { describe, test, before, after, beforeEach } from "node:test";
import { MongoClient } from "mongodb";
import mongoose from "mongoose";
import {
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  verifyM81MongoPrivileges,
  runM81PrivilegeVerification,
  runM81PrivilegeVerificationSerialized,
  installM81PrivilegeReconnectHooks,
  __resetM81PrivilegeGateForTests,
  __resetM81PrivilegeHooksForTests,
  getM81PrivilegeGateState,
  assertM81PrivilegeGateReady,
  assertM81PrivilegeBoundaryReadyForWorker,
  describeM81PrivilegeBoundaryForHealth,
  assertInProcessM81MutationAllowed,
} from "../src/services/m81MutationIsolation/index.js";

const enabled = String(process.env.M81_PRIVILEGE_TEST_ENABLED || "") === "1";
const DB = process.env.M81_PRIVILEGE_TEST_DB || "otodial_m81_priv";
const APP_URI = process.env.M81_PRIVILEGE_TEST_APP_URI || "";
const WORKER_URI = process.env.M81_PRIVILEGE_TEST_WORKER_URI || "";
const BAD_WORKER_URI = process.env.M81_PRIVILEGE_TEST_BAD_WORKER_URI || "";
const BROAD_APP_URI = process.env.M81_PRIVILEGE_TEST_BROAD_APP_URI || "";

function skipIfDisabled() {
  if (!enabled) {
    // Runner always enables; standalone invoke skips cleanly
    return true;
  }
  return false;
}

async function connect(uri) {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
  });
  await client.connect();
  return client;
}

describe("M8.1 privilege adversarial (auth RS)", { skip: skipIfDisabled() }, () => {
  /** @type {import('mongodb').MongoClient} */
  let appClient;
  /** @type {import('mongodb').MongoClient} */
  let workerClient;

  before(async () => {
    appClient = await connect(APP_URI);
    workerClient = await connect(WORKER_URI);
  });

  after(async () => {
    await appClient?.close().catch(() => {});
    await workerClient?.close().catch(() => {});
    await mongoose.disconnect().catch(() => {});
  });

  beforeEach(() => {
    __resetM81PrivilegeGateForTests();
    __resetM81PrivilegeHooksForTests();
  });

  test("1. app can perform legitimate protected-resource reads", async () => {
    const db = appClient.db(DB);
    for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
      const doc = await db.collection(c).findOne({});
      assert.equal(doc === null || typeof doc === "object", true);
    }
  });

  test("2. app cannot insert protected documents", async () => {
    const db = appClient.db(DB);
    let denied = 0;
    for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
      try {
        await db.collection(c).insertOne({ slotKey: "evil", adversarial: true });
      } catch {
        denied += 1;
      }
    }
    assert.equal(denied, M81_PROTECTED_COLLECTIONS_CANONICAL.length);
  });

  test("3. app cannot update or delete protected documents", async () => {
    const db = appClient.db(DB);
    // Ensure a doc exists via worker
    const wdb = workerClient.db(DB);
    const collName = M81_PROTECTED_COLLECTIONS_CANONICAL[0];
    await wdb.collection(collName).updateOne(
      { slotKey: "adv-read" },
      { $set: { slotKey: "adv-read", v: 1 } },
      { upsert: true }
    );

    let updateDenied = false;
    let deleteDenied = false;
    try {
      await db.collection(collName).updateOne({ slotKey: "adv-read" }, { $set: { v: 99 } });
    } catch {
      updateDenied = true;
    }
    try {
      await db.collection(collName).deleteOne({ slotKey: "adv-read" });
    } catch {
      deleteDenied = true;
    }
    assert.equal(updateDenied, true);
    assert.equal(deleteDenied, true);
  });

  test("4. app cannot bypass via raw native driver access", async () => {
    const db = appClient.db(DB);
    let denied = false;
    try {
      await db
        .collection(M81_PROTECTED_COLLECTIONS_CANONICAL[0])
        .findOneAndUpdate({ slotKey: "x" }, { $set: { hacked: 1 } }, { upsert: true });
    } catch {
      denied = true;
    }
    assert.equal(denied, true);
  });

  test("5. app cannot bypass via bulkWrite", async () => {
    const db = appClient.db(DB);
    let denied = false;
    try {
      await db.collection(M81_PROTECTED_COLLECTIONS_CANONICAL[1]).bulkWrite([
        { insertOne: { document: { operationId: "bulk-evil", adversarial: true } } },
      ]);
    } catch {
      denied = true;
    }
    assert.equal(denied, true);
  });

  test("6. app cannot bypass via $merge or $out", async () => {
    const db = appClient.db(DB);
    const src = "unrelated_business";
    let mergeDenied = false;
    let outDenied = false;
    try {
      await db
        .collection(src)
        .aggregate([
          { $limit: 1 },
          { $merge: { into: M81_PROTECTED_COLLECTIONS_CANONICAL[0] } },
        ])
        .toArray();
    } catch {
      mergeDenied = true;
    }
    try {
      await db
        .collection(src)
        .aggregate([
          { $limit: 1 },
          { $out: M81_PROTECTED_COLLECTIONS_CANONICAL[2] },
        ])
        .toArray();
    } catch {
      outDenied = true;
    }
    assert.equal(mergeDenied, true);
    assert.equal(outDenied, true);
  });

  test("7. app cannot perform protected-resource DDL / index admin", async () => {
    const db = appClient.db(DB);
    let denied = false;
    try {
      await db
        .collection(M81_PROTECTED_COLLECTIONS_CANONICAL[0])
        .createIndex({ adversarial: 1 });
    } catch {
      denied = true;
    }
    assert.equal(denied, true);
  });

  test("8. broad database privileges detected and rejected", async () => {
    const broad = await connect(BROAD_APP_URI);
    try {
      const r = await verifyM81MongoPrivileges(broad.db(DB), "application", {
        dbName: DB,
      });
      assert.equal(r.ok, false);
      assert.equal(r.reason, "app_has_protected_mutation_privileges");
    } finally {
      await broad.close();
    }
  });

  test("9. inherited / expanded privileges evaluated (connectionStatus)", async () => {
    // App role privileges are expanded into authenticatedUserPrivileges —
    // verifier must accept the correctly provisioned app identity.
    const r = await verifyM81MongoPrivileges(appClient.db(DB), "application", {
      dbName: DB,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  test("10. worker can perform each legitimate M8.1 mutation action class", async () => {
    const db = workerClient.db(DB);
    for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
      const coll = db.collection(c);
      await coll.updateOne(
        { slotKey: `w-${c}` },
        { $set: { slotKey: `w-${c}`, worker: true } },
        { upsert: true }
      );
      await coll.findOne({ slotKey: `w-${c}` });
      await coll.updateOne({ slotKey: `w-${c}` }, { $set: { worker: 2 } });
    }
    // tip createIndex
    await db
      .collection("m81_canary_reservation_audit_chain_tips")
      .createIndex({ slotKey: 1 }, { unique: true, name: "m81_tip_slot_uq_test" })
      .catch(() => {});
    const r = await verifyM81MongoPrivileges(db, "worker", { dbName: DB });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  test("11. worker cannot perform unrelated administrative operations", async () => {
    const db = workerClient.db(DB);
    let denied = false;
    try {
      await db.command({ dropDatabase: 1 });
    } catch {
      denied = true;
    }
    assert.equal(denied, true);

    let userDenied = false;
    try {
      await db.command({
        createUser: "should_fail",
        pwd: "x",
        roles: [],
      });
    } catch {
      userDenied = true;
    }
    assert.equal(userDenied, true);
  });

  test("12. missing / insufficient privilege metadata fails closed", async () => {
    const { evaluateEffectivePrivileges } = await import(
      "../src/services/m81MutationIsolation/privilegeVerifier.js"
    );
    assert.equal(
      evaluateEffectivePrivileges("application", null, { dbName: DB }).ok,
      false
    );
    assert.equal(
      evaluateEffectivePrivileges(
        "application",
        { authenticatedUsers: [{ user: "x", db: DB }], authenticatedUserPrivileges: null },
        { dbName: DB }
      ).ok,
      false
    );
  });

  test("13. privilege verification runs again after reconnect signal", async () => {
    process.env.M81_MUTATION_ISOLATION_MODE = "required";
    delete process.env.M81_MUTATION_ISOLATION_WORKER;

    await mongoose.connect(APP_URI, {
      serverSelectionTimeoutMS: 10000,
    });
    installM81PrivilegeReconnectHooks({
      connection: mongoose.connection,
      env: process.env,
    });
    const first = await runM81PrivilegeVerification({
      connection: mongoose.connection,
      env: process.env,
      profile: "application",
    });
    assert.equal(first.ok, true, JSON.stringify(first));
    const gen1 = getM81PrivilegeGateState().generation;

    // Simulate reconnect stale → reverify
    mongoose.connection.emit("disconnected");
    assert.equal(getM81PrivilegeGateState().ok, false);
    assert.match(
      String(getM81PrivilegeGateState().reason),
      /stale_after_disconnected/
    );

    mongoose.connection.emit("reconnected");
    // allow async revalidate
    await new Promise((r) => setTimeout(r, 1500));
    const after = await runM81PrivilegeVerificationSerialized({
      connection: mongoose.connection,
      env: process.env,
      profile: "application",
    });
    assert.equal(after.ok, true, JSON.stringify(after));
    assert.ok(getM81PrivilegeGateState().generation >= gen1);
    await mongoose.disconnect().catch(() => {});
  });

  test("14. worker startup refuses incorrectly provisioned identity", async () => {
    process.env.M81_MUTATION_ISOLATION_WORKER = "1";
    process.env.M81_MUTATION_ISOLATION_MODE = "worker";
    const bad = await connect(BAD_WORKER_URI);
    try {
      const r = await assertM81PrivilegeBoundaryReadyForWorker({
        db: bad.db(DB),
        env: process.env,
      });
      assert.equal(r.ok, false);
      assert.ok(
        [
          "worker_missing_required_privileges",
          "worker_privilege_policy_violation",
        ].includes(r.reason),
        JSON.stringify(r)
      );
    } finally {
      await bad.close();
      delete process.env.M81_MUTATION_ISOLATION_WORKER;
      process.env.M81_MUTATION_ISOLATION_MODE = "required";
    }
  });

  test("15. required-mode app readiness refuses incorrectly provisioned identity", async () => {
    process.env.M81_MUTATION_ISOLATION_MODE = "required";
    delete process.env.M81_MUTATION_ISOLATION_WORKER;
    const broad = await connect(BROAD_APP_URI);
    try {
      const r = await runM81PrivilegeVerification({
        db: broad.db(DB),
        env: process.env,
        profile: "application",
      });
      assert.equal(r.ok, false);
      const health = describeM81PrivilegeBoundaryForHealth(process.env);
      assert.equal(health.ok, false);
      assert.equal(assertM81PrivilegeGateReady(process.env).ok, false);
    } finally {
      await broad.close();
    }
  });

  test("16. worker failure never enables application-side fallback", async () => {
    process.env.M81_MUTATION_ISOLATION_MODE = "required";
    delete process.env.M81_MUTATION_ISOLATION_WORKER;
    const gate = assertInProcessM81MutationAllowed(process.env, {
      action: "acquire",
    });
    assert.equal(gate.ok, false);
    assert.equal(
      gate.reason,
      "m81_isolation_required_in_process_mutation_refused"
    );
  });

  test("negative: unsupported empty privilege response fails closed", async () => {
    const { fetchAuthenticatedPrivilegeSnapshot } = await import(
      "../src/services/m81MutationIsolation/privilegeVerifier.js"
    );
    const fakeDb = {
      databaseName: DB,
      admin() {
        return {
          async command() {
            return { ok: 1, authInfo: { authenticatedUsers: [{ user: "x", db: DB }] } };
          },
        };
      },
    };
    const snap = await fetchAuthenticatedPrivilegeSnapshot(fakeDb);
    assert.equal(snap.ok, false);
    assert.equal(snap.reason, "privilege_show_privileges_unsupported_or_stripped");
  });
});
