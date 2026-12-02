/**
 * M8.1-D12: Read-only application inventory evidence capture & reconciliation.
 *
 * Fixture-first. Never connects to Telnyx, Redis, or production Mongo.
 * Never provisions credentials, mutates records, or authorizes canary execution.
 *
 * Does not import reservation mutation APIs or start application background jobs.
 */

import crypto from "node:crypto";
import { buildOwnerTelephonySipUri } from "./inboundDeliveryDestination.js";
import { normalizeTelephonyCredentialStatus } from "./m81ProviderDidInventory.js";

export const M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION = "m81-d12-app-inv-v1";

export const M81_APP_INVENTORY_COLLECTION_MODES = Object.freeze([
  "fixture",
  "injected",
  "disposable_mongo_readonly", // reserved; default path is fixture-only
]);

const GENCRED_RE = /^gencred[A-Za-z0-9_-]+$/i;
const RESOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,128}$/;

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
}

export function hashAppInventoryPayload(payload) {
  return crypto
    .createHash("sha256")
    .update(stableStringify(payload))
    .digest("hex");
}

function redactId(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function maskE164(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.length < 6) return "***";
  return `${s.slice(0, 3)}…${s.slice(-2)}`;
}

function stableRef(kind, raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const h = crypto.createHash("sha256").update(`${kind}:${s}`).digest("hex");
  return `${kind}_${h.slice(0, 16)}`;
}

/**
 * Fail-closed source gate for D12 capture.
 * Fixture mode never requires Mongo. Live Mongo is refused by default.
 */
export function assessApplicationInventorySourceSafety({
  evidenceMode = process.env.M81_EVIDENCE_MODE,
  collectionMode = "fixture",
  mongoUri = null,
  databaseName = null,
  allowDisposableMongo = false,
} = {}) {
  const blockers = [];
  const mode = String(evidenceMode || "").trim().toLowerCase();
  if (!mode || !["read", "readonly", "evidence", "1", "true"].includes(mode)) {
    blockers.push("evidence_mode_required");
  }

  const cm = String(collectionMode || "").trim().toLowerCase();
  if (!M81_APP_INVENTORY_COLLECTION_MODES.includes(cm)) {
    blockers.push("collection_mode_invalid");
  }

  if (cm === "disposable_mongo_readonly") {
    if (allowDisposableMongo !== true) {
      blockers.push("disposable_mongo_not_explicitly_allowed");
    }
    if (mongoUri) {
      blockers.push("live_mongo_uri_refused_use_fixture_default");
    }
    // D12 default: refuse live Mongo collection even when requested —
    // fixture-only is the supported path until a separately audited reader lands.
    blockers.push("live_mongo_collection_unimplemented_use_fixture");
  }

  if (mongoUri && cm === "fixture") {
    blockers.push("fixture_mode_must_not_supply_mongo_uri");
  }

  if (databaseName && /prod|production|atlas|staging-shared/i.test(String(databaseName))) {
    blockers.push("production_like_database_name_rejected");
  }

  return {
    ok: blockers.length === 0,
    blockers,
    collectionMode: cm || null,
    evidenceMode: mode || null,
    liveMongoAllowed: false,
    canaryExecutionAllowed: false,
    m81Status: "CRITICAL_OPEN",
    readOnly: true,
  };
}

function normalizeCredentialStatus(cred) {
  return normalizeTelephonyCredentialStatus(cred, {
    hasOwner: Boolean(cred?.userId || cred?.ownerUserId),
  });
}

function classifySipIdentity(sipUsername, env = {}) {
  const sip = String(sipUsername || "").trim();
  if (!sip) {
    return { class: "missing", shared: false, validGencred: false };
  }
  const sharedEnv = String(env.TELNYX_SIP_USERNAME || "").trim();
  if (sharedEnv && sip === sharedEnv) {
    return { class: "shared_env_identity", shared: true, validGencred: false };
  }
  if (/shared|legacy|common/i.test(sip) && !GENCRED_RE.test(sip)) {
    return { class: "shared_or_legacy_pattern", shared: true, validGencred: false };
  }
  if (!GENCRED_RE.test(sip) || !buildOwnerTelephonySipUri(sip)) {
    return { class: "malformed", shared: false, validGencred: false };
  }
  return { class: "per_user_gencred", shared: false, validGencred: true };
}

function validateResourceId(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, reason: "resource_id_missing" };
  if (!RESOURCE_ID_RE.test(s)) return { ok: false, reason: "resource_id_malformed" };
  return { ok: true, value: s };
}

/**
 * Normalize fixture/injected application inventory into allowlisted evidence rows.
 */
export function normalizeApplicationInventoryRecords({
  phoneNumbers = [],
  users = [],
  credentials = [],
  env = {},
} = {}) {
  const userById = new Map();
  for (const u of users || []) {
    const id = String(u._id || u.userId || u.id || "").trim();
    if (!id) continue;
    userById.set(id, u);
  }

  const credsByUser = new Map();
  const normalizedCreds = [];
  for (const c of credentials || []) {
    const userId = String(c.userId || c.ownerUserId || "").trim();
    const credId = String(c._id || c.credentialId || c.telnyxCredentialId || "").trim();
    const status = normalizeCredentialStatus(c);
    const sip = classifySipIdentity(c.sipUsername, env);
    const owner = userById.get(userId);
    const row = {
      credentialRef: stableRef("cred", credId || `${userId}:${c.sipUsername || ""}`),
      ownerUserRef: stableRef("user", userId),
      ownerUserIdRedacted: redactId(userId),
      sipUsernameRedacted: redactId(c.sipUsername),
      sipIdentityClass: sip.class,
      sharedSipIdentity: sip.shared,
      validGencred: sip.validGencred,
      connectionIdRedacted: redactId(c.connectionId),
      credentialStatus: status,
      providerCredentialIdRedacted: c.telnyxCredentialId
        ? redactId(c.telnyxCredentialId)
        : null,
      ownerStatus: owner?.status != null ? String(owner.status) : null,
      ownerVoiceEnabled:
        owner?.features?.voiceEnabled == null
          ? owner?.voiceEnabled == null
            ? null
            : Boolean(owner.voiceEnabled)
          : Boolean(owner.features.voiceEnabled),
      validationStatus: "pending",
      // Internal join keys (stripped from public snapshot)
      _userId: userId || null,
      _sipUsername: String(c.sipUsername || "").trim() || null,
      _connectionId: String(c.connectionId || "").trim() || null,
      _statusRaw: status,
    };
    normalizedCreds.push(row);
    if (userId) {
      if (!credsByUser.has(userId)) credsByUser.set(userId, []);
      credsByUser.get(userId).push(row);
    }
  }

  const normalizedUsers = [];
  for (const [id, u] of userById.entries()) {
    const voice =
      u?.features?.voiceEnabled == null
        ? u?.voiceEnabled == null
          ? true
          : Boolean(u.voiceEnabled)
        : Boolean(u.features.voiceEnabled);
    normalizedUsers.push({
      userRef: stableRef("user", id),
      userIdRedacted: redactId(id),
      status: String(u.status || "unknown"),
      voiceEligible: voice && String(u.status || "") === "active",
      active: String(u.status || "") === "active",
      _userId: id,
    });
  }

  const normalizedNumbers = [];
  for (const n of phoneNumbers || []) {
    const id = String(n._id || n.applicationPhoneNumberId || n.id || "").trim();
    const ownerId = String(n.userId || n.ownerUserId || "").trim();
    const e164 = String(n.phoneNumber || n.e164 || "").trim();
    const resourceRaw = String(
      n.telnyxPhoneNumberId || n.providerPhoneNumberId || n.providerResourceId || ""
    ).trim();
    const resource = validateResourceId(resourceRaw);
    const owner = ownerId ? userById.get(ownerId) : null;
    const status = String(n.status || (n.isActive === false ? "released" : "active"));
    const isActive = n.isActive != null ? Boolean(n.isActive) : status === "active";

    normalizedNumbers.push({
      applicationNumberRef: stableRef("pn", id || `${ownerId}:${e164}`),
      e164Masked: maskE164(e164),
      ownerUserRef: stableRef("user", ownerId),
      ownerUserIdRedacted: redactId(ownerId),
      providerResourceIdRedacted: resourceRaw ? redactId(resourceRaw) : null,
      providerResourceIdPresent: Boolean(resourceRaw),
      providerResourceIdValid: resource.ok,
      providerResourceIdReason: resource.ok ? null : resource.reason,
      providerConnectionIdRedacted: redactId(
        n.connectionId || n.providerConnectionId || null
      ),
      applicationStatus: status,
      isActive,
      ownerFound: Boolean(owner),
      ownerActive: owner ? String(owner.status) === "active" : false,
      ownerVoiceEnabled: owner
        ? owner.features?.voiceEnabled == null
          ? owner.voiceEnabled == null
            ? true
            : Boolean(owner.voiceEnabled)
          : Boolean(owner.features.voiceEnabled)
        : false,
      evidenceSource: "application",
      validationStatus: "pending",
      _id: id || null,
      _ownerUserId: ownerId || null,
      _e164: e164 || null,
      _providerResourceId: resource.ok ? resource.value : String(
        n.telnyxPhoneNumberId || n.providerPhoneNumberId || ""
      ).trim() || null,
    });
  }

  return {
    phoneNumbers: normalizedNumbers,
    users: normalizedUsers,
    credentials: normalizedCreds,
    indexes: { userById, credsByUser },
  };
}

/**
 * Deterministic ownership + credential reconciliation (read-only).
 */
export function reconcileApplicationInventoryEvidence({
  phoneNumbers = [],
  users = [],
  credentials = [],
  providerRows = [],
  env = {},
} = {}) {
  const normalized = normalizeApplicationInventoryRecords({
    phoneNumbers,
    users,
    credentials,
    env,
  });

  const findings = [];
  const push = (id, severity, detail, resource = null) => {
    findings.push({ id, severity, detail, resource });
  };

  // Duplicate active ownership on same E.164
  const byE164 = new Map();
  for (const n of normalized.phoneNumbers) {
    if (!n._e164 || !n.isActive) continue;
    if (!byE164.has(n._e164)) byE164.set(n._e164, []);
    byE164.get(n._e164).push(n);
  }
  for (const [e164, rows] of byE164.entries()) {
    const owners = new Set(rows.map((r) => r._ownerUserId).filter(Boolean));
    if (owners.size > 1) {
      push(
        "duplicate_conflicting_ownership",
        "blocker",
        "Multiple active PhoneNumber owners for same E.164",
        maskE164(e164)
      );
    } else if (rows.length > 1) {
      push(
        "duplicate_active_ownership",
        "blocker",
        "Multiple active PhoneNumber records for same E.164/owner",
        maskE164(e164)
      );
    }
  }

  for (const n of normalized.phoneNumbers) {
    if (!n._ownerUserId) {
      push("phone_number_without_owner", "blocker", "PhoneNumber missing owner", n.applicationNumberRef);
      n.validationStatus = "invalid";
      continue;
    }
    if (!n.ownerFound) {
      push("phone_number_owner_not_found", "blocker", "Owner User record missing", n.applicationNumberRef);
      n.validationStatus = "invalid";
    } else if (!n.ownerActive) {
      push("phone_number_owner_disabled", "blocker", "Owner User is not active", n.applicationNumberRef);
      n.validationStatus = "invalid";
    }
    if (!n.providerResourceIdPresent) {
      push("resource_id_missing", "blocker", "Missing provider resource ID", n.applicationNumberRef);
      n.validationStatus = "invalid";
    } else if (!n.providerResourceIdValid) {
      push(
        "resource_id_malformed",
        "blocker",
        n.providerResourceIdReason || "malformed",
        n.applicationNumberRef
      );
      n.validationStatus = "invalid";
    }

    if (n.isActive === false && n.applicationStatus === "active") {
      push(
        "inactive_number_contradictory_active_status",
        "blocker",
        "isActive false but status active",
        n.applicationNumberRef
      );
      n.validationStatus = "contradictory";
    }

    // Provider resource ID mismatch when offline provider rows supplied
    if (n._providerResourceId && Array.isArray(providerRows) && providerRows.length) {
      const match = providerRows.find(
        (p) =>
          String(p.id || p.providerPhoneNumberId || "") === n._providerResourceId ||
          String(p.phone_number || p.e164 || "") === String(n._e164 || "")
      );
      if (match) {
        const mid = String(match.id || match.providerPhoneNumberId || "");
        if (mid && mid !== n._providerResourceId) {
          push(
            "resource_id_mismatch",
            "blocker",
            "Application provider resource ID conflicts with provider inventory row",
            n.applicationNumberRef
          );
          n.validationStatus = "contradictory";
        }
      }
    }

    if (n.validationStatus === "pending") n.validationStatus = "ok";
  }

  // Credential reconciliation
  const expectedConn = String(env.TELNYX_CONNECTION_ID || "").trim();
  const sipOwners = new Map();
  for (const c of normalized.credentials) {
    if (!c._userId) {
      push("credential_orphaned", "blocker", "Credential missing owner userId", c.credentialRef);
      c.validationStatus = "invalid";
      continue;
    }
    const owner = normalized.indexes.userById.get(c._userId);
    if (!owner) {
      push("credential_orphaned", "blocker", "Credential owner User missing", c.credentialRef);
      c.validationStatus = "invalid";
    }
    if (c.sharedSipIdentity) {
      push("shared_sip_identity", "blocker", `Shared SIP identity (${c.sipIdentityClass})`, c.credentialRef);
      c.validationStatus = "invalid";
    } else if (!c.validGencred) {
      push("malformed_sip_username", "blocker", "SIP username not valid gencred identity", c.credentialRef);
      c.validationStatus = "invalid";
    }
    if (c._statusRaw !== "ready") {
      push(
        "credential_not_ready",
        "blocker",
        `Credential status ${c._statusRaw}`,
        c.credentialRef
      );
      if (c.validationStatus === "pending") c.validationStatus = "not_ready";
    }
    if (expectedConn && c._connectionId && c._connectionId !== expectedConn) {
      push(
        "credential_connection_mismatch",
        "blocker",
        "Credential connectionId != TELNYX_CONNECTION_ID",
        c.credentialRef
      );
      c.validationStatus = "invalid";
    }
    if (c.ownerStatus && /disabled|suspended|banned|inactive/i.test(c.ownerStatus) && c._statusRaw === "ready") {
      push(
        "credential_ready_owner_disabled",
        "blocker",
        "Ready credential on disabled owner",
        c.credentialRef
      );
      c.validationStatus = "contradictory";
    }
    if (c._sipUsername) {
      if (!sipOwners.has(c._sipUsername)) sipOwners.set(c._sipUsername, new Set());
      sipOwners.get(c._sipUsername).add(c._userId);
    }
    if (c.validationStatus === "pending" && c._statusRaw === "ready") {
      c.validationStatus = "ok";
    } else if (c.validationStatus === "pending") {
      c.validationStatus = "not_ready";
    }
  }

  for (const [sip, owners] of sipOwners.entries()) {
    if (owners.size > 1) {
      push(
        "duplicate_sip_username_across_users",
        "blocker",
        "Same SIP username assigned to multiple users",
        redactId(sip)
      );
    }
  }

  for (const [userId, list] of normalized.indexes.credsByUser.entries()) {
    if (list.length > 1) {
      push(
        "duplicate_credentials_for_user",
        "blocker",
        "Multiple credentials where single-credential semantics expected",
        redactId(userId)
      );
    }
  }

  // Eligible active owners with active numbers should have ready non-shared cred
  let missingReady = 0;
  let readyCount = 0;
  for (const n of normalized.phoneNumbers) {
    if (!n.isActive || !n._ownerUserId) continue;
    const list = normalized.indexes.credsByUser.get(n._ownerUserId) || [];
    const ready = list.find(
      (c) => c._statusRaw === "ready" && c.validGencred && !c.sharedSipIdentity
    );
    if (ready) readyCount += 1;
    else {
      missingReady += 1;
      push(
        "credential_missing_for_eligible_number",
        "blocker",
        "Active number owner lacks ready per-user credential",
        n.applicationNumberRef
      );
    }
    if (n.ownerFound && n.ownerActive && n.ownerVoiceEnabled === false) {
      push(
        "voice_eligibility_mismatch",
        "warning",
        "Owner voice disabled while number active",
        n.applicationNumberRef
      );
    }
  }

  const blockers = findings.filter((f) => f.severity === "blocker");
  const ownershipConflicts = findings.filter((f) =>
    /ownership|owner_not_found|without_owner|resource_id/i.test(f.id)
  ).length;
  const resourceIdMismatches = findings.filter((f) =>
    /resource_id_mismatch|resource_id_malformed|resource_id_missing/i.test(f.id)
  ).length;
  const sharedSipDetected = findings.some((f) => f.id === "shared_sip_identity");

  const ok =
    blockers.length === 0 &&
    normalized.phoneNumbers.length > 0 &&
    missingReady === 0;

  return {
    ok,
    findings,
    blockers: blockers.map((b) => b.id).sort(),
    ownershipConflicts,
    resourceIdMismatches,
    sharedSipDetected,
    readyCount,
    missingCount: missingReady,
    activeNumbers: normalized.phoneNumbers.filter((n) => n.isActive).length,
    normalized,
  };
}

function publicizeNormalized(normalized) {
  const strip = (row) => {
    const out = { ...row };
    for (const k of Object.keys(out)) {
      if (k.startsWith("_")) delete out[k];
    }
    return out;
  };
  return {
    phoneNumbers: (normalized.phoneNumbers || []).map(strip),
    users: (normalized.users || []).map(strip),
    credentials: (normalized.credentials || []).map(strip),
  };
}

/**
 * Build versioned deterministic application inventory evidence snapshot.
 * Fixture / injected only on the supported path.
 */
export function buildApplicationInventoryEvidenceSnapshot(input = {}) {
  const now = input.now || new Date().toISOString();
  const env = input.env || {};
  const collectionMode = input.collectionMode || "fixture";

  const sourceSafety = assessApplicationInventorySourceSafety({
    evidenceMode: input.evidenceMode ?? "read",
    collectionMode,
    mongoUri: input.mongoUri || null,
    databaseName: input.databaseName || null,
    allowDisposableMongo: input.allowDisposableMongo === true,
  });

  if (!sourceSafety.ok) {
    return {
      schemaVersion: M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
      collectedAt: now,
      environmentClassification: "refused",
      scopeIdentifier: input.scopeIdentifier || null,
      collectionMode,
      sourceCompleteness: "unavailable",
      sourceStatus: "refused",
      recordCounts: { phoneNumbers: 0, users: 0, credentials: 0 },
      integrityChecks: { ok: false, blockers: sourceSafety.blockers },
      evidenceFingerprint: null,
      failureReason: sourceSafety.blockers[0] || "source_refused",
      reconciliation: null,
      records: { phoneNumbers: [], users: [], credentials: [] },
      manifestInject: {
        applicationOwnership: {
          ok: false,
          missing: true,
          reason: sourceSafety.blockers[0] || "source_refused",
          source: "absent",
          collectionMethod: collectionMode,
          capturedAt: now,
        },
        credentialReadiness: {
          ok: false,
          missing: true,
          reason: sourceSafety.blockers[0] || "source_refused",
          source: "absent",
          collectionMethod: collectionMode,
          capturedAt: now,
        },
        applicationRows: [],
        credentialRows: [],
      },
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      readOnly: true,
    };
  }

  const phoneNumbers = input.phoneNumbers || input.appNumbers || [];
  const users = input.users || input.owners || [];
  const credentials = input.credentials || [];
  const providerRows = input.providerRows || [];

  if (!Array.isArray(phoneNumbers) || !Array.isArray(users) || !Array.isArray(credentials)) {
    return {
      schemaVersion: M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
      collectedAt: now,
      environmentClassification: "refused",
      scopeIdentifier: input.scopeIdentifier || null,
      collectionMode,
      sourceCompleteness: "unavailable",
      sourceStatus: "invalid",
      recordCounts: { phoneNumbers: 0, users: 0, credentials: 0 },
      integrityChecks: { ok: false, blockers: ["fixture_shape_invalid"] },
      evidenceFingerprint: null,
      failureReason: "fixture_shape_invalid",
      reconciliation: null,
      records: { phoneNumbers: [], users: [], credentials: [] },
      manifestInject: {
        applicationOwnership: {
          ok: false,
          missing: true,
          reason: "fixture_shape_invalid",
          source: "absent",
          collectionMethod: collectionMode,
          capturedAt: now,
        },
        credentialReadiness: {
          ok: false,
          missing: true,
          reason: "fixture_shape_invalid",
          source: "absent",
          collectionMethod: collectionMode,
          capturedAt: now,
        },
        applicationRows: [],
        credentialRows: [],
      },
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      readOnly: true,
    };
  }

  // Completeness: fixture must declare complete:true explicitly when claiming full inventory
  const declaredComplete = input.complete === true;
  const capturedAt = input.capturedAt || now;
  const capturedMs = Date.parse(String(capturedAt));
  const nowMs = Date.parse(String(now));
  const timestampIssues = [];
  if (!Number.isFinite(capturedMs)) timestampIssues.push("invalid_timestamp");
  if (Number.isFinite(capturedMs) && Number.isFinite(nowMs) && capturedMs - nowMs > 5 * 60 * 1000) {
    timestampIssues.push("future_timestamp");
  }

  const reconciled = reconcileApplicationInventoryEvidence({
    phoneNumbers,
    users,
    credentials,
    providerRows,
    env,
  });

  const publicRecords = publicizeNormalized(reconciled.normalized);

  // Duplicate entry detection in raw input ids
  const pnIds = phoneNumbers
    .map((n) => String(n._id || n.applicationPhoneNumberId || ""))
    .filter(Boolean);
  const dupPn = pnIds.filter((id, i) => pnIds.indexOf(id) !== i);
  if (dupPn.length) {
    reconciled.findings.push({
      id: "duplicate_phone_number_entries",
      severity: "blocker",
      detail: "Duplicate PhoneNumber ids in snapshot",
      resource: null,
    });
    reconciled.blockers = [...new Set([...reconciled.blockers, "duplicate_phone_number_entries"])].sort();
    reconciled.ok = false;
  }

  // Fingerprint uses stable refs + hashed critical fields (never raw secrets).
  const fingerprintPayload = {
    schemaVersion: M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
    scopeIdentifier: input.scopeIdentifier || null,
    collectionMode,
    numbers: reconciled.normalized.phoneNumbers
      .map((n) => ({
        ref: n.applicationNumberRef,
        owner: n.ownerUserRef,
        resourceFp: n._providerResourceId
          ? hashAppInventoryPayload({ rid: n._providerResourceId })
          : null,
        e164Fp: n._e164 ? hashAppInventoryPayload({ e164: n._e164 }) : null,
        status: n.applicationStatus,
        active: n.isActive,
      }))
      .sort((a, b) => String(a.ref).localeCompare(String(b.ref))),
    credentials: reconciled.normalized.credentials
      .map((c) => ({
        ref: c.credentialRef,
        owner: c.ownerUserRef,
        status: c.credentialStatus,
        sipClass: c.sipIdentityClass,
        shared: c.sharedSipIdentity,
        sipFp: c._sipUsername
          ? hashAppInventoryPayload({ sip: c._sipUsername })
          : null,
        connFp: c._connectionId
          ? hashAppInventoryPayload({ conn: c._connectionId })
          : null,
      }))
      .sort((a, b) => String(a.ref).localeCompare(String(b.ref))),
    users: reconciled.normalized.users
      .map((u) => ({
        ref: u.userRef,
        status: u.status,
        voice: u.voiceEligible,
      }))
      .sort((a, b) => String(a.ref).localeCompare(String(b.ref))),
  };
  const evidenceFingerprint = hashAppInventoryPayload(fingerprintPayload);

  const incomplete =
    !declaredComplete ||
    timestampIssues.length > 0 ||
    phoneNumbers.length === 0;

  const contradictory = reconciled.blockers.some((b) =>
    /mismatch|conflict|contradict|shared_sip|duplicate/i.test(b)
  );

  let sourceStatus = "verified";
  if (timestampIssues.length || incomplete) sourceStatus = incomplete ? "incomplete" : "invalid";
  if (phoneNumbers.length === 0 && users.length === 0 && credentials.length === 0) {
    sourceStatus = "missing";
  }
  if (contradictory) sourceStatus = "contradictory";
  if (!reconciled.ok && sourceStatus === "verified") sourceStatus = "invalid";

  // Manifest inject summaries (compatible with D10)
  const applicationOwnership = {
    ok: reconciled.ok && declaredComplete && timestampIssues.length === 0,
    missing: phoneNumbers.length === 0,
    complete: declaredComplete && timestampIssues.length === 0,
    activeNumbers: reconciled.activeNumbers,
    ownershipConflicts: reconciled.ownershipConflicts,
    resourceIdMismatches: reconciled.resourceIdMismatches,
    reason: reconciled.ok
      ? declaredComplete
        ? null
        : "snapshot_completeness_undeclared"
      : reconciled.blockers[0] || "application_ownership_failed",
    source: collectionMode === "fixture" ? "fixture_derived" : "injected",
    collectionMethod: collectionMode,
    capturedAt,
    evidenceFingerprint,
  };

  const credentialReadiness = {
    ok:
      reconciled.ok &&
      !reconciled.sharedSipDetected &&
      reconciled.missingCount === 0 &&
      declaredComplete,
    missing: credentials.length === 0 && reconciled.activeNumbers > 0,
    complete: declaredComplete,
    readyCount: reconciled.readyCount,
    missingCount: reconciled.missingCount,
    sharedSipDetected: reconciled.sharedSipDetected,
    reason: reconciled.sharedSipDetected
      ? "shared_sip_identity"
      : reconciled.missingCount > 0
        ? "credential_missing_for_eligible_number"
        : reconciled.ok
          ? declaredComplete
            ? null
            : "snapshot_completeness_undeclared"
          : reconciled.blockers.find((b) => /credential|sip/i.test(b)) ||
            "credential_readiness_failed",
    source: collectionMode === "fixture" ? "fixture_derived" : "injected",
    collectionMethod: collectionMode,
    capturedAt,
  };

  const applicationRows = (reconciled.normalized.phoneNumbers || []).map((n) => ({
    applicationPhoneNumberId: n._id,
    providerPhoneNumberId: n._providerResourceId,
    e164: n._e164,
    ownerUserId: n._ownerUserId,
    providerClassification: "call_control",
  }));

  const credentialRows = (reconciled.normalized.credentials || []).map((c) => ({
    userId: c._userId,
    ownerUserId: c._userId,
    status: c._statusRaw,
    ownerStatus: c.ownerStatus,
    connectionId: c._connectionId,
    sipUsername: c._sipUsername,
  }));

  return {
    schemaVersion: M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
    collectedAt: now,
    capturedAt,
    environmentClassification: "local_fixture",
    scopeIdentifier: input.scopeIdentifier || "fixture",
    collectionMode,
    sourceCompleteness: declaredComplete ? "complete" : "incomplete",
    sourceStatus,
    recordCounts: {
      phoneNumbers: publicRecords.phoneNumbers.length,
      users: publicRecords.users.length,
      credentials: publicRecords.credentials.length,
    },
    integrityChecks: {
      ok: reconciled.ok && declaredComplete && timestampIssues.length === 0,
      timestampIssues,
      duplicatePhoneNumberIds: dupPn.length,
      blockers: reconciled.blockers,
      findings: reconciled.findings,
    },
    evidenceFingerprint,
    failureReason:
      sourceStatus === "verified" ? null : applicationOwnership.reason || sourceStatus,
    reconciliation: {
      ok: reconciled.ok,
      ownershipConflicts: reconciled.ownershipConflicts,
      resourceIdMismatches: reconciled.resourceIdMismatches,
      sharedSipDetected: reconciled.sharedSipDetected,
      readyCount: reconciled.readyCount,
      missingCount: reconciled.missingCount,
      blockers: reconciled.blockers,
    },
    records: publicRecords,
    manifestInject: {
      applicationOwnership,
      credentialReadiness,
      applicationRows,
      credentialRows,
    },
    canaryExecutionAllowed: false,
    m81Status: "CRITICAL_OPEN",
    readOnly: true,
    note: "D12 fixture/injected application evidence — does not prove media isolation",
  };
}

/**
 * Detect critical-field changes between two app inventory fingerprints' payloads.
 */
export function detectApplicationInventoryCriticalChanges(priorSnapshot, currentSnapshot) {
  const prior = priorSnapshot?.evidenceFingerprint || null;
  const current = currentSnapshot?.evidenceFingerprint || null;
  return {
    priorFingerprint: prior,
    currentFingerprint: current,
    match: Boolean(prior && current && prior === current),
    note: "Application inventory fingerprint is separate from D1 canary evidenceFingerprint",
    d1CanaryFingerprintForked: false,
  };
}

/**
 * Assert snapshot is safe for diagnostics output.
 */
export function assertApplicationInventorySnapshotSafe(snapshot) {
  if (!snapshot || snapshot.canaryExecutionAllowed !== false) {
    throw new Error("app_inventory_must_forbid_canary_execution");
  }
  const dump = JSON.stringify(snapshot);
  if (/sipPassword|apiKey|ownerToken|mongodb(\+srv)?:\/\//i.test(dump)) {
    throw new Error("app_inventory_secret_or_uri_leak");
  }
  return true;
}
