#!/usr/bin/env node
/**
 * M8.1-D2/D9/D18: Distributed canary reservation CLI (Mongo fencing).
 *
 * Does NOT execute canary. Does NOT call Telnyx. Does NOT provision credentials.
 * Read-only commands never renew/reclaim.
 *
 * SECURITY CLASSIFICATION (D18): trusted local administrative tool.
 * --admin-id is operator-attested attribution, NOT authentication.
 * Mutations require M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI=1 and mint a sealed
 * mutationAuthority. Protect host access, the env gate, and local Mongo URI.
 */

import "../loadEnv.js";
import mongoose from "mongoose";
import { readFileSync } from "node:fs";
import {
  acquireCanaryReservation,
  releaseCanaryReservation,
  renewCanaryReservation,
  invalidateCanaryReservation,
  assertCanaryReservationOwnership,
  reconcileCanaryReservationSlot,
  verifyReservationAuditIntegrity,
  describeAuditIntegrityKeyringRedacted,
  publicReservationView,
  publicOperationView,
  redactOwnerToken,
  sanitizeReservationDiagnosticDeep,
} from "../src/services/m81CanaryReservationService.js";
import { mintTrustedLocalCliMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.cliMint.js";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

function parseArgs(argv) {
  const out = {
    status: false,
    acquire: false,
    release: false,
    renew: false,
    assert: false,
    invalidate: false,
    reconcile: false,
    bindingPath: null,
    ownerToken: null,
    fencingGeneration: null,
    adminId: null,
    reason: null,
    operationId: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--status") out.status = true;
    else if (a === "--acquire") out.acquire = true;
    else if (a === "--release") out.release = true;
    else if (a === "--renew") out.renew = true;
    else if (a === "--assert") out.assert = true;
    else if (a === "--invalidate") out.invalidate = true;
    else if (a === "--reconcile") out.reconcile = true;
    else if (a === "--binding") out.bindingPath = argv[++i];
    else if (a === "--owner-token") out.ownerToken = argv[++i];
    else if (a === "--fencing-generation") out.fencingGeneration = Number(argv[++i]);
    else if (a === "--admin-id") out.adminId = argv[++i];
    else if (a === "--reason") out.reason = argv[++i];
    else if (a === "--operation-id") out.operationId = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function requireTrustedLocalMutationAuthority(args, action) {
  const minted = mintTrustedLocalCliMutationAuthority({
    env: process.env,
    operatorAttestedAdminId: args.adminId,
    reason: args.reason,
    action,
    allowedActions: action ? [action] : null,
  });
  if (!minted.ok) {
    return {
      ok: false,
      error: minted.reason,
      note: minted.note || undefined,
      securityClassification: "trusted_local_administrative_tool",
    };
  }
  return {
    ok: true,
    mutationAuthority: minted.authority,
    adminId: minted.actorAdminId,
    reason: minted.reason,
    authorizationSource: minted.authorizationSource,
    securityClassification: minted.securityClassification,
  };
}

function requireTokenGen(args) {
  if (!args.ownerToken) return { ok: false, error: "owner_token_required" };
  if (!Number.isFinite(args.fencingGeneration)) {
    return { ok: false, error: "fencing_generation_required" };
  }
  return { ok: true };
}

/** Sanitize CLI JSON: recursive redaction; optional top-level acquire ownerToken. */
function sanitizeCliResult(result, { includeOwnerToken = false } = {}) {
  if (!result || typeof result !== "object") return result;
  let prepared = { ...result };
  if (prepared.reservation) {
    prepared.reservation =
      publicReservationView(prepared.reservation) || prepared.reservation;
  }
  if (prepared.operation && typeof prepared.operation === "object") {
    prepared.operation =
      publicOperationView(prepared.operation) || prepared.operation;
  }
  const out = sanitizeReservationDiagnosticDeep(prepared, {
    includeOwnerToken,
  });
  if (!includeOwnerToken && out && typeof out === "object") {
    delete out.ownerToken;
  }
  out.canaryExecutionAllowed = false;
  out.m81Status = "CRITICAL_OPEN";
  out.mintNewOperationIdAllowed = false;
  return out;
}

const args = parseArgs(process.argv.slice(2));
const mutating =
  args.acquire || args.release || args.renew || args.invalidate;
if (
  args.help ||
  (!args.status &&
    !args.acquire &&
    !args.release &&
    !args.renew &&
    !args.assert &&
    !args.invalidate &&
    !args.reconcile)
) {
  console.log(`M8.1 canary reservation CLI (Mongo fencing; no canary execution)

  --status
  --reconcile [--operation-id <id>] [--owner-token <tok> --fencing-generation <n>]  (read-only)
  --acquire --binding ./binding.json --admin-id <id> --reason "..." [--operation-id <id>]
  --renew --owner-token <tok> --fencing-generation <n> --admin-id <id> --reason "..." [--operation-id <id>]
  --release --owner-token <tok> --fencing-generation <n> --admin-id <id> --reason "..." [--operation-id <id>]
  --invalidate --owner-token <tok> --fencing-generation <n> --admin-id <id> --reason "..." [--operation-id <id>]
  --assert --owner-token <tok> --fencing-generation <n>

  D18: mutations require M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI=1.
  --admin-id is operator-attested attribution (NOT authentication).
  Security class: trusted local administrative tool — protect host + env + local Mongo.

  mutationAssessment values (D6):
    committed_current | committed_superseded | committed_audit_missing
    confirmed_not_committed | operation_id_conflict | outcome_indeterminate

  D28 outcomeClass / exit codes:
    0  confirmed committed / confirmed denied (durable) / replay / observed-only ok
    1  confirmed denial without durable audit, auth failure, conflict, retry exhausted
    4  indeterminate / reconciliation required / unknown commit (do NOT blind-retry)
  Exit 4 also covers audit durability failure and indeterminateAudit.

  Do NOT blind-retry mutating commands after indeterminate/uncertain outcomes.
  Do NOT mint a new operation-id to escape indeterminate/conflict outcomes.
  Use --reconcile (read-only) to observe slot/journal state. Never auto-retries mutations.
`);
  process.exit(args.help ? 0 : 2);
}

const forced = String(process.env.M81_FORCE_MONGODB_URI || "").trim();
if (forced) {
  process.env.MONGODB_URI = forced;
  process.env.M81_MONGO_URI_SOURCE = "M81_FORCE_MONGODB_URI";
}

const identity = describeMongoUriIdentity(
  process.env.MONGODB_URI,
  process.env.M81_MONGO_URI_SOURCE || "loadEnv"
);

if (identity.looksLocal !== true && String(process.env.M81_ALLOW_NONLOCAL_CANARY_RESERVATION || "") !== "1") {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongodb_not_local",
      detail:
        "Refusing non-local Mongo for canary reservation CLI without M81_ALLOW_NONLOCAL_CANARY_RESERVATION=1",
      database: identity,
      canaryExecutionAllowed: false,
    })
  );
  process.exit(2);
}

try {
  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 20000,
  });
} catch (err) {
  // D30 follow-up: never echo raw driver messages (may embed URI credentials).
  const raw = String(err?.message || err || "");
  const detail = raw
    .replace(/mongodb(\+srv)?:\/\/[^\s"']+/gi, "mongodb://[redacted]")
    .replace(/:[^:@/\s]+@/g, ":[redacted]@")
    .slice(0, 160);
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongodb_unavailable",
      detail,
      database: identity,
      m81Status: "CRITICAL_OPEN",
      canaryExecutionAllowed: false,
    })
  );
  process.exit(2);
}

try {
  let result;
  let includeOwnerToken = false;

  if (args.status || args.reconcile) {
    if (args.reconcile) {
      result = await reconcileCanaryReservationSlot({
        expectedOwnerToken: args.ownerToken || null,
        expectedFencingGeneration: Number.isFinite(args.fencingGeneration)
          ? args.fencingGeneration
          : null,
        operationId: args.operationId || null,
        env: process.env,
      });
      const integrity = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        slotKey: M81_CANARY_SLOT_KEY,
        env: process.env,
      });
      result.database = identity;
      result.readOnly = true;
      result.auditIntegrityTrusted = integrity.trusted === true;
      result.auditIntegrityStatus = integrity.trusted
        ? "verified"
        : integrity.integrityConfigured
          ? "failed"
          : "unconfigured";
      result.auditIntegrityFindings = integrity.findings || [];
      result.auditIntegrityClassification = "database_local_tamper_evidence";
      result.auditIntegrityActiveKeyId = integrity.activeKeyId || null;
      result.auditIntegrityKeyIdsSeen = integrity.keyIdsSeen || [];
      // Redacted keyring summary — never includes key material.
      result.auditIntegrityKeyring = describeAuditIntegrityKeyringRedacted(
        process.env
      );
      result.cliNote =
        "read-only reconcile — assessments classify history vs current ownership; audit integrity is database-local tamper evidence only; no mutation retry; key material never printed";
    } else {
      const doc = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select({
          slotKey: 1,
          purpose: 1,
          status: 1,
          fencingGeneration: 1,
          leaseExpiresAt: 1,
          reservedAt: 1,
          maxLifetimeExpiresAt: 1,
          lastRenewedAt: 1,
          actorAdminIdRedacted: 1,
          actorAdminId: 1,
          binding: 1,
          lastSuccessfulOperationId: 1,
          lastSuccessfulAction: 1,
          lastError: 1,
        })
        .lean();
      result = {
        ok: true,
        database: identity,
        reservation: publicReservationView(doc),
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
        note: "read-only status — no renew/reclaim; ownerToken excluded",
      };
    }
  } else if (args.acquire) {
    const auth = requireTrustedLocalMutationAuthority(args, "acquire");
    if (!auth.ok) {
      result = {
        ok: false,
        reason: auth.error,
        note: auth.note,
        securityClassification: auth.securityClassification,
      };
    } else if (!args.bindingPath) {
      result = { ok: false, reason: "binding_path_required" };
    } else {
      const raw = JSON.parse(readFileSync(args.bindingPath, "utf8"));
      result = await acquireCanaryReservation({
        mutationAuthority: auth.mutationAuthority,
        reason: auth.reason,
        binding: raw.binding || raw,
        env: process.env,
        operationId: args.operationId || undefined,
      });
      includeOwnerToken = result?.ok === true && result?.currentOwnership !== false;
      result.database = identity;
      result.authorizationSource = auth.authorizationSource;
      result.securityClassification = auth.securityClassification;
    }
  } else if (args.renew) {
    const auth = requireTrustedLocalMutationAuthority(args, "renew");
    const tok = requireTokenGen(args);
    if (!auth.ok) {
      result = {
        ok: false,
        reason: auth.error,
        note: auth.note,
        securityClassification: auth.securityClassification,
      };
    } else if (!tok.ok) result = { ok: false, reason: tok.error };
    else {
      result = await renewCanaryReservation({
        ownerToken: args.ownerToken,
        fencingGeneration: args.fencingGeneration,
        mutationAuthority: auth.mutationAuthority,
        reason: auth.reason,
        env: process.env,
        operationId: args.operationId || undefined,
      });
      result.database = identity;
      result.authorizationSource = auth.authorizationSource;
      result.securityClassification = auth.securityClassification;
    }
  } else if (args.release) {
    const auth = requireTrustedLocalMutationAuthority(args, "release");
    const tok = requireTokenGen(args);
    if (!auth.ok) {
      result = {
        ok: false,
        reason: auth.error,
        note: auth.note,
        securityClassification: auth.securityClassification,
      };
    } else if (!tok.ok) result = { ok: false, reason: tok.error };
    else {
      result = await releaseCanaryReservation({
        ownerToken: args.ownerToken,
        fencingGeneration: args.fencingGeneration,
        mutationAuthority: auth.mutationAuthority,
        reason: auth.reason,
        env: process.env,
        operationId: args.operationId || undefined,
      });
      result.database = identity;
      result.authorizationSource = auth.authorizationSource;
      result.securityClassification = auth.securityClassification;
    }
  } else if (args.invalidate) {
    const auth = requireTrustedLocalMutationAuthority(args, "invalidate");
    const tok = requireTokenGen(args);
    if (!auth.ok) {
      result = {
        ok: false,
        reason: auth.error,
        note: auth.note,
        securityClassification: auth.securityClassification,
      };
    } else if (!tok.ok) result = { ok: false, reason: tok.error };
    else {
      result = await invalidateCanaryReservation({
        ownerToken: args.ownerToken,
        fencingGeneration: args.fencingGeneration,
        mutationAuthority: auth.mutationAuthority,
        reason: auth.reason,
        env: process.env,
        operationId: args.operationId || undefined,
      });
      result.database = identity;
      result.authorizationSource = auth.authorizationSource;
      result.securityClassification = auth.securityClassification;
    }
  } else if (args.assert) {
    const tok = requireTokenGen(args);
    if (!tok.ok) result = { ok: false, reason: tok.error };
    else {
      result = await assertCanaryReservationOwnership({
        ownerToken: args.ownerToken,
        fencingGeneration: args.fencingGeneration,
      });
      result.database = identity;
    }
  }

  const sanitized = sanitizeCliResult(result, { includeOwnerToken: false });
  if (includeOwnerToken && result?.ownerToken) {
    sanitized.ownerToken = String(result.ownerToken);
    sanitized.ownerTokenRedacted = redactOwnerToken(result.ownerToken);
  }
  const outcomeClass = String(sanitized?.outcomeClass || "");
  const needsReconcile =
    sanitized?.indeterminate === true ||
    sanitized?.indeterminateAudit === true ||
    outcomeClass === "indeterminate" ||
    outcomeClass === "reconciliation_required" ||
    outcomeClass === "audit_durability_failure" ||
    outcomeClass === "retry_exhausted" ||
    sanitized?.mutationAssessment === "outcome_indeterminate" ||
    sanitized?.mutationAssessment === "reconcile_store_uncertain" ||
    sanitized?.mutationAssessment === "committed_audit_missing";
  if (needsReconcile) {
    sanitized.indeterminate =
      sanitized.indeterminate === true ||
      outcomeClass === "indeterminate" ||
      outcomeClass === "reconciliation_required";
    sanitized.retryPolicy =
      sanitized.retryPolicy || "reconcile_first_same_operation_id_only";
    sanitized.reconcileHint =
      "node scripts/m81CanaryReservation.mjs --reconcile";
    sanitized.operatorReviewRequired = true;
  }
  // Strip any accidental secret-shaped fields from CLI diagnostics.
  delete sanitized.mongoUri;
  delete sanitized.MONGODB_URI;
  delete sanitized.connectionString;
  delete sanitized.signingKey;
  delete sanitized.apiKey;
  delete sanitized.sipPassword;
  delete sanitized.sipUsername;
  const dumped = JSON.stringify(sanitized, null, 2);
  if (
    args.ownerToken &&
    dumped.includes(String(args.ownerToken)) &&
    !(includeOwnerToken && result?.ownerToken === args.ownerToken)
  ) {
    console.error(JSON.stringify({ ok: false, error: "token_leak_prevented" }));
    process.exit(3);
  }
  console.log(dumped);
  // D28: exit 4 for any outcome that must not be treated as confirmed fail/success
  // for blind retry (indeterminate, audit durability failure, reconcile required).
  if (needsReconcile) process.exitCode = 4;
  else if (
    outcomeClass === "operation_id_conflict" ||
    outcomeClass === "authorization_denied"
  ) {
    process.exitCode = 1;
  } else process.exitCode = sanitized?.ok === true ? 0 : 1;
} finally {
  await mongoose.disconnect().catch(() => {});
}
