/**
 * QA trends: AI QA scores over time, per agent, per rubric criterion, and the lowest-scoring calls.
 * Pure (unit-tested); the route loads only the user's own calls that have a qaResult.
 */
const round1 = (n) => Math.round(n * 10) / 10;
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").slice(0, 160);

export function summarizeQa(calls = [], { days = 30, now = Date.now() } = {}) {
  const series = new Map();
  for (let i = days - 1; i >= 0; i -= 1) {
    const k = dayKey(now - i * 86400000);
    series.set(k, { date: k, avgScore: null, calls: 0, _sum: 0 });
  }
  const agents = new Map();
  const criteria = new Map();
  const scored = [];
  let sum = 0, n = 0, goal = 0;
  const weekAgo = now - 7 * 86400000;
  for (const c of calls) {
    const score = Number(c.qaResult?.score);
    if (!Number.isFinite(score)) continue;
    n += 1;
    sum += score;
    if (c.qaResult?.goalAchieved) goal += 1;
    const at = new Date(c.startedAt || c.createdAt || now).getTime();
    const day = series.get(dayKey(at));
    if (day) { day.calls += 1; day._sum += score; }
    const aid = String(c.agentId || "");
    const a = agents.get(aid) || { agentId: aid, name: c.agentName || "Agent", calls: 0, _sum: 0, _recent: [0, 0], _prior: [0, 0], _crit: new Map() };
    a.calls += 1;
    a._sum += score;
    if (at >= weekAgo) { a._recent[0] += score; a._recent[1] += 1; } else { a._prior[0] += score; a._prior[1] += 1; }
    const failed = [];
    for (const item of Array.isArray(c.qaResult?.checklist) ? c.qaResult.checklist : []) {
      const name = norm(item?.criterion);
      if (!name) continue;
      const key = name.toLowerCase();
      const cr = criteria.get(key) || { criterion: name, checks: 0, passed: 0, agents: new Set() };
      cr.checks += 1;
      if (item.passed) cr.passed += 1;
      else failed.push(name);
      cr.agents.add(aid);
      criteria.set(key, cr);
      const ac = a._crit.get(key) || { criterion: name, checks: 0, passed: 0 };
      ac.checks += 1;
      if (item.passed) ac.passed += 1;
      a._crit.set(key, ac);
    }
    agents.set(aid, a);
    scored.push({
      callId: String(c._id || ""), agentId: aid, agentName: c.agentName || "Agent", score, mode: c.mode || "",
      date: new Date(at).toISOString(), outcome: c.outcome || "", failed: failed.slice(0, 4),
      summary: String(c.summary || "").slice(0, 200),
    });
  }
  scored.sort((x, y) => x.score - y.score || (x.date < y.date ? 1 : -1));
  const rate = (p, t) => (t ? Math.round((p / t) * 100) : null);
  return {
    days,
    totals: { scoredCalls: n, avgScore: n ? round1(sum / n) : null, goalRate: n ? rate(goal, n) : null, below70: scored.filter((s) => s.score < 70).length },
    series: [...series.values()].map(({ _sum, ...d }) => ({ ...d, avgScore: d.calls ? round1(_sum / d.calls) : null })),
    agents: [...agents.values()].map((a) => {
      const recent = a._recent[1] ? a._recent[0] / a._recent[1] : null;
      const prior = a._prior[1] ? a._prior[0] / a._prior[1] : null;
      const weakest = [...a._crit.values()].filter((x) => x.checks >= 2).map((x) => ({ criterion: x.criterion, passRate: rate(x.passed, x.checks) })).sort((x, y) => x.passRate - y.passRate)[0] || null;
      return { agentId: a.agentId, name: a.name, calls: a.calls, avgScore: round1(a._sum / a.calls), last7Avg: recent == null ? null : round1(recent), change: recent != null && prior != null ? round1(recent - prior) : null, weakest };
    }).sort((x, y) => y.calls - x.calls),
    criteria: [...criteria.values()].map((c) => ({ criterion: c.criterion, checks: c.checks, passRate: rate(c.passed, c.checks), agents: c.agents.size }))
      .sort((x, y) => x.passRate - y.passRate || y.checks - x.checks).slice(0, 25),
    lowest: scored.slice(0, 10),
  };
}
