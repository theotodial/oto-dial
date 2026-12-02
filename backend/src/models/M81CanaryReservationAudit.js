import mongoose from "mongoose";
import { mongoPerformancePlugin } from "../utils/mongoPerformancePlugin.js";
import { isDisposableReservationTestRuntime } from "../services/m81CanaryReservationMutationAuthority.testRuntime.js";
import { assertM81AggregationPipelineMutationAllowed } from "../services/m81CanaryReservationModelWriteGuard.js";

/**
 * M8.1-D2/D19: Append-only audit for canary reservation lifecycle.
 * Never stores passwords, SIP secrets, API keys, JWTs, or full ownership tokens.
 *
 * D19/D20: HMAC digests + chain fields provide database-local tamper evidence when
 * the integrity keyring is configured. integrityKeyId records which key sealed
 * the digest (never stores key material). Not independently anchored.
 * Application update/delete paths are blocked unless disposable test runtime.
 *
 * D30 follow-up: DISPOSABLE_TEST / AUDIT_ALLOW_DESTRUCTIVE alone are insufficient —
 * must pass the full disposable runtime classifier (process-authoritative).
 */

function allowDestructiveAuditMutation() {
  if (!isDisposableReservationTestRuntime(process.env)) return false;
  return (
    String(process.env.M81_RESERVATION_DISPOSABLE_TEST || "") === "1" ||
    String(process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS || "") === "1"
  );
}

const m81CanaryReservationAuditSchema = new mongoose.Schema(
  {
    operationId: { type: String, required: true, maxlength: 80, unique: true },
    action: {
      type: String,
      required: true,
      enum: [
        "acquire",
        "renew",
        "release",
        "reclaim",
        "invalidate",
        "compensate_invalidate",
        "assert_ownership",
        "jit_revalidate",
        "acquire_denied",
        "renew_denied",
        "release_denied",
      ],
      index: true,
    },
    outcome: {
      type: String,
      enum: ["ok", "denied", "error"],
      required: true,
      index: true,
    },
    reason: { type: String, default: null, maxlength: 300 },
    actorAdminIdRedacted: { type: String, default: null },
    applicationPhoneNumberId: { type: String, default: null },
    ownerUserIdRedacted: { type: String, default: null },
    e164Redacted: { type: String, default: null },
    evidenceFingerprint: { type: String, default: null },
    fencingGeneration: { type: Number, default: null },
    ownerTokenRedacted: { type: String, default: null },
    slotKey: { type: String, default: "m81-canary" },
    statusAfter: { type: String, default: null },
    leaseExpiresAt: { type: Date, default: null },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
    // D19 integrity (database-local tamper evidence)
    integritySequence: { type: Number, default: null },
    prevRecordDigest: { type: String, default: null, maxlength: 128 },
    recordDigest: { type: String, default: null, maxlength: 128 },
    integrityAlg: { type: String, default: null, maxlength: 40 },
    integrityMode: { type: String, default: null, maxlength: 40 },
    integrityKeyId: { type: String, default: null, maxlength: 80 },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  }
);

m81CanaryReservationAuditSchema.index({ createdAt: -1 });
// Partial unique: only seal-assigned numeric sequences. Sparse alone still
// indexes explicit nulls and collides under concurrent unsealed inserts.
m81CanaryReservationAuditSchema.index(
  { slotKey: 1, integritySequence: 1 },
  {
    unique: true,
    name: "slotKey_1_integritySequence_1_partial",
    partialFilterExpression: {
      integritySequence: { $type: "number" },
    },
  }
);

function rejectDestructive(next) {
  if (allowDestructiveAuditMutation()) {
    if (typeof next === "function") return next();
    return;
  }
  const err = new Error("m81_audit_append_only_violation");
  err.code = "M81_AUDIT_APPEND_ONLY";
  if (typeof next === "function") return next(err);
  throw err;
}

for (const hook of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
  "findOneAndReplace",
]) {
  m81CanaryReservationAuditSchema.pre(hook, rejectDestructive);
}

// D40: refuse Model.aggregate $merge/$out on audit collection.
try {
  m81CanaryReservationAuditSchema.pre("aggregate", function preAgg(next) {
    try {
      const pipeline =
        typeof this?.pipeline === "function" ? this.pipeline() : this?._pipeline;
      const gate = assertM81AggregationPipelineMutationAllowed(pipeline);
      if (!gate.ok) {
        const err = new Error(gate.reason);
        err.code = "M81_AGGREGATION_MUTATION_REFUSED";
        err.reason = gate.reason;
        err.detail = gate.detail;
        throw err;
      }
      if (typeof next === "function") return next();
    } catch (err) {
      if (typeof next === "function") return next(err);
      throw err;
    }
  });
} catch {
  /* aggregate middleware unavailable */
}

m81CanaryReservationAuditSchema.plugin(mongoPerformancePlugin, {
  label: "m81_canary_reservation_audit",
});

export default mongoose.model(
  "M81CanaryReservationAudit",
  m81CanaryReservationAuditSchema
);
