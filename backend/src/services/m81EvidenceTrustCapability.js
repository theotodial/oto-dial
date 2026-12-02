/**
 * M8.1-D15: Unforgeable in-process trust verifier capability.
 *
 * Plain objects / JSON / evidence / anchors / policies cannot mint authority.
 * Deployment trust root remains M81_TRUST_POLICY_DIGEST (via mintDeployment…).
 * Test harness minting requires M81_PROVENANCE_ALLOW_TEST_SIGNING=1.
 *
 * Residual: any in-process code that can import this module and call mint
 * functions may obtain a capability if env gates allow — Node module imports
 * are not a cryptographic boundary. HTTP/routes must never import mint APIs.
 */

import crypto from "node:crypto";
import { resolveDeploymentTrustPolicyPin } from "./m81EvidenceTrustPolicy.js";

const capabilityRegistry = new WeakMap();

const CAPABILITY_KIND = "m81-d15-trust-verifier-capability";

/**
 * Resolve sealed capability material. Returns null if forged/serialized/plain.
 */
export function resolveTrustVerifierCapability(capability) {
  if (!capability || typeof capability !== "object") return null;
  if (Object.prototype.toString.call(capability) === "[object Object]") {
    // Frozen plain objects are fine if WeakMap-registered; JSON clones are not.
  }
  const material = capabilityRegistry.get(capability);
  if (!material) return null;
  if (material.kind !== CAPABILITY_KIND) return null;
  if (
    !material.configuredPolicyDigest ||
    !/^[a-f0-9]{64}$/.test(material.configuredPolicyDigest)
  ) {
    return null;
  }
  return {
    configuredPolicyDigest: material.configuredPolicyDigest,
    verificationContext: material.verificationContext,
    pinSource: material.pinSource,
    mintedAt: material.mintedAt,
    nonce: material.nonce,
  };
}

export function isTrustVerifierCapability(capability) {
  return resolveTrustVerifierCapability(capability) != null;
}

function sealCapability(material) {
  const capability = Object.freeze({
    kind: CAPABILITY_KIND,
    // Intentionally omit digest from enumerable public fields so JSON copies
    // cannot carry authority even if a digest were later attached by a caller.
    v: 1,
  });
  capabilityRegistry.set(capability, {
    kind: CAPABILITY_KIND,
    configuredPolicyDigest: String(material.configuredPolicyDigest).toLowerCase(),
    verificationContext: material.verificationContext,
    pinSource: material.pinSource,
    mintedAt: Date.now(),
    nonce: crypto.randomBytes(16).toString("hex"),
  });
  return capability;
}

/**
 * Mint capability from deployment environment pin only.
 * Used by offline provenance CLI. Not for HTTP handlers.
 */
export function mintDeploymentTrustCapability(env = process.env) {
  const pin = resolveDeploymentTrustPolicyPin(env);
  if (!pin.ok) {
    return {
      ok: false,
      capability: null,
      reason: pin.reason,
      source: pin.source,
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
    };
  }
  const ctx = String(
    env?.M81_TRUST_VERIFICATION_CONTEXT || "production_verification"
  ).trim();
  if (ctx !== "production_verification" && ctx !== "test_only") {
    return {
      ok: false,
      capability: null,
      reason: "invalid_verification_context_env",
      source: pin.source,
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
    };
  }
  const capability = sealCapability({
    configuredPolicyDigest: pin.digest,
    verificationContext: ctx,
    pinSource: "M81_TRUST_POLICY_DIGEST",
  });
  return {
    ok: true,
    capability,
    reason: null,
    source: pin.source,
    configuredPolicyDigest: pin.digest,
    verificationContext: ctx,
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}

/**
 * Test-harness-only mint. Requires explicit test env gate.
 * Does not accept evidence-derived objects as authority.
 */
export function mintTestHarnessTrustCapability({
  configuredPolicyDigest,
  verificationContext = "test_only",
} = {}) {
  // D24: production never permits test harness minting — ALLOW cannot override.
  if (String(process.env.NODE_ENV || "").trim().toLowerCase() === "production") {
    throw new Error("test_harness_trust_capability_forbidden_in_production");
  }
  if (process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING !== "1") {
    throw new Error("test_harness_trust_capability_requires_env_gate");
  }
  const digest = String(configuredPolicyDigest || "")
    .trim()
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("test_harness_trust_capability_digest_invalid");
  }
  const ctx = String(verificationContext || "test_only");
  if (ctx !== "test_only" && ctx !== "production_verification") {
    throw new Error("test_harness_trust_capability_context_invalid");
  }
  return sealCapability({
    configuredPolicyDigest: digest,
    verificationContext: ctx,
    pinSource: "test_harness",
  });
}

/**
 * Detect request/job-shaped attempts to smuggle trust config.
 */
export function detectUntrustedTrustConfigSmuggling(input = {}) {
  const blockers = [];
  if (!input || typeof input !== "object") return blockers;
  const keys = [
    "trustCapability",
    "trustedVerifierConfig",
    "configuredPolicyDigest",
    "expectedPolicyDigest",
    "trustedPin",
  ];
  for (const k of keys) {
    if (input[k] != null) {
      // Presence alone is not smuggling if it's a real capability checked elsewhere;
      // plain objects / strings are.
      if (k === "trustCapability") {
        if (!isTrustVerifierCapability(input[k])) {
          blockers.push("forged_or_plain_trust_capability");
        }
      } else {
        blockers.push(`untrusted_trust_config_field:${k}`);
      }
    }
  }
  if (input.body && typeof input.body === "object") {
    blockers.push(...detectUntrustedTrustConfigSmuggling(input.body).map((b) => `body:${b}`));
  }
  if (input.query && typeof input.query === "object") {
    for (const k of keys) {
      if (input.query[k] != null) blockers.push(`query_untrusted_trust_config:${k}`);
    }
  }
  return [...new Set(blockers)];
}

export function assertTrustCapabilitySafe(capability) {
  const dump = JSON.stringify(capability);
  if (/_testPrivateKey|BEGIN PRIVATE KEY|mongodb(\+srv)?:\/\//i.test(dump)) {
    throw new Error("trust_capability_secret_leak");
  }
  return true;
}
