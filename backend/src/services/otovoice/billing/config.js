/**
 * OTO Voice billing catalog: the single place that maps Stripe price env names to plans, top-ups and rates.
 * Price IDs come only from env (STRIPE_PRICE_*); nothing secret lives here. The OTO DIAL dialer catalog
 * (prod_Tj3I37A5KEUqJG, STRIPE_PRICE_ID, Plan collection) is separate and untouched.
 */

export const PRICE_ENV_NAMES = Object.freeze([
  "STRIPE_PRICE_STARTER_25",
  "STRIPE_PRICE_PRO_99",
  "STRIPE_PRICE_ELITE_299",
  "STRIPE_PRICE_PAYG_15",
  "STRIPE_PRICE_PAYG_10",
  "STRIPE_PRICE_PAYG_25",
  "STRIPE_PRICE_PAYG_50",
  "STRIPE_PRICE_PAYG_100",
  "STRIPE_PRICE_NUM_LOCAL",
  "STRIPE_PRICE_NUM_TOLLFREE",
  "STRIPE_PRICE_EXTRA_LINE",
]);

/** Voice tiers: "standard" = Deepgram Aura / edge voices, "cartesia" = Cartesia Sonic voices. */
export const VOICE_TIERS = Object.freeze(["standard", "cartesia"]);

export const PAYG_RATES = Object.freeze({ standard: 0.09, cartesia: 0.12 });
export const SMS_RATE_PER_SEGMENT_USD = 0.02;
export const EMAIL_RATE_USD = 0;
export const MIN_WALLET_FOR_CALL_USD = 0.5;
export const FIRST_DEPOSIT_PRICE_ENV = "STRIPE_PRICE_PAYG_15";
export const RELOAD_ONLY_PRICE_ENV = "STRIPE_PRICE_PAYG_10";

export const PLANS = Object.freeze({
  starter: Object.freeze({
    key: "starter",
    name: "Starter",
    priceEnv: "STRIPE_PRICE_STARTER_25",
    monthlyUsd: 25,
    includedMinutes: 200,
    includedNumbers: 1,
    coveredTiers: Object.freeze(["standard"]),
    overage: Object.freeze({ standard: 0.08, cartesia: 0.11 }),
    includedConcurrentLines: 3,
    features: Object.freeze(["1 US number", "200 Standard voice minutes / month", "3 concurrent lines", "Cartesia calls billed from wallet at $0.11/min", "Overage $0.08/min Standard"]),
  }),
  pro: Object.freeze({
    key: "pro",
    name: "Pro",
    priceEnv: "STRIPE_PRICE_PRO_99",
    monthlyUsd: 99.99,
    includedMinutes: 900,
    includedNumbers: 1,
    coveredTiers: Object.freeze(["standard", "cartesia"]),
    overage: Object.freeze({ standard: 0.08, cartesia: 0.11 }),
    includedConcurrentLines: 10,
    features: Object.freeze(["1 dedicated US number", "900 minutes / month, Cartesia voices included", "10 concurrent lines", "Overage $0.08 Standard / $0.11 Cartesia"]),
  }),
  elite: Object.freeze({
    key: "elite",
    name: "Elite",
    priceEnv: "STRIPE_PRICE_ELITE_299",
    monthlyUsd: 299,
    includedMinutes: 3000,
    includedNumbers: 1,
    coveredTiers: Object.freeze(["standard", "cartesia"]),
    overage: Object.freeze({ standard: 0.07, cartesia: 0.1 }),
    includedConcurrentLines: 25,
    features: Object.freeze(["1 dedicated US number", "3,000 minutes / month, Cartesia voices included", "25 concurrent lines", "Overage $0.07 Standard / $0.10 Cartesia"]),
  }),
});

export const TOPUPS = Object.freeze([
  Object.freeze({ key: "payg_15", priceEnv: "STRIPE_PRICE_PAYG_15", amountUsd: 15, firstDeposit: true }),
  Object.freeze({ key: "payg_10", priceEnv: "STRIPE_PRICE_PAYG_10", amountUsd: 10, reloadOnly: true }),
  Object.freeze({ key: "payg_25", priceEnv: "STRIPE_PRICE_PAYG_25", amountUsd: 25 }),
  Object.freeze({ key: "payg_50", priceEnv: "STRIPE_PRICE_PAYG_50", amountUsd: 50 }),
  Object.freeze({ key: "payg_100", priceEnv: "STRIPE_PRICE_PAYG_100", amountUsd: 100 }),
]);

/** Extra numbers beyond the plan quota: sold from Overview > Get a number (POST /api/otovoice/numbers/purchase). */
export const NUMBER_ADDONS = Object.freeze([
  Object.freeze({ key: "num_local", priceEnv: "STRIPE_PRICE_NUM_LOCAL", monthlyUsd: 3.99, sellable: true }),
  Object.freeze({ key: "num_tollfree", priceEnv: "STRIPE_PRICE_NUM_TOLLFREE", monthlyUsd: 5.99, sellable: true }),
]);

export const EXTRA_LINE_ADDON = Object.freeze({
  key: "extra_line",
  priceEnv: "STRIPE_PRICE_EXTRA_LINE",
  monthlyUsd: 8,
  sellable: true,
});

const clean = (v) => String(v || "").trim();

/** priceId -> descriptor for every configured OTO Voice price. Unknown / unset env names are skipped. */
export function buildPriceMap(env = process.env) {
  const map = new Map();
  for (const plan of Object.values(PLANS)) {
    const id = clean(env[plan.priceEnv]);
    if (id) map.set(id, { kind: "plan", mode: "subscription", envName: plan.priceEnv, planKey: plan.key, amountUsd: plan.monthlyUsd });
  }
  for (const t of TOPUPS) {
    const id = clean(env[t.priceEnv]);
    if (id) map.set(id, { kind: "topup", mode: "payment", envName: t.priceEnv, topupKey: t.key, amountUsd: t.amountUsd });
  }
  for (const n of NUMBER_ADDONS) {
    const id = clean(env[n.priceEnv]);
    if (id) map.set(id, { kind: "number_addon", mode: "subscription", envName: n.priceEnv, addonKey: n.key, amountUsd: n.monthlyUsd, sellable: n.sellable });
  }
  const extraId = clean(env[EXTRA_LINE_ADDON.priceEnv]);
  if (extraId) map.set(extraId, { kind: "extra_line", mode: "subscription", envName: EXTRA_LINE_ADDON.priceEnv, addonKey: EXTRA_LINE_ADDON.key, amountUsd: EXTRA_LINE_ADDON.monthlyUsd, sellable: true });
  return map;
}

export function priceIdFor(envName, env = process.env) {
  return clean(env[envName]);
}

export function resolvePrice(priceId, env = process.env) {
  return buildPriceMap(env).get(clean(priceId)) || null;
}

export function planForPriceId(priceId, env = process.env) {
  const d = resolvePrice(priceId, env);
  return d && d.kind === "plan" ? PLANS[d.planKey] : null;
}

/** Public catalog for the billing page (price IDs are not secret; they are needed to start checkout). */
export function publicCatalog(env = process.env) {
  return {
    plans: Object.values(PLANS).map((p) => ({
      key: p.key, name: p.name, monthlyUsd: p.monthlyUsd, includedMinutes: p.includedMinutes, includedNumbers: p.includedNumbers,
      includedConcurrentLines: p.includedConcurrentLines, coveredTiers: [...p.coveredTiers], overage: { ...p.overage }, features: [...p.features], priceId: priceIdFor(p.priceEnv, env) || null,
    })),
    extraLine: { monthlyUsd: EXTRA_LINE_ADDON.monthlyUsd, priceId: priceIdFor(EXTRA_LINE_ADDON.priceEnv, env) || null },
    paygIncludedConcurrentLines: 1,
    topups: TOPUPS.map((t) => ({ key: t.key, amountUsd: t.amountUsd, firstDeposit: !!t.firstDeposit, reloadOnly: !!t.reloadOnly, priceId: priceIdFor(t.priceEnv, env) || null })),
    paygRates: { ...PAYG_RATES },
    smsPerSegmentUsd: SMS_RATE_PER_SEGMENT_USD,
    emailUsd: EMAIL_RATE_USD,
    minWalletForCallUsd: MIN_WALLET_FOR_CALL_USD,
  };
}

export function isOtoVoiceWebhookConfigured(env = process.env) {
  return Boolean(clean(env.STRIPE_WEBHOOK_SECRET_OTOVOICE));
}
