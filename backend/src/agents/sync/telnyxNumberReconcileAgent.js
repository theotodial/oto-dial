import { reconcileNumbersWithTelnyx } from "../../services/telnyxNumberSyncService.js";

const AGENT = "telnyx-number-reconcile-agent";

/**
 * Telnyx sends no webhook for number deletion, so poll the inventory and mark numbers that no
 * longer exist on Telnyx as released (DB + FreeSWITCH DID routing). Safe by construction:
 * see reconcileNumbersWithTelnyx (API error / empty inventory / mass-change cap => no change).
 */
export const telnyxNumberReconcileAgent = {
  name: AGENT,
  intervalMs: Number(process.env.AGENT_NUMBER_RECONCILE_INTERVAL_MS || 20 * 60 * 1000),
  leaseMs: Number(process.env.AGENT_NUMBER_RECONCILE_LEASE_MS || 5 * 60 * 1000),

  async run({ log }) {
    if (String(process.env.NUMBER_RECONCILE_ENABLED || "true").toLowerCase() === "false") {
      return { skipped: true, reason: "disabled" };
    }
    const r = await reconcileNumbersWithTelnyx({ log });
    log("info", "number_reconcile_complete", {
      skipped: r.skipped || false,
      reason: r.reason || null,
      telnyxCount: r.telnyxCount ?? null,
      dbActive: r.dbActive ?? null,
      released: r.released?.length ?? 0,
    });
    return {
      skipped: Boolean(r.skipped),
      reason: r.reason || null,
      released: r.released?.length ?? 0,
      missing: r.missing ?? 0,
    };
  },
};
