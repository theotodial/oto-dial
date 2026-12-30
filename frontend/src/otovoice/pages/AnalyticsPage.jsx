import { useEffect, useState } from "react";
import { BarChart3, PhoneCall, Target, Timer, DollarSign, Gauge, PhoneIncoming, PhoneOutgoing } from "lucide-react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import { PageHero, StatCard, Card, EmptyState, SkeletonRows, errMsg, HERO_ART } from "../components/ui";
import { getAnalytics } from "../api";
import AbResultsCard from "../components/AbResultsCard";
import QaTrendsCard from "../components/QaTrendsCard";

const pct = (v) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
const ms = (v) => (v ? `${v} ms` : "—");
const usd = (v) => (v === null || v === undefined ? "—" : `$${Number(v).toFixed(2)}`);
const dur = (s) => (s ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : "—");

function Breakdown({ title, data }) {
  const rows = Object.entries(data || {}).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((n, [, v]) => n + v, 0);
  return (
    <Card title={title}>
      {rows.length === 0 ? <p className="ov-text-muted" style={{ fontSize: 13 }}>No calls in this period.</p> : (
        <div className="flex flex-col gap-2">
          {rows.map(([k, v]) => (
            <div key={k}>
              <div className="flex justify-between" style={{ fontSize: 13 }}><span style={{ textTransform: "capitalize" }}>{k.replace(/_/g, " ")}</span><b>{v}</b></div>
              <div className="ov-progress" style={{ height: 5, marginTop: 4 }}><span style={{ width: `${(v / total) * 100}%`, background: "var(--ov-accent)" }} /></div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    setError("");
    getAnalytics(days).then(setData).catch((e) => setError(errMsg(e, "Could not load analytics"))).finally(() => setLoading(false));
  }, [days]);

  const t = data?.totals || {};
  return (
    <div className="flex flex-col gap-6">
      <PageHero art={HERO_ART.calls} eyebrow="Operate" eyebrowIcon={BarChart3} title="Analytics" subtitle="Success rate, latency, cost and outcomes across every AI call."
        actions={
          <div className="ov-seg" role="group" aria-label="Period">
            {[7, 30, 90].map((d) => (
              <button key={d} type="button" className={days === d ? "ov-btn-primary" : "ov-btn-ghost"} onClick={() => setDays(d)}>{d} days</button>
            ))}
          </div>
        } />
      {error && <div className="ov-badge-danger" style={{ padding: 12, borderRadius: 10 }}>{error}</div>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard loading={loading} label="Calls" value={t.calls ?? 0} icon={PhoneCall} hint={`${t.phoneCalls ?? 0} on the phone · ${t.testCalls ?? 0} tests`} glow="#38bdf8" />
        <StatCard loading={loading} label="Success rate" value={pct(t.successRate)} icon={Target} hint="Booked, callback, transferred or goal met" glow="#34d399" />
        <StatCard loading={loading} label="Avg reply latency" value={ms(t.avgLatencyMs)} icon={Gauge} hint={t.p90LatencyMs ? `p50 ${t.p50LatencyMs} ms · p90 ${t.p90LatencyMs} ms` : "Speech end to first audio"} glow="#a78bfa" />
        <StatCard loading={loading} label="Cost per phone call" value={usd(t.costPerCallUsd)} icon={DollarSign} hint={`${usd(t.costUsd)} total · ${t.totalMinutes ?? 0} min`} glow="#fbbf24" />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard loading={loading} label="Connected" value={t.connected ?? 0} icon={PhoneCall} hint="Calls with a real conversation" />
        <StatCard loading={loading} label="Avg duration" value={dur(t.avgDurationSec)} icon={Timer} hint="Connected calls" />
        <StatCard loading={loading} label="Inbound" value={t.inbound ?? 0} icon={PhoneIncoming} hint="Answered by an agent" />
        <StatCard loading={loading} label="Outbound" value={t.outbound ?? 0} icon={PhoneOutgoing} hint="Placed by an agent" />
      </div>
      <Card title="Daily volume" subtitle="All calls and phone calls per day">
        {loading ? <SkeletonRows rows={4} /> : !t.calls ? (
          <EmptyState icon={BarChart3} title="No calls yet" text="Run a Test Lab call or have an agent call your phone, and your numbers show up here." />
        ) : (
          <div style={{ width: "100%", height: 260 }}>
            <ResponsiveContainer>
              <BarChart data={data.series}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} fontSize={11} />
                <YAxis allowDecimals={false} fontSize={11} />
                <Tooltip />
                <Bar dataKey="calls" name="All calls" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="phone" name="Phone calls" fill="#a78bfa" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Breakdown title="Outcomes" data={data?.outcomes} />
        <Breakdown title="How phone calls ended" data={data?.endReasons} />
      </div>
      <QaTrendsCard days={days} />
      <AbResultsCard days={days} />
      <Card title="By agent">
        {!data?.agents?.length ? <p className="ov-text-muted" style={{ fontSize: 13 }}>No calls in this period.</p> : (
          <div className="ov-stack-sm" style={{ overflowX: "auto" }}>
            <table className="ov-table" style={{ width: "100%", fontSize: 13 }}>
              <thead><tr><th style={{ textAlign: "left" }}>Agent</th><th>Calls</th><th>Success</th><th>Avg duration</th><th>Avg latency</th><th>Cost</th></tr></thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.agentId}><td className="ov-stack-wide" data-label="Agent">{a.name}</td><td data-label="Calls" style={{ textAlign: "center" }}>{a.calls}</td><td data-label="Success" style={{ textAlign: "center" }}>{pct(a.successRate)}</td><td data-label="Avg duration" style={{ textAlign: "center" }}>{dur(a.avgDurationSec)}</td><td data-label="Avg latency" style={{ textAlign: "center" }}>{ms(a.avgLatencyMs)}</td><td data-label="Cost" style={{ textAlign: "center" }}>{usd(a.costUsd)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
