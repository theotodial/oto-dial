/**
 * One-time audit/repair: Basic/Super included minutes must never exceed the plan cap.
 * Prepaid OTO DIAL and OTO Voice wallets are left untouched.
 *
 *   node scripts/repairStackedFairUseCaps.mjs
 *   node scripts/repairStackedFairUseCaps.mjs --apply
 */
import "../loadEnv.js";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import User from "../src/models/User.js";
import Subscription from "../src/models/Subscription.js";
import DialerWallet from "../src/models/DialerWallet.js";
import OtoVoiceWallet from "../src/models/otovoice/OtoVoiceWallet.js";
import { inflatedAllowanceReport, resetDialerCycleAllowances } from "../src/services/dialerCycleResetService.js";
import { resolveDialerPlanKey } from "../src/config/dialerPlans.js";

const apply = process.argv.includes("--apply");

async function run() {
  await connectDB();
  const subs = await Subscription.find({ status: "active" }).lean();
  const flagged = [];
  let repaired = 0;

  for (const sub of subs) {
    const planKey = resolveDialerPlanKey(sub);
    if (!planKey) continue;
    const report = inflatedAllowanceReport(sub);
    if (!report) continue;
    const user = await User.findById(sub.userId).select("email").lean();
    const dialerWallet = await DialerWallet.findOne({ userId: sub.userId }).select("balanceMills").lean();
    const voiceWallet = await OtoVoiceWallet.findOne({ userId: sub.userId }).select("balanceUsd").lean();
    const row = {
      userId: String(sub.userId),
      email: user?.email || "",
      subscriptionId: String(sub._id),
      planKey,
      extraUserSeats: Number(sub.extraUserSeats || 0),
      cap: report.cap,
      inflated: report.inflated,
      dialerWalletUsd: Number(dialerWallet?.balanceMills || 0) / 1000,
      otoVoiceWalletUsd: Number(voiceWallet?.balanceUsd || 0),
    };
    flagged.push(row);
    if (apply) {
      await resetDialerCycleAllowances(sub._id, { resetUsage: false });
      const smsCap = Number(report.smsCap || 0);
      await Subscription.updateOne(
        { _id: sub._id },
        { $set: { "fairUse.includedSmsSegmentsRemaining": smsCap, "limits.smsTotal": smsCap } }
      );
      repaired += 1;
    }
  }

  const out = {
    ranAt: new Date().toISOString(),
    apply,
    scannedActive: subs.length,
    flagged: flagged.length,
    repaired,
    users: flagged,
  };
  console.log(JSON.stringify(out, null, 2));
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
