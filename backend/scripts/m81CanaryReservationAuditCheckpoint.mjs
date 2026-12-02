#!/usr/bin/env node
/**
 * M8.1-D21/D22: Offline reservation-audit checkpoint export / verify / compare.
 *
 * Read-only. No Telnyx. No reservation mutations. No canary execution.
 * Never prints HMAC keys or checkpoint private keys.
 *
 * D22 trust boundary:
 *   Authoritative pin = M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST (deployment env only).
 *   --trust-policy + --trust-anchors are authenticated against that pin.
 *   CLI cannot override the pin via --expected-policy-digest or public-key args.
 *
 * Signing is intentionally NOT performed by this CLI (operator offline signing).
 * Tests use in-process signAuditCheckpointForTests only.
 *
 * Exit codes: see M81_AUDIT_CHECKPOINT_EXIT
 *   0 ok / covered / local ahead / historical verify-only (not newest-trusted)
 *   1 invalid or untrusted
 *   2 missing checkpoint
 *   3 stale checkpoint
 *   4 contradiction / rollback
 *   5 indeterminate
 *   6 safety refused (non-local Mongo, argv overrides, etc.)
 */
import "../loadEnv.js";
import mongoose from "mongoose";
import { readFileSync, writeFileSync } from "node:fs";
import {
  buildAuditCheckpointCandidate,
  verifyAuditCheckpointEnvelope,
  compareAuditCheckpointToLocalChain,
  assessCheckpointMonotonicity,
  redactCheckpointEnvelope,
  M81_AUDIT_CHECKPOINT_EXIT,
  mapCompareStatusToExitCode,
} from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import {
  loadCheckpointTrustAnchorsFile,
  loadCheckpointTrustPolicyFile,
  resolveCheckpointTrustPolicyPin,
  M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
} from "../src/services/m81CanaryReservationAuditCheckpointTrust.js";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

function parseArgs(argv) {
  const out = {
    exportCandidate: false,
    verify: false,
    compare: false,
    monotonicity: false,
    checkpoint: null,
    previousCheckpoint: null,
    trustAnchors: null,
    trustPolicy: null,
    out: null,
    environment: "local_disposable",
    mongoUri: null,
    help: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--export-candidate") out.exportCandidate = true;
    else if (a === "--verify") out.verify = true;
    else if (a === "--compare") out.compare = true;
    else if (a === "--monotonicity") out.monotonicity = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--checkpoint") out.checkpoint = argv[++i];
    else if (a === "--previous-checkpoint") out.previousCheckpoint = argv[++i];
    else if (a === "--trust-anchors") out.trustAnchors = argv[++i];
    else if (a === "--trust-policy") out.trustPolicy = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--environment") out.environment = argv[++i];
    else if (a === "--mongo-uri") out.mongoUri = argv[++i];
    else if (
      a === "--expected-policy-digest" ||
      a.startsWith("--expected-policy-digest=") ||
      a === "--configured-policy-digest" ||
      a.startsWith("--configured-policy-digest=")
    ) {
      console.error(
        JSON.stringify({
          ok: false,
          error: "cli_expected_policy_digest_override_rejected",
          detail:
            `Authoritative pin is ${M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV} from deployment env only. CLI digest overrides are refused.`,
          exitCode: M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED,
        })
      );
      process.exit(M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
    } else if (
      a.startsWith("--public-key") ||
      a === "--signing-key" ||
      a === "--private-key" ||
      a.startsWith("--private-key")
    ) {
      console.error(
        JSON.stringify({
          ok: false,
          error: "cli_public_or_private_keys_rejected",
          detail:
            "Do not pass keys on the CLI. Use --trust-policy + --trust-anchors authenticated to the deployment pin.",
          exitCode: M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED,
        })
      );
      process.exit(M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
    }
  }
  return out;
}

function loadCheckpointJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "checkpoint_unreadable",
        detail: String(err?.message || err).slice(0, 120),
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);
  }
}

function printHelp() {
  console.log(`M8.1-D22 audit checkpoint CLI (offline / read-only)

  --export-candidate   Build unsigned candidate from verified local chain
  --verify             Verify signed checkpoint (requires trust-policy + anchors + env pin)
  --compare            Verify + compare checkpoint to local disposable Mongo chain
  --monotonicity       Compare --previous-checkpoint vs --checkpoint (both signed)

  --checkpoint <file>
  --previous-checkpoint <file>
  --trust-policy <file>    Checkpoint trust policy (authenticated to env pin)
  --trust-anchors <file>   JSON array of public trust anchors (must match policy fingerprints)
  --out <file>             Write export candidate JSON (unsigned; never trusted)
  --environment <id>
  --mongo-uri <uri>        Local disposable only (refuses Atlas/non-local)

Authoritative pin (required for verify/compare/monotonicity):
  ${M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV}=<sha256>

Rejected:
  --expected-policy-digest / --configured-policy-digest
  --public-key / --signing-key / --private-key

Exit codes: 0 ok, 1 invalid/untrusted, 2 missing, 3 stale, 4 rollback/contradiction, 5 indeterminate, 6 safety
`);
}

function loadAuthenticatedTrust(args) {
  const pin = resolveCheckpointTrustPolicyPin(process.env);
  if (!pin.ok) {
    console.error(
      JSON.stringify({
        ok: false,
        error: pin.reason,
        detail: `${M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV} must be set in protected deployment configuration.`,
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);
  }
  if (!args.trustPolicy) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "trust_policy_file_required",
        detail: "Provide --trust-policy <file> authenticated against the deployment pin.",
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED,
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
  }
  if (!args.trustAnchors) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "trust_anchors_file_required",
        detail:
          "Authoritative public pins must come from --trust-anchors authenticated to the pinned policy.",
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED,
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
  }

  const policyLoad = loadCheckpointTrustPolicyFile(args.trustPolicy);
  if (!policyLoad.ok) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "trust_policy_load_failed",
        blockers: policyLoad.blockers,
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);
  }
  const anchorsLoad = loadCheckpointTrustAnchorsFile(args.trustAnchors);
  if (!anchorsLoad.ok) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "trust_anchors_load_failed",
        blockers: anchorsLoad.blockers,
        pathRedacted: anchorsLoad.pathRedacted || null,
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);
  }
  return {
    trustPolicy: policyLoad.policy,
    trustAnchors: anchorsLoad.anchors,
    pin,
  };
}

const args = parseArgs(process.argv);
if (
  args.help ||
  (!args.exportCandidate && !args.verify && !args.compare && !args.monotonicity)
) {
  printHelp();
  process.exit(args.help ? 0 : M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
}

if (args.verify || args.compare || args.monotonicity) {
  if (!args.checkpoint) {
    console.error(JSON.stringify({ ok: false, error: "checkpoint_file_required" }));
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.MISSING);
  }
}

try {
  if (args.monotonicity) {
    if (!args.previousCheckpoint) {
      console.error(JSON.stringify({ ok: false, error: "previous_checkpoint_required" }));
      process.exit(M81_AUDIT_CHECKPOINT_EXIT.MISSING);
    }
    const trust = loadAuthenticatedTrust(args);
    const result = assessCheckpointMonotonicity({
      previousEnvelope: loadCheckpointJson(args.previousCheckpoint),
      nextEnvelope: loadCheckpointJson(args.checkpoint),
      trustAnchors: trust.trustAnchors,
      trustPolicy: trust.trustPolicy,
      env: process.env,
    });
    console.log(
      JSON.stringify(
        {
          ...result,
          previousRedacted: redactCheckpointEnvelope(
            loadCheckpointJson(args.previousCheckpoint)
          ),
          nextRedacted: redactCheckpointEnvelope(loadCheckpointJson(args.checkpoint)),
          pinSource: trust.pin.source,
        },
        null,
        2
      )
    );
    process.exit(result.exitCode ?? mapCompareStatusToExitCode(result.status));
  }

  if (args.verify && !args.compare) {
    const trust = loadAuthenticatedTrust(args);
    const result = verifyAuditCheckpointEnvelope({
      envelope: loadCheckpointJson(args.checkpoint),
      trustAnchors: trust.trustAnchors,
      trustPolicy: trust.trustPolicy,
      env: process.env,
      expectedEnvironmentIdentity: args.environment || null,
      expectedSlotKey: M81_CANARY_SLOT_KEY,
    });
    console.log(
      JSON.stringify(
        {
          ...result,
          checkpointRedacted: redactCheckpointEnvelope(
            loadCheckpointJson(args.checkpoint)
          ),
          pinSource: trust.pin.source,
        },
        null,
        2
      )
    );
    process.exit(result.exitCode ?? M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);
  }

  // export-candidate or compare need local Mongo (local only)
  const uri =
    args.mongoUri ||
    process.env.M81_D21_MONGODB_URI ||
    process.env.M81_D191_MONGODB_URI ||
    process.env.MONGODB_URI ||
    "";
  if (!uri) {
    console.error(
      JSON.stringify({ ok: false, error: "mongo_uri_required_for_local_chain" })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
  }
  const identity = describeMongoUriIdentity(uri, "checkpoint-cli");
  if (!identity.looksLocal) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "non_local_mongo_refused",
        detail: "Checkpoint CLI refuses Atlas/non-local Mongo targets.",
        hostRedacted: identity.hostRedacted,
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED,
      })
    );
    process.exit(M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });

  try {
    if (args.exportCandidate) {
      const built = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: process.env,
        slotKey: M81_CANARY_SLOT_KEY,
        environmentIdentity: args.environment,
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName || null,
          replicaSet: identity.replicaSet || null,
          topology: "local_disposable",
        },
      });
      const out = {
        ...built,
        trusted: false,
        signed: false,
        candidateRedacted: built.candidate
          ? redactCheckpointEnvelope({ checkpoint: built.candidate })
          : null,
        note: "Unsigned candidate. Not trusted. Sign offline with an operator-retained private key; store signed checkpoint outside Mongo. Verify requires deployment-pinned trust policy.",
      };
      console.log(JSON.stringify(out, null, 2));
      if (built.ok && args.out && built.candidate) {
        writeFileSync(
          args.out,
          JSON.stringify(
            {
              schemaVersion: built.candidate.schemaVersion,
              checkpoint: built.candidate,
              signed: false,
              trusted: false,
            },
            null,
            2
          )
        );
      }
      process.exit(
        built.ok
          ? M81_AUDIT_CHECKPOINT_EXIT.OK
          : M81_AUDIT_CHECKPOINT_EXIT.INDETERMINATE
      );
    }

    if (args.compare) {
      const trust = loadAuthenticatedTrust(args);
      const result = await compareAuditCheckpointToLocalChain({
        envelope: loadCheckpointJson(args.checkpoint),
        trustAnchors: trust.trustAnchors,
        trustPolicy: trust.trustPolicy,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: process.env,
        expectedEnvironmentIdentity: args.environment || null,
        expectedSlotKey: M81_CANARY_SLOT_KEY,
        expectedDatabaseScope: {
          databaseName: identity.databaseName || null,
        },
      });
      console.log(
        JSON.stringify(
          {
            ...result,
            checkpointRedacted: redactCheckpointEnvelope(
              loadCheckpointJson(args.checkpoint)
            ),
            pinSource: trust.pin.source,
            database: {
              hostRedacted: identity.hostRedacted,
              databaseName: identity.databaseName,
            },
          },
          null,
          2
        )
      );
      process.exit(
        result.exitCode ?? mapCompareStatusToExitCode(result.status)
      );
    }
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "checkpoint_cli_failed",
      detail: String(err?.message || err).slice(0, 300),
    })
  );
  process.exit(M81_AUDIT_CHECKPOINT_EXIT.INDETERMINATE);
}
