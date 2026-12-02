/**
 * M8.1-D1: Canary gate — evidence freshness, exclusivity, binding, TOCTOU.
 *
 * A preflight PASS is an ephemeral decision, never a permanent authorization token.
 * Missing / stale / incomplete / undeclared-scope provider evidence fails closed.
 * No Telnyx mutations. No credential provisioning.
 */

import crypto from "node:crypto";

/** Default max age for provider inventory evidence used in canary authorization. */
export const M81_INVENTORY_MAX_AGE_MS_DEFAULT = 2 * 60 * 60 * 1000; // 2h
export const M81_INVENTORY_MAX_AGE_MS_MIN = 60 * 1000; // 1m
export const M81_INVENTORY_MAX_AGE_MS_MAX = 24 * 60 * 60 * 1000; // 24h
/** Allow small clock skew for "future" timestamps. */
export const M81_INVENTORY_FUTURE_SKEW_MS = 5 * 60 * 1000;

/**
 * Resolve freshness window. Invalid / out-of-range env → null (fail closed).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number|null}
 */
export function resolveInventoryMaxAgeMs(env = process.env) {
  const raw = env.M81_PROVIDER_INVENTORY_MAX_AGE_MS;
  if (raw == null || String(raw).trim() === "") {
    return M81_INVENTORY_MAX_AGE_MS_DEFAULT;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const ms = Math.floor(n);
  if (ms < M81_INVENTORY_MAX_AGE_MS_MIN || ms > M81_INVENTORY_MAX_AGE_MS_MAX) {
    return null;
  }
  return ms;
}

/**
 * Assess provider inventory evidence for canary use.
 * Distinguishes provider evidence from Mongo/application evidence.
 *
 * @param {object|null|undefined} providerFetch
 * @param {{ now?: Date|string|number, env?: NodeJS.ProcessEnv }} [opts]
 */
export function assessProviderInventoryEvidence(providerFetch, opts = {}) {
  const env = opts.env || process.env;
  const nowMs = Date.parse(String(opts.now || new Date().toISOString()));
  const blockers = [];
  const warnings = [];

  if (!providerFetch || typeof providerFetch !== "object") {
    return {
      ok: false,
      blockers: ["provider_inventory_missing"],
      warnings,
      fetchedAt: null,
      ageMs: null,
      maxAgeMs: resolveInventoryMaxAgeMs(env),
      complete: false,
      accountScopeOk: false,
      evidenceKind: "provider",
      detail: "No provider inventory object",
    };
  }

  if (providerFetch.ok !== true || !Array.isArray(providerFetch.rows)) {
    blockers.push(
      providerFetch.reason === "provider_read_not_enabled"
        ? "provider_inventory_not_enabled"
        : "provider_inventory_unavailable"
    );
    if (providerFetch.reason && /telnyx_http_|timeout|error/i.test(String(providerFetch.reason))) {
      blockers.push("provider_api_error");
    }
  }

  const fetchedAtRaw = providerFetch.fetchedAt;
  if (fetchedAtRaw == null || String(fetchedAtRaw).trim() === "") {
    blockers.push("provider_inventory_timestamp_missing");
  }

  const fetchedMs = Date.parse(String(fetchedAtRaw || ""));
  if (fetchedAtRaw && !Number.isFinite(fetchedMs)) {
    blockers.push("provider_inventory_timestamp_invalid");
  }

  const maxAgeMs = resolveInventoryMaxAgeMs(env);
  if (maxAgeMs == null) {
    blockers.push("provider_inventory_max_age_config_invalid");
  }

  let ageMs = null;
  if (Number.isFinite(fetchedMs) && Number.isFinite(nowMs)) {
    ageMs = nowMs - fetchedMs;
    if (ageMs < -M81_INVENTORY_FUTURE_SKEW_MS) {
      blockers.push("provider_inventory_timestamp_future");
    }
    if (maxAgeMs != null && ageMs > maxAgeMs) {
      blockers.push("provider_inventory_stale");
    }
  }

  // Completeness: explicit false, or truncated pagination, fails closed.
  const pagination = providerFetch.pagination || null;
  const completeFlag =
    providerFetch.complete === false
      ? false
      : pagination?.complete === false
        ? false
        : providerFetch.truncatedIncomplete === true
          ? false
          : providerFetch.complete === true || pagination?.complete === true
            ? true
            : providerFetch.ok === true && Array.isArray(providerFetch.rows)
              ? // Successful finite fetch without truncation markers → treat complete
                providerFetch.truncatedIncomplete !== true
              : false;

  if (providerFetch.ok === true && Array.isArray(providerFetch.rows) && !completeFlag) {
    blockers.push("provider_inventory_incomplete");
  }
  if (providerFetch.truncatedIncomplete === true || pagination?.truncated === true) {
    if (!blockers.includes("provider_inventory_incomplete")) {
      blockers.push("provider_inventory_incomplete");
    }
  }

  const expectedScope = String(env.M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE || "").trim();
  const observedScope = String(
    providerFetch.accountScope ||
      providerFetch.accountScopeHint ||
      pagination?.accountScope ||
      ""
  ).trim();

  let accountScopeOk = false;
  if (!expectedScope) {
    blockers.push("provider_account_scope_undeclared");
  } else if (observedScope && observedScope !== expectedScope) {
    blockers.push("provider_account_scope_mismatch");
  } else {
    accountScopeOk = true;
  }

  // Deduplicate blockers while preserving order
  const uniq = [...new Set(blockers)];

  return {
    ok: uniq.length === 0,
    blockers: uniq,
    warnings,
    fetchedAt: Number.isFinite(fetchedMs) ? new Date(fetchedMs).toISOString() : null,
    ageMs,
    maxAgeMs,
    complete: completeFlag,
    accountScopeOk,
    accountScope: {
      expected: expectedScope || null,
      observed: observedScope || null,
      source: observedScope
        ? "provider_evidence"
        : expectedScope
          ? "env_attestation"
          : null,
    },
    evidenceKind: "provider",
    evidenceSource: providerFetch.evidenceSource || null,
    detail: uniq.length ? uniq.join(",") : "provider_inventory_evidence_ok",
  };
}

/**
 * Build a stable evidence fingerprint for TOCTOU revalidation.
 * Never includes secrets.
 */
export function buildCanaryEvidenceFingerprint({
  applicationPhoneNumberId = null,
  ownerUserId = null,
  e164 = null,
  providerPhoneNumberId = null,
  providerConnectionId = null,
  providerClassification = null,
  applicationResourceId = null,
  credentialStatus = null,
  sipUsername = null,
  credentialConnectionId = null,
  inventoryFetchedAt = null,
  inventoryEvidenceSource = null,
  accountScope = null,
  featureDeliveryEnabled = null,
  inboundConnectionId = null,
  credentialConnectionEnvId = null,
} = {}) {
  const payload = {
    applicationPhoneNumberId: applicationPhoneNumberId
      ? String(applicationPhoneNumberId)
      : null,
    ownerUserId: ownerUserId ? String(ownerUserId) : null,
    e164: e164 ? String(e164) : null,
    providerPhoneNumberId: providerPhoneNumberId
      ? String(providerPhoneNumberId)
      : null,
    providerConnectionId: providerConnectionId
      ? String(providerConnectionId)
      : null,
    providerClassification: providerClassification || null,
    applicationResourceId: applicationResourceId
      ? String(applicationResourceId)
      : null,
    credentialStatus: credentialStatus || null,
    sipUsername: sipUsername ? String(sipUsername) : null,
    credentialConnectionId: credentialConnectionId
      ? String(credentialConnectionId)
      : null,
    inventoryFetchedAt: inventoryFetchedAt || null,
    inventoryEvidenceSource: inventoryEvidenceSource || null,
    accountScope: accountScope || null,
    featureDeliveryEnabled: featureDeliveryEnabled === true,
    inboundConnectionId: inboundConnectionId ? String(inboundConnectionId) : null,
    credentialConnectionEnvId: credentialConnectionEnvId
      ? String(credentialConnectionEnvId)
      : null,
  };
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Select at most one canary candidate. Multiple eligible DIDs fail closed unless
 * an explicit application PhoneNumber id is requested.
 *
 * @param {object[]} rows reconciled rows
 * @param {{
 *   requestedApplicationPhoneNumberId?: string|null,
 *   isRowStructurallyEligible?: (row: object) => boolean,
 * }} [opts]
 */
export function selectExclusiveCanaryCandidate(rows = [], opts = {}) {
  const requested = opts.requestedApplicationPhoneNumberId
    ? String(opts.requestedApplicationPhoneNumberId).trim()
    : null;

  const structural =
    opts.isRowStructurallyEligible ||
    ((r) =>
      Boolean(r?.applicationPhoneNumberId) &&
      r?.providerClassification === "call_control" &&
      r?.discrepancyStatus !== "mismatch_provider_resource_id" &&
      r?.discrepancyStatus !== "app_only_missing_from_provider" &&
      r?.excludesFromCanary !== true);

  if (requested) {
    const match = (rows || []).find(
      (r) => String(r.applicationPhoneNumberId) === requested
    );
    if (!match) {
      return {
        ok: false,
        reason: "requested_did_not_found",
        candidate: null,
        eligiblePoolSize: 0,
        blockers: ["requested_did_not_found"],
      };
    }
    return {
      ok: true,
      reason: "explicit_application_phone_number_id",
      candidate: match,
      eligiblePoolSize: 1,
      blockers: [],
    };
  }

  const pool = (rows || []).filter(structural);
  if (pool.length === 0) {
    return {
      ok: false,
      reason: "no_canary_candidate",
      candidate: null,
      eligiblePoolSize: 0,
      blockers: ["no_canary_candidate"],
    };
  }
  if (pool.length > 1) {
    return {
      ok: false,
      reason: "multiple_canary_candidates",
      candidate: null,
      eligiblePoolSize: pool.length,
      blockers: ["multiple_canary_candidates"],
      sampleApplicationPhoneNumberIds: pool
        .slice(0, 5)
        .map((r) => String(r.applicationPhoneNumberId)),
    };
  }
  return {
    ok: true,
    reason: "single_exclusive_candidate",
    candidate: pool[0],
    eligiblePoolSize: 1,
    blockers: [],
  };
}

/**
 * Issue an ephemeral canary authorization decision.
 * Never a permanent token — expires with inventory freshness window.
 */
export function issueCanaryAuthorizationDecision({
  eligible = false,
  blockers = [],
  exclusivity = null,
  inventoryEvidence = null,
  fingerprint = null,
  applicationPhoneNumberId = null,
  ownerUserId = null,
  e164Redacted = null,
  now = new Date().toISOString(),
  env = process.env,
} = {}) {
  const maxAgeMs = resolveInventoryMaxAgeMs(env);
  const nowMs = Date.parse(String(now));
  const expiresAt =
    Number.isFinite(nowMs) && maxAgeMs != null
      ? new Date(nowMs + maxAgeMs).toISOString()
      : null;

  const allBlockers = [
    ...new Set([
      ...(Array.isArray(blockers) ? blockers : []),
      ...(exclusivity?.blockers || []),
      ...(inventoryEvidence?.ok === false ? inventoryEvidence.blockers || [] : []),
      ...(maxAgeMs == null ? ["provider_inventory_max_age_config_invalid"] : []),
      ...(!fingerprint ? ["evidence_fingerprint_missing"] : []),
    ]),
  ];

  const authorized =
    eligible === true &&
    allBlockers.length === 0 &&
    exclusivity?.ok === true &&
    inventoryEvidence?.ok === true &&
    Boolean(fingerprint);

  return {
    authorized,
    permanent: false,
    kind: "ephemeral_preflight",
    notPermanentAuthorization: true,
    m81Status: "CRITICAL_OPEN",
    canCloseM81: false,
    canaryExecutionAllowed: false,
    expiresAt,
    issuedAt: Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : null,
    evidenceFingerprint: fingerprint,
    applicationPhoneNumberId: applicationPhoneNumberId
      ? String(applicationPhoneNumberId)
      : null,
    ownerUserIdRedacted: ownerUserId
      ? String(ownerUserId).length <= 8
        ? `${String(ownerUserId).slice(0, 2)}…`
        : `${String(ownerUserId).slice(0, 4)}…${String(ownerUserId).slice(-4)}`
      : null,
    e164Redacted: e164Redacted || null,
    inventoryFetchedAt: inventoryEvidence?.fetchedAt || null,
    blockers: authorized ? [] : allBlockers,
    note: authorized
      ? "Ephemeral preflight PASS only — revalidate with fresh evidence immediately before any controlled canary; M8.1 remains OPEN."
      : "Canary authorization refused — fail closed.",
  };
}

/**
 * Revalidate a prior ephemeral approval against current evidence fingerprint.
 * Any change invalidates the prior PASS.
 */
export function revalidateCanaryAuthorization(priorDecision, current = {}) {
  const blockers = [];
  if (!priorDecision || priorDecision.authorized !== true) {
    blockers.push("no_prior_authorization");
  }
  if (priorDecision?.permanent === true || priorDecision?.notPermanentAuthorization === false) {
    blockers.push("permanent_authorization_forbidden");
  }
  const nowMs = Date.parse(String(current.now || new Date().toISOString()));
  const expMs = Date.parse(String(priorDecision?.expiresAt || ""));
  if (priorDecision?.expiresAt && Number.isFinite(expMs) && Number.isFinite(nowMs) && nowMs > expMs) {
    blockers.push("prior_authorization_expired");
  }
  if (
    !current.evidenceFingerprint ||
    !priorDecision?.evidenceFingerprint ||
    current.evidenceFingerprint !== priorDecision.evidenceFingerprint
  ) {
    blockers.push("evidence_fingerprint_changed");
  }
  if (current.inventoryEvidence && current.inventoryEvidence.ok !== true) {
    blockers.push(...(current.inventoryEvidence.blockers || ["provider_inventory_invalid"]));
  }
  if (current.eligible !== true) {
    blockers.push("candidate_no_longer_eligible");
  }
  if (
    priorDecision?.applicationPhoneNumberId &&
    current.applicationPhoneNumberId &&
    String(priorDecision.applicationPhoneNumberId) !== String(current.applicationPhoneNumberId)
  ) {
    blockers.push("application_phone_number_id_changed");
  }

  const uniq = [...new Set(blockers)];
  return {
    valid: uniq.length === 0,
    blockers: uniq,
    priorAuthorized: priorDecision?.authorized === true,
    notPermanentAuthorization: true,
    canaryExecutionAllowed: false,
    m81Status: "CRITICAL_OPEN",
    note:
      uniq.length === 0
        ? "Prior ephemeral approval still matches current evidence fingerprint — still requires controlled live proof; not M8.1 closure."
        : "Prior preflight PASS invalidated — re-run full preflight.",
  };
}

/**
 * D1 in-process claim — NOT authoritative for multi-instance exclusivity.
 * M8.1-D2: use m81CanaryReservationService (Mongo atomic fencing) instead.
 * Kept for regression coverage of the D1 helper only.
 */
const _canarySlotClaims = new Map();

export function resetCanarySlotClaimsForTests() {
  _canarySlotClaims.clear();
}

/**
 * @deprecated D2 — in-memory only; insufficient across backend instances.
 * @param {string} slotKey e.g. "m81-canary"
 * @param {{ applicationPhoneNumberId: string, ownerUserId?: string }} claim
 * @param {{ now?: string }} [opts]
 */
export function tryClaimSingleCanarySlot(slotKey, claim, opts = {}) {
  const key = String(slotKey || "m81-canary");
  const id = claim?.applicationPhoneNumberId
    ? String(claim.applicationPhoneNumberId)
    : null;
  if (!id) {
    return {
      ok: false,
      reason: "missing_application_phone_number_id",
      blockers: ["missing_claim_id"],
      distributed: false,
      authoritative: false,
    };
  }
  const existing = _canarySlotClaims.get(key);
  if (existing && existing.applicationPhoneNumberId !== id) {
    return {
      ok: false,
      reason: "canary_slot_held_by_other_did",
      blockers: ["concurrent_canary_claim_rejected"],
      heldApplicationPhoneNumberId: existing.applicationPhoneNumberId,
      distributed: false,
      authoritative: false,
    };
  }
  const entry = {
    applicationPhoneNumberId: id,
    ownerUserId: claim.ownerUserId ? String(claim.ownerUserId) : null,
    claimedAt: String(opts.now || new Date().toISOString()),
  };
  _canarySlotClaims.set(key, entry);
  return {
    ok: true,
    reason: "claimed_in_process_only",
    claim: entry,
    blockers: [],
    distributed: false,
    authoritative: false,
    note: "Not valid across instances — use acquireCanaryReservation (D2)",
  };
}

/**
 * Summary integrity: never report success when blockers exist.
 */
export function assertCanarySummaryConsistent({
  eligible = false,
  authorized = false,
  blockers = [],
  inventoryEvidenceOk = false,
} = {}) {
  const issues = [];
  if ((eligible || authorized) && Array.isArray(blockers) && blockers.length > 0) {
    issues.push("success_with_blockers");
  }
  if (authorized && !eligible) issues.push("authorized_without_eligible");
  if (authorized && inventoryEvidenceOk !== true) {
    issues.push("authorized_without_fresh_inventory");
  }
  if (eligible === true && authorized === true && inventoryEvidenceOk !== true) {
    issues.push("eligible_authorized_stale_inventory");
  }
  return {
    ok: issues.length === 0,
    issues,
    summaryStatus:
      issues.length > 0
        ? "fail"
        : authorized
          ? "ephemeral_pass"
          : eligible
            ? "eligible_unauthorized"
            : "blocked",
  };
}
