import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ShieldCheck, RotateCcw } from "lucide-react";
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine } from "recharts";
import { Card, EmptyState, SkeletonRows, errMsg } from "./ui";
import { getQaTrends } from "../api";

const num = (v, u = "") => (v === null || v === undefined ? "—" : `${v}${u}`);
const scoreCls = (s) => (s >= 80 ? "ov-badge-live" : s >= 60 ? "ov-badge-warn" : "ov-badge-danger");
const barColor = (p) => (p >= 80 ? "#22c55e" : p >= 60 ? "#f59e0b" : "#ef4444");
const when = (d) => new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const tooltipStyle = { background: "var(--ov-surface-solid)", border: "1px solid var(--ov-border)", borderRadius: 10, color: "var(--ov-text)", fontSize: 12 };

function Tile({ label, value, tone }) {
  return (
    <div className="ov-card-alt" style={{ padding: "12px 14px", minWidth: 0 }}>
      <div className="ov-text-muted" style={{ fontSize: 12 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: tone || "var(--ov-text)", lineHeight: 1.3 }}>{value}</div>
    </div>
  );
}

function SectionTitle({ children }) {
  return <div style={{ fontWeight: 700, fontSize: 14, margin: "0 0 8px" }}>{children}</div>;
}

/** Analytics > QA trends: AI QA score over time, per agent, per rubric criterion, and the lowest-scoring calls. */
export default function QaTrendsCard({ days }) {
  const [real, setReal] = useState(false);
  const [agentId, setAgentId] = useState("");
  const [agentOptions, setAgentOptions] = useState([]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    let alive = true;
    setLoading(true);
    setError("");
    getQaTrends({ days, real, agentId })
      .then((d) => {
        if (!alive) return;
        setData(d);
        // Keep the agent picker populated while one agent is selected (the filtered response only has that agent).
        if (!agentId) setAgentOptions((d?.agents || []).map((a) => ({ agentId: a.agentId, name: a.name })));
      })
      .catch((e) => alive && setError(errMsg(e, "Could not load QA trends")))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [days, real, agentId]);
  useEffect(() => load(), [load]);

  const t = data?.totals || {};
  const series = data?.series || [];
  const hasPoints = series.some((s) => s.avgScore != null);
  return (
    <Card
      title="QA trends"
      subtitle="AI QA scores from each call's rubric (Agents > Advanced > QA rubric)"
      icon={ShieldCheck}
      actions={
        <div className="flex items-center gap-3">
          <select className="ov-select" style={{ minWidth: 150, maxWidth: 220 }} value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Agent">
            <option value="">All agents</option>
            {agentOptions.map((a) => <option key={a.agentId} value={a.agentId}>{a.name}</option>)}
          </select>
          <label className="ov-check"><input type="checkbox" checked={real} onChange={(e) => setReal(e.target.checked)} /> Real calls only</label>
        </div>
      }
    >
      {error ? (
        <div className="flex items-center justify-between gap-3 flex-wrap ov-badge-danger" style={{ display: "flex", padding: "10px 12px", borderRadius: 10, fontSize: 13, whiteSpace: "normal" }}>
          <span>{error}</span>
          <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={load}><RotateCcw size={14} /> Retry</button>
        </div>
      ) : loading && !data ? (
        <SkeletonRows rows={4} height={48} />
      ) : !t.scoredCalls ? (
        <EmptyState icon={ShieldCheck} title="No scored calls yet" text={real ? "No real (non-test) calls were scored in this period. Untick \"Real calls only\" to include Test Lab calls." : "Every call with a transcript gets an AI QA score after it ends. Scores show up here."} />
      ) : (
        <div className="flex flex-col gap-6" style={{ opacity: loading ? 0.6 : 1, transition: "opacity .2s" }}>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Tile label="Average score" value={num(t.avgScore)} />
            <Tile label="Scored calls" value={t.scoredCalls} />
            <Tile label="Goal met" value={num(t.goalRate, "%")} />
            <Tile label="Below 70" value={t.below70} tone={t.below70 ? "var(--ov-danger-text)" : undefined} />
          </div>

          <div>
            <SectionTitle>Average score by day</SectionTitle>
            {hasPoints ? (
              <div style={{ width: "100%", height: 220 }}>
                <ResponsiveContainer>
                  <LineChart data={series} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--ov-border)" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} fontSize={11} stroke="var(--ov-text-muted)" tickLine={false} minTickGap={24} />
                    <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} fontSize={11} stroke="var(--ov-text-muted)" tickLine={false} axisLine={false} />
                    <ReferenceLine y={70} stroke="#f59e0b" strokeDasharray="4 4" />
                    <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "var(--ov-text-muted)" }} formatter={(v, n, p) => [`${v} (${p?.payload?.calls || 0} call${p?.payload?.calls === 1 ? "" : "s"})`, "Avg score"]} />
                    <Line type="monotone" dataKey="avgScore" stroke="#6366f1" strokeWidth={2.5} dot={{ r: 3 }} activeDot={{ r: 5 }} connectNulls />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : <p className="ov-text-muted" style={{ fontSize: 13 }}>No daily points yet.</p>}
          </div>

          <div className="grid grid-cols-1 gap-6" style={{ minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <SectionTitle>By agent</SectionTitle>
              <div className="ov-table-wrap ov-stack-sm">
                <table className="ov-table">
                  <thead><tr><th>Agent</th><th style={{ textAlign: "right" }}>Calls</th><th style={{ textAlign: "right" }}>Avg</th><th style={{ textAlign: "right" }}>Last 7 days</th><th>Weakest check</th></tr></thead>
                  <tbody>
                    {(data.agents || []).map((a) => (
                      <tr key={a.agentId}>
                        <td className="ov-nowrap ov-stack-wide" data-label="Agent" style={{ fontWeight: 600 }}>{a.name}</td>
                        <td style={{ textAlign: "right" }} data-label="Calls">{a.calls}</td>
                        <td style={{ textAlign: "right" }} data-label="Avg"><span className={scoreCls(a.avgScore)}>{a.avgScore}</span></td>
                        <td style={{ textAlign: "right" }} data-label="Last 7 days" className="ov-nowrap">{num(a.last7Avg)}{a.change != null ? <span style={{ color: a.change >= 0 ? "var(--ov-success-text)" : "var(--ov-danger-text)", marginLeft: 6, fontSize: 12 }}>{a.change >= 0 ? "▲" : "▼"} {Math.abs(a.change)}</span> : null}</td>
                        <td className="ov-cell-wrap" data-label="Weakest check">{a.weakest ? <>{a.weakest.criterion} <span className="ov-text-muted">({a.weakest.passRate}%)</span></> : <span className="ov-text-muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div style={{ minWidth: 0 }}>
              <SectionTitle>By criterion <span className="ov-text-muted" style={{ fontWeight: 500, fontSize: 12 }}>(lowest pass rate first)</span></SectionTitle>
              <div className="flex flex-col gap-3" style={{ fontSize: 13 }}>
                {(data.criteria || []).slice(0, 8).map((c) => (
                  <div key={c.criterion}>
                    <div className="flex justify-between gap-3"><span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{c.criterion}</span><b style={{ color: barColor(c.passRate) }}>{c.passRate}%</b></div>
                    <div className="ov-progress" style={{ height: 6, marginTop: 5 }}><span style={{ width: c.passRate + "%", background: barColor(c.passRate) }} /></div>
                    <div className="ov-text-muted" style={{ fontSize: 11, marginTop: 3 }}>{c.checks} checks</div>
                  </div>
                ))}
                {!data.criteria?.length && <p className="ov-text-muted">No rubric checks recorded yet. Add a QA rubric to an agent.</p>}
              </div>
            </div>
          </div>

          <div style={{ minWidth: 0 }}>
            <SectionTitle>Lowest-scoring calls</SectionTitle>
            <div className="ov-table-wrap ov-stack-sm">
              <table className="ov-table">
                <thead><tr><th>Score</th><th>Agent</th><th>When</th><th>Missed checks</th><th /></tr></thead>
                <tbody>
                  {(data.lowest || []).map((c) => (
                    <tr key={c.callId}>
                      <td data-label="Score"><span className={scoreCls(c.score)}>{c.score}</span></td>
                      <td className="ov-nowrap" data-label="Agent" style={{ fontWeight: 600 }}>{c.agentName}</td>
                      <td className="ov-nowrap ov-text-soft" data-label="When">{when(c.date)}</td>
                      <td className="ov-cell-wrap ov-stack-wide" data-label="Missed checks">{c.failed?.length ? c.failed.join(" · ") : <span className="ov-text-muted">{c.summary || "No failed checks"}</span>}</td>
                      <td style={{ textAlign: "right" }} className="ov-stack-actions"><Link to={"/otovoice/calls?call=" + c.callId} className="ov-btn-ghost ov-btn-sm">Open</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
