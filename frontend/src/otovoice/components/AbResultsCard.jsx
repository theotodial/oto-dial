import { useEffect, useState } from "react";
import { Card } from "./ui";
import { getAbResults } from "../api";

const pct = (v) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
const num = (v, u = "") => (v === null || v === undefined ? "—" : `${v}${u}`);

/** Analytics > A/B tests: per-variant metrics for every agent with a test (real calls only). */
export default function AbResultsCard({ days }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    getAbResults(days).then(setData).catch(() => setError("Could not load A/B results"));
  }, [days]);
  const tests = data?.tests || [];
  return (
    <Card title="A/B tests" subtitle="Live traffic split between published versions (Agents > Voice & audio > A/B test versions)">
      {error ? <p className="ov-text-muted" style={{ fontSize: 13 }}>{error}</p> : !tests.length ? (
        <p className="ov-text-muted" style={{ fontSize: 13 }}>No A/B tests yet. Publish two versions of an agent and start a test from the agent editor.</p>
      ) : tests.map((t) => (
        <div key={t.agentId} style={{ marginBottom: 18 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>
            {t.name} {t.enabled ? <span className="ov-badge ov-badge-live">running</span> : <span className="ov-badge">stopped</span>}
            {t.startedAt ? <span className="ov-text-muted" style={{ fontWeight: 400, fontSize: 12 }}> · since {new Date(t.startedAt).toLocaleDateString()}</span> : null}
          </div>
          <div className="ov-stack-sm" style={{ overflowX: "auto" }}>
            <table className="ov-table" style={{ width: "100%", fontSize: 13 }}>
              <thead><tr><th style={{ textAlign: "left" }}>Version</th><th>Share</th><th>Calls</th><th>Success</th><th>AI QA</th><th>Avg duration</th><th>Avg latency</th><th>Transfers</th><th>Cost</th></tr></thead>
              <tbody>
                {t.variants.map((v) => (
                  <tr key={v.version}>
                    <td className="ov-stack-wide" data-label="Version"><b>v{v.version}</b>{t.leader === v.version && v.calls > 0 ? <span className="ov-badge ov-badge-info" style={{ marginLeft: 6 }}>leading</span> : null}</td>
                    <td data-label="Share" style={{ textAlign: "center" }}>{num(v.weight, "%")}</td>
                    <td data-label="Calls" style={{ textAlign: "center" }}>{v.calls}</td>
                    <td data-label="Success" style={{ textAlign: "center" }}>{pct(v.successRate)}</td>
                    <td data-label="AI QA" style={{ textAlign: "center" }}>{num(v.avgQaScore)}</td>
                    <td data-label="Avg duration" style={{ textAlign: "center" }}>{num(v.avgDurationSec, " s")}</td>
                    <td data-label="Avg latency" style={{ textAlign: "center" }}>{num(v.avgLatencyMs, " ms")}</td>
                    <td data-label="Transfers" style={{ textAlign: "center" }}>{pct(v.transferRate)}</td>
                    <td data-label="Cost" style={{ textAlign: "center" }}>${Number(v.costUsd || 0).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="ov-text-muted" style={{ fontSize: 12.5, margin: "6px 0 0" }}>{t.note}</p>
        </div>
      ))}
    </Card>
  );
}
