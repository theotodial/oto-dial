import Plan from "../models/Plan.js";
import AddonPlan from "../models/AddonPlan.js";
import { getCanonicalAddonPriceId } from "../config/stripeCatalog.js";
import { DIALER_PLAN_SPECS, planDocFieldsFor } from "../config/dialerPlans.js";
import { PLAN_CREDITS } from "../config/creditConfig.js";

/**
 * OTO DIAL sells exactly two plans: Basic ($19.99) and Super ($29.99), paired with their EXISTING
 * Stripe prices. On startup this keeps the two Mongo plan docs aligned with config/dialerPlans.js
 * (fair-use terms, price id) and never seeds any other plan. Legacy plans (Unlimited, Affiliate
 * Unlimited, SMS Campaign, Trial, duplicates) were retired by scripts/dialerPlansCleanup.mjs.
 * Telecom-credit fields on the plan docs are left as they are.
 */
export async function ensureStripeCatalogConsistency() {
  const updates = { plansUpdated: 0, addonsUpdated: 0 };

  for (const key of Object.keys(DIALER_PLAN_SPECS)) {
    const spec = DIALER_PLAN_SPECS[key];
    const fields = planDocFieldsFor(key);
    let plan = await Plan.findOne({ stripePriceId: spec.stripePriceId }).sort({ createdAt: 1 });
    if (!plan) plan = await Plan.findOne({ name: spec.mongoName });
    if (!plan) {
      await Plan.create({
        name: spec.mongoName,
        price: spec.price,
        currency: "USD",
        stripeProductId: "prod_Tj3I37A5KEUqJG",
        stripePriceId: spec.stripePriceId,
        limits: {
          minutesTotal: spec.monthlyFairUseMinutes,
          creditsTotal: PLAN_CREDITS[key],
          smsTotal: spec.includedSmsSegments,
          numbersTotal: spec.includedNumbers,
        },
        monthlyCreditsLimit: PLAN_CREDITS[key],
      });
      plan = await Plan.findOne({ name: spec.mongoName });
      console.log(`✅ Seeded missing ${spec.mongoName}`);
    }
    const res = await Plan.collection.updateOne({ _id: plan._id }, { $set: fields });
    if (res.modifiedCount) {
      updates.plansUpdated += 1;
      console.log(`🔧 Dialer plan terms synced: ${plan.name}`);
    }
  }

  const addons = await AddonPlan.find({ active: true });
  for (const addon of addons) {
    if (String(addon.type || "").toLowerCase() === "credits") continue;
    const canonicalAddonPriceId = getCanonicalAddonPriceId(addon);
    if (canonicalAddonPriceId && addon.stripePriceId !== canonicalAddonPriceId) {
      addon.stripePriceId = canonicalAddonPriceId;
      await addon.save();
      updates.addonsUpdated += 1;
    }
  }
  return updates;
}

/**
 * Previously seeded SMS Campaign / 1000 SMS plans and credit packs on every boot. Retired: OTO DIAL
 * only offers Basic and Super (plus extra numbers, extra seats and prepaid wallet top-ups).
 */
export async function ensureAdminAssignableInternalPlans() {
  return { ok: true, skipped: "dialer catalog is Basic and Super only" };
}

export default {
  ensureStripeCatalogConsistency,
  ensureAdminAssignableInternalPlans,
};
