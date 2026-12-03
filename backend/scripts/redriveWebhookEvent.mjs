/**
 * Operator redrive for failed / abandoned leased webhook claims.
 *
 * Usage:
 *   node scripts/redriveWebhookEvent.mjs --provider telnyx:voice --eventId <id>
 *   node scripts/redriveWebhookEvent.mjs --provider telnyx:voice --eventId <id> --inspect
 *   node scripts/redriveWebhookEvent.mjs --provider telnyx:voice --eventId <id> --acquire --ack-side-effects
 *
 * Does not re-execute Telnyx Call Control or billing automatically.
 * After --acquire, re-deliver the webhook or complete/fail the claim explicitly.
 */
import "../loadEnv.js";
import mongoose from "mongoose";
import {
  acquireWebhookEventForRedrive,
  getWebhookEventClaim,
  listFailedWebhookEvents,
} from "../src/services/distributedWebhookDedupService.js";

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] ?? true;
}

async function main() {
  const provider = arg("--provider");
  const eventId = arg("--eventId");
  const inspect = process.argv.includes("--inspect");
  const acquire = process.argv.includes("--acquire");
  const list = process.argv.includes("--list-failed");
  const ack = process.argv.includes("--ack-side-effects");

  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI required");
  await mongoose.connect(uri);

  try {
    if (list) {
      const rows = await listFailedWebhookEvents({
        provider: provider || "telnyx:voice",
        limit: 30,
      });
      console.log(JSON.stringify({ count: rows.length, events: rows }, null, 2));
      return;
    }

    if (!provider || !eventId) {
      throw new Error("Required: --provider and --eventId (or --list-failed)");
    }

    const current = await getWebhookEventClaim(provider, eventId);
    console.log(
      JSON.stringify(
        {
          inspect: true,
          event: current,
          hint: current?.requiresOperatorReview
            ? "Requires --ack-side-effects to acquire (possible Call Control side effects)."
            : current?.status === "completed"
              ? "Completed events cannot be replayed."
              : "Use --acquire to take a new processing lease.",
        },
        null,
        2
      )
    );

    if (inspect && !acquire) return;

    if (!acquire) {
      console.log("Pass --acquire to reclaim. No state changed.");
      return;
    }

    const result = await acquireWebhookEventForRedrive({
      provider,
      eventId,
      acknowledgeSideEffects: ack,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.ok) {
      console.error(
        "Acquired processing lease. Re-deliver the provider webhook, then ensure completion via normal handler success path (or completeWebhookEventClaim)."
      );
    }
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
