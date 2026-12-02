/**
 * M8.1-C: Read-only inbound media isolation readiness / migration preparation.
 *
 * Guarantees:
 * - No Telnyx API calls (mutations or reads).
 * - No credential create/delete/rotate.
 * - No DID rebind.
 * - No Mongo writes / index changes / Redis mutations.
 * - No env or secret material in report output (presence flags only).
 *
 * Provider-side DID assignment is always "unverified" from this utility alone.
 * canCloseM81 is always false without explicit closureEvidence (never auto-filled).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import mongoose from "mongoose";
import UserTelephonyCredential from "../models/UserTelephonyCredential.js";
import PhoneNumber from "../models/PhoneNumber.js";
import { resolveTelnyxWebhookPublicKey } from "../middleware/telnyxWebhookAuth.js";
import { isInboundCallControlDeliveryEnabled } from "./inboundCallControlDeliveryService.js";
import { buildOwnerTelephonySipUri } from "./inboundDeliveryDestination.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @typedef {"pass"|"fail"|"unverified"|"unknown"} CriterionStatus */

/**
 * @param {CriterionStatus} status
 * @param {string} id
 * @param {string} detail
 * @param {{ evidence?: string, blocker?: boolean }} [extra]
 */
function criterion(status, id, detail, extra = {}) {
  return {
    id,
    status,
    detail,
    evidence: extra.evidence || null,
    blocker: extra.blocker === true || status === "fail",
  };
}

function redactPhone(raw) {
  const s = String(raw || "");
  if (s.length < 6) return "***";
  return `${s.slice(0, 3)}…${s.slice(-2)}`;
}

function redactId(raw) {
  const s = String(raw || "");
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function parseAllowSharedInboundFallback(env) {
  const raw = String(env.TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND || "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

/**
 * Local application configuration only. Never claims provider DID state.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function assessM81ConfigReadiness(env = process.env) {
  const apiKeyPresent = Boolean(String(env.TELNYX_API_KEY || "").trim());
  const credConn = String(env.TELNYX_CONNECTION_ID || "").trim();
  // Authoritative consumer: telnyxNumbers.js / migration docs — not CALL_CONTROL_APP_ID.
  const inboundConn = String(env.TELNYX_INBOUND_CONNECTION_ID || "").trim();
  const sharedSip = String(env.TELNYX_SIP_USERNAME || "").trim();
  const deliveryOn = isInboundCallControlDeliveryEnabled(env);
  const allowSharedInbound = parseAllowSharedInboundFallback(env);
  const pub = resolveTelnyxWebhookPublicKey(env);

  const criteria = [];

  criteria.push(
    criterion(
      apiKeyPresent ? "pass" : "fail",
      "telnyx_api_key",
      apiKeyPresent ? "TELNYX_API_KEY present (value not reported)" : "missing TELNYX_API_KEY",
      { evidence: "env:TELNYX_API_KEY", blocker: !apiKeyPresent }
    )
  );

  criteria.push(
    criterion(
      credConn ? "pass" : "fail",
      "telephony_credential_connection",
      credConn
        ? `TELNYX_CONNECTION_ID set (${redactId(credConn)})`
        : "missing TELNYX_CONNECTION_ID",
      { evidence: "env:TELNYX_CONNECTION_ID → userTelephonyCredentialService / webrtcRoutes", blocker: !credConn }
    )
  );

  criteria.push(
    criterion(
      inboundConn ? "pass" : "fail",
      "inbound_call_control_connection",
      inboundConn
        ? `TELNYX_INBOUND_CONNECTION_ID set (${redactId(inboundConn)})`
        : "missing TELNYX_INBOUND_CONNECTION_ID",
      {
        evidence: "env:TELNYX_INBOUND_CONNECTION_ID → telnyxNumbers inbound routing",
        blocker: !inboundConn,
      }
    )
  );

  const distinct =
    Boolean(credConn) && Boolean(inboundConn) && credConn !== inboundConn;
  criteria.push(
    criterion(
      !credConn || !inboundConn
        ? "unknown"
        : distinct
          ? "pass"
          : "fail",
      "credential_vs_inbound_connection_distinct",
      !credConn || !inboundConn
        ? "cannot compare until both connection ids are set"
        : distinct
          ? "Credential Connection and inbound Call Control ids differ"
          : "CRITICAL: TELNYX_CONNECTION_ID equals TELNYX_INBOUND_CONNECTION_ID — shared inbound risk",
      { evidence: "env compare", blocker: credConn && inboundConn && !distinct }
    )
  );

  criteria.push(
    criterion(
      deliveryOn ? "pass" : "fail",
      "inbound_delivery_enabled",
      deliveryOn
        ? "TELNYX_INBOUND_CALL_CONTROL_DELIVERY explicitly opted in (canonical true)"
        : "TELNYX_INBOUND_CALL_CONTROL_DELIVERY not explicitly opted in — inbound fails closed; canary cannot succeed",
      {
        evidence: "isInboundCallControlDeliveryEnabled / parseInboundCallControlDeliveryFlag",
        blocker: !deliveryOn,
      }
    )
  );

  criteria.push(
    criterion(
      pub.ok ? "pass" : "fail",
      "c3_webhook_public_key",
      pub.ok
        ? "TELNYX_PUBLIC_KEY parses as Ed25519 public key (value not reported)"
        : `TELNYX_PUBLIC_KEY ${pub.reason || "invalid"} — C3 webhooks fail closed`,
      { evidence: "resolveTelnyxWebhookPublicKey", blocker: !pub.ok }
    )
  );

  const sharedLooksGencred = Boolean(sharedSip && buildOwnerTelephonySipUri(sharedSip));
  criteria.push(
    criterion(
      sharedLooksGencred ? "fail" : sharedSip ? "pass" : "pass",
      "shared_sip_username_config",
      !sharedSip
        ? "TELNYX_SIP_USERNAME unset"
        : sharedLooksGencred
          ? "TELNYX_SIP_USERNAME is gencred-shaped (resolver forbids as destination; still rotate/remove)"
          : "legacy TELNYX_SIP_USERNAME present (not used for M8.1-B transfer destination)",
      {
        evidence: "env:TELNYX_SIP_USERNAME + buildOwnerTelephonySipUri",
        blocker: sharedLooksGencred,
      }
    )
  );

  criteria.push(
    criterion(
      allowSharedInbound ? "fail" : "pass",
      "allow_outbound_connection_for_inbound",
      allowSharedInbound
        ? "TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND enabled — may bind DIDs to Credential Connection"
        : "TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND not enabling shared inbound bind",
      {
        evidence: "env → telnyxNumbers.js",
        blocker: allowSharedInbound,
      }
    )
  );

  // Local config never proves provider rebind.
  criteria.push(
    criterion(
      "unverified",
      "provider_did_connection_assignment",
      "Provider-side number connection_id assignment not inspected (no live Telnyx API)",
      { evidence: "requires Mission Control / read-only Telnyx inventory outside this utility" }
    )
  );

  const blocking = criteria.filter((c) => c.blocker || c.status === "fail").map((c) => c.id);
  const localConfigReadyForCanaryPrep =
    blocking.filter((id) => id !== "provider_did_connection_assignment").length === 0 &&
    criteria.every((c) =>
      c.id === "provider_did_connection_assignment"
        ? true
        : c.status === "pass" || c.status === "unverified"
    ) &&
    criteria.some((c) => c.id === "inbound_call_control_connection" && c.status === "pass") &&
    criteria.some((c) => c.id === "telephony_credential_connection" && c.status === "pass") &&
    criteria.some((c) => c.id === "c3_webhook_public_key" && c.status === "pass") &&
    criteria.some((c) => c.id === "inbound_delivery_enabled" && c.status === "pass") &&
    criteria.some((c) => c.id === "credential_vs_inbound_connection_distinct" && c.status === "pass");

  return {
    layer: "local_application_configuration",
    m81Status: "CRITICAL_OPEN",
    /** @deprecated use localConfigReadyForCanaryPrep — never means provider migration done */
    readyForProviderMigrationOps: localConfigReadyForCanaryPrep,
    localConfigReadyForCanaryPrep,
    criteria,
    checks: criteria.map((c) => ({
      id: c.id,
      ok: c.status === "pass",
      status: c.status,
      detail: c.detail,
    })),
    blocking,
    note:
      "Local config readiness ≠ provider DID rebind ≠ M8.1 closed. Provider assignment remains unverified.",
  };
}

/**
 * Static delivery-path contract checks from source (read-only file reads).
 */
export function assessM81DeliveryPathContract({
  voiceSrcPath = join(__dirname, "../routes/webhooks/telnyxVoice.js"),
  destSrcPath = join(__dirname, "./inboundDeliveryDestination.js"),
  deliverySrcPath = join(__dirname, "./inboundCallControlDeliveryService.js"),
} = {}) {
  const criteria = [];
  let voiceSrc = "";
  let destSrc = "";
  let deliverySrc = "";
  try {
    voiceSrc = readFileSync(voiceSrcPath, "utf8");
    destSrc = readFileSync(destSrcPath, "utf8");
    deliverySrc = readFileSync(deliverySrcPath, "utf8");
  } catch (err) {
    return {
      layer: "delivery_path_source_contract",
      m81Status: "CRITICAL_OPEN",
      criteria: [
        criterion("unknown", "delivery_source_readable", `cannot read source: ${err?.message || err}`, {
          blocker: true,
        }),
      ],
      blocking: ["delivery_source_readable"],
    };
  }

  const checks = [
    {
      id: "uses_resolve_inbound_owner",
      pass: /resolveInboundOwner/.test(voiceSrc),
      detail: "telnyxVoice handleInboundCall uses resolveInboundOwner",
    },
    {
      id: "uses_deliver_to_owner",
      pass: /deliverInboundCallToOwner/.test(voiceSrc),
      detail: "inbound delivery wired to deliverInboundCallToOwner",
    },
    {
      id: "no_shared_sip_password_fallback",
      pass: !/TELNYX_SIP_PASSWORD/.test(voiceSrc) && !/TELNYX_SIP_PASSWORD/.test(deliverySrc),
      detail: "no TELNYX_SIP_PASSWORD fallback in voice/delivery path",
    },
    {
      id: "delivery_disabled_fail_closed",
      pass: /delivery_disabled/.test(voiceSrc) && /no shared SIP fallback/.test(voiceSrc),
      detail: "disabled delivery fails closed without shared SIP",
    },
    {
      id: "forbids_shared_sip_destination",
      pass: /shared_sip_destination_forbidden/.test(destSrc),
      detail: "destination resolver forbids TELNYX_SIP_USERNAME match",
    },
    {
      id: "gencred_only_sip_uri",
      pass: /gencred/.test(destSrc) && /buildOwnerTelephonySipUri/.test(destSrc),
      detail: "SIP URI builder restricted to gencred usernames",
    },
    {
      id: "lease_claim_mode_voice",
      pass: /mode:\s*["']lease["']/.test(voiceSrc),
      detail: "voice webhook uses M2 lease claim mode",
    },
  ];

  for (const c of checks) {
    criteria.push(
      criterion(c.pass ? "pass" : "fail", c.id, c.detail, {
        evidence: "source_contract",
        blocker: !c.pass,
      })
    );
  }

  // C3 auth is middleware-mounted — presence of public key checked in config layer.
  criteria.push(
    criterion(
      "unverified",
      "live_webhook_signature_runtime",
      "C3 middleware exists in codebase; runtime mount/order not proven by this utility",
      { evidence: "requires deployed process + signed webhook probe (out of scope)" }
    )
  );

  return {
    layer: "delivery_path_source_contract",
    m81Status: "CRITICAL_OPEN",
    criteria,
    blocking: criteria.filter((c) => c.blocker).map((c) => c.id),
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label || "timeout")), ms);
    }),
  ]);
}

function defaultFindActiveNumbers() {
  return PhoneNumber.find({ status: "active" })
    .select("_id userId phoneNumber telnyxPhoneNumberId")
    .lean();
}

function defaultFindCredentials() {
  return UserTelephonyCredential.find({})
    .select("status userId sipUsername connectionId telnyxCredentialId")
    .lean();
}

function mongoInventoryUnavailable(err) {
  return {
    layer: "database_inventory",
    m81Status: "CRITICAL_OPEN",
    available: false,
    reason: "database_unavailable",
    error: String(err?.message || err).slice(0, 200),
    providerDidAssignment: "unverified",
    inventoryCommand:
      "From backend/ with Mongo available: node --input-type=module -e \"import('./src/services/m81InboundMediaIsolationReadiness.js').then(async m=>{console.log(JSON.stringify(await m.buildM81ReadinessReport(),null,2));process.exit(0);})\"",
    criteria: [
      criterion("unknown", "mongo_inventory", "MongoDB inventory blocked", {
        blocker: true,
        evidence: "PhoneNumber/UserTelephonyCredential find",
      }),
    ],
    blocking: ["mongo_inventory"],
  };
}

/**
 * Mongo inventory (read-only). Provider DID assignment remains unverified.
 * Fail-fast when mongoose is not connected (avoids buffering hang).
 */
export async function assessM81DataReadiness({
  findActiveNumbers = defaultFindActiveNumbers,
  findCredentials = defaultFindCredentials,
  expectedConnectionId = String(process.env.TELNYX_CONNECTION_ID || "").trim() || null,
  timeoutMs = Math.max(1000, Number(process.env.M81_READINESS_DB_TIMEOUT_MS || 8000)),
} = {}) {
  const usingDefaultQueries =
    findActiveNumbers === defaultFindActiveNumbers ||
    findCredentials === defaultFindCredentials;

  if (usingDefaultQueries && mongoose.connection?.readyState !== 1) {
    return mongoInventoryUnavailable("mongoose_not_connected");
  }

  let numbers;
  let creds;
  try {
    [numbers, creds] = await withTimeout(
      Promise.all([findActiveNumbers(), findCredentials()]),
      timeoutMs,
      "m81_readiness_mongo_timeout"
    );
  } catch (err) {
    return mongoInventoryUnavailable(err);
  }

  const list = Array.isArray(numbers) ? numbers : [];
  const credList = Array.isArray(creds) ? creds : [];

  const byStatus = { ready: 0, pending: 0, failed: 0, revoked: 0, other: 0 };
  /** @type {Map<string, object>} */
  const credByUser = new Map();
  const sipUsernames = new Set();
  let duplicateSip = false;
  let connectionMismatch = 0;

  for (const row of credList) {
    const st = String(row?.status || "other");
    if (byStatus[st] != null) byStatus[st] += 1;
    else byStatus.other += 1;
    if (row?.userId != null) credByUser.set(String(row.userId), row);
    const u = row?.sipUsername ? String(row.sipUsername) : "";
    if (u && st === "ready") {
      if (sipUsernames.has(u)) duplicateSip = true;
      sipUsernames.add(u);
    }
    if (
      expectedConnectionId &&
      row?.connectionId &&
      String(row.connectionId) !== expectedConnectionId &&
      st === "ready"
    ) {
      connectionMismatch += 1;
    }
  }

  let missingOwner = 0;
  let withOwner = 0;
  let ownerReadyCred = 0;
  let ownerMissingCred = 0;
  let ownerPendingCred = 0;
  let ownerFailedCred = 0;
  let ownerRevokedCred = 0;
  const sampleGaps = [];

  for (const n of list) {
    const uid = n?.userId != null ? String(n.userId) : "";
    if (!uid) {
      missingOwner += 1;
      if (sampleGaps.length < 5) {
        sampleGaps.push({ phone: redactPhone(n.phoneNumber), gap: "missing_owner" });
      }
      continue;
    }
    withOwner += 1;
    const cred = credByUser.get(uid);
    if (!cred) {
      ownerMissingCred += 1;
      if (sampleGaps.length < 8) {
        sampleGaps.push({
          phone: redactPhone(n.phoneNumber),
          userId: redactId(uid),
          gap: "credential_missing",
        });
      }
    } else if (cred.status === "ready") {
      ownerReadyCred += 1;
    } else if (cred.status === "pending") {
      ownerPendingCred += 1;
      if (sampleGaps.length < 8) {
        sampleGaps.push({
          phone: redactPhone(n.phoneNumber),
          userId: redactId(uid),
          gap: "credential_pending",
        });
      }
    } else if (cred.status === "failed") {
      ownerFailedCred += 1;
    } else if (cred.status === "revoked") {
      ownerRevokedCred += 1;
    }
  }

  // PhoneNumber.phoneNumber is unique — ambiguous multi-row same E.164 should be 0 under schema.
  // Still report as pass when unique index contract holds for inventory shape.
  const criteria = [
    criterion(
      "pass",
      "active_numbers_counted",
      `${list.length} active PhoneNumber row(s) in local DB`,
      { evidence: "PhoneNumber.find status=active" }
    ),
    criterion(
      missingOwner === 0 ? "pass" : "fail",
      "numbers_have_owner",
      missingOwner === 0
        ? "all active numbers have userId"
        : `${missingOwner} active number(s) missing userId`,
      { blocker: missingOwner > 0 }
    ),
    criterion(
      ownerMissingCred === 0 && ownerPendingCred === 0 && ownerFailedCred === 0 && ownerRevokedCred === 0
        ? list.length === 0
          ? "unknown"
          : "pass"
        : "fail",
      "owners_have_ready_credentials",
      list.length === 0
        ? "no active numbers to evaluate"
        : `${ownerReadyCred} ready; gaps: missing=${ownerMissingCred} pending=${ownerPendingCred} failed=${ownerFailedCred} revoked=${ownerRevokedCred}`,
      {
        blocker:
          ownerMissingCred + ownerPendingCred + ownerFailedCred + ownerRevokedCred > 0,
      }
    ),
    criterion(
      duplicateSip ? "fail" : "pass",
      "ready_sip_usernames_unique",
      duplicateSip
        ? "duplicate ready sipUsername values detected"
        : "ready sipUsernames unique among credential rows",
      { blocker: duplicateSip }
    ),
    criterion(
      connectionMismatch > 0 ? "fail" : expectedConnectionId ? "pass" : "unknown",
      "credential_connection_matches_env",
      !expectedConnectionId
        ? "TELNYX_CONNECTION_ID unset — cannot compare credential.connectionId"
        : connectionMismatch > 0
          ? `${connectionMismatch} ready credential(s) connectionId ≠ TELNYX_CONNECTION_ID`
          : "ready credentials match TELNYX_CONNECTION_ID where connectionId set",
      { blocker: connectionMismatch > 0 }
    ),
    criterion(
      "unverified",
      "provider_did_connection_assignment",
      "Local PhoneNumber rows do not prove Telnyx connection_id rebind; all DIDs unverified at provider",
      { evidence: "no live Telnyx phone_numbers.list in this utility" }
    ),
    criterion(
      "unverified",
      "sandbox_tenant_ab_media_isolation",
      "Sandbox Tenant A/B media isolation not evidenced by DB inventory",
      { evidence: "requires controlled live call test" }
    ),
  ];

  return {
    layer: "database_inventory",
    m81Status: "CRITICAL_OPEN",
    available: true,
    activePhoneNumbers: list.length,
    ownership: {
      withOwner,
      missingOwner,
      // Unique phoneNumber index ⇒ ambiguous duplicate E.164 rows unexpected
      ambiguousOwnerRows: 0,
    },
    credentials: {
      ready: byStatus.ready,
      pending: byStatus.pending,
      failed: byStatus.failed,
      revoked: byStatus.revoked,
      other: byStatus.other,
    },
    coverage: {
      numbersWithReadyOwnerCredential: ownerReadyCred,
      numbersMissingOwnerCredential: ownerMissingCred,
      numbersOwnerCredentialPending: ownerPendingCred,
      numbersOwnerCredentialFailed: ownerFailedCred,
      numbersOwnerCredentialRevoked: ownerRevokedCred,
    },
    duplicateReadySipUsernames: duplicateSip,
    credentialConnectionMismatches: connectionMismatch,
    sampleGaps,
    providerDidAssignment: "unverified",
    providerDidMigrationRequired: true,
    sandboxTenantIsolationProofRequired: true,
    numbersProviderAssignmentUnverified: list.length,
    criteria,
    blocking: criteria.filter((c) => c.blocker).map((c) => c.id),
  };
}

/**
 * Closure evidence must be supplied explicitly by operators after real proof.
 * This utility never auto-sets these to pass.
 *
 * @param {Partial<Record<string, boolean|null>>} [closureEvidence]
 */
export function evaluateM81Closure(closureEvidence = {}) {
  const required = [
    "production_dids_inventoried",
    "production_dids_rebound_to_call_control",
    "shared_credential_connection_inbound_contained",
    "legacy_shared_sip_exposure_contained",
    "per_user_credentials_and_routing_verified",
    "sandbox_inbound_delivery_proven",
    "tenant_ab_adversarial_media_isolation_proven",
    "no_operational_shared_inbound_fallback",
    "logs_and_provider_correlation_verified",
  ];

  const criteria = required.map((id) => {
    const v = closureEvidence[id];
    if (v === true) {
      // Even if operator marks true, this code path alone is not authority to close
      // without independent review — still report as "claimed" not auto-close.
      return criterion("unverified", id, "operator claimed true — not independently verified by this utility", {
        evidence: "closureEvidence input (untrusted for auto-close)",
      });
    }
    if (v === false) {
      return criterion("fail", id, "explicitly not satisfied", { blocker: true });
    }
    return criterion("unverified", id, "not evidenced", {
      evidence: "requires ops/provider/sandbox proof",
    });
  });

  return {
    canCloseM81: false,
    m81Status: "CRITICAL_OPEN",
    criteria,
    note: "canCloseM81 is hard-false in code. Operator claims cannot close M8.1 through this utility.",
  };
}

/**
 * Combined migration preparation report.
 */
export async function buildM81ReadinessReport(
  env = process.env,
  dataDeps = undefined,
  closureEvidence = undefined
) {
  const config = assessM81ConfigReadiness(env);
  const deliveryPath = assessM81DeliveryPathContract();
  const data = await assessM81DataReadiness({
    ...(dataDeps || {}),
    expectedConnectionId: String(env.TELNYX_CONNECTION_ID || "").trim() || null,
  });
  const closure = evaluateM81Closure(closureEvidence);

  const blockers = [
    ...new Set([
      ...(config.blocking || []),
      ...(deliveryPath.blocking || []),
      ...(data.blocking || []),
      ...(data.available === false ? ["mongo_inventory"] : []),
    ]),
  ];

  const canaryBlockers = [];
  if (!config.localConfigReadyForCanaryPrep) {
    canaryBlockers.push(...(config.blocking || []));
  }
  if (deliveryPath.blocking?.length) canaryBlockers.push(...deliveryPath.blocking);
  if (data.available === false) canaryBlockers.push("mongo_inventory");
  if (data.coverage && data.activePhoneNumbers > 0) {
    if (data.coverage.numbersMissingOwnerCredential > 0) {
      canaryBlockers.push("canary_owner_credential_missing");
    }
  }
  canaryBlockers.push("provider_did_rebind_unverified");
  canaryBlockers.push("sandbox_tenant_ab_proof_missing");

  return {
    generatedAt: new Date().toISOString(),
    m81Status: "CRITICAL_OPEN",
    canCloseM81: false,
    readOnly: true,
    layers: {
      localConfiguration: config,
      deliveryPathSourceContract: deliveryPath,
      databaseInventory: data,
      closureEvidence: closure,
    },
    // Back-compat fields used by earlier tests
    config,
    data,
    envConsumers: {
      TELNYX_API_KEY: ["telnyxService", "inboundCallControlDeliveryService", "webrtcRoutes"],
      TELNYX_CONNECTION_ID: ["userTelephonyCredentialService", "webrtcRoutes"],
      TELNYX_INBOUND_CONNECTION_ID: ["telnyxNumbers.js inbound routing"],
      TELNYX_PUBLIC_KEY: ["telnyxWebhookAuth middleware (C3)"],
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: ["inboundCallControlDeliveryService"],
      TELNYX_SIP_USERNAME: ["inboundDeliveryDestination forbid-list", "admin diagnostics"],
      TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: ["telnyxNumbers.js"],
    },
    blockersBeforeCanary: [...new Set(canaryBlockers)],
    blockers,
    closeCriteria: closure.criteria.map((c) => c.id),
    stagedMigrationProcedure: [
      "Inventory ownership + credentials via this report (Mongo)",
      "Export Telnyx DID connection_id inventory in Mission Control (provider; unverified here)",
      "Confirm local config: distinct CONNECTION_ID vs INBOUND_CONNECTION_ID, PUBLIC_KEY, delivery enabled",
      "Verify canary owner has ready gencred credential",
      "Select one controlled canary DID; rebind only that DID to Call Control app (ops action)",
      "Tenant A JWT registered; place inbound call; confirm A rings only",
      "Tenant B JWT registered; confirm B does not receive A's INVITE/media",
      "Verify offline/unavailable owner → fail closed hangup",
      "Verify transfer failure + webhook lease retry behavior",
      "Expand DID rebind in batches; monitor inboundDeliveryStatus",
      "Confirm zero tenant DIDs remain on shared Credential Connection for inbound",
      "Contain legacy shared SIP (rotate password — explicit ops only)",
      "Rollback: TELNYX_INBOUND_CALL_CONTROL_DELIVERY=false (fail closed) — never rebind to shared Credential Connection for UX",
    ],
    residualRisks: [
      "Provider DID assignment unverified without Telnyx inventory",
      "Sandbox/production media isolation unproven by this report",
      "Admin SIP diagnostics expose application connection config only; per-DID provider assignment remains unverified (M8.1-C1)",
    ],
  };
}
