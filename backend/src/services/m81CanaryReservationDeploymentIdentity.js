/**
 * M8.1-D31 / D31.1 / D31.2: Deployment / Mongo identity binding for reservation
 * mutation authority.
 *
 * Authoritative inputs (never secrets):
 * - process Mongo URI identity (host/db/scheme/replicaSet redacted)
 * - live mongoose connection: effective database name, topology setName, connection id
 *
 * D31.1: replica-set identity, effective dbName (live preferred), connection lifecycle.
 * D31.2: operation-scoped connection lease; session/model/client binding;
 *        sharded topology refused (not exercised / not supported for reservation TX).
 * Caller-supplied env URI alone must not redefine process deployment identity.
 */

import crypto from "node:crypto";
import mongoose from "mongoose";
import { describeMongoUriIdentity } from "../utils/mongoConnectionIdentity.js";

/** Binding schema version — v1 capabilities must remint. */
export const M81_DEPLOYMENT_BINDING_VERSION = 2;

export const M81_DEPLOYMENT_TOPOLOGY_CLASS = Object.freeze({
  UNBOUND: "unbound",
  UNKNOWN: "unknown",
  STANDALONE: "standalone",
  REPLICA_SET: "replica_set",
  SHARDED: "sharded",
});

/** Short-lived hello() cache keyed by connection object. */
const helloCache = new WeakMap();

function readProcessUri() {
  return String(
    process.env.MONGODB_URI || process.env.M81_FORCE_MONGODB_URI || ""
  ).trim();
}

function liveConnectionDbName(connection = mongoose.connection) {
  if (!connection || connection.readyState !== 1) return null;
  try {
    if (connection.db?.databaseName) return String(connection.db.databaseName);
    if (connection.name) return String(connection.name);
  } catch {
    /* ignore */
  }
  return null;
}

function liveConnectionHostRedacted(connection = mongoose.connection) {
  if (!connection || connection.readyState !== 1) return null;
  try {
    const host = connection.host || connectionClientHost(connection);
    if (!host) return null;
    if (/^localhost$/i.test(host) || /^127\./.test(host) || host === "::1") {
      return host;
    }
    if (host.includes(".")) {
      const parts = host.split(".");
      return `***.${parts.slice(-2).join(".")}`;
    }
    return host.length <= 4 ? "***" : `${host.slice(0, 2)}…`;
  } catch {
    return null;
  }
}

function connectionClientHost(connection) {
  try {
    const client = connection.getClient?.();
    const opt = client?.options;
    const srv = opt?.srvHost;
    if (srv) return String(srv);
    const servers = opt?.hosts || opt?.hostAddrs;
    if (Array.isArray(servers) && servers[0]) {
      return String(servers[0].host || servers[0]);
    }
  } catch {
    /* ignore */
  }
  return null;
}

function liveConnectionId(connection = mongoose.connection) {
  if (!connection) return null;
  try {
    if (connection.id != null) return Number(connection.id);
  } catch {
    /* ignore */
  }
  return null;
}

function getConnectionMongoClient(connection = mongoose.connection) {
  if (!connection) return null;
  try {
    return connection.getClient?.() || null;
  } catch {
    return null;
  }
}

function getSessionMongoClient(session) {
  if (!session) return null;
  try {
    if (session.client) return session.client;
    if (session.clientOptions?.client) return session.clientOptions.client;
  } catch {
    /* ignore */
  }
  return null;
}

function looksLikeMongooseConnection(conn) {
  return Boolean(
    conn &&
      (typeof conn.readyState === "number" ||
        typeof conn.getClient === "function" ||
        typeof conn.startSession === "function")
  );
}

function getModelConnection(model) {
  if (!model) return null;
  try {
    const raw = model.db || model.collection?.conn || null;
    return looksLikeMongooseConnection(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * D33: module-private brand for connection leases. Not Symbol.for — not
 * reconstructible from a well-known string. Still not process isolation:
 * same-process code that calls createMutationConnectionLease can obtain one.
 */
const M81_MUTATION_CONNECTION_LEASE_BRAND = Symbol(
  "m81.mutation.connection.lease"
);

/**
 * Follow-up N1: connection + MongoClient are not enumerable lease fields.
 * WeakMap keeps handles reachable only via branded getters in this module.
 * Same-process callers that can invoke createMutationConnectionLease still
 * obtain authority — this is not process isolation.
 */
const mutationConnectionLeaseInternals = new WeakMap();

export function isBrandedMutationConnectionLease(lease) {
  // Brand Symbol alone is insufficient after object-spread copies; WeakMap
  // presence proves this exact object was minted by createMutationConnectionLease.
  return Boolean(
    lease &&
      typeof lease === "object" &&
      lease[M81_MUTATION_CONNECTION_LEASE_BRAND] === true &&
      mutationConnectionLeaseInternals.has(lease)
  );
}

/** Resolve mongoose Connection bound to a branded lease (null if unbranded). */
export function getMutationConnectionFromLease(lease) {
  if (!isBrandedMutationConnectionLease(lease)) return null;
  return mutationConnectionLeaseInternals.get(lease)?.connection ?? null;
}

/** Resolve MongoClient snapshot bound to a branded lease (null if unbranded). */
export function getMutationClientFromLease(lease) {
  if (!isBrandedMutationConnectionLease(lease)) return null;
  return mutationConnectionLeaseInternals.get(lease)?.client ?? null;
}

/**
 * D31.2: Operation-scoped connection lease — freezes the mongoose Connection
 * object (+ client identity) used for a single mutation TX lifetime.
 * Not a process-global immutable MongoClient; narrowest practical TOCTOU closure.
 *
 * N1: `connection` / `client` are opaque (WeakMap); public lease fields are
 * identity metadata only. Spread/forged copies lose brand + internals.
 */
export function createMutationConnectionLease({
  connection = mongoose.connection,
  deploymentBinding = null,
} = {}) {
  const readyState = connection?.readyState ?? 0;
  const client = readyState === 1 ? getConnectionMongoClient(connection) : null;
  // Only bind connectionId when connected — unbound unit/fake-store paths
  // must not trip "connection_lost" on a never-connected default.
  const connectionId =
    readyState === 1 ? liveConnectionId(connection) : null;
  const dbName = liveConnectionDbName(connection);
  const live = readLiveTopologySync(connection);
  const lease = {
    v: 1,
    connectionId,
    readyStateAtLease: readyState,
    databaseName: dbName,
    setName: live.setName || deploymentBinding?.effectiveReplicaSet || null,
    topologyClass:
      deploymentBinding?.topologyClass ||
      live.topologyClass ||
      M81_DEPLOYMENT_TOPOLOGY_CLASS.UNKNOWN,
    fingerprint: deploymentBinding?.fingerprint || null,
    createdAt: Date.now(),
  };
  // Non-enumerable brand so `{...lease}` cannot forge a branded copy.
  Object.defineProperty(lease, M81_MUTATION_CONNECTION_LEASE_BRAND, {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  mutationConnectionLeaseInternals.set(lease, {
    connection: connection ?? null,
    client: client ?? null,
  });
  return Object.freeze(lease);
}

/**
 * Revalidate lease against live connection, models, and optional session.
 * Fail closed on client/connection/database/topology mismatch.
 */
export function assertMutationConnectionLease(lease, {
  connection = null,
  session = null,
  ReservationModel = null,
  OperationModel = null,
  AuditModel = null,
} = {}) {
  if (!lease || typeof lease !== "object") {
    return { ok: false, reason: "mutation_connection_lease_missing" };
  }
  if (!isBrandedMutationConnectionLease(lease)) {
    return { ok: false, reason: "mutation_connection_lease_unbranded" };
  }
  const leaseConnection = getMutationConnectionFromLease(lease);
  const leaseClient = getMutationClientFromLease(lease);
  const conn = connection || leaseConnection || mongoose.connection;
  if (leaseConnection && conn !== leaseConnection) {
    // Object identity: process replaced mongoose.connection default.
    if (
      lease.connectionId != null &&
      liveConnectionId(conn) != null &&
      Number(lease.connectionId) !== Number(liveConnectionId(conn))
    ) {
      return { ok: false, reason: "mutation_connection_lease_connection_replaced" };
    }
  }
  // Only treat as lost when the lease was taken against a live connection.
  if (
    lease.connectionId != null &&
    lease.readyStateAtLease === 1 &&
    conn?.readyState !== 1
  ) {
    return { ok: false, reason: "mutation_connection_lease_connection_lost" };
  }
  const liveClient = getConnectionMongoClient(conn);
  if (leaseClient && liveClient && leaseClient !== liveClient) {
    return { ok: false, reason: "mutation_connection_lease_client_replaced" };
  }
  if (
    lease.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED ||
    readLiveTopologySync(conn).topologyClass ===
      M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED
  ) {
    return {
      ok: false,
      reason: "deployment_topology_sharded_unsupported",
    };
  }
  if (session) {
    const sessionClient = getSessionMongoClient(session);
    if (leaseClient && sessionClient && leaseClient !== sessionClient) {
      return {
        ok: false,
        reason: "mutation_connection_lease_session_client_mismatch",
      };
    }
    if (liveClient && sessionClient && liveClient !== sessionClient) {
      return {
        ok: false,
        reason: "mutation_session_connection_client_mismatch",
      };
    }
  }
  const models = [ReservationModel, OperationModel, AuditModel].filter(Boolean);
  for (const model of models) {
    const modelConn = getModelConnection(model);
    if (!modelConn) continue;
    if (leaseConnection && modelConn !== leaseConnection) {
      // Distinct Connection objects — fail closed (model rebound).
      return {
        ok: false,
        reason: "mutation_model_connection_mismatch",
      };
    }
    const modelDb =
      modelConn?.db?.databaseName ||
      modelConn?.name ||
      model?.collection?.conn?.name ||
      null;
    if (
      lease.databaseName &&
      modelDb &&
      String(lease.databaseName) !== String(modelDb)
    ) {
      return {
        ok: false,
        reason: "mutation_model_lease_database_mismatch",
      };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Sharded mongos is classified but NOT supported for reservation multi-doc TX
 * architecture (no disposable sharded coverage; identity/session assumptions
 * are replica-set oriented). Refuse before any reservation write.
 */
export function assertReservationTopologySupported(bindingOrTopology) {
  const cls =
    typeof bindingOrTopology === "string"
      ? bindingOrTopology
      : bindingOrTopology?.topologyClass ||
        readLiveTopologySync().topologyClass;
  if (cls === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED) {
    return {
      ok: false,
      reason: "deployment_topology_sharded_unsupported",
    };
  }
  if (cls === M81_DEPLOYMENT_TOPOLOGY_CLASS.STANDALONE) {
    return {
      ok: false,
      reason: "transactions_required_unsupported_topology",
    };
  }
  return { ok: true, reason: null, topologyClass: cls };
}

/**
 * Synchronous live replica-set / topology from driver description (no network).
 */
export function readLiveTopologySync(connection = mongoose.connection) {
  const out = {
    setName: null,
    topologyType: null,
    topologyClass: M81_DEPLOYMENT_TOPOLOGY_CLASS.UNKNOWN,
  };
  if (!connection || connection.readyState !== 1) {
    out.topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.UNBOUND;
    return out;
  }
  try {
    const client = connection.getClient?.();
    const desc =
      client?.topology?.description ||
      client?.topology?.s?.description ||
      null;
    const type = desc?.type != null ? String(desc.type) : null;
    out.topologyType = type;
    const setName =
      (desc?.setName != null && String(desc.setName)) ||
      (client?.options?.replicaSet != null &&
        String(client.options.replicaSet)) ||
      null;
    out.setName = setName || null;

    const cached = helloCache.get(connection);
    if (!out.setName && cached?.setName) {
      out.setName = String(cached.setName);
    }

    if (
      type === "Single" ||
      (type === "LoadBalanced" && !out.setName) ||
      (type === "Unknown" && !out.setName && !client?.options?.replicaSet)
    ) {
      // Single with no setName ⇒ standalone. Unknown without RS hint stays unknown.
      if (type === "Single") {
        out.topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.STANDALONE;
      }
    }
    if (
      out.setName ||
      (type && /ReplicaSet/i.test(type)) ||
      client?.options?.replicaSet
    ) {
      out.topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET;
    } else if (type && /Sharded/i.test(type)) {
      out.topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED;
    } else if (type === "Single") {
      out.topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.STANDALONE;
    }
  } catch {
    /* leave unknown */
  }
  return out;
}

/**
 * Authoritative hello() refresh. Caches setName on the connection WeakMap.
 */
export async function refreshLiveTopologyFromHello(
  connection = mongoose.connection
) {
  if (!connection || connection.readyState !== 1 || !connection.db) {
    return {
      ok: false,
      reason: "deployment_connection_not_ready",
      setName: null,
      topologyClass: M81_DEPLOYMENT_TOPOLOGY_CLASS.UNBOUND,
    };
  }
  try {
    const hello = await connection.db.admin().command({ hello: 1 });
    const setName = hello?.setName != null ? String(hello.setName) : null;
    let topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.UNKNOWN;
    if (setName) topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET;
    else if (hello?.msg === "isdbgrid")
      topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED;
    else if (hello?.isWritablePrimary != null || hello?.ismaster != null) {
      // Standalone hello has no setName.
      topologyClass = M81_DEPLOYMENT_TOPOLOGY_CLASS.STANDALONE;
    }
    helloCache.set(connection, {
      setName,
      topologyClass,
      at: Date.now(),
    });
    return { ok: true, reason: null, setName, topologyClass, helloOk: true };
  } catch (err) {
    return {
      ok: false,
      reason: "deployment_hello_probe_failed",
      setName: null,
      topologyClass: M81_DEPLOYMENT_TOPOLOGY_CLASS.UNKNOWN,
      detail: String(err?.message || err).slice(0, 120),
    };
  }
}

function classifyTopology({ uriReplicaSet, live }) {
  if (live.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET) {
    return M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET;
  }
  if (live.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED) {
    return M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED;
  }
  if (live.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.STANDALONE) {
    return M81_DEPLOYMENT_TOPOLOGY_CLASS.STANDALONE;
  }
  if (uriReplicaSet) return M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET;
  if (live.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.UNBOUND) {
    return M81_DEPLOYMENT_TOPOLOGY_CLASS.UNBOUND;
  }
  return M81_DEPLOYMENT_TOPOLOGY_CLASS.UNKNOWN;
}

/**
 * Effective database: live connection wins when connected; else URI path db.
 */
export function resolveEffectiveDatabaseName({
  uriDatabaseName = null,
  liveDbName = null,
} = {}) {
  if (liveDbName) return String(liveDbName);
  if (uriDatabaseName) return String(uriDatabaseName);
  return null;
}

export function snapshotReservationDeploymentIdentity({
  connection = mongoose.connection,
} = {}) {
  const processUri = readProcessUri();
  const uriIdentity = describeMongoUriIdentity(
    processUri,
    "m81_reservation_deployment"
  );
  const liveDbName = liveConnectionDbName(connection);
  const liveHostRedacted = liveConnectionHostRedacted(connection);
  const liveReadyState = connection?.readyState ?? 0;
  const connectionId = liveReadyState === 1 ? liveConnectionId(connection) : null;
  const live = readLiveTopologySync(connection);
  const uriReplicaSet = uriIdentity.replicaSet || null;
  const liveReplicaSet = live.setName || null;
  const topologyClass = classifyTopology({ uriReplicaSet, live });
  const effectiveDatabaseName = resolveEffectiveDatabaseName({
    uriDatabaseName: uriIdentity.databaseName,
    liveDbName,
  });
  // Prefer live setName; fall back to URI replicaSet (stable across discovery).
  const effectiveReplicaSet = liveReplicaSet || uriReplicaSet || null;

  let indeterminate = false;
  const findings = [];

  // URI db vs live mongoose db disagreement.
  if (
    uriIdentity.databaseName &&
    liveDbName &&
    String(uriIdentity.databaseName) !== String(liveDbName)
  ) {
    indeterminate = true;
    findings.push("uri_live_db_mismatch");
  }

  // URI replicaSet vs live setName disagreement.
  if (
    uriReplicaSet &&
    liveReplicaSet &&
    String(uriReplicaSet) !== String(liveReplicaSet)
  ) {
    indeterminate = true;
    findings.push("uri_live_replica_set_mismatch");
  }

  const unbound =
    !uriIdentity.configured &&
    !liveDbName &&
    liveReadyState !== 1;

  // Fingerprint uses *effective* identity only — discovering live setName/dbName
  // that matches URI must not invalidate a capability minted before discovery.
  const fingerprint = crypto
    .createHash("sha256")
    .update(
      [
        "v2",
        uriIdentity.scheme || "",
        uriIdentity.hostRedacted || liveHostRedacted || "",
        effectiveDatabaseName || "",
        effectiveReplicaSet || "",
        topologyClass || "",
        connectionId != null ? String(connectionId) : "",
        unbound ? "unbound" : "bound",
      ].join("|")
    )
    .digest("hex")
    .slice(0, 32);

  return Object.freeze({
    v: M81_DEPLOYMENT_BINDING_VERSION,
    unbound,
    indeterminate,
    findings: Object.freeze([...findings]),
    fingerprint,
    uriScheme: uriIdentity.scheme,
    uriHostRedacted: uriIdentity.hostRedacted,
    uriDatabaseName: uriIdentity.databaseName,
    uriReplicaSet,
    effectiveDatabaseName,
    effectiveReplicaSet,
    liveDbName,
    liveHostRedacted,
    liveReplicaSet,
    topologyClass,
    topologyType: live.topologyType,
    connectionId,
    liveReadyState,
    mintedAt: Date.now(),
  });
}

/**
 * Bind at mint time. Refuses when process URI and live connection already disagree.
 */
export function mintReservationDeploymentBinding(opts = {}) {
  const snap = snapshotReservationDeploymentIdentity(opts);
  if (snap.indeterminate) {
    return {
      ok: false,
      reason: snap.findings.includes("uri_live_replica_set_mismatch")
        ? "deployment_identity_uri_live_replica_set_mismatch"
        : "deployment_identity_uri_live_db_mismatch",
      binding: null,
      findings: snap.findings,
    };
  }
  return {
    ok: true,
    reason: null,
    binding: snap,
  };
}

/**
 * Model / session / connection consistency for mutation paths.
 * Never mutates; fail closed on mismatch.
 */
export function assertMutationConnectionIdentity({
  deploymentBinding = null,
  ReservationModel = null,
  OperationModel = null,
  AuditModel = null,
  session = null,
  connection = mongoose.connection,
  connectionLease = null,
} = {}) {
  if (!deploymentBinding) {
    return { ok: false, reason: "deployment_binding_missing" };
  }

  const topo = assertReservationTopologySupported(deploymentBinding);
  if (!topo.ok) return topo;

  if (connectionLease) {
    const leaseOk = assertMutationConnectionLease(connectionLease, {
      connection,
      session,
      ReservationModel,
      OperationModel,
      AuditModel,
    });
    if (!leaseOk.ok) return leaseOk;
  }

  const models = [ReservationModel, OperationModel, AuditModel].filter(
    Boolean
  );
  const dbNames = [];
  const modelConns = [];
  for (const model of models) {
    try {
      const modelConn = getModelConnection(model);
      if (modelConn) modelConns.push(modelConn);
      const db =
        modelConn?.db?.databaseName ||
        modelConn?.name ||
        model?.db?.databaseName ||
        model?.db?.name ||
        model?.collection?.conn?.name ||
        null;
      if (db) dbNames.push(String(db));
      // Distinct Connection object from the leased/default connection → refuse.
      if (
        modelConn &&
        connection &&
        modelConn !== connection &&
        connection?.readyState === 1
      ) {
        return { ok: false, reason: "mutation_model_connection_mismatch" };
      }
    } catch {
      /* ignore unreadable model */
    }
  }
  // Models must share one Connection object when multiple are provided.
  const uniqueConns = [...new Set(modelConns)];
  if (uniqueConns.length > 1) {
    return { ok: false, reason: "mutation_models_connection_divergence" };
  }
  const uniqueDbs = [...new Set(dbNames)];
  if (uniqueDbs.length > 1) {
    return { ok: false, reason: "deployment_model_database_mismatch" };
  }
  if (
    uniqueDbs.length === 1 &&
    deploymentBinding.effectiveDatabaseName &&
    String(uniqueDbs[0]) !== String(deploymentBinding.effectiveDatabaseName) &&
    connection?.readyState === 1
  ) {
    return {
      ok: false,
      reason: "deployment_model_effective_db_mismatch",
    };
  }

  if (session && connection?.readyState === 1) {
    try {
      const connClient = getConnectionMongoClient(connection);
      const sessionClient = getSessionMongoClient(session);
      if (connClient && sessionClient && connClient !== sessionClient) {
        return {
          ok: false,
          reason: "mutation_session_connection_client_mismatch",
        };
      }
      const sessionDb =
        session?.client?.db?.()?.databaseName ||
        session?.clientOptions?.dbName ||
        null;
      if (
        sessionDb &&
        deploymentBinding.effectiveDatabaseName &&
        String(sessionDb) !== String(deploymentBinding.effectiveDatabaseName)
      ) {
        return {
          ok: false,
          reason: "deployment_session_database_mismatch",
        };
      }
    } catch {
      /* session introspection unavailable — rely on deployment fingerprint */
    }
  }

  return { ok: true, reason: null };
}

/**
 * Revalidate at authorize / TX retry. Fail closed on drift or indeterminacy.
 */
export function assertReservationDeploymentIdentityValid(
  binding,
  { connection = mongoose.connection, requireLiveReplicaSet = false } = {}
) {
  if (!binding || typeof binding !== "object") {
    return { ok: false, reason: "deployment_binding_missing" };
  }
  if (Number(binding.v) !== M81_DEPLOYMENT_BINDING_VERSION) {
    return { ok: false, reason: "deployment_binding_version_outdated" };
  }

  const topoRefuse = assertReservationTopologySupported(binding);
  if (!topoRefuse.ok) return topoRefuse;

  const now = snapshotReservationDeploymentIdentity({ connection });
  if (
    now.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED ||
    binding.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED
  ) {
    return {
      ok: false,
      reason: "deployment_topology_sharded_unsupported",
    };
  }
  if (now.indeterminate) {
    return {
      ok: false,
      reason: now.findings.includes("uri_live_replica_set_mismatch")
        ? "deployment_identity_uri_live_replica_set_mismatch"
        : "deployment_identity_indeterminate",
      findings: now.findings,
    };
  }

  if (binding.unbound && now.unbound) {
    return { ok: true, reason: null };
  }
  if (Boolean(binding.unbound) !== Boolean(now.unbound)) {
    return {
      ok: false,
      reason: binding.unbound
        ? "deployment_binding_unbound_to_configured"
        : "deployment_binding_configured_to_unbound",
    };
  }

  // Bound to a live connection that dropped — fail closed for mutation.
  // (Reconnect with a new mongoose connection.id but same effective DB/RS/host
  // is allowed below — elections must not invalidate in-flight capabilities.)
  if (
    binding.connectionId != null &&
    binding.liveReadyState === 1 &&
    now.liveReadyState !== 1
  ) {
    return { ok: false, reason: "deployment_binding_connection_lost" };
  }

  // Connection object replacement is drift only when effective identity also moves.
  if (
    binding.connectionId != null &&
    now.liveReadyState === 1 &&
    now.connectionId != null &&
    Number(binding.connectionId) !== Number(now.connectionId)
  ) {
    const sameEffective =
      String(binding.effectiveDatabaseName || "") ===
        String(now.effectiveDatabaseName || "") &&
      String(
        binding.effectiveReplicaSet ||
          binding.uriReplicaSet ||
          binding.liveReplicaSet ||
          ""
      ) ===
        String(
          now.effectiveReplicaSet || now.uriReplicaSet || now.liveReplicaSet || ""
        ) &&
      String(binding.uriHostRedacted || binding.liveHostRedacted || "") ===
        String(now.uriHostRedacted || now.liveHostRedacted || "");
    if (!sameEffective) {
      return { ok: false, reason: "deployment_binding_connection_replaced" };
    }
  }

  const boundRs =
    binding.effectiveReplicaSet ||
    binding.liveReplicaSet ||
    binding.uriReplicaSet ||
    null;
  const nowRs =
    now.effectiveReplicaSet || now.liveReplicaSet || now.uriReplicaSet || null;

  // Replica-set identity: once known, must remain stable (URI↔live mismatch already indeterminate).
  if (boundRs && nowRs && String(boundRs) !== String(nowRs)) {
    return { ok: false, reason: "deployment_binding_replica_set_drift" };
  }

  // Effective database drift.
  if (
    binding.effectiveDatabaseName &&
    now.effectiveDatabaseName &&
    String(binding.effectiveDatabaseName) !== String(now.effectiveDatabaseName)
  ) {
    return { ok: false, reason: "deployment_binding_effective_db_drift" };
  }

  if (
    requireLiveReplicaSet &&
    now.liveReadyState === 1 &&
    (binding.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET ||
      now.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.REPLICA_SET) &&
    !nowRs
  ) {
    return {
      ok: false,
      reason: "deployment_replica_set_identity_unknown",
    };
  }

  if (String(binding.fingerprint) !== String(now.fingerprint)) {
    // Allow enrichment-only when effective identity is unchanged (live_* discovery).
    const boundHost =
      binding.uriHostRedacted || binding.liveHostRedacted || "";
    const nowHost = now.uriHostRedacted || now.liveHostRedacted || "";
    const enrichmentOk =
      String(binding.effectiveDatabaseName || "") ===
        String(now.effectiveDatabaseName || "") &&
      String(boundRs || "") === String(nowRs || "") &&
      String(boundHost) === String(nowHost) &&
      String(binding.topologyClass || "") === String(now.topologyClass || "") &&
      (binding.connectionId == null ||
        now.connectionId == null ||
        Number(binding.connectionId) === Number(now.connectionId)) &&
      Boolean(binding.unbound) === Boolean(now.unbound);
    if (!enrichmentOk) {
      return { ok: false, reason: "deployment_binding_identity_drift" };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Async assert used by the TX layer: refresh hello() then validate.
 */
export async function assertReservationDeploymentIdentityValidAsync(
  binding,
  {
    connection = mongoose.connection,
    requireLiveReplicaSet = true,
    models = null,
    session = null,
    connectionLease = null,
  } = {}
) {
  // Best-effort hello(); never fail the assert solely because election/stepdown
  // made admin.hello temporarily unavailable when URI already declares replicaSet.
  if (connection?.readyState === 1) {
    await refreshLiveTopologyFromHello(connection).catch(() => null);
  }
  const uriRs =
    binding?.uriReplicaSet ||
    binding?.effectiveReplicaSet ||
    null;
  const base = assertReservationDeploymentIdentityValid(binding, {
    connection,
    // Only demand live setName when URI did not already bind replica-set identity.
    requireLiveReplicaSet:
      requireLiveReplicaSet && connection?.readyState === 1 && !uriRs,
  });
  if (!base.ok) return base;
  if (connectionLease) {
    const leaseOk = assertMutationConnectionLease(connectionLease, {
      connection,
      session,
      ReservationModel: models?.ReservationModel,
      OperationModel: models?.OperationModel,
      AuditModel: models?.AuditModel,
    });
    if (!leaseOk.ok) return leaseOk;
  }
  if (models) {
    const m = assertMutationConnectionIdentity({
      deploymentBinding: binding,
      ReservationModel: models.ReservationModel,
      OperationModel: models.OperationModel,
      AuditModel: models.AuditModel,
      session,
      connection,
      connectionLease,
    });
    if (!m.ok) return m;
  }
  return { ok: true, reason: null };
}
