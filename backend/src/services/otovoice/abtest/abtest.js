/**
 * A/B testing of published agent versions.
 *
 * The owner splits live traffic (inbound, outbound API calls, website widget) between 2-4 published versions by
 * weight. Each call records the version it ran (otovoice_calls.agentVersion + abVariant) and Analytics compares
 * the variants: success rate, AI QA score, duration, latency, transfers, cost, with a two-proportion z-test
 * on success so the owner can tell a real winner from noise. Test calls (Call my phone, Test Lab) never enter a test.
 */

export const MAX_VARIANTS = 4;

/** Validate the editor input against the agent's published versions. Returns { abTest } or { error }. */
export function normalizeAbTest(input, agent) {
  const enabled = Boolean(input?.enabled);
  const known = new Set((agent?.versions || []).map((v) => Number(v.version)).filter((n) => n > 0));
  const variants = [];
  for (const v of Array.isArray(input?.variants) ? input.variants.slice(0, 10) : []) {
    const version = Math.round(Number(v?.version));
    const weight = Math.round(Number(v?.weight));
    if (!known.has(version)) return { error: "Version " + (Number.isFinite(version) ? "v" + version : "") + " is not a published version of this agent" };
    if (variants.some((x) => x.version === version)) return { error: "Each version can only be used once" };
    if (!Number.isFinite(weight) || weight < 1 || weight > 99) return { error: "Each traffic share must be between 1% and 99%" };
    variants.push({ version, weight });
  }
  if (!enabled) {
    return { abTest: { enabled: false, variants, startedAt: agent?.abTest?.startedAt || null, stoppedAt: agent?.abTest?.enabled ? new Date() : agent?.abTest?.stoppedAt || null } };
  }
  if (variants.length < 2) return { error: "Pick at least two published versions to compare" };
  if (variants.length > MAX_VARIANTS) return { error: "Compare at most " + MAX_VARIANTS + " versions at a time" };
  if (variants.reduce((a, v) => a + v.weight, 0) !== 100) return { error: "Traffic shares must add up to 100%" };
  const same = agent?.abTest?.enabled && JSON.stringify(agent.abTest.variants || []) === JSON.stringify(variants);
  return { abTest: { enabled: true, variants, startedAt: same ? agent.abTest.startedAt : new Date(), stoppedAt: null } };
}

/** Weighted pick; null when no valid running test. rng is injectable for tests. */
export function pickVariant(agent, rng = Math.random) {
  const t = agent?.abTest;
  if (!t?.enabled || !Array.isArray(t.variants) || t.variants.length < 2) return null;
  const snaps = new Map((agent.versions || []).filter((v) => v?.snapshot).map((v) => [Number(v.version), v.snapshot]));
  const usable = t.variants.filter((v) => snaps.has(Number(v.version)) && Number(v.weight) > 0);
  if (usable.length < 2) return null;
  const total = usable.reduce((a, v) => a + Number(v.weight), 0);
  let r = rng() * total;
  for (const v of usable) {
    r -= Number(v.weight);
    if (r < 0) return { version: Number(v.version), snapshot: snaps.get(Number(v.version)) };
  }
  const last = usable[usable.length - 1];
  return { version: Number(last.version), snapshot: snaps.get(Number(last.version)) };
}

const SUCCESS = ["booked", "callback", "transferred", "qualified", "resolved"];
const round2 = (n) => Math.round(n * 100) / 100;

/** Two-proportion z-test (success rate of b vs a). |z| >= 1.96 ~ 95% confidence. */
export function zScore(sa, na, sb, nb) {
  if (na < 1 || nb < 1) return null;
  const p = (sa + sb) / (na + nb);
  const se = Math.sqrt(p * (1 - p) * (1 / na + 1 / nb));
  if (!se) return null;
  return round2((sb / nb - sa / na) / se);
}

/** Per-variant metrics over the calls of one agent (calls already filtered to that agent, test calls excluded). */
export function summarizeVariants(calls = [], variants = []) {
  const by = new Map();
  const want = variants.length ? variants.map((v) => Number(v.version)) : [...new Set(calls.map((c) => Number(c.abVariant)).filter((n) => n > 0))];
  for (const v of want) by.set(v, { version: v, weight: variants.find((x) => Number(x.version) === v)?.weight ?? null, calls: 0, connected: 0, success: 0, seconds: 0, qaSum: 0, qaN: 0, latSum: 0, latN: 0, transfers: 0, costUsd: 0 });
  for (const c of calls) {
    const m = by.get(Number(c.abVariant));
    if (!m) continue;
    const secs = Number(c.rawDurationSeconds) || 0;
    m.calls += 1;
    if (c.status === "completed" && secs > 0) m.connected += 1;
    if (SUCCESS.includes(String(c.outcome || "").toLowerCase()) || c.qaResult?.goalAchieved) m.success += 1;
    m.seconds += secs;
    if (c.qaResult?.evaluatedAt && Number.isFinite(Number(c.qaResult.score))) { m.qaSum += Number(c.qaResult.score); m.qaN += 1; }
    const l = Number(c.latency?.totalTurnLatencyMs || c.latency?.totalMs) || 0;
    if (l > 0 && l < 20000) { m.latSum += l; m.latN += 1; }
    if (String(c.outcome || "") === "transferred" || c.transfer?.status === "bridged") m.transfers += 1;
    m.costUsd += Number(c.costUsd) || 0;
  }
  const rows = [...by.values()].map((m) => ({
    version: m.version, weight: m.weight, calls: m.calls, connected: m.connected,
    successRate: m.calls ? round2(m.success / m.calls) : null,
    successes: m.success,
    avgQaScore: m.qaN ? Math.round(m.qaSum / m.qaN) : null,
    avgDurationSec: m.connected ? Math.round(m.seconds / m.connected) : null,
    avgLatencyMs: m.latN ? Math.round(m.latSum / m.latN) : null,
    transferRate: m.calls ? round2(m.transfers / m.calls) : null,
    costUsd: round2(m.costUsd),
  }));
  const base = rows[0];
  for (const r of rows) r.zVsFirst = base && r !== base ? zScore(base.successes, base.calls, r.successes, r.calls) : null;
  const ranked = rows.filter((r) => r.calls >= 1).sort((a, b) => (b.successRate ?? -1) - (a.successRate ?? -1) || (b.avgQaScore ?? -1) - (a.avgQaScore ?? -1));
  const leader = ranked[0] || null;
  const enough = rows.every((r) => r.calls >= 30);
  const significant = leader && base && leader !== base ? Math.abs(leader.zVsFirst ?? 0) >= 1.96 : leader && rows.slice(1).every((r) => Math.abs(r.zVsFirst ?? 0) >= 1.96 && (r.successRate ?? 0) < (base.successRate ?? 0));
  return { variants: rows, leader: leader ? leader.version : null, confident: Boolean(enough && significant), note: enough ? (significant ? "Difference in success rate is statistically significant (95%)." : "No significant difference in success rate yet.") : "Collect at least 30 calls per version before picking a winner." };
}
