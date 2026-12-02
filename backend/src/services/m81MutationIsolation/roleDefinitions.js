/**
 * Deployment-ready MongoDB role definitions for M8.1 privilege separation.
 *
 * DO NOT execute against Atlas or production from this repository mission.
 * Validate only against disposable local MongoDB with authentication.
 *
 * Application identity: read-only on protected M8.1 collections; may retain
 * broader write access on unrelated business collections via separate roles.
 *
 * Worker identity: collection-scoped find/insert/update/remove/createIndex/
 * createCollection on protected resources only — no user/cluster admin.
 */

import {
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  M81_AUDIT_CHAIN_TIP_COLLECTION,
} from "./protectedResources.js";
import {
  M81_WORKER_REQUIRED_ON_PROTECTED,
  M81_APP_ALLOWED_ON_PROTECTED,
} from "./privilegeActions.js";

export const M81_APP_ROLE_NAME = "otodial_m81_app_reader";
export const M81_WORKER_ROLE_NAME = "otodial_m81_mutation_worker";

export function buildM81AppReaderRolePrivileges(dbName) {
  const db = String(dbName || "").trim();
  if (!db) throw new Error("dbName required");
  return M81_PROTECTED_COLLECTIONS_CANONICAL.map((collection) => ({
    resource: { db, collection },
    actions: [...M81_APP_ALLOWED_ON_PROTECTED],
  }));
}

export function buildM81WorkerRolePrivileges(dbName) {
  const db = String(dbName || "").trim();
  if (!db) throw new Error("dbName required");
  return M81_PROTECTED_COLLECTIONS_CANONICAL.map((collection) => ({
    resource: { db, collection },
    actions: [...M81_WORKER_REQUIRED_ON_PROTECTED, "dropIndex", "listIndexes"],
  }));
}

/**
 * createRole / createUser command documents for a disposable database.
 * Passwords must be supplied by the operator — never hard-code production secrets.
 */
export function buildM81RoleProvisioningCommands({
  dbName,
  appUserName = "otodial_m81_app",
  workerUserName = "otodial_m81_worker",
  appPassword,
  workerPassword,
  /** Optional: unrelated collection the app may still write */
  appUnrelatedWriteCollections = [],
} = {}) {
  const db = String(dbName || "").trim();
  if (!db) throw new Error("dbName required");
  if (!appPassword || !workerPassword) {
    throw new Error("appPassword and workerPassword required for command generation");
  }

  const appPrivileges = buildM81AppReaderRolePrivileges(db);
  for (const collection of appUnrelatedWriteCollections) {
    appPrivileges.push({
      resource: { db, collection: String(collection) },
      actions: ["find", "insert", "update", "remove", "createIndex", "listIndexes"],
    });
  }

  return {
    dbName: db,
    tipCollection: M81_AUDIT_CHAIN_TIP_COLLECTION,
    roles: [
      {
        createRole: M81_APP_ROLE_NAME,
        privileges: appPrivileges,
        roles: [],
      },
      {
        createRole: M81_WORKER_ROLE_NAME,
        privileges: buildM81WorkerRolePrivileges(db),
        roles: [],
      },
    ],
    users: [
      {
        createUser: appUserName,
        pwd: appPassword,
        roles: [{ role: M81_APP_ROLE_NAME, db }],
      },
      {
        createUser: workerUserName,
        pwd: workerPassword,
        roles: [{ role: M81_WORKER_ROLE_NAME, db }],
      },
    ],
    notes: [
      "Provision roles/users BEFORE enabling M81_MUTATION_ISOLATION_MODE=required.",
      "App process receives only the app user credential (MONGODB_URI).",
      "Worker process receives only the worker credential (M81_MUTATION_MONGO_URI).",
      "Never put M81_MUTATION_MONGO_URI in the ordinary app process.",
      "Verify with connectionStatus.showPrivileges before activating required mode.",
      "Do not roll back to MODE=off as a security recovery path.",
      "canCloseM81 remains false until authorized operational verification.",
    ],
  };
}

export function describeM81PermissionMatrices(dbName = "<db>") {
  return {
    application: {
      role: M81_APP_ROLE_NAME,
      collections: Object.fromEntries(
        M81_PROTECTED_COLLECTIONS_CANONICAL.map((c) => [
          c,
          [...M81_APP_ALLOWED_ON_PROTECTED],
        ])
      ),
      mustNotHaveOnProtected: [
        "insert",
        "update",
        "remove",
        "createIndex",
        "dropIndex",
        "createCollection",
        "dropCollection",
        "collMod",
        "bypassDocumentValidation",
      ],
      mustNotHaveBroad: [
        "readWrite on database",
        "readWriteAnyDatabase",
        "dbAdmin",
        "dbOwner",
        "root",
      ],
    },
    worker: {
      role: M81_WORKER_ROLE_NAME,
      collections: Object.fromEntries(
        M81_PROTECTED_COLLECTIONS_CANONICAL.map((c) => [
          c,
          [...M81_WORKER_REQUIRED_ON_PROTECTED, "dropIndex", "listIndexes"],
        ])
      ),
      mustNotHave: [
        "dropDatabase",
        "userAdmin",
        "userAdminAnyDatabase",
        "clusterAdmin",
        "dbAdminAnyDatabase",
        "database-wide readWrite",
      ],
    },
    dbName,
    canCloseM81: false,
  };
}
