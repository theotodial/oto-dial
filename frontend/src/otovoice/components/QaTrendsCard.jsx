import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import { Card } from "./ui";
import { getQaTrends } from "../api";

const num = (v, u = "") => (v === null || v === undefined ? "—" : `${v}${u}`);
const scoreCls = (s) => (s >= 80 ? "ov-badge-live" : s >= 60 ? "ov-badge-warn" : "ov-badge-danger");

/** Analytics > QA trends: AI QA score over time, per agent, per rubric criterion, and the lowest-scoring calls. */
export default function QaTrendsCard({ days }) {
  const [real, setReal] = useState(false);
  const [agentId, setAgentId] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    getQaTrends({ days, real, agentId }).then(setData).catch(() => setError("Could not load QA trends"));
  }, [days, real, agentId]);
  const t = data?.totals || {};
  const agentNames = data?.agents || [];
  return (
    <Card title="QA trends" subtitle="AI QA scores from each call's rubric (Agents > QA rubric)"
      actions={
        <div className="flex items-center gap-3" style={{ fontSize: 13 }}>
          <select className="ov-select" value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Agent">
            <option value="">All agents</option>
            {agentNames.map((a) => <option key={a.agentId} value={a.agentId}>{a.name}</option>)}
          </select>
          <label className="flex items-center gap-1"><input type="checkbox" checked={real} onChange={(e) => setReal(e.target.checked)} /> Real calls only</label>
        </div>
      }>
      {error ? <p className="ov-text-muted" style={{ fontSize: 13 }}>{error}</p> : !data ? <p className="ov-text-muted" style={{ fontSize: 13 }}>Loading…</p> : !t.scoredCalls ? (
        <p className="ov-text-muted" style={{ fontSize: 13 }}>No scored calls in this period yet. Every call with a transcript gets an AI QA score after it ends.</p>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3" style={{ fontSize: 13 }}>
            <div className="ov-card-alt" style={{ padding: 12 }}><div className="ov-text-muted">Average score</div><div style={{ fontSize: 22, fontWeight: 700 }}>{num(t.avgScore)}</div></div>
            <div className="ov-card-alt" style={{ padding: 12 }}><div className="ov-text-muted">Scored calls</div><div style={{ fontSize: 22, fontWeight: 700 }}>{t.scoredCalls}</div></div>
            <div className="ov-card-alt" style={{ padding: 12 }}><div className="ov-text-muted">Goal met</div><div style={{ fontSize: 22, fontWeight: 700 }}>{num(t.goalRate, "%")}</div></div>
            <div className="ov-card-alt" style={{ padding: 12 }}><div className="ov-text-muted">Below 70</div><div style={{ fontSize: 22, fontWeight: 700 }}>{t.below70}</div></div>
          </div>
          <div style={{ width: "100%", height: 220 }}>
            <ResponsiveContainer>
              <LineChart data={data.series} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--ov-border, #e2e8f0)" />
                <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} fontSize={11} />
                <YAxis domain={[0, 100]} fontSize={11} />
                <Tooltip formatter={(v, n) => (n === "avgScore" ? [v, "Avg score"] : [v, n])} />
                <Line type="monotone" dataKey="avgScore" stroke="#6366f1" strokeWidth={2} dot={{ r: 2 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div style={{ overflowX: "auto" }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>By agent</div>
              <table className="ov-table" style={{ width: "100%", fontSize: 13 }}>
                <thead><tr><th style={{ textAlign: "left" }}>Agent</th><th>Calls</th><th>Avg</th><th>Last 7 days</th><th style={{ textAlign: "left" }}>Weakest check</th></tr></thead>
                <tbody>
                  {data.agents.map((a) => (
                    <tr key={a.agentId}>
                      <td>{a.name}</td>
                      <td style={{ textAlign: "center" }}>{a.calls}</td>
                      <td style={{ textAlign: "center" }}>{a.avgScore}</td>
                      <td style={{ textAlign: "center" }}>{num(a.last7Avg)}{a.change != null ? <span style={{ color: a.change >= 0 ? "#16a34a" : "#dc2626", marginLeft: 4 }}>{a.change >= 0 ? "▲" : "▼"}{Math.abs(a.change)}</span> : null}</td>
                      <td>{a.weakest ? `${a.weakest.criterion} (${a.weakest.passRate}%)` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>By criterion (lowest pass rate first)</div>
              <div className="flex flex-col gap-2" style={{ fontSize: 13 }}>
                {data.criteria.slice(0, 8).map((c) => (
                  <div key={c.criterion}>
                    <div className="flex justify-between gap-2"><span>{c.criterion}</span><b>{c.passRate}%</b></div>
                    <div style={{ height: 6, borderRadius: 4, background: "var(--ov-border, #e2e8f0)" }}>
                      <div style={{ width: c.passRate + "%", height: 6, borderRadius: 4, background: c.passRate >= 80 ? "#22c55e" : c.passRate >= 60 ? "#f59e0b" : "#ef4444" }} />
                    </div>
                    <div className="ov-text-muted" style={{ fontSize: 11 }}>{c.checks} checks</div>
                  </div>
                ))}
                {!data.criteria.length && <p className="ov-text-muted">No rubric checks recorded yet.</p>}
              </div>
            </div>
          </div>
          <div style={{ overflowX: "auto" }}>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>Lowest-scoring calls</div>
            <table className="ov-table" style={{ width: "100%", fontSize: 13 }}>
              <thead><tr><th>Score</th><th style={{ textAlign: "left" }}>Agent</th><th style={{ textAlign: "left" }}>When</th><th style={{ textAlign: "left" }}>Missed</th><th /></tr></thead>
              <tbody>
                {data.lowest.map((c) => (
                  <tr key={c.callId}>
                    <td style={{ textAlign: "center" }}><span className={scoreCls(c.score)}>{c.score}</span></td>
                    <td>{c.agentName}</td>
                    <td>{new Date(c.date).toLocaleString()}</td>
                    <td>{c.failed.length ? c.failed.join(" · ") : c.summary || "—"}</td>
                    <td><Link to={"/otovoice/calls?call=" + c.callId} className="ov-btn-ghost" style={{ fontSize: 12 }}>Open</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  );
}
