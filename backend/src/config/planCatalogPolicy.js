/** Public plans shown in marketing but not yet open for self-service checkout. */
export const COMING_SOON_PLAN_NAMES = new Set(["Unlimited Call", "Enterprise"]);

export function isComingSoonPlan(plan) {
  if (!plan) return false;
  if (plan.comingSoon === true) return true;

  const name = String(plan.name || plan.planName || "").trim();
  if (COMING_SOON_PLAN_NAMES.has(name)) return true;

  const type = String(plan.type || "").toLowerCase();
  if (type === "enterprise") return true;

  const lower = name.toLowerCase();
  return lower.includes("enterprise");
}

export default { COMING_SOON_PLAN_NAMES, isComingSoonPlan };
