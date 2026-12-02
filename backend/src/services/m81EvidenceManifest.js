/**
 * M8.1-D10: Operational evidence integrity & canary readiness evidence pipeline.
 *
 * Strictly read-only. Never mutates reservations, journals, audits, credentials,
 * provider state, or production data. Never authorizes canary execution.
 *
 * Reuses D1 freshness (`assessProviderInventoryEvidence`) and
 * `buildCanaryEvidenceFingerprint` without changing their algorithms.
 */

import crypto from "node:crypto";
import {
  assessProviderInventoryEvidence,
  buildCanaryEvidenceFingerprint,
  resolveInventoryMaxAgeMs,
  M81_INVENTORY_FUTURE_SKEW_MS,
} from "./m81CanaryGate.js";
import { isCanaryExecutionEnabled } from "./m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../utils/mongoConnectionIdentity.js";
import { isInboundCallControlDeliveryEnabled } from "./inboundCallControlDeliveryService.js";
import {
  verifyEvidenceProvenance,
  applyProvenanceToEvidenceEntry,
  buildProvenanceManifestSummary,
} from "./m81EvidenceProvenance.js";
// D14 trust policy is passed through verifyEvidenceProvenance inputs only.

export const M81_EVIDENCE_MANIFEST_VERSION = "m81-d10-v1";

/**
 * D10 evidence verification statuses (extend existing criterion language).
 * Compatible with pass/fail/unverified/unknown where mapped.
 */
export const M81_EVIDENCE_STATUSES = Object.freeze([
  "verified",
  "unverified",
  "missing",
  "stale",
  "incomplete",
  "invalid",
  "contradictory",
  "not_applicable",
]);

/** @typedef {(typeof M81_EVIDENCE_STATUSES)[number]} M81EvidenceStatus */

export const M81_EVIDENCE_SOURCES = Object.freeze([
  "code_derived",
  "fixture_derived",
  "manually_supplied",
  "provider_derived",
  "application_mongo",
  "operator_attestation",
  "absent",
]);

export const M81_EVIDENCE_NODE_IDS = Object.freeze([
  "environment_identity",
  "local_config",
  "delivery_path_contract",
  "provider_inventory",
  "application_ownership",
  "per_user_credential",
  "inbound_call_control",
  "media_isolation_tenant_ab",
  "reservation_control_surface",
  "canary_execution_gate",
]);

/** Dependency edges: child → required parents (must not pass if parent fails). */
export const M81_EVIDENCE_DEPENDENCY_GRAPH = Object.freeze({
  environment_identity: [],
  local_config: ["environment_identity"],
  delivery_path_contract: ["local_config"],
  provider_inventory: ["environment_identity", "local_config"],
  application_ownership: ["local_config"],
  per_user_credential: ["application_ownership", "local_config"],
  inbound_call_control: [
    "provider_inventory",
    "application_ownership",
    "per_user_credential",
    "delivery_path_contract",
  ],
  media_isolation_tenant_ab: ["inbound_call_control", "provider_inventory"],
  reservation_control_surface: ["local_config"],
  canary_execution_gate: [
    "inbound_call_control",
    "media_isolation_tenant_ab",
    "reservation_control_surface",
  ],
});

const MARKER_SECRET_KEYS = [
  "ownerToken",
  "ownerTokenHash",
  "ownerTokenCurrent",
  "sipPassword",
  "password",
  "apiKey",
  "api_key",
  "authorization",
  "accessToken",
  "access_token",
  "privateKey",
  "private_key",
  "TELNYX_API_KEY",
  "secret",
];

function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
}

export function hashEvidencePayload(payload) {
  return crypto
    .createHash("sha256")
    .update(stableStringify(payload))
    .digest("hex");
}

/**
 * Strip secrets from arbitrary objects for diagnostics.
 * Allowlisted fields only on evidence entries; this is a deep scrubber for dumps.
 */
export function redactEvidenceSecrets(input, depth = 0) {
  if (depth > 12) return "[truncated]";
  if (input == null) return input;
  if (typeof input === "string") {
    // Never echo long hex-looking secrets in error paths.
    if (/^[a-f0-9]{48,}$/i.test(input)) return "[redacted_hex]";
    return input;
  }
  if (typeof input !== "object") return input;
  if (Array.isArray(input)) {
    return input.map((v) => redactEvidenceSecrets(v, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (MARKER_SECRET_KEYS.some((s) => k.toLowerCase().includes(s.toLowerCase()))) {
      out[k] = "[redacted]";
      continue;
    }
    if (/token|password|secret|apikey|authorization/i.test(k) && typeof v === "string") {
      out[k] = "[redacted]";
      continue;
    }
    out[k] = redactEvidenceSecrets(v, depth + 1);
  }
  return out;
}

/**
 * Environment safety for evidence collection.
 * Fail closed on Atlas/production patterns and ambiguous URI.
 */
export function assessEvidenceEnvironmentSafety({
  mongoUri = process.env.MONGODB_URI,
  sourceHint = process.env.M81_MONGO_URI_SOURCE || null,
  evidenceMode = process.env.M81_EVIDENCE_MODE,
  allowNonLocal = String(process.env.M81_ALLOW_NONLOCAL_EVIDENCE || "") === "1",
  redisUrl = process.env.REDIS_URL || process.env.REDIS_URI || null,
} = {}) {
  const blockers = [];
  const mode = String(evidenceMode || "").trim().toLowerCase();
  if (!mode || !["read", "readonly", "evidence", "1", "true"].includes(mode)) {
    blockers.push("evidence_mode_required");
  }

  const identity = describeMongoUriIdentity(mongoUri, sourceHint);
  if (!identity.configured) {
    blockers.push("mongodb_uri_missing");
  } else {
    if (identity.scheme === "mongodb+srv") {
      blockers.push("mongodb_atlas_srv_rejected");
    }
    if (/atlas|mongodb\.net|amazonaws\.com|azure|gcp/i.test(String(identity.hostRedacted || ""))) {
      blockers.push("mongodb_cloud_host_rejected");
    }
    if (!identity.looksLocal && !allowNonLocal) {
      blockers.push("mongodb_not_local");
    }
    if (!identity.databaseName) {
      blockers.push("mongodb_database_ambiguous");
    }
  }

  if (redisUrl && /redis|upstash|cloud|prod/i.test(String(redisUrl)) && !/127\.0\.0\.1|localhost/i.test(String(redisUrl))) {
    blockers.push("shared_redis_rejected");
  }

  return {
    ok: blockers.length === 0,
    blockers,
    identity: {
      configured: identity.configured,
      scheme: identity.scheme,
      hostRedacted: identity.hostRedacted,
      databaseName: identity.databaseName,
      looksLocal: identity.looksLocal,
      sourceHint: identity.sourceHint,
    },
    evidenceMode: mode || null,
    readOnly: true,
    canaryExecutionAllowed: false,
    m81Status: "CRITICAL_OPEN",
  };
}

/**
 * Classify provider inventory into a D10 evidence entry (reuses D1 assessor).
 */
export function classifyProviderInventoryEvidence(providerFetch, opts = {}) {
  const now = opts.now || new Date().toISOString();
  const env = opts.env || process.env;
  const assessed = assessProviderInventoryEvidence(providerFetch, { now, env });
  const required = opts.required !== false;

  let status = "verified";
  let reason = null;

  if (!providerFetch || typeof providerFetch !== "object") {
    status = "missing";
    reason = "provider_inventory_missing";
  } else if (assessed.blockers?.includes("provider_inventory_timestamp_missing")) {
    status = "invalid";
    reason = "provider_inventory_timestamp_missing";
  } else if (assessed.blockers?.includes("provider_inventory_timestamp_invalid")) {
    status = "invalid";
    reason = "provider_inventory_timestamp_invalid";
  } else if (assessed.blockers?.includes("provider_inventory_timestamp_future")) {
    status = "invalid";
    reason = "provider_inventory_timestamp_future";
  } else if (assessed.blockers?.includes("provider_inventory_stale")) {
    status = "stale";
    reason = "provider_inventory_stale";
  } else if (assessed.blockers?.includes("provider_inventory_incomplete")) {
    status = "incomplete";
    reason = "provider_inventory_incomplete";
  } else if (
    assessed.blockers?.some((b) =>
      /unavailable|not_enabled|api_error|scope|max_age_config/i.test(b)
    )
  ) {
    status = assessed.blockers.includes("provider_inventory_not_enabled")
      ? "missing"
      : "invalid";
    reason = assessed.blockers[0];
  } else if (!assessed.ok) {
    status = "invalid";
    reason = assessed.blockers?.[0] || "provider_inventory_invalid";
  }

  const rows = Array.isArray(providerFetch?.rows) ? providerFetch.rows : [];
  const ids = rows
    .map((r) => String(r?.id || r?.providerPhoneNumberId || ""))
    .filter(Boolean);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length) {
    status = "contradictory";
    reason = "provider_inventory_duplicate_resource_ids";
  }

  const source =
    providerFetch?.evidenceSource === "fixture" || opts.fixtureDerived
      ? "fixture_derived"
      : providerFetch?.evidenceSource === "snapshot" ||
          providerFetch?.evidenceSource === "manual"
        ? "manually_supplied"
        : providerFetch?.ok === true
          ? "provider_derived"
          : "absent";

  const fingerprint = hashEvidencePayload({
    kind: "provider_inventory",
    fetchedAt: providerFetch?.fetchedAt || null,
    accountScope: providerFetch?.accountScope || null,
    complete: Boolean(assessed.complete),
    rowCount: rows.length,
    resourceIds: [...new Set(ids)].sort(),
    maxAgeMs: assessed.maxAgeMs,
  });

  return {
    evidenceType: "provider_inventory",
    evidenceSource: source,
    collectionMethod: opts.collectionMethod || "injected_or_snapshot",
    evidenceScope: {
      accountScope: providerFetch?.accountScope || null,
      expectedScope: env.M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE || null,
    },
    environmentIdentity: opts.environmentIdentity || null,
    capturedAt: providerFetch?.fetchedAt || null,
    lastVerifiedAt: now,
    freshnessDeadline:
      assessed.fetchedAt && assessed.maxAgeMs != null
        ? new Date(Date.parse(String(assessed.fetchedAt)) + assessed.maxAgeMs).toISOString()
        : null,
    completenessStatus: assessed.complete ? "complete" : "incomplete",
    integrityValidationStatus: assessed.ok && status === "verified" ? "pass" : "fail",
    evidenceFingerprint: fingerprint,
    sourceRecordCounts: { rows: rows.length, duplicateResourceIds: dupes.length },
    required,
    verificationResult: status,
    reasonUnavailable: status === "verified" ? null : reason,
    assessedBlockers: assessed.blockers || [],
    canaryEvidenceFingerprintCompatible: true,
    note: "Uses D1 assessProviderInventoryEvidence; does not invent provider rows",
  };
}

/**
 * Detect contradictions across provider rows and application candidates.
 * Never resolves by arbitrary source priority — reports both sides.
 */
export function detectEvidenceContradictions({
  providerRows = [],
  applicationRows = [],
  credentialRows = [],
  env = process.env,
  providerSnapshotMeta = null,
  claimsVerified = false,
} = {}) {
  const contradictions = [];

  const expectedCredConn = String(env.TELNYX_CONNECTION_ID || "").trim();
  const expectedInbound = String(env.TELNYX_INBOUND_CONNECTION_ID || "").trim();

  for (const app of applicationRows || []) {
    const appId = String(app.applicationPhoneNumberId || app._id || "");
    const providerId = String(
      app.providerPhoneNumberId || app.telnyxPhoneNumberId || ""
    );
    const match = (providerRows || []).find(
      (p) =>
        String(p.id || p.providerPhoneNumberId || "") === providerId ||
        String(p.phone_number || p.e164 || "") === String(app.e164 || app.phoneNumber || "")
    );

    if (providerId && match) {
      const matchId = String(match.id || match.providerPhoneNumberId || "");
      if (matchId && providerId && matchId !== providerId) {
        contradictions.push({
          id: "resource_id_conflict",
          resource: appId || providerId,
          left: { source: "application", providerPhoneNumberId: providerId },
          right: { source: "provider", providerPhoneNumberId: matchId },
          remediation:
            "Reconcile application telnyxPhoneNumberId with provider phone_numbers.id — do not invent either side",
        });
      }

      const pClass = String(
        match.providerClassification ||
          match.classification ||
          (match.connection_id === expectedInbound
            ? "call_control"
            : match.connection_id === expectedCredConn
              ? "credential_connection"
              : "unknown")
      );
      const aClass = String(app.providerClassification || app.expectedClassification || "");
      if (
        aClass &&
        pClass &&
        aClass !== pClass &&
        aClass !== "unknown" &&
        pClass !== "unknown"
      ) {
        contradictions.push({
          id: "connection_classification_mismatch",
          resource: appId || providerId,
          left: { source: "application", classification: aClass },
          right: { source: "provider", classification: pClass },
          remediation:
            "Provider connection_id and application expected routing disagree — inventory both; do not auto-rebind",
        });
      }

      const appOwner = String(app.ownerUserId || app.userId || "");
      const provOwner = String(match.ownerUserId || match.applicationOwnerId || "");
      if (appOwner && provOwner && appOwner !== provOwner) {
        contradictions.push({
          id: "owner_mismatch",
          resource: appId || providerId,
          left: { source: "application", ownerUserIdRedacted: redactShort(appOwner) },
          right: { source: "provider_or_join", ownerUserIdRedacted: redactShort(provOwner) },
          remediation: "Ownership conflict — resolve before any canary consideration",
        });
      }
    }

    if (
      app.providerClassification === "call_control" &&
      app.applicationSaysCredentialConnection === true
    ) {
      contradictions.push({
        id: "call_control_vs_credential_connection",
        resource: appId,
        left: { source: "provider_classification", value: "call_control" },
        right: { source: "application", value: "credential_connection" },
        remediation: "Remove shared Credential Connection inbound assumption; Call Control is required",
      });
    }
  }

  for (const cred of credentialRows || []) {
    const status = String(cred.status || "").toLowerCase();
    const ownerActive = cred.ownerStatus == null ? null : String(cred.ownerStatus);
    if (status === "ready" && ownerActive && /disabled|inactive|suspended/i.test(ownerActive)) {
      contradictions.push({
        id: "credential_ready_owner_disabled",
        resource: redactShort(cred.userId || cred.ownerUserId),
        left: { source: "credential", status: "ready" },
        right: { source: "user", ownerStatus: ownerActive },
        remediation: "Disable/ignore ready credential for inactive owner — do not provision",
      });
    }
    if (
      expectedCredConn &&
      cred.connectionId &&
      String(cred.connectionId) !== expectedCredConn
    ) {
      contradictions.push({
        id: "credential_connection_mismatch",
        resource: redactShort(cred.userId || cred.ownerUserId),
        left: { source: "credential", connectionIdRedacted: redactShort(cred.connectionId) },
        right: {
          source: "env.TELNYX_CONNECTION_ID",
          connectionIdRedacted: redactShort(expectedCredConn),
        },
        remediation: "Credential connection must match TELNYX_CONNECTION_ID — no auto-rotate",
      });
    }
    const sip = String(cred.sipUsername || "");
    if (sip && (/shared|legacy|common/i.test(sip) || sip === String(env.TELNYX_SIP_USERNAME || ""))) {
      contradictions.push({
        id: "shared_or_malformed_sip_username",
        resource: redactShort(cred.userId),
        left: { source: "credential", sipUsernameRedacted: redactShort(sip) },
        right: { source: "policy", rule: "per_user_gencred_only" },
        remediation: "Shared SIP username is forbidden for tenant isolation evidence",
      });
    }
  }

  // Snapshot completeness contradiction
  if (
    providerSnapshotMeta?.claimsComplete === true &&
    providerSnapshotMeta?.paginationComplete === false
  ) {
    contradictions.push({
      id: "completeness_claim_contradiction",
      resource: "provider_inventory",
      left: { source: "snapshot.complete", value: true },
      right: { source: "pagination.complete", value: false },
      remediation: "Treat inventory as incomplete; re-collect full pagination",
    });
  }

  // Verified-without-source contradiction
  if (claimsVerified === true && !(providerRows || []).length) {
    contradictions.push({
      id: "verified_without_source",
      resource: "provider_inventory",
      left: { source: "claim", value: "verified" },
      right: { source: "rows", value: "absent" },
      remediation: "Cannot mark verified without source records",
    });
  }

  return {
    ok: contradictions.length === 0,
    contradictionCount: contradictions.length,
    contradictions,
  };
}

function redactShort(raw) {
  const s = String(raw || "");
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

/**
 * Tenant A/B isolation evidence checklist — contract only, never executes.
 */
export function buildTenantABIsolationEvidenceChecklist(input = {}) {
  const items = [
    {
      id: "tenant_a_identity_distinct",
      category: "code_and_db",
      required: true,
      description: "Tenant A user id and expected telephony identity are independently identified",
      status: input.tenantAIdentified === true ? "verified" : "missing",
    },
    {
      id: "tenant_b_identity_distinct",
      category: "code_and_db",
      required: true,
      description: "Tenant B user id and expected telephony identity are independently identified",
      status: input.tenantBIdentified === true ? "verified" : "missing",
    },
    {
      id: "distinct_telephony_identities",
      category: "credential_ownership",
      required: true,
      description: "A and B have distinct per-user credential SIP identities (not shared)",
      status: input.distinctCredentials === true ? "verified" : "unverified",
    },
    {
      id: "provider_assignment_a",
      category: "provider_assignment",
      required: true,
      description: "Provider inventory shows A's DID on Call Control with matching resource id",
      status: input.providerAssignmentA === true ? "verified" : "unverified",
    },
    {
      id: "provider_assignment_b",
      category: "provider_assignment",
      required: true,
      description: "Provider inventory shows B's DID on Call Control with matching resource id",
      status: input.providerAssignmentB === true ? "verified" : "unverified",
    },
    {
      id: "code_level_isolation_checks",
      category: "code_derived",
      required: true,
      description: "Static/unit delivery isolation checks exist (not media proof)",
      status: input.codeIsolationChecks === true ? "verified" : "unverified",
      note: "Code tests alone NEVER satisfy media isolation",
    },
    {
      id: "sandbox_a_inbound_routes_to_a",
      category: "sandbox_execution",
      required: true,
      description: "Sandbox: Tenant A inbound call routes only to A's SIP identity",
      status: input.sandboxAToA === true ? "unverified" : "missing",
      note: "Operator attestation required; this pipeline never executes the call",
    },
    {
      id: "sandbox_b_inbound_routes_to_b",
      category: "sandbox_execution",
      required: true,
      description: "Sandbox: Tenant B inbound call routes only to B's SIP identity",
      status: input.sandboxBToB === true ? "unverified" : "missing",
    },
    {
      id: "sandbox_a_cannot_receive_b",
      category: "sandbox_execution",
      required: true,
      description: "Sandbox: A does not receive B's inbound INVITE/session",
      status: input.sandboxARejectsB === true ? "unverified" : "missing",
    },
    {
      id: "sandbox_b_cannot_receive_a",
      category: "sandbox_execution",
      required: true,
      description: "Sandbox: B does not receive A's inbound INVITE/session",
      status: input.sandboxBRejectsA === true ? "unverified" : "missing",
    },
    {
      id: "media_sessions_do_not_cross",
      category: "media_observation",
      required: true,
      description: "Observed media sessions do not cross tenants",
      status: input.mediaNoCross === true ? "unverified" : "missing",
      note: "Mock SIP / fake provider / readiness PASS / reservation / JIT cannot satisfy this",
    },
    {
      id: "sip_identity_session_correlation_isolated",
      category: "media_observation",
      required: true,
      description: "Cross-tenant SIP identity and session correlation remain isolated",
      status: input.sipCorrelationIsolated === true ? "unverified" : "missing",
    },
    {
      id: "negative_path_fail_closed",
      category: "sandbox_execution",
      required: true,
      description: "Negative-path delivery (offline/unavailable owner) fails closed",
      status: input.negativePathFailClosed === true ? "unverified" : "missing",
    },
    {
      id: "cleanup_and_evidence_capture",
      category: "operator_attestation",
      required: true,
      description: "Cleanup completed and evidence artifacts retained safely",
      status: input.cleanupComplete === true ? "unverified" : "missing",
    },
    {
      id: "operator_attestation",
      category: "operator_attestation",
      required: true,
      description: "Named operator attestation of sandbox proof (not code auto-claim)",
      status: input.operatorAttestation === true ? "unverified" : "missing",
    },
  ];

  // Hard rule: mock/static/readiness/reservation/JIT never upgrade sandbox/media items.
  const forbiddenUpgrades = Boolean(
    input.treatMocksAsSandboxProof ||
      input.treatReadinessAsMediaProof ||
      input.treatReservationAsMediaProof ||
      input.treatJitAsMediaProof
  );

  for (const item of items) {
    if (
      forbiddenUpgrades &&
      (item.category === "sandbox_execution" || item.category === "media_observation")
    ) {
      item.status = "missing";
      item.reason = "mock_or_static_evidence_cannot_satisfy_sandbox_media_proof";
    }
    // Even if operator sets true flags above, sandbox/media remain at best unverified
    // until independent review — never "verified" from this pipeline alone.
    if (
      (item.category === "sandbox_execution" ||
        item.category === "media_observation" ||
        item.category === "operator_attestation") &&
      item.status === "verified"
    ) {
      item.status = "unverified";
      item.reason = "pipeline_cannot_independently_verify_sandbox_or_media";
    }
  }

  const requiredMissing = items.filter(
    (i) => i.required && (i.status === "missing" || i.status === "invalid")
  ).length;
  const unverified = items.filter((i) => i.status === "unverified").length;

  return {
    checklistVersion: "tenant-ab-d10-v1",
    items,
    requiredMissing,
    unverified,
    mediaIsolationProven: false,
    canaryExecutionAllowed: false,
    note: "Checklist/evidence contract only — no call, SIP, media, or provider mutation",
  };
}

function nodeFromEvidence(entry, depsFailed) {
  const failing = ["missing", "stale", "incomplete", "invalid", "contradictory"];
  let status = entry?.verificationResult || "missing";
  if (depsFailed) {
    // Downstream cannot pass solely because local evidence exists.
    if (status === "verified") status = "unverified";
  }
  const pass = status === "verified" || status === "not_applicable";
  return {
    id: entry?.evidenceType || "unknown",
    status,
    pass: pass && !depsFailed,
    depsFailed: Boolean(depsFailed),
    required: entry?.required !== false,
    reason: entry?.reasonUnavailable || null,
    evidenceFingerprint: entry?.evidenceFingerprint || null,
  };
}

/**
 * Evaluate dependency graph: propagate upstream failures.
 */
export function evaluateEvidenceDependencyGraph(nodesById = {}) {
  const results = {};
  const order = [...M81_EVIDENCE_NODE_IDS];
  const blockers = [];

  for (const id of order) {
    const parents = M81_EVIDENCE_DEPENDENCY_GRAPH[id] || [];
    const parentFailed = parents.some((p) => {
      const n = results[p];
      return !n || n.pass !== true;
    });
    const raw = nodesById[id] || {
      evidenceType: id,
      verificationResult: "missing",
      required: true,
      reasonUnavailable: "evidence_not_supplied",
    };
    const node = nodeFromEvidence(raw, parentFailed);
    node.id = id;
    if (parentFailed) {
      node.dependencyFailure = parents.filter((p) => !results[p]?.pass);
      if (raw.required !== false) {
        blockers.push(`dependency_failed:${id}<-${node.dependencyFailure.join(",")}`);
      }
    }
    if (raw.required !== false && !node.pass) {
      blockers.push(
        `${id}:${node.status}${node.reason ? `:${node.reason}` : ""}`
      );
    }
    results[id] = node;
  }

  return {
    nodes: results,
    blockers: [...new Set(blockers)].sort(),
    allRequiredPass: order.every((id) => {
      const n = results[id];
      const raw = nodesById[id];
      if (raw?.required === false) return true;
      return n?.pass === true;
    }),
  };
}

/**
 * Build a single evidence entry helper.
 */
export function makeEvidenceEntry({
  evidenceType,
  evidenceSource = "absent",
  collectionMethod = "none",
  evidenceScope = {},
  environmentIdentity = null,
  capturedAt = null,
  lastVerifiedAt = null,
  freshnessDeadline = null,
  completenessStatus = "unknown",
  integrityValidationStatus = "fail",
  payloadForFingerprint = {},
  sourceRecordCounts = {},
  required = true,
  verificationResult = "missing",
  reasonUnavailable = null,
} = {}) {
  return {
    evidenceType,
    evidenceSource,
    collectionMethod,
    evidenceScope,
    environmentIdentity,
    capturedAt,
    lastVerifiedAt,
    freshnessDeadline,
    completenessStatus,
    integrityValidationStatus,
    evidenceFingerprint: hashEvidencePayload({
      evidenceType,
      ...payloadForFingerprint,
    }),
    sourceRecordCounts,
    required,
    verificationResult,
    reasonUnavailable,
  };
}

/**
 * Critical-field change detection against a prior D1 canary evidence fingerprint.
 * Preserves compatibility with buildCanaryEvidenceFingerprint — same algorithm.
 */
export function detectCriticalEvidenceFieldChanges(priorFields = {}, currentFields = {}) {
  const prior = buildCanaryEvidenceFingerprint(priorFields);
  const current = buildCanaryEvidenceFingerprint(currentFields);
  const changed = [];
  const keys = [
    "providerPhoneNumberId",
    "providerConnectionId",
    "e164",
    "ownerUserId",
    "applicationPhoneNumberId",
    "credentialStatus",
    "sipUsername",
    "credentialConnectionId",
    "inboundConnectionId",
    "featureDeliveryEnabled",
    "accountScope",
  ];
  for (const k of keys) {
    const a = priorFields[k] == null ? null : String(priorFields[k]);
    const b = currentFields[k] == null ? null : String(currentFields[k]);
    if (a !== b) changed.push(k);
  }
  return {
    priorFingerprint: prior,
    currentFingerprint: current,
    match: prior === current,
    changedFields: changed,
    compatibleWithReservationBinding: true,
    note: "Uses existing D1 buildCanaryEvidenceFingerprint — no algorithm fork",
  };
}

/**
 * Aggregate D10 readiness assessment from injected evidence inputs.
 * Never connects to Telnyx, never mutates reservations/journals.
 */
export function buildM81EvidenceManifest(input = {}) {
  const now = input.now || new Date().toISOString();
  const env = input.env || process.env;

  // D12: optional application inventory snapshot injects ownership/credential evidence.
  // Provider inventory remains separately scoped and authoritative for provider freshness.
  const appSnap = input.applicationInventorySnapshot || null;
  const inject = appSnap?.manifestInject || null;
  const applicationOwnership =
    input.applicationOwnership || inject?.applicationOwnership || null;
  const credentialReadiness =
    input.credentialReadiness || inject?.credentialReadiness || null;
  const applicationRows =
    input.applicationRows || inject?.applicationRows || [];
  const credentialRows = input.credentialRows || inject?.credentialRows || [];

  const envSafety =
    input.environmentSafety ||
    assessEvidenceEnvironmentSafety({
      mongoUri: input.mongoUri,
      sourceHint: input.mongoSourceHint,
      evidenceMode: input.evidenceMode ?? env.M81_EVIDENCE_MODE,
      allowNonLocal: input.allowNonLocal,
      redisUrl: input.redisUrl,
    });

  const environmentEntry = makeEvidenceEntry({
    evidenceType: "environment_identity",
    evidenceSource: "code_derived",
    collectionMethod: "describeMongoUriIdentity",
    evidenceScope: { databaseName: envSafety.identity?.databaseName },
    environmentIdentity: envSafety.identity,
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: envSafety.ok ? "complete" : "incomplete",
    integrityValidationStatus: envSafety.ok ? "pass" : "fail",
    payloadForFingerprint: {
      scheme: envSafety.identity?.scheme,
      hostRedacted: envSafety.identity?.hostRedacted,
      databaseName: envSafety.identity?.databaseName,
      looksLocal: envSafety.identity?.looksLocal,
    },
    required: true,
    verificationResult: envSafety.ok ? "verified" : "invalid",
    reasonUnavailable: envSafety.ok ? null : envSafety.blockers?.[0] || "environment_unsafe",
  });

  const config = input.localConfig || {};
  const localConfigEntry = makeEvidenceEntry({
    evidenceType: "local_config",
    evidenceSource: "code_derived",
    collectionMethod: "assessM81ConfigReadiness_or_injected",
    evidenceScope: {},
    environmentIdentity: envSafety.identity,
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: "complete",
    integrityValidationStatus: config.ok === false ? "fail" : "pass",
    payloadForFingerprint: {
      localConfigReady: Boolean(config.localConfigReadyForCanaryPrep ?? config.ok),
      deliveryEnabled: isInboundCallControlDeliveryEnabled(env),
      blockers: [...(config.blocking || [])].sort(),
    },
    sourceRecordCounts: { criteria: (config.criteria || []).length },
    required: true,
    verificationResult:
      config.localConfigReadyForCanaryPrep === true || config.ok === true
        ? "verified"
        : config.missing
          ? "missing"
          : "invalid",
    reasonUnavailable:
      config.localConfigReadyForCanaryPrep === true || config.ok === true
        ? null
        : (config.blocking || ["local_config_not_ready"])[0],
  });

  const delivery = input.deliveryPath || {};
  const deliveryEntry = makeEvidenceEntry({
    evidenceType: "delivery_path_contract",
    evidenceSource: "code_derived",
    collectionMethod: "assessM81DeliveryPathContract_or_injected",
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: "complete",
    integrityValidationStatus: (delivery.blocking || []).length ? "fail" : "pass",
    payloadForFingerprint: {
      blockers: [...(delivery.blocking || [])].sort(),
    },
    required: true,
    verificationResult: (delivery.blocking || []).length ? "invalid" : "verified",
    reasonUnavailable: (delivery.blocking || [])[0] || null,
  });

  const providerEntry = classifyProviderInventoryEvidence(input.providerFetch, {
    now,
    env,
    required: true,
    environmentIdentity: envSafety.identity,
    fixtureDerived: input.providerFetch?.evidenceSource === "fixture",
    collectionMethod: input.providerCollectionMethod || "snapshot_or_injected",
  });

  const app = applicationOwnership || {};
  let appVerification =
    app.ok === true
      ? "verified"
      : app.missing
        ? "missing"
        : app.stale
          ? "stale"
          : app.complete === false
            ? "incomplete"
            : "unverified";
  if (
    appSnap?.sourceStatus === "contradictory" ||
    (app.ownershipConflicts || 0) > 0 ||
    (app.resourceIdMismatches || 0) > 0
  ) {
    appVerification = "contradictory";
  }
  const appEntry = makeEvidenceEntry({
    evidenceType: "application_ownership",
    evidenceSource: app.source || "application_mongo",
    collectionMethod: app.collectionMethod || "injected",
    capturedAt: app.capturedAt || now,
    lastVerifiedAt: now,
    completenessStatus: app.complete === false ? "incomplete" : "complete",
    integrityValidationStatus: app.ok === true ? "pass" : "fail",
    payloadForFingerprint: {
      activeNumbers: app.activeNumbers ?? null,
      ownershipConflicts: app.ownershipConflicts ?? 0,
      resourceIdMismatches: app.resourceIdMismatches ?? 0,
      appInventoryFingerprint: app.evidenceFingerprint || appSnap?.evidenceFingerprint || null,
    },
    sourceRecordCounts: {
      activeNumbers: app.activeNumbers ?? 0,
      conflicts: app.ownershipConflicts ?? 0,
    },
    required: true,
    verificationResult: appVerification,
    reasonUnavailable: app.ok === true ? null : app.reason || "application_ownership_unverified",
  });

  const cred = credentialReadiness || {};
  let credVerification =
    cred.ok === true
      ? "verified"
      : cred.missing
        ? "missing"
        : cred.complete === false
          ? "incomplete"
          : "unverified";
  if (cred.sharedSipDetected) credVerification = "contradictory";
  const credEntry = makeEvidenceEntry({
    evidenceType: "per_user_credential",
    evidenceSource: cred.source || "application_mongo",
    collectionMethod: cred.collectionMethod || "injected",
    capturedAt: cred.capturedAt || now,
    lastVerifiedAt: now,
    completenessStatus: cred.complete === false ? "incomplete" : "complete",
    integrityValidationStatus: cred.ok === true ? "pass" : "fail",
    payloadForFingerprint: {
      readyCount: cred.readyCount ?? 0,
      missingCount: cred.missingCount ?? 0,
      sharedSip: Boolean(cred.sharedSipDetected),
    },
    sourceRecordCounts: {
      ready: cred.readyCount ?? 0,
      missing: cred.missingCount ?? 0,
    },
    required: true,
    verificationResult: credVerification,
    reasonUnavailable: cred.ok === true ? null : cred.reason || "credential_readiness_unverified",
    note: "Does not provision credentials; does not prove media isolation",
  });

  const contradictionReport = detectEvidenceContradictions({
    providerRows: input.providerFetch?.rows || input.providerRows || [],
    applicationRows,
    credentialRows,
    env,
    providerSnapshotMeta: input.providerSnapshotMeta,
    claimsVerified: input.claimsVerified,
  });

  const inboundOk =
    providerEntry.verificationResult === "verified" &&
    appEntry.verificationResult === "verified" &&
    credEntry.verificationResult === "verified" &&
    deliveryEntry.verificationResult === "verified" &&
    contradictionReport.ok;
  const inboundEntry = makeEvidenceEntry({
    evidenceType: "inbound_call_control",
    evidenceSource: "code_derived",
    collectionMethod: "dependency_aggregate",
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: inboundOk ? "complete" : "incomplete",
    integrityValidationStatus: inboundOk ? "pass" : "fail",
    payloadForFingerprint: {
      inboundOk,
      contradictionCount: contradictionReport.contradictionCount,
    },
    required: true,
    verificationResult: inboundOk
      ? "verified"
      : contradictionReport.ok
        ? "unverified"
        : "contradictory",
    reasonUnavailable: inboundOk
      ? null
      : contradictionReport.contradictions[0]?.id || "inbound_call_control_dependencies_unmet",
  });

  const tenantChecklist = buildTenantABIsolationEvidenceChecklist(
    input.tenantAB || {}
  );
  const mediaEntry = makeEvidenceEntry({
    evidenceType: "media_isolation_tenant_ab",
    evidenceSource: "operator_attestation",
    collectionMethod: "checklist_only",
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: "incomplete",
    integrityValidationStatus: "fail",
    payloadForFingerprint: {
      requiredMissing: tenantChecklist.requiredMissing,
      unverified: tenantChecklist.unverified,
      mediaIsolationProven: false,
    },
    sourceRecordCounts: { checklistItems: tenantChecklist.items.length },
    required: true,
    verificationResult: "missing",
    reasonUnavailable: "sandbox_tenant_ab_media_isolation_unproven",
    note: "Never claimed from mocks, readiness, reservation, or JIT",
  });

  const reservationEntry = makeEvidenceEntry({
    evidenceType: "reservation_control_surface",
    evidenceSource: "code_derived",
    collectionMethod: "static_d9_boundary",
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: "complete",
    integrityValidationStatus: "pass",
    payloadForFingerprint: {
      executorAbsent: true,
      isCanaryExecutionEnabled: isCanaryExecutionEnabled(env),
    },
    required: true,
    verificationResult: isCanaryExecutionEnabled(env) === false ? "verified" : "invalid",
    reasonUnavailable:
      isCanaryExecutionEnabled(env) === false
        ? null
        : "canary_execution_unexpectedly_enabled",
    note: "D10 does not acquire/renew/release/invalidate reservations",
  });

  const gateEntry = makeEvidenceEntry({
    evidenceType: "canary_execution_gate",
    evidenceSource: "code_derived",
    collectionMethod: "hard_false",
    capturedAt: now,
    lastVerifiedAt: now,
    completenessStatus: "complete",
    integrityValidationStatus: "pass",
    payloadForFingerprint: { canaryExecutionAllowed: false },
    required: true,
    verificationResult: "verified",
    reasonUnavailable: null,
    note: "Gate evidence verifies that execution remains disallowed",
  });

  // If contradictions exist, mark conflicting nodes.
  if (!contradictionReport.ok) {
    if (inboundEntry.verificationResult === "verified") {
      inboundEntry.verificationResult = "contradictory";
    }
    providerEntry.verificationResult =
      providerEntry.verificationResult === "verified"
        ? "contradictory"
        : providerEntry.verificationResult;
    providerEntry.reasonUnavailable =
      providerEntry.reasonUnavailable || contradictionReport.contradictions[0]?.id;
  }

  const nodesById = {
    environment_identity: environmentEntry,
    local_config: localConfigEntry,
    delivery_path_contract: deliveryEntry,
    provider_inventory: providerEntry,
    application_ownership: appEntry,
    per_user_credential: {
      ...credEntry,
      evidenceType: "per_user_credential",
      verificationResult: credEntry.verificationResult,
    },
    inbound_call_control: inboundEntry,
    media_isolation_tenant_ab: mediaEntry,
    reservation_control_surface: reservationEntry,
    canary_execution_gate: gateEntry,
  };

  // Align evidenceType keys with graph node ids for dependency eval
  for (const [id, entry] of Object.entries(nodesById)) {
    entry.evidenceType = id;
  }

  const graph = evaluateEvidenceDependencyGraph(nodesById);

  const entries = Object.values(nodesById);
  const statusCount = (s) =>
    entries.filter((e) => e.verificationResult === s).length;

  const blockers = [
    ...envSafety.blockers,
    ...graph.blockers,
    ...contradictionReport.contradictions.map((c) => `contradiction:${c.id}`),
    "sandbox_tenant_ab_proof_missing",
    "canary_execution_forbidden",
  ];

  const remediation = [
    envSafety.ok
      ? null
      : "Set M81_EVIDENCE_MODE=read and use disposable loopback Mongo only",
    providerEntry.verificationResult === "missing"
      ? "Supply a complete, scoped, fresh provider inventory snapshot (read-only)"
      : null,
    providerEntry.verificationResult === "stale"
      ? "Re-collect provider inventory within M81_PROVIDER_INVENTORY_MAX_AGE_MS"
      : null,
    !contradictionReport.ok
      ? "Resolve provider/application/credential contradictions without mutating production"
      : null,
    "Complete approved sandbox Tenant A/B media isolation proof (not available via this pipeline)",
    "Do not acquire reservations or execute canary from evidence CLI",
  ].filter(Boolean);

  const overallReady =
    graph.allRequiredPass === true &&
    contradictionReport.ok &&
    envSafety.ok &&
    tenantChecklist.mediaIsolationProven === true;

  // Monotonic fail-closed: media isolation never proven here → overall never ready.
  const overallReadiness = "not_ready";

  const fingerprintChange = input.priorCanaryFields
    ? detectCriticalEvidenceFieldChanges(
        input.priorCanaryFields,
        input.currentCanaryFields || input.priorCanaryFields
      )
    : null;

  // D13: optional offline provenance envelopes + independently supplied trust anchors.
  // Never escalates readiness; trusted test evidence ≠ operational / sandbox proof.
  const provenanceResults = [];
  const envelopes = Array.isArray(input.evidenceEnvelopes)
    ? input.evidenceEnvelopes
    : input.evidenceEnvelope
      ? [input.evidenceEnvelope]
      : [];
  const trustAnchors = input.trustAnchors || [];
  const trustPolicy = input.trustPolicy || null;
  // D15: only unforgeable trustCapability establishes trusted verification.
  // Plain trustedVerifierConfig / configuredPolicyDigest / expectedPolicyDigest
  // are treated as untrusted attempts.
  const trustCapability = input.trustCapability || null;
  const untrustedFlatDigest =
    input.expectedPolicyDigest ||
    (!trustCapability && input.configuredPolicyDigest) ||
    null;
  const plainTrustedConfigAttempt =
    input.trustedVerifierConfig ||
    (!trustCapability && input.configuredPolicyDigest
      ? { configuredPolicyDigest: input.configuredPolicyDigest }
      : null);
  if (input.evidenceEmbeddedTrustAnchors != null || envelopes.some((e) => e?.trustAnchors)) {
    provenanceResults.push(
      verifyEvidenceProvenance({
        envelope: null,
        trustAnchors,
        trustPolicy,
        trustCapability,
        trustedVerifierConfig: plainTrustedConfigAttempt,
        expectedPolicyDigest: untrustedFlatDigest,
        verificationContext: input.verificationContext || "production_verification",
        evidenceEmbeddedTrustAnchors: input.evidenceEmbeddedTrustAnchors || true,
        now,
      })
    );
  }
  for (const envl of envelopes) {
    provenanceResults.push(
      verifyEvidenceProvenance({
        envelope: envl,
        trustAnchors,
        trustPolicy,
        trustCapability,
        trustedVerifierConfig: plainTrustedConfigAttempt,
        expectedPolicyDigest: untrustedFlatDigest,
        verificationContext: input.verificationContext || "production_verification",
        expectedScope: input.expectedProvenanceScope || null,
        expectedEnvironment: input.expectedProvenanceEnvironment || null,
        priorEnvelopes: input.priorEvidenceEnvelopes || null,
        evidenceContradictory: !contradictionReport.ok,
        now,
        allowTrustOverride: input.allowTrustOverride === true,
        evidenceEmbeddedTrustPolicy: input.evidenceEmbeddedTrustPolicy || null,
        anchorsEmbeddedTrustPolicy: input.anchorsEmbeddedTrustPolicy || null,
      })
    );
  }

  const coveredNodes = new Set();
  for (const result of provenanceResults) {
    const type = result.diagnostics?.evidenceType;
    if (type && nodesById[type]) {
      nodesById[type] = applyProvenanceToEvidenceEntry(nodesById[type], result);
      coveredNodes.add(type);
    } else if (type === "application_inventory") {
      nodesById.application_ownership = applyProvenanceToEvidenceEntry(
        nodesById.application_ownership,
        result
      );
      nodesById.per_user_credential = applyProvenanceToEvidenceEntry(
        nodesById.per_user_credential,
        result
      );
      coveredNodes.add("application_ownership");
      coveredNodes.add("per_user_credential");
    }
  }
  // External snapshot nodes without an envelope remain authenticity-unverified.
  const missingProv = verifyEvidenceProvenance({ envelope: null, now });
  for (const id of [
    "provider_inventory",
    "application_ownership",
    "per_user_credential",
    "media_isolation_tenant_ab",
  ]) {
    if (!coveredNodes.has(id) && nodesById[id]) {
      const applied = applyProvenanceToEvidenceEntry(nodesById[id], {
        ...missingProv,
        diagnostics: { ...missingProv.diagnostics, evidenceType: id },
      });
      nodesById[id] = applied;
      provenanceResults.push({
        ...missingProv,
        diagnostics: { ...missingProv.diagnostics, evidenceType: id },
      });
    }
  }
  const provenanceSummary = buildProvenanceManifestSummary({
    results: provenanceResults,
    now,
  });

  const assessment = {
    manifestVersion: M81_EVIDENCE_MANIFEST_VERSION,
    assessedAt: now,
    m81Status: "CRITICAL_OPEN",
    canCloseM81: false,
    canaryExecutionAllowed: false,
    readOnly: true,
    overallReadiness,
    overallReady: false,
    evidenceCompleteness: {
      requiredMissing: statusCount("missing"),
      incomplete: statusCount("incomplete"),
      unverified: statusCount("unverified"),
      stale: statusCount("stale"),
      invalid: statusCount("invalid"),
      contradictory: statusCount("contradictory"),
      verified: statusCount("verified"),
    },
    evidenceFreshness: {
      providerMaxAgeMs: resolveInventoryMaxAgeMs(env),
      providerStatus: providerEntry.verificationResult,
      freshnessDeadline: providerEntry.freshnessDeadline,
    },
    evidenceIntegrity: {
      contradictionCount: contradictionReport.contradictionCount,
      integrityFailures: entries.filter(
        (e) => e.integrityValidationStatus === "fail"
      ).length,
    },
    contradictionCount: contradictionReport.contradictionCount,
    requiredEvidenceMissingCount: statusCount("missing"),
    unverifiedEvidenceCount: statusCount("unverified"),
    staleEvidenceCount: statusCount("stale"),
    environmentIdentity: envSafety.identity,
    blockers: [
      ...new Set([
        ...blockers,
        ...provenanceSummary.blockers.map((b) => `provenance:${b}`),
        "provenance_does_not_prove_media_isolation",
      ]),
    ].sort(),
    remediation,
    dependencyFailures: graph.blockers.filter((b) => b.startsWith("dependency_failed")),
    executorExists: false,
    mutationsPerformed: false,
  };

  return redactEvidenceSecrets({
    ...assessment,
    evidenceMode: envSafety.evidenceMode,
    environmentSafety: envSafety,
    entries: nodesById,
    contradictions: contradictionReport.contradictions,
    dependencyGraph: {
      version: "m81-d10-deps-v1",
      edges: M81_EVIDENCE_DEPENDENCY_GRAPH,
      evaluation: graph.nodes,
    },
    tenantABChecklist: tenantChecklist,
    fingerprintChange,
    provenance: provenanceSummary,
    provenanceResults: provenanceResults.map((r) => ({
      classification: r.provenanceClassification,
      signature: r.signature,
      trust: r.trust,
      freshness: r.freshness,
      replay: r.replay,
      scopeOk: r.scopeOk,
      operationallyVerified: false,
      blockers: r.blockers,
      diagnostics: r.diagnostics,
    })),
    d1FingerprintCompatibility: {
      algorithm: "buildCanaryEvidenceFingerprint",
      forked: false,
      reservationBindingCompatible: true,
    },
    prohibited: {
      telnyxMutations: false,
      reservationMutations: false,
      credentialProvisioning: false,
      canaryExecution: false,
      freeSwitch: false,
      liveCallsOrSms: false,
    },
    note: "D10+D13 evidence pipeline — authenticity ≠ readiness; canary remains forbidden",
  });
}

/**
 * Assert public assessment cannot grant execution.
 */
export function assertEvidenceAssessmentSafe(assessment) {
  if (!assessment || assessment.canaryExecutionAllowed !== false) {
    throw new Error("evidence_assessment_must_forbid_canary_execution");
  }
  if (assessment.canCloseM81 === true) {
    throw new Error("evidence_assessment_must_keep_m81_open");
  }
  if (assessment.readOnly !== true) {
    throw new Error("evidence_assessment_must_be_readonly");
  }
  return true;
}
