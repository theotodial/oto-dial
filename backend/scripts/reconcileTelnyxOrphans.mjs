#!/usr/bin/env node
/**
 * Read-only Telnyx vs MongoDB orphan number audit.
 *   node scripts/reconcileTelnyxOrphans.mjs
 * Does not release any live numbers.
 */
import "../loadEnv.js";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import { runTelnyxOrphanReconciliation } from "../src/services/telnyxOrphanReconciliationService.js";

async function run() {
  await connectDB();
  const report = await runTelnyxOrphanReconciliation({ source: "cli", persist: true });
  console.log("\n========== TELNYX ORPHAN RECONCILIATION (READ-ONLY) ==========");
  console.log("Generated:        ", report.generatedAt.toISOString());
  console.log("Telnyx numbers:   ", report.telnyxCount);
  console.log("Mongo active:     ", report.mongoActiveCount);
  console.log("Orphans / review: ", report.orphanCount);
  if (report.duplicates.length) {
    console.log("\n--- TENANTS WITH 2+ ACTIVE NUMBERS ---");
    for (const row of report.duplicates) {
      console.log(`  user=${row.userId} numbers=${row.numbers.join(", ")}`);
    }
  }
  if (report.orphans.length) {
    console.log("\n--- ORPHAN / REVIEW QUEUE (do not auto-release) ---");
    for (const row of report.orphans) {
      console.log(
        `  ${row.phoneNumber} | telnyx=${row.telnyxStatus || "—"} | mongo=${row.mongoStatus} | sub=${row.subscriptionStatus || "—"} | last=${row.lastActivity || "—"} | ${row.reasons.join(",")}`
      );
    }
  } else {
    console.log("\nNo orphan numbers found.");
  }
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error(err);
  try {
    await mongoose.disconnect();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
