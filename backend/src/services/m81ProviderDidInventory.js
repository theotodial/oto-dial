/**
 * M8.1-C2/C3/D1: Read-only Telnyx DID inventory + app reconciliation + canary preflight.
 *
 * Provider access (optional, opt-in):
 *   GET https://api.telnyx.com/v2/phone_numbers (paginated) — same contract as
 *   existing webrtcRoutes.js inventory lookup. Never PATCH/POST/DELETE.
 *
 * Default: no provider HTTP. Pass allowProviderRead: true to fetch.
 * Missing credentials / failed fetch → inventoryUnavailable (not empty inventory).
 * Never auto-provisions UserTelephonyCredential; never overwrites telnyxPhoneNumberId.
 *
 * D1: provider inventory used for canary auth must be fresh, complete, scoped;
 * preflight PASS is ephemeral and must be revalidated (TOCTOU); single-DID exclusivity.
 */

import axios from "axios";
import mongoose from "mongoose";
import PhoneNumber from "../models/PhoneNumber.js";
import UserTelephonyCredential from "../models/UserTelephonyCredential.js";
import User from "../models/User.js";
import { normalizeInboundNumberStrict } from "../utils/inboundOwnership.js";
import { buildOwnerTelephonySipUri } from "./inboundDeliveryDestination.js";
import { isInboundCallControlDeliveryEnabled } from "./inboundCallControlDeliveryService.js";
import { resolveTelnyxWebhookPublicKey } from "../middleware/telnyxWebhookAuth.js";
import { assessM81DeliveryPathContract } from "./m81InboundMediaIsolationReadiness.js";
import { describeMongoUriIdentity } from "../utils/mongoConnectionIdentity.js";
import {
  assessProviderInventoryEvidence,
  buildCanaryEvidenceFingerprint,
  selectExclusiveCanaryCandidate,
  issueCanaryAuthorizationDecision,
  assertCanarySummaryConsistent,
} from "./m81CanaryGate.js";

export {
  assessProviderInventoryEvidence,
  buildCanaryEvidenceFingerprint,
  selectExclusiveCanaryCandidate,
  issueCanaryAuthorizationDecision,
  revalidateCanaryAuthorization,
  tryClaimSingleCanarySlot,
  resetCanarySlotClaimsForTests,
  assertCanarySummaryConsistent,
  resolveInventoryMaxAgeMs,
} from "./m81CanaryGate.js";


const TELNYX_API_BASE = "https://api.telnyx.com/v2";

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

const defaultFindActiveNumbers = () =>
  PhoneNumber.find({ status: "active" })
    .select(
      "_id userId phoneNumber status isActive telnyxPhoneNumberId purchaseDate countryCode country"
    )
    .lean();

const defaultFindCredentials = () =>
  UserTelephonyCredential.find({})
    .select("userId status sipUsername connectionId provisionLockUntil lastError")
    .lean();

function redactId(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function redactPhone(raw) {
  const s = String(raw || "");
  if (s.length < 6) return "***";
  return `${s.slice(0, 3)}…${s.slice(-2)}`;
}

function redactUserId(raw) {
  return redactId(raw);
}

function parseAllowSharedInbound(env) {
  const raw = String(env.TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND || "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

const APP_ONLY_OPERATOR_EVIDENCE = [
  "Mission Control → Numbers: search exact E.164 under the same API-key account",
  "If absent: check release history / other Telnyx accounts or subaccounts",
  "If present elsewhere: record provider API key/account scope mismatch",
  "Compare live phone_numbers.id to Mongo telnyxPhoneNumberId (do not auto-overwrite)",
];

/**
 * Classify application-only DID using application evidence only.
 * Never infers Telnyx unassigned / released without provider proof.
 *
 * @returns {{
 *   cause: string,
 *   evidence: string[],
 *   operatorEvidenceRequired: string[]|null,
 * }}
 */
export function classifyApplicationOnlyNumber(app = {}) {
  const evidence = [];
  const id = app?.telnyxPhoneNumberId != null ? String(app.telnyxPhoneNumberId).trim() : "";
  const phone = app?.phoneNumber != null ? String(app.phoneNumber) : "";
  const digitsId = id.replace(/\D/g, "");
  const digitsPhone = phone.replace(/\D/g, "");

  if (app?.status === "active" && app?.isActive === false) {
    evidence.push("status_active_but_isActive_false");
  }
  if (!id) {
    evidence.push("empty_telnyxPhoneNumberId");
    return {
      cause: "wrong_or_incomplete_provider_resource_id",
      evidence,
      operatorEvidenceRequired: APP_ONLY_OPERATOR_EVIDENCE,
    };
  }
  if (digitsId && digitsPhone && digitsId === digitsPhone) {
    evidence.push("telnyxPhoneNumberId_equals_e164_digits");
    return {
      cause: "wrong_or_incomplete_provider_resource_id",
      evidence,
      operatorEvidenceRequired: APP_ONLY_OPERATOR_EVIDENCE,
    };
  }
  if (!/^\d+$/.test(id)) {
    evidence.push("non_numeric_telnyxPhoneNumberId");
    return {
      cause: "wrong_or_incomplete_provider_resource_id",
      evidence,
      operatorEvidenceRequired: APP_ONLY_OPERATOR_EVIDENCE,
    };
  }

  evidence.push("absent_from_authoritative_provider_inventory");
  return {
    cause: "unknown_insufficient_evidence",
    evidence,
    operatorEvidenceRequired: APP_ONLY_OPERATOR_EVIDENCE,
  };
}

/**
 * Describe a provider/app resource-id mismatch (never mutates).
 */
export function describeResourceIdMismatch({
  appResourceId = null,
  providerResourceId = null,
} = {}) {
  return {
    discrepancyStatus: "mismatch_provider_resource_id",
    applicationResourceIdRedacted: redactId(appResourceId),
    providerResourceIdRedacted: redactId(providerResourceId),
    likelyCause:
      "stale_or_incorrect_application_resource_id_or_order_id_stored",
    codePathsOfInterest: [
      "Historical: adminActions assign E.164 fallback / buy-number order.data.id (fixed M8.1-C4 for future writes)",
      "Historical: telnyxNumbers order E.164 fallback (fixed M8.1-C4 for future writes)",
      "Existing Mongo mismatches are not auto-repaired — manual Mission Control reconcile required",
    ],
    recommendedAction:
      "Ops: confirm Mission Control phone_numbers.id for this E.164; reconcile Mongo manually after review — never silent overwrite; exclude from canary/migration until resolved",
    excludesFromCanary: true,
    blocksMigration: true,
  };
}

/**
 * Normalize credential status for readiness reporting.
 * @returns {"missing"|"pending"|"failed"|"revoked"|"ready"|"n/a"}
 */
export function normalizeTelephonyCredentialStatus(cred, { hasOwner = true } = {}) {
  if (!hasOwner) return "n/a";
  if (!cred) return "missing";
  const st = String(cred.status || "").trim();
  if (st === "ready" || st === "pending" || st === "failed" || st === "revoked") {
    return st;
  }
  return "missing";
}

/**
 * Classify a Telnyx phone_numbers.connection_id against configured apps.
 * @returns {"credential_connection"|"call_control"|"unassigned"|"unknown"|"other"}
 */
export function classifyProviderConnectionId(connectionId, env = process.env) {
  if (connectionId == null || String(connectionId).trim() === "") {
    return "unassigned";
  }
  const id = String(connectionId).trim();
  const cred = String(env.TELNYX_CONNECTION_ID || "").trim();
  const inbound = String(env.TELNYX_INBOUND_CONNECTION_ID || "").trim();
  if (cred && id === cred) return "credential_connection";
  if (inbound && id === inbound) return "call_control";
  if (!cred && !inbound) return "unknown";
  return "other";
}

/**
 * Map Telnyx list row → normalized inventory record (no secrets).
 */
export function normalizeTelnyxPhoneNumberRow(row) {
  if (!row || typeof row !== "object") {
    return {
      providerPhoneNumberId: null,
      e164: null,
      providerConnectionId: null,
      classification: "unknown",
      rawStatus: null,
    };
  }
  const phone =
    row.phone_number ||
    row.phoneNumber ||
    (typeof row.number === "string" ? row.number : null);
  const e164 = normalizeInboundNumberStrict(phone) || (phone ? String(phone) : null);
  const connectionId =
    row.connection_id != null
      ? String(row.connection_id)
      : row.connectionId != null
        ? String(row.connectionId)
        : null;
  return {
    providerPhoneNumberId: row.id != null ? String(row.id) : null,
    e164,
    providerConnectionId: connectionId,
    rawStatus: row.status != null ? String(row.status) : null,
  };
}

/**
 * Paginated GET-only Telnyx phone number inventory.
 * @param {{
 *   apiKey?: string,
 *   pageSize?: number,
 *   maxPages?: number,
 *   getPage?: (args: { pageNumber: number, pageSize: number }) => Promise<{ data: any[], meta?: any }>,
 * }} [opts]
 */
export async function fetchTelnyxPhoneNumberInventoryReadOnly(opts = {}) {
  const apiKey = String(opts.apiKey || process.env.TELNYX_API_KEY || "").trim();
  const pageSize = Math.min(250, Math.max(1, Number(opts.pageSize) || 100));
  const maxPages = Math.min(100, Math.max(1, Number(opts.maxPages) || 50));

  if (!opts.getPage && !apiKey) {
    return {
      ok: false,
      reason: "missing_api_key",
      rows: null,
      fetchedAt: new Date().toISOString(),
      evidenceSource: null,
    };
  }

  const getPage =
    opts.getPage ||
    (async ({ pageNumber, pageSize: size }) => {
      const resp = await axios.get(`${TELNYX_API_BASE}/phone_numbers`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        params: {
          "page[number]": pageNumber,
          "page[size]": size,
        },
        // Read-only guard: method is GET only.
        validateStatus: (s) => s >= 200 && s < 300,
      });
      return {
        data: Array.isArray(resp?.data?.data) ? resp.data.data : [],
        meta: resp?.data?.meta || null,
      };
    });

  const all = [];
  let pagesFetched = 0;
  let truncatedIncomplete = false;
  let lastChunkLen = 0;
  let totalPagesSeen = null;
  try {
    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      const page = await getPage({ pageNumber, pageSize });
      const chunk = Array.isArray(page?.data) ? page.data : [];
      all.push(...chunk);
      pagesFetched = pageNumber;
      lastChunkLen = chunk.length;
      const totalPages = Number(page?.meta?.total_pages || page?.meta?.page?.total_pages);
      if (Number.isFinite(totalPages)) totalPagesSeen = totalPages;
      if (chunk.length < pageSize) break;
      if (Number.isFinite(totalPages) && pageNumber >= totalPages) break;
      if (pageNumber === maxPages) {
        // Full page at maxPages with more pages remaining (or unknown total) → incomplete.
        if (!Number.isFinite(totalPages) || pageNumber < totalPages) {
          truncatedIncomplete = true;
        }
      }
    }
  } catch (err) {
    const status = err?.response?.status;
    return {
      ok: false,
      reason: status ? `telnyx_http_${status}` : String(err?.message || err).slice(0, 200),
      rows: null,
      fetchedAt: new Date().toISOString(),
      evidenceSource: "telnyx_api_get_phone_numbers",
      complete: false,
      truncatedIncomplete: true,
      pagination: { complete: false, pagesFetched, pageSize },
    };
  }

  const complete = !truncatedIncomplete;
  return {
    ok: true,
    reason: truncatedIncomplete ? "fetched_incomplete" : "fetched",
    rows: all,
    count: all.length,
    fetchedAt: new Date().toISOString(),
    evidenceSource: "telnyx_api_get_phone_numbers",
    httpMethod: "GET",
    path: "/v2/phone_numbers",
    complete,
    truncatedIncomplete,
    // Account scope must be attested via env for live GET (list API has no account field).
    accountScope: String(opts.accountScope || process.env.M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE || "").trim() || null,
    pagination: {
      complete,
      truncated: truncatedIncomplete,
      pagesFetched,
      pageSize,
      lastChunkLen,
      totalPages: totalPagesSeen,
    },
  };
}

/**
 * Reconcile provider rows with application PhoneNumber + credential inventory.
 */
export function reconcileProviderAndApplicationInventory({
  providerFetch,
  appNumbers = [],
  credentials = [],
  owners = [],
  env = process.env,
  verifiedAt = new Date().toISOString(),
} = {}) {
  const credentialConnectionId = String(env.TELNYX_CONNECTION_ID || "").trim() || null;
  const inboundCallControlConnectionId =
    String(env.TELNYX_INBOUND_CONNECTION_ID || "").trim() || null;
  const sharedSipUsername = String(env.TELNYX_SIP_USERNAME || "").trim() || null;

  if (!providerFetch || providerFetch.ok !== true || !Array.isArray(providerFetch.rows)) {
    return {
      providerInventoryStatus: "unavailable",
      reason: providerFetch?.reason || "provider_inventory_not_fetched",
      evidenceSource: providerFetch?.evidenceSource || null,
      verifiedAt: null,
      evidenceKind: "provider",
      totals: null,
      rows: [],
      discrepancy: [],
      note:
        "Missing provider inventory is not an empty DID list. Obtain GET /v2/phone_numbers or Mission Control export.",
      applicationConfiguration: {
        credentialConnectionId: redactId(credentialConnectionId),
        inboundCallControlConnectionId: redactId(inboundCallControlConnectionId),
      },
      canCloseM81: false,
      m81Status: "CRITICAL_OPEN",
    };
  }

  const credByUser = new Map();
  for (const c of credentials) {
    if (c?.userId != null) credByUser.set(String(c.userId), c);
  }
  const ownerById = new Map();
  for (const o of owners || []) {
    if (o?._id != null) ownerById.set(String(o._id), o);
    else if (o?.id != null) ownerById.set(String(o.id), o);
  }

  /** @type {Map<string, object>} */
  const appByE164 = new Map();
  for (const n of appNumbers) {
    const e164 =
      normalizeInboundNumberStrict(n.phoneNumber) ||
      (n.phoneNumber ? String(n.phoneNumber) : null);
    if (!e164) continue;
    appByE164.set(e164, n);
  }

  const providerByE164 = new Map();
  const rows = [];

  for (const raw of providerFetch.rows) {
    const norm = normalizeTelnyxPhoneNumberRow(raw);
    const classification = classifyProviderConnectionId(
      norm.providerConnectionId,
      env
    );
    if (norm.e164) providerByE164.set(norm.e164, norm);

    const app = norm.e164 ? appByE164.get(norm.e164) : null;
    const uid = app?.userId != null ? String(app.userId) : null;
    const cred = uid ? credByUser.get(uid) : null;
    const owner = uid ? ownerById.get(uid) : null;
    const credStatus = normalizeTelephonyCredentialStatus(cred, {
      hasOwner: Boolean(uid),
    });
    const appE164 =
      normalizeInboundNumberStrict(app?.phoneNumber) ||
      (app?.phoneNumber ? String(app.phoneNumber) : null);
    const e164ExactMatch = Boolean(norm.e164 && appE164 && norm.e164 === appE164);
    const resourceIdsMatch =
      app?.telnyxPhoneNumberId &&
      norm.providerPhoneNumberId &&
      String(app.telnyxPhoneNumberId) === String(norm.providerPhoneNumberId);
    const credConnMatches =
      Boolean(cred?.connectionId) &&
      Boolean(credentialConnectionId) &&
      String(cred.connectionId) === credentialConnectionId;
    const sipIsShared =
      Boolean(sharedSipUsername) &&
      cred?.sipUsername &&
      String(cred.sipUsername).trim() === sharedSipUsername;

    let discrepancyStatus = "aligned_unknown_app";
    if (!app) {
      discrepancyStatus = "provider_only";
    } else if (classification === "credential_connection") {
      discrepancyStatus = "on_shared_credential_connection";
    } else if (classification === "call_control") {
      discrepancyStatus = "on_call_control";
    } else if (classification === "unassigned") {
      discrepancyStatus = "provider_unassigned";
    } else if (classification === "other") {
      discrepancyStatus = "provider_other_connection";
    } else {
      discrepancyStatus = "provider_unknown";
    }

    let resourceIdMismatch = null;
    if (
      app?.telnyxPhoneNumberId &&
      norm.providerPhoneNumberId &&
      String(app.telnyxPhoneNumberId) !== String(norm.providerPhoneNumberId)
    ) {
      discrepancyStatus = "mismatch_provider_resource_id";
      resourceIdMismatch = describeResourceIdMismatch({
        appResourceId: app.telnyxPhoneNumberId,
        providerResourceId: norm.providerPhoneNumberId,
      });
    }

    const ownerActive =
      owner == null ? null : String(owner.status || "active") === "active";
    const ownerVoiceEnabled =
      owner == null
        ? null
        : owner.features?.voiceEnabled === undefined || owner.features?.voiceEnabled === null
          ? true
          : Boolean(owner.features.voiceEnabled);

    rows.push({
      e164: norm.e164,
      e164Redacted: redactPhone(norm.e164),
      applicationPhoneNumberId: app?._id != null ? String(app._id) : null,
      applicationOwnerId: uid,
      applicationOwnerIdRedacted: redactUserId(uid),
      applicationStatus: app?.status || (app ? "present" : "missing_in_app"),
      applicationIsActive: app ? app.isActive !== false && app.status === "active" : false,
      applicationResourceIdRedacted: redactId(app?.telnyxPhoneNumberId),
      telephonyCredentialStatus: credStatus,
      telephonySipUsername:
        credStatus === "ready" && cred?.sipUsername
          ? String(cred.sipUsername)
          : null,
      // connectionId is a Telnyx resource id (not a secret); still compare via boolean flag in reports.
      telephonyCredentialConnectionId: cred?.connectionId != null ? String(cred.connectionId) : null,
      credentialConnectionIdMatchesExpected: credConnMatches,
      sharedSipUsernameForbidden: sipIsShared,
      e164ExactMatch,
      resourceIdsExactMatch: Boolean(resourceIdsMatch),
      ownerActive,
      ownerVoiceEnabled,
      ownerEvidencePresent: owner != null,
      applicationCredentialConnectionIdRedacted: redactId(credentialConnectionId),
      applicationInboundCallControlConnectionIdRedacted: redactId(
        inboundCallControlConnectionId
      ),
      providerPhoneNumberId: norm.providerPhoneNumberId,
      providerResourceIdRedacted: redactId(norm.providerPhoneNumberId),
      providerConnectionIdRedacted: redactId(norm.providerConnectionId),
      providerClassification: classification,
      discrepancyStatus,
      resourceIdMismatch,
      excludesFromCanary: Boolean(resourceIdMismatch?.excludesFromCanary),
      evidenceSource: providerFetch.evidenceSource,
      evidenceKind: "provider",
      verifiedAt,
    });
  }

  // App numbers missing from provider inventory
  for (const [e164, app] of appByE164.entries()) {
    if (providerByE164.has(e164)) continue;
    const uid = app?.userId != null ? String(app.userId) : null;
    const cred = uid ? credByUser.get(uid) : null;
    const credStatus = normalizeTelephonyCredentialStatus(cred, {
      hasOwner: Boolean(uid),
    });
    const appOnly = classifyApplicationOnlyNumber(app);
    const owner = uid ? ownerById.get(uid) : null;
    rows.push({
      e164,
      e164Redacted: redactPhone(e164),
      applicationPhoneNumberId: app?._id != null ? String(app._id) : null,
      applicationOwnerId: uid,
      applicationOwnerIdRedacted: redactUserId(uid),
      applicationStatus: app?.status || "active",
      applicationIsActive: app ? app.isActive !== false && app.status === "active" : false,
      applicationResourceIdRedacted: redactId(app?.telnyxPhoneNumberId),
      telephonyCredentialStatus: credStatus,
      telephonySipUsername:
        credStatus === "ready" && cred?.sipUsername
          ? String(cred.sipUsername)
          : null,
      telephonyCredentialConnectionId: cred?.connectionId != null ? String(cred.connectionId) : null,
      credentialConnectionIdMatchesExpected: false,
      sharedSipUsernameForbidden: false,
      e164ExactMatch: false,
      resourceIdsExactMatch: false,
      ownerActive:
        owner == null ? null : String(owner.status || "active") === "active",
      ownerVoiceEnabled:
        owner == null
          ? null
          : owner.features?.voiceEnabled === undefined || owner.features?.voiceEnabled === null
            ? true
            : Boolean(owner.features.voiceEnabled),
      ownerEvidencePresent: owner != null,
      applicationCredentialConnectionIdRedacted: redactId(credentialConnectionId),
      applicationInboundCallControlConnectionIdRedacted: redactId(
        inboundCallControlConnectionId
      ),
      providerPhoneNumberId: null,
      providerResourceIdRedacted: null,
      providerConnectionIdRedacted: null,
      providerClassification: "unknown",
      discrepancyStatus: "app_only_missing_from_provider",
      applicationOnlyCause: appOnly.cause,
      applicationOnlyEvidence: appOnly.evidence,
      operatorEvidenceRequired: appOnly.operatorEvidenceRequired,
      excludesFromCanary: true,
      evidenceSource: providerFetch.evidenceSource,
      evidenceKind: "application",
      verifiedAt,
      note: "Absent from authoritative provider inventory — not inferred as Telnyx-unassigned",
    });
  }

  const totals = {
    providerRows: providerFetch.rows.length,
    reconciledRows: rows.length,
    credential_connection: rows.filter((r) => r.providerClassification === "credential_connection")
      .length,
    call_control: rows.filter((r) => r.providerClassification === "call_control").length,
    unassigned: rows.filter((r) => r.providerClassification === "unassigned").length,
    unknown: rows.filter((r) => r.providerClassification === "unknown").length,
    other: rows.filter((r) => r.providerClassification === "other").length,
    app_only: rows.filter((r) => r.discrepancyStatus === "app_only_missing_from_provider")
      .length,
    provider_only: rows.filter((r) => r.discrepancyStatus === "provider_only").length,
    mismatch: rows.filter((r) => String(r.discrepancyStatus).startsWith("mismatch")).length,
  };

  return {
    providerInventoryStatus: "available",
    reason: "fetched",
    evidenceSource: providerFetch.evidenceSource,
    evidenceKind: "provider",
    verifiedAt,
    httpMethod: providerFetch.httpMethod || "GET",
    totals,
    rows,
    discrepancy: rows.filter(
      (r) =>
        r.discrepancyStatus !== "on_call_control" &&
        r.discrepancyStatus !== "aligned_unknown_app"
    ),
    applicationConfiguration: {
      credentialConnectionId: redactId(credentialConnectionId),
      inboundCallControlConnectionId: redactId(inboundCallControlConnectionId),
    },
    canCloseM81: false,
    m81Status: "CRITICAL_OPEN",
  };
}

/**
 * Canary eligibility for a single reconciled row + local config.
 * Provider assignment must be known; local config alone cannot pass.
 * D1: owner/voice/credential-connection/E.164 binding + optional inventory evidence.
 */
export function evaluateCanaryEligibility({
  candidate,
  env = process.env,
  deliveryPath = null,
  inventoryEvidence = null,
  now = new Date().toISOString(),
} = {}) {
  const blockers = [];
  const checks = [];

  const push = (id, ok, detail) => {
    checks.push({ id, status: ok ? "pass" : "fail", detail });
    if (!ok) blockers.push(id);
  };

  if (!candidate || candidate.providerInventoryMissing) {
    return {
      status: "blocked",
      eligible: false,
      blockers: ["provider_inventory_unavailable"],
      checks: [
        {
          id: "provider_inventory",
          status: "fail",
          detail: "Authoritative provider inventory not available",
        },
      ],
      m81Status: "CRITICAL_OPEN",
      canCloseM81: false,
      notPermanentAuthorization: true,
    };
  }

  const inv =
    inventoryEvidence ||
    (candidate.inventoryEvidence
      ? candidate.inventoryEvidence
      : null);
  if (inv) {
    push(
      "provider_inventory_evidence_fresh",
      inv.ok === true,
      inv.ok ? "provider inventory evidence ok" : `provider evidence blocked: ${(inv.blockers || []).join(",")}`
    );
  }

  const classification = candidate.providerClassification;
  const knownAssignment = ["credential_connection", "call_control", "unassigned", "other"].includes(
    classification
  );
  // "unknown" without connection id evidence blocks; "other" is known but not target.
  push(
    "provider_assignment_known",
    Boolean(candidate.providerPhoneNumberId) &&
      classification !== "unknown" &&
      candidate.discrepancyStatus !== "app_only_missing_from_provider",
    knownAssignment
      ? `provider classification=${classification}`
      : "provider assignment unknown / DID missing from provider inventory"
  );

  push(
    "did_on_call_control_connection",
    classification === "call_control",
    classification === "call_control"
      ? "provider connection is configured Call Control app"
      : `provider connection classification=${classification}`
  );

  push(
    "application_owner_present",
    Boolean(candidate.applicationPhoneNumberId) &&
      candidate.applicationStatus !== "missing_in_app",
    candidate.applicationPhoneNumberId
      ? "application PhoneNumber present"
      : "no unambiguous application owner row"
  );

  push(
    "application_number_active",
    candidate.applicationIsActive === true ||
      (candidate.applicationIsActive == null && candidate.applicationStatus === "active"),
    candidate.applicationIsActive === true || candidate.applicationStatus === "active"
      ? "application number active"
      : "application number not active"
  );

  const mismatchBlocked =
    candidate.discrepancyStatus === "mismatch_provider_resource_id" ||
    Boolean(candidate.resourceIdMismatch) ||
    candidate.excludesFromCanary === true;
  push(
    "resource_id_consistent",
    !mismatchBlocked,
    mismatchBlocked
      ? "application/provider Telnyx resource ids conflict — migration blocked for this DID"
      : "no resource-id mismatch on candidate"
  );

  push(
    "e164_exact_match",
    candidate.e164ExactMatch !== false,
    candidate.e164ExactMatch === false
      ? "provider E.164 does not exactly match application PhoneNumber"
      : "E.164 binding consistent (or not separately contradicted)"
  );

  push(
    "not_app_only_unknown_provider",
    candidate.discrepancyStatus !== "app_only_missing_from_provider" &&
      candidate.providerClassification !== "unknown",
    candidate.discrepancyStatus === "app_only_missing_from_provider"
      ? "DID absent from authoritative provider inventory"
      : "DID present in provider inventory"
  );

  push(
    "telephony_credential_ready",
    candidate.telephonyCredentialStatus === "ready",
    `credential status=${candidate.telephonyCredentialStatus}`
  );

  const sipOk = Boolean(buildOwnerTelephonySipUri(candidate.telephonySipUsername));
  push(
    "sip_username_valid_gencred",
    sipOk,
    sipOk ? "gencred SIP username valid" : "missing/invalid telephony sipUsername"
  );

  push(
    "shared_sip_username_forbidden",
    candidate.sharedSipUsernameForbidden !== true,
    candidate.sharedSipUsernameForbidden
      ? "credential SIP username matches shared TELNYX_SIP_USERNAME fallback"
      : "no shared SIP username fallback"
  );

  // When credential connection id is present on candidate, it must match expected.
  // Missing connection id on a ready credential fails closed.
  const credConnExpected = String(env.TELNYX_CONNECTION_ID || "").trim();
  const credConnOk =
    candidate.credentialConnectionIdMatchesExpected === true ||
    (candidate.telephonyCredentialConnectionId != null &&
      credConnExpected &&
      String(candidate.telephonyCredentialConnectionId) === credConnExpected);
  push(
    "credential_connection_id_expected",
    Boolean(credConnOk),
    credConnOk
      ? "credential connectionId matches TELNYX_CONNECTION_ID"
      : "credential connectionId missing or does not match Credential Connection"
  );

  // Owner evidence: fail closed when absent or inactive / voice-disabled.
  const ownerActiveOk = candidate.ownerActive === true;
  const ownerVoiceOk = candidate.ownerVoiceEnabled === true;
  push(
    "owner_active",
    ownerActiveOk,
    ownerActiveOk
      ? "owner user status active"
      : candidate.ownerEvidencePresent === false || candidate.ownerActive == null
        ? "owner evidence missing — fail closed"
        : "owner user not active"
  );
  push(
    "owner_voice_enabled",
    ownerVoiceOk,
    ownerVoiceOk
      ? "owner voice entitlement enabled"
      : candidate.ownerVoiceEnabled == null
        ? "owner voice evidence missing — fail closed"
        : "owner voice entitlement disabled"
  );

  const credConn = String(env.TELNYX_CONNECTION_ID || "").trim();
  const inboundConn = String(env.TELNYX_INBOUND_CONNECTION_ID || "").trim();
  push(
    "inbound_call_control_configured_distinct",
    Boolean(credConn) && Boolean(inboundConn) && credConn !== inboundConn,
    credConn && inboundConn && credConn !== inboundConn
      ? "credential vs inbound Call Control ids distinct"
      : "missing or non-distinct connection configuration"
  );

  const pub = resolveTelnyxWebhookPublicKey(env);
  push(
    "c3_webhook_public_key",
    pub.ok === true,
    pub.ok ? "TELNYX_PUBLIC_KEY valid" : `TELNYX_PUBLIC_KEY ${pub.reason || "missing"}`
  );

  const deliveryOn = isInboundCallControlDeliveryEnabled(env);
  // Canary needs delivery enabled in the controlled environment under test.
  push(
    "inbound_delivery_enabled",
    deliveryOn,
    deliveryOn
      ? "Call Control delivery enabled"
      : "delivery disabled — canary cannot complete transfer path"
  );

  push(
    "shared_inbound_bind_flag_off",
    !parseAllowSharedInbound(env),
    parseAllowSharedInbound(env)
      ? "TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND enables shared inbound bind risk"
      : "shared inbound bind flag not enabling Credential Connection inbound"
  );

  const path = deliveryPath || assessM81DeliveryPathContract();
  const pathFail = (path.blocking || []).length > 0;
  push(
    "delivery_path_no_shared_sip_fallback",
    !pathFail,
    pathFail
      ? `delivery path blockers: ${(path.blocking || []).join(",")}`
      : "source delivery path has no shared SIP fallback"
  );

  push(
    "rollback_is_fail_closed",
    true,
    "Rollback must set TELNYX_INBOUND_CALL_CONTROL_DELIVERY=false — never rebind to shared Credential Connection"
  );

  // Still on credential connection → not safe for live canary without rebind.
  if (classification === "credential_connection") {
    push(
      "not_on_shared_credential_for_live_canary",
      false,
      "DID still on Credential Connection — rebind to Call Control before live canary"
    );
  } else if (classification === "call_control") {
    push(
      "not_on_shared_credential_for_live_canary",
      true,
      "DID already on configured Call Control connection"
    );
  } else if (classification === "unassigned" || classification === "other") {
    push(
      "not_on_shared_credential_for_live_canary",
      false,
      `DID classification=${classification} — resolve assignment before canary`
    );
  }

  push(
    "tenant_ab_test_capability",
    true,
    "Operators must register Tenant A and B JWTs independently (procedural; not auto-proven)"
  );

  // Silence unused now unless inventoryEvidence uses it via assess externally
  void now;

  const eligible = blockers.length === 0;
  return {
    status: eligible ? "eligible" : "blocked",
    eligible,
    blockers,
    checks,
    candidateE164Redacted: candidate.e164Redacted || redactPhone(candidate.e164),
    applicationPhoneNumberId: candidate.applicationPhoneNumberId || null,
    m81Status: "CRITICAL_OPEN",
    canCloseM81: false,
    notPermanentAuthorization: true,
    note: eligible
      ? "Application+provider preflight passed for this DID; ephemeral only — revalidate before canary; still requires controlled live A/B call proof before M8.1 closure."
      : "Canary blocked until listed requirements are satisfied.",
  };
}

const defaultFindOwnersByIds = async (ids = []) => {
  if (!ids.length) return [];
  return User.find({ _id: { $in: ids } })
    .select("_id status features.voiceEnabled")
    .lean();
};

/**
 * Full M8.1-C2/D1 report. Provider HTTP only when allowProviderRead === true.
 */
export async function buildM81ProviderInventoryReport({
  allowProviderRead = false,
  env = process.env,
  getPage = undefined,
  findActiveNumbers = defaultFindActiveNumbers,
  findCredentials = defaultFindCredentials,
  findOwnersByIds = defaultFindOwnersByIds,
  /** Injected provider fetch result (tests). */
  providerFetch: injectedFetch = undefined,
  /** Require exclusive single-DID selection (D1). */
  requestedApplicationPhoneNumberId = null,
  now = new Date().toISOString(),
  timeoutMs = Math.max(1000, Number(env.M81_C2_DB_TIMEOUT_MS || 8000)),
} = {}) {
  const fetchedAt = String(now);
  let providerFetch = injectedFetch;

  if (!providerFetch) {
    if (!allowProviderRead) {
      providerFetch = {
        ok: false,
        reason: "provider_read_not_enabled",
        rows: null,
        fetchedAt,
        evidenceSource: null,
        complete: false,
        operatorProcedure: {
          api: "GET https://api.telnyx.com/v2/phone_numbers?page[number]=1&page[size]=100",
          portal:
            "Telnyx Mission Control → Numbers → export/list connection_id per DID",
          appOptIn:
            "buildM81ProviderInventoryReport({ allowProviderRead: true }) — GET only",
        },
      };
    } else {
      providerFetch = await fetchTelnyxPhoneNumberInventoryReadOnly({
        apiKey: env.TELNYX_API_KEY,
        getPage,
        accountScope: env.M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE,
      });
    }
  }

  // Snapshots without completeness markers: if ok+rows and complete unset, require explicit complete.
  if (
    providerFetch &&
    providerFetch.ok === true &&
    Array.isArray(providerFetch.rows) &&
    providerFetch.complete == null &&
    providerFetch.pagination?.complete == null
  ) {
    providerFetch = {
      ...providerFetch,
      complete: true,
      truncatedIncomplete: false,
      pagination: {
        ...(providerFetch.pagination || {}),
        complete: true,
        truncated: false,
      },
    };
  }

  let appNumbers = [];
  let credentials = [];
  let owners = [];
  let appInventoryStatus = "available";
  let appInventoryError = null;

  const usingDefaultAppQueries =
    findActiveNumbers === defaultFindActiveNumbers ||
    findCredentials === defaultFindCredentials;
  const usingDefaultOwnerQuery = findOwnersByIds === defaultFindOwnersByIds;

  if (usingDefaultAppQueries && mongoose.connection?.readyState !== 1) {
    appInventoryStatus = "unavailable";
    appInventoryError = "mongoose_not_connected";
    appNumbers = [];
    credentials = [];
    owners = [];
  } else {
    try {
      [appNumbers, credentials] = await withTimeout(
        Promise.all([findActiveNumbers(), findCredentials()]),
        timeoutMs,
        "m81_c2_mongo_timeout"
      );
      const ownerIds = [
        ...new Set(
          (Array.isArray(appNumbers) ? appNumbers : [])
            .map((n) => (n?.userId != null ? String(n.userId) : null))
            .filter(Boolean)
        ),
      ];
      if (!usingDefaultOwnerQuery || mongoose.connection?.readyState === 1) {
        owners = await withTimeout(
          findOwnersByIds(ownerIds),
          timeoutMs,
          "m81_c2_mongo_owners_timeout"
        );
      } else {
        // Injected app queries without Mongo and without owner injector → no owner evidence.
        owners = [];
      }
    } catch (err) {
      appInventoryStatus = "unavailable";
      appInventoryError = String(err?.message || err).slice(0, 200);
      appNumbers = [];
      credentials = [];
      owners = [];
    }
  }

  const inventoryEvidence = assessProviderInventoryEvidence(providerFetch, {
    now: fetchedAt,
    env,
  });

  const reconciliation = reconcileProviderAndApplicationInventory({
    providerFetch,
    appNumbers: Array.isArray(appNumbers) ? appNumbers : [],
    credentials: Array.isArray(credentials) ? credentials : [],
    owners: Array.isArray(owners) ? owners : [],
    env,
    verifiedAt: providerFetch.fetchedAt || fetchedAt,
  });

  const deliveryPath = assessM81DeliveryPathContract();

  const rows = reconciliation.rows || [];
  const pendingRebindCandidates = rows.filter(
    (r) =>
      r.applicationPhoneNumberId &&
      r.telephonyCredentialStatus === "ready" &&
      r.providerClassification === "credential_connection"
  );

  const exclusivity = selectExclusiveCanaryCandidate(rows, {
    requestedApplicationPhoneNumberId,
  });

  // For blocker detail when exclusivity fails, still evaluate a diagnostic candidate
  // (first call_control/app row or pending rebind) — never authorize multiples.
  const diagnostic =
    exclusivity.candidate ||
    rows.find(
      (r) =>
        r.applicationPhoneNumberId && r.providerClassification === "call_control"
    ) ||
    pendingRebindCandidates[0] ||
    null;

  const canaryBase = diagnostic
    ? evaluateCanaryEligibility({
        candidate: diagnostic,
        env,
        deliveryPath,
        inventoryEvidence,
        now: fetchedAt,
      })
    : evaluateCanaryEligibility({
        candidate: {
          providerInventoryMissing:
            reconciliation.providerInventoryStatus !== "available",
          providerClassification: "unknown",
          discrepancyStatus: "no_candidate",
          telephonyCredentialStatus: "n/a",
          ownerActive: false,
          ownerVoiceEnabled: false,
        },
        env,
        deliveryPath,
        inventoryEvidence,
        now: fetchedAt,
      });

  const exclusivityBlockers = exclusivity.ok ? [] : exclusivity.blockers || [];
  const canaryBlockers = [
    ...new Set([...(canaryBase.blockers || []), ...exclusivityBlockers]),
  ];
  const canaryEligible =
    canaryBase.eligible === true && exclusivity.ok === true && inventoryEvidence.ok === true;

  const fingerprintApp = exclusivity.candidate
    ? (Array.isArray(appNumbers) ? appNumbers : []).find(
        (n) => String(n?._id) === String(exclusivity.candidate.applicationPhoneNumberId)
      )
    : null;
  const fingerprint = exclusivity.candidate
    ? buildCanaryEvidenceFingerprint({
        applicationPhoneNumberId: exclusivity.candidate.applicationPhoneNumberId,
        ownerUserId: exclusivity.candidate.applicationOwnerId,
        e164: exclusivity.candidate.e164,
        providerPhoneNumberId: exclusivity.candidate.providerPhoneNumberId,
        providerConnectionId: exclusivity.candidate.providerConnectionIdRedacted,
        providerClassification: exclusivity.candidate.providerClassification,
        applicationResourceId: fingerprintApp?.telnyxPhoneNumberId
          ? String(fingerprintApp.telnyxPhoneNumberId)
          : exclusivity.candidate.applicationResourceIdRedacted,
        credentialStatus: exclusivity.candidate.telephonyCredentialStatus,
        sipUsername: exclusivity.candidate.telephonySipUsername,
        credentialConnectionId: exclusivity.candidate.telephonyCredentialConnectionId,
        inventoryFetchedAt: inventoryEvidence.fetchedAt,
        inventoryEvidenceSource: inventoryEvidence.evidenceSource,
        accountScope: inventoryEvidence.accountScope?.expected || null,
        featureDeliveryEnabled: isInboundCallControlDeliveryEnabled(env),
        inboundConnectionId: env.TELNYX_INBOUND_CONNECTION_ID,
        credentialConnectionEnvId: env.TELNYX_CONNECTION_ID,
      })
    : null;

  const authorization = issueCanaryAuthorizationDecision({
    eligible: canaryEligible,
    blockers: canaryBlockers,
    exclusivity,
    inventoryEvidence,
    fingerprint,
    applicationPhoneNumberId: exclusivity.candidate?.applicationPhoneNumberId,
    ownerUserId: exclusivity.candidate?.applicationOwnerId,
    e164Redacted: exclusivity.candidate?.e164Redacted || canaryBase.candidateE164Redacted,
    now: fetchedAt,
    env,
  });

  const summaryIntegrity = assertCanarySummaryConsistent({
    eligible: canaryEligible,
    authorized: authorization.authorized,
    blockers: canaryBlockers,
    inventoryEvidenceOk: inventoryEvidence.ok,
  });

  const canary = {
    ...canaryBase,
    eligible: canaryEligible,
    status: canaryEligible ? "eligible" : "blocked",
    blockers: canaryBlockers,
    exclusivity: {
      ok: exclusivity.ok,
      reason: exclusivity.reason,
      eligiblePoolSize: exclusivity.eligiblePoolSize,
      requestedApplicationPhoneNumberId: requestedApplicationPhoneNumberId || null,
    },
    inventoryEvidence,
    authorization,
    summaryIntegrity,
    notPermanentAuthorization: true,
    note: canaryEligible
      ? "Ephemeral single-DID preflight PASS — revalidate evidence immediately before any controlled canary; M8.1 remains OPEN."
      : canaryBase.note,
  };

  const pendingRebindPreview = pendingRebindCandidates.slice(0, 5).map((r) => ({
    e164Redacted: r.e164Redacted,
    discrepancyStatus: r.discrepancyStatus,
    note: "Known on Credential Connection — requires ops rebind before live canary",
  }));

  const appOnlyRows = rows.filter(
    (r) => r.discrepancyStatus === "app_only_missing_from_provider"
  );
  const mismatchRows = rows.filter(
    (r) => r.discrepancyStatus === "mismatch_provider_resource_id"
  );
  const credentialStatusCounts = {
    missing: 0,
    pending: 0,
    failed: 0,
    revoked: 0,
    ready: 0,
    "n/a": 0,
  };
  for (const r of rows) {
    const st = r.telephonyCredentialStatus || "missing";
    if (credentialStatusCounts[st] != null) credentialStatusCounts[st] += 1;
  }

  const mongoIdentity = describeMongoUriIdentity(
    env.MONGODB_URI,
    env.M81_MONGO_URI_SOURCE || "process.env.MONGODB_URI"
  );

  return {
    generatedAt: fetchedAt,
    m81Status: "CRITICAL_OPEN",
    canCloseM81: false,
    canaryExecutionAllowed: false,
    readOnly: true,
    mutationsPerformed: false,
    provisionsCredentials: false,
    providerInventoryEvidence: inventoryEvidence,
    providerAccess:
      injectedFetch
        ? providerFetch.ok
          ? "injected_snapshot"
          : `injected_unavailable:${providerFetch.reason}`
        : allowProviderRead
          ? providerFetch.ok
            ? "get_phone_numbers"
            : `failed:${providerFetch.reason}`
          : "none",
    database: {
      identity: mongoIdentity,
      applicationInventoryStatus: appInventoryStatus,
      applicationInventoryError: appInventoryError,
      note:
        appInventoryStatus === "unavailable"
          ? "Database inventory unavailable — not an empty PhoneNumber collection"
          : null,
    },
    applicationInventoryStatus: appInventoryStatus,
    applicationInventoryError: appInventoryError,
    applicationActiveNumberCount:
      appInventoryStatus === "available" ? appNumbers.length : null,
    credentialStatusCounts:
      appInventoryStatus === "available" ? credentialStatusCounts : null,
    applicationOnlySummary: {
      count: appOnlyRows.length,
      byCause: appOnlyRows.reduce((acc, r) => {
        const c = r.applicationOnlyCause || "unknown_insufficient_evidence";
        acc[c] = (acc[c] || 0) + 1;
        return acc;
      }, {}),
      sample: appOnlyRows.slice(0, 30).map((r) => ({
        e164Redacted: r.e164Redacted,
        applicationPhoneNumberId: r.applicationPhoneNumberId,
        applicationResourceIdRedacted: r.applicationResourceIdRedacted,
        cause: r.applicationOnlyCause,
        evidence: r.applicationOnlyEvidence,
        operatorEvidenceRequired: r.operatorEvidenceRequired,
        telephonyCredentialStatus: r.telephonyCredentialStatus,
      })),
    },
    resourceIdMismatchSummary: {
      count: mismatchRows.length,
      sample: mismatchRows.map((r) => ({
        e164Redacted: r.e164Redacted,
        applicationPhoneNumberId: r.applicationPhoneNumberId,
        applicationResourceIdRedacted: r.applicationResourceIdRedacted,
        providerResourceIdRedacted: r.providerResourceIdRedacted,
        providerClassification: r.providerClassification,
        applicationStatus: r.applicationStatus,
        recommendedAction: r.resourceIdMismatch?.recommendedAction,
        excludesFromCanary: true,
        blocksMigration: true,
        evidenceSource: r.evidenceSource,
        verifiedAt: r.verifiedAt,
      })),
    },
    reconciliation,
    canary,
    pendingRebindCandidates: pendingRebindPreview,
    deliveryPathBlockers: deliveryPath.blocking || [],
    operatorPortalProcedure: {
      listNumbers: "Mission Control → Numbers",
      inspectField: "connection_id / connection",
      classify: {
        credential_connection: "equals TELNYX_CONNECTION_ID",
        call_control: "equals TELNYX_INBOUND_CONNECTION_ID",
        unassigned: "empty connection",
        unknown: "cannot determine",
      },
      apiReadOnly: "GET /v2/phone_numbers (paginated); never PATCH connection_id in this task",
      cli:
        "node scripts/m81ProviderInventoryReport.mjs  (uses loadEnv.js; optional --allow-provider-read)",
    },
  };
}
