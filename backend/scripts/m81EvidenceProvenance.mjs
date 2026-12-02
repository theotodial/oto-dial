#!/usr/bin/env node
/**
 * M8.1-D13/D14/D14.1: Offline evidence provenance verification CLI (verify-only).
 *
 * Never signs. Never connects to Mongo/Redis/Telnyx.
 *
 * Trusted verification requires:
 *   --trust-policy ./trust-policy.json
 *   --trust-anchors ./trust-anchors.json
 *   M81_TRUST_POLICY_DIGEST=<sha256>   ← ONLY authoritative pin (deployment env)
 *
 * --expected-policy-digest is NOT authoritative and never establishes trust.
 * Evidence / anchor / policy files cannot self-authorize or embed the pin.
 *
 * Residual: a caller who controls the process environment controls
 * M81_TRUST_POLICY_DIGEST — do not claim otherwise.
 *
 * Exit:
 *   0 — inspection completed (M8.1 still OPEN; not operational proof)
 *   1 — invalid / untrusted / stale / incomplete / bootstrap failure
 *   2 — environment / mode / input gate
 *   4 — indeterminate
 *   3 — secret leak prevented
 */

import { readFileSync } from "node:fs";
import {
  verifyEvidenceProvenance,
  assertProvenanceResultSafe,
  assessProvenanceEnvironmentSafety,
  normalizeTrustAnchorSet,
  M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION,
} from "../src/services/m81EvidenceProvenance.js";
import {
  M81_TRUST_POLICY_SCHEMA_VERSION,
  computeTrustPolicyDigest,
  resolveDeploymentTrustPolicyPin,
} from "../src/services/m81EvidenceTrustPolicy.js";
import { mintDeploymentTrustCapability } from "../src/services/m81EvidenceTrustCapability.js";

function parseArgs(argv) {
  const out = {
    evidence: false,
    help: false,
    envelope: null,
    trustAnchors: null,
    trustPolicy: null,
    expectedPolicyDigestArg: null,
    priorEnvelopes: null,
    expectedScope: null,
    expectedEnvironment: null,
    verificationContextArg: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--evidence") out.evidence = true;
    else if (a === "--envelope") out.envelope = argv[++i];
    else if (a === "--trust-anchors") out.trustAnchors = argv[++i];
    else if (a === "--trust-policy") out.trustPolicy = argv[++i];
    else if (a === "--expected-policy-digest") {
      out.expectedPolicyDigestArg = argv[++i];
    } else if (a === "--prior-envelopes") out.priorEnvelopes = argv[++i];
    else if (a === "--expected-scope") out.expectedScope = argv[++i];
    else if (a === "--expected-environment") out.expectedEnvironment = argv[++i];
    else if (a === "--verification-context") out.verificationContextArg = argv[++i];
    else if (a === "--sign" || a === "--signing-key") {
      console.error(
        JSON.stringify({
          ok: false,
          error: "signing_not_supported_on_production_cli",
          canaryExecutionAllowed: false,
          m81Status: "CRITICAL_OPEN",
        })
      );
      process.exit(2);
    } else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        error: `${label}_unreadable`,
        detail: String(err?.message || err).slice(0, 200),
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
      })
    );
    process.exit(4);
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.evidence) {
  console.log(`M8.1-D14.1 evidence provenance verification (offline; verify-only)

  Required:
    M81_EVIDENCE_MODE=read
    node scripts/m81EvidenceProvenance.mjs --evidence --envelope ./envelope.json

  For trusted verification (still non-operational):
    M81_TRUST_POLICY_DIGEST=<sha256>     ← ONLY authoritative pin (deployment env)
    --trust-policy ./trust-policy.json
    --trust-anchors ./trust-anchors.json

  NOT authoritative (never establishes trust):
    --expected-policy-digest <sha256>
    --verification-context <ctx>

  Optional deployment env:
    M81_TRUST_VERIFICATION_CONTEXT=production_verification|test_only
      (default production_verification; argv cannot set this)

  Optional args:
    --prior-envelopes ./priors.json
    --expected-scope SCOPE
    --expected-environment ENV

  Authority: M81_TRUST_POLICY_DIGEST from protected deployment configuration.
  A caller who controls the process environment controls this pin — do not claim otherwise.

Exit: 0 inspection complete (M8.1 OPEN);
      1 invalid/untrusted/stale/bootstrap failure;
      2 env/mode gate;
      4 indeterminate;
      3 leak prevented.
`);
  process.exit(args.help ? 0 : 2);
}

process.env.M81_EVIDENCE_MODE =
  process.env.M81_EVIDENCE_MODE || (args.evidence ? "read" : "");

const envGate = assessProvenanceEnvironmentSafety({
  evidenceMode: process.env.M81_EVIDENCE_MODE,
  mongoUri: null,
  redisUrl: null,
  telnyxKey: null,
});
if (process.env.M81_FORCE_MONGODB_URI || process.env.M81_ALLOW_PROVIDER_READ === "1") {
  console.error(
    JSON.stringify({
      ok: false,
      error: "provenance_cli_refuses_live_source_flags",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(2);
}
if (process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING === "1") {
  console.error(
    JSON.stringify({
      ok: false,
      error: "provenance_cli_refuses_test_signing_env",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(2);
}

if (!envGate.ok) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "provenance_environment_rejected",
      blockers: envGate.blockers,
      envelopeSchema: M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION,
      trustPolicySchema: M81_TRUST_POLICY_SCHEMA_VERSION,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      readOnly: true,
    })
  );
  process.exit(2);
}

if (!args.envelope) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "envelope_required",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(2);
}

// D14.1: CLI arg digest is never authoritative.
const cliDigestAttempt = args.expectedPolicyDigestArg
  ? String(args.expectedPolicyDigestArg).trim()
  : "";
if (cliDigestAttempt) {
  // Continue verification but never use this as the pin; surface as blocker path.
}

const pinResolution = resolveDeploymentTrustPolicyPin(process.env);
// verificationContext is deployment-env only (never argv).
if (args.verificationContextArg) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "cli_rejects_verification_context_argv",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      note: "Use M81_TRUST_VERIFICATION_CONTEXT from deployment config only",
    })
  );
  process.exit(2);
}
const envVerificationContext = String(
  process.env.M81_TRUST_VERIFICATION_CONTEXT || "production_verification"
).trim();
if (
  envVerificationContext !== "production_verification" &&
  envVerificationContext !== "test_only"
) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "cli_invalid_verification_context_env",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(2);
}

const envelopeFile = readJson(args.envelope, "envelope");
const envelope = envelopeFile.envelope || envelopeFile;
if (envelope.trustAnchors || envelopeFile.trustAnchors) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "evidence_must_not_embed_trust_anchors",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(1);
}
if (envelope.trustPolicy || envelopeFile.trustPolicy || envelope.policy) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "evidence_must_not_embed_trust_policy",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(1);
}
if (
  envelope.expectedPolicyDigest ||
  envelopeFile.expectedPolicyDigest ||
  envelope.configuredPolicyDigest ||
  envelope.trustedPin
) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "evidence_must_not_embed_policy_digest_pin",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(1);
}

let trustAnchors = [];
let anchorsEmbeddedTrustPolicy = null;
if (args.trustAnchors) {
  const raw = readJson(args.trustAnchors, "trust_anchors");
  if (raw.trustPolicy || raw.policy) {
    anchorsEmbeddedTrustPolicy = raw.trustPolicy || raw.policy;
  }
  if (raw.expectedPolicyDigest || raw.configuredPolicyDigest || raw.trustedPin) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "anchors_must_not_embed_policy_digest_pin",
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
      })
    );
    process.exit(1);
  }
  trustAnchors = Array.isArray(raw) ? raw : raw.trustAnchors || [];
  const normalized = normalizeTrustAnchorSet(trustAnchors);
  if (!normalized.ok) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "trust_anchors_rejected",
        blockers: normalized.blockers,
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
      })
    );
    process.exit(1);
  }
  trustAnchors = normalized.anchors;
}

let trustPolicy = null;
if (args.trustPolicy) {
  const raw = readJson(args.trustPolicy, "trust_policy");
  trustPolicy = raw.trustPolicy || raw.policy || raw;
}

let priorEnvelopes = null;
if (args.priorEnvelopes) {
  const raw = readJson(args.priorEnvelopes, "prior_envelopes");
  priorEnvelopes = Array.isArray(raw) ? raw : raw.envelopes || [];
}

const minted = mintDeploymentTrustCapability(process.env);
const trustCapability = minted.ok ? minted.capability : null;

const result = verifyEvidenceProvenance({
  envelope,
  trustAnchors,
  trustPolicy,
  trustCapability,
  // Never pass CLI digest as trusted config. If present, pass as untrusted attempt.
  expectedPolicyDigest: cliDigestAttempt || null,
  verificationContext: envVerificationContext,
  expectedScope: args.expectedScope,
  expectedEnvironment: args.expectedEnvironment,
  priorEnvelopes,
  anchorsEmbeddedTrustPolicy,
  now: new Date().toISOString(),
});

try {
  assertProvenanceResultSafe(result);
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: String(err.message || err),
      canaryExecutionAllowed: false,
    })
  );
  process.exit(3);
}

const computedPolicyDigest = trustPolicy ? computeTrustPolicyDigest(trustPolicy) : null;

const output = {
  ok: false,
  provenanceOk: result.provenanceOk,
  authentic: result.authentic,
  trustedAuthentic: result.trustedAuthentic,
  operationallyVerified: false,
  structural: result.structural,
  integrity: result.integrity,
  signature: result.signature,
  trust: result.trust,
  trustBootstrap: result.trustBootstrap,
  freshness: result.freshness,
  replay: result.replay,
  scopeOk: result.scopeOk,
  provenanceClassification: result.provenanceClassification,
  blockers: result.blockers,
  signer: result.signer,
  diagnostics: {
    ...result.diagnostics,
    trustPolicySchema: M81_TRUST_POLICY_SCHEMA_VERSION,
    policyDigest: result.trustBootstrap?.policyDigest || computedPolicyDigest,
    policyVersion: result.trustBootstrap?.policyVersion || null,
    configuredPinPresent: pinResolution.ok,
    configuredPinSource: pinResolution.source,
    configuredPinReason: pinResolution.reason,
    cliExpectedDigestArgIgnored: Boolean(cliDigestAttempt),
    pinAuthoritativeSource: "M81_TRUST_POLICY_DIGEST",
  },
  canaryExecutionAllowed: false,
  canCloseM81: false,
  m81Status: "CRITICAL_OPEN",
  readOnly: true,
  note: result.note,
};

console.log(JSON.stringify(output, null, 2));

if (!pinResolution.ok) {
  process.exit(pinResolution.reason === "malformed_configured_policy_digest" ? 1 : 1);
}
if (result.verificationIndeterminate) process.exit(4);
if (
  result.signature === "invalid_signature" ||
  result.signature === "malformed_signature" ||
  result.trust === "unknown_signer" ||
  result.trust === "revoked_signer" ||
  result.trust === "expired_trust" ||
  result.trust === "untrusted_source" ||
  result.trustBootstrap?.established !== true ||
  result.freshness === "expired" ||
  result.freshness === "stale_age" ||
  result.freshness === "future_timestamp" ||
  result.scopeOk === false ||
  result.structural === "structurally_invalid" ||
  result.completeness === "incomplete" ||
  result.provenanceClassification === "authentic_but_contradictory" ||
  cliDigestAttempt
) {
  // CLI digest arg present → never exit 0 as trusted (even if somehow established)
  process.exit(1);
}
process.exit(0);
