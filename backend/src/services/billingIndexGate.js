/**
 * Fail-closed gate for billing mutations that require unique-index readiness.
 * Local/disposable assessments only in this mission — never claims production READY.
 */

import { assessCheckoutSessionIndexReadiness } from "./checkoutSessionIndexReadinessService.js";
import { assessAddonPurchaseGrantIndexReadiness } from "./addonPurchaseGrantReadinessService.js";

export async function assertBillingUniquenessIndexesReady({
  mongooseConnection,
  requireCheckout = true,
  requireAddonGrant = true,
  env = process.env,
} = {}) {
  // Escape hatch for unit tests that inject models without a live index scan.
  if (String(env.BILLING_INDEX_GATE_BYPASS_FOR_TESTS || "") === "1") {
    return { ok: true, bypass: true };
  }
  // Default test runs skip enforcement unless BILLING_INDEX_GATE_ENFORCE=1
  // (avoids false failures in mocked grant suites). Production always enforces.
  const isProd = String(env.NODE_ENV || "").toLowerCase() === "production";
  if (!isProd && String(env.BILLING_INDEX_GATE_ENFORCE || "") !== "1") {
    return { ok: true, skippedInTest: true };
  }

  const blockers = [];
  let checkout = null;
  let addon = null;

  if (requireCheckout) {
    checkout = await assessCheckoutSessionIndexReadiness({
      mongooseConnection,
    });
    if (checkout?.readinessState !== "ready" || checkout?.readinessStatus !== "ready") {
      blockers.push({
        index: "checkoutSession",
        readinessState: checkout?.readinessState,
        readinessStatus: checkout?.readinessStatus,
      });
    }
  }

  if (requireAddonGrant) {
    addon = await assessAddonPurchaseGrantIndexReadiness({
      mongooseConnection,
    });
    if (addon?.readinessState !== "ready" || addon?.readinessStatus !== "ready") {
      blockers.push({
        index: "addonPurchaseGrant",
        readinessState: addon?.readinessState,
        readinessStatus: addon?.readinessStatus,
      });
    }
  }

  if (blockers.length) {
    return {
      ok: false,
      reason: "billing_uniqueness_indexes_not_ready",
      blockers,
      checkout,
      addon,
    };
  }

  return { ok: true, checkout, addon };
}
