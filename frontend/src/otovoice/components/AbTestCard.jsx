import { useEffect, useState } from "react";
import { FlaskConical, Loader2, Plus, Trash2, Play, Square } from "lucide-react";
import { errMsg } from "./ui";
import { getAbTest, saveAbTest } from "../api";

/** A/B test of published versions: split live traffic by weight; results in Analytics > A/B tests. */
export default function AbTestCard({ agentId }) {
  const [data, setData] = useState(null);
  const [variants, setVariants] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = () => agentId && getAbTest(agentId).then((d) => {
    setData(d);
    const vs = d.abTest?.variants?.length ? d.abTest.variants : (d.versions || []).slice(0, 2).map((v, i, arr) => ({ version: v.version, weight: arr.length === 2 ? 50 : 100 }));
    setVariants(vs);
  }).catch(() => setData({ versions: [], abTest: { enabled: false } }));
  useEffect(() => { load(); }, [agentId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!agentId) return null;
  const versions = data?.versions || [];
  const running = Boolean(data?.abTest?.enabled);
  const total = variants.reduce((a, v) => a + (Number(v.weight) || 0), 0);
  const set = (i, p) => setVariants((vs) => vs.map((v, j) => (j === i ? { ...v, ...p } : v)));
  const submit = async (enabled) => {
    setBusy(true); setMsg("");
    try {
      const r = await saveAbTest(agentId, { enabled, variants: variants.map((v) => ({ version: Number(v.version), weight: Number(v.weight) })) });
      setData((d) => ({ ...d, abTest: r.abTest }));
      setMsg(enabled ? "A/B test running. New live calls are split between these versions; results are in Analytics > A/B tests." : "A/B test stopped. Live calls use the published version again.");
    } catch (e) { setMsg(errMsg(e, "Could not save the A/B test")); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><FlaskConical size={16} /> A/B test versions {running ? <span className="ov-badge ov-badge-live">running</span> : null}</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        Split live calls (inbound, API/outbound and the website widget) between published versions and compare success rate, AI QA score,
        duration, latency and transfers in Analytics. Test Lab and "Call my phone" tests are never part of a test.
      </div>
      {versions.length < 2 ? (
        <div className="ov-text-muted" style={{ fontSize: 13 }}>Publish at least two versions to start an A/B test.</div>
      ) : (
        <>
          {variants.map((v, i) => (
            <div key={i} className="flex items-center gap-2" style={{ fontSize: 13 }}>
              <select className="ov-select" style={{ maxWidth: 260 }} value={v.version} disabled={running} onChange={(e) => set(i, { version: Number(e.target.value) })}>
                {versions.map((x) => <option key={x.version} value={x.version}>v{x.version}{x.note ? " · " + x.note.slice(0, 40) : ""}</option>)}
              </select>
              <input type="number" className="ov-input" style={{ width: 90 }} min={1} max={99} value={v.weight} disabled={running} onChange={(e) => set(i, { weight: e.target.value })} aria-label="Traffic share percent" />
              <span>%</span>
              {!running && variants.length > 2 && <button type="button" className="ov-btn-ghost" onClick={() => setVariants((vs) => vs.filter((_, j) => j !== i))} aria-label="Remove"><Trash2 size={14} /></button>}
            </div>
          ))}
          {!running && variants.length < Math.min(4, versions.length) && (
            <button type="button" className="ov-btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => setVariants((vs) => [...vs, { version: versions.find((x) => !vs.some((y) => Number(y.version) === x.version))?.version || versions[0].version, weight: 10 }])}><Plus size={14} /> Add version</button>
          )}
          <div className="flex items-center gap-2">
            {running ? (
              <button type="button" className="ov-btn-ghost" onClick={() => submit(false)} disabled={busy}>{busy ? <Loader2 className="ov-spin" /> : <Square size={14} />} Stop test</button>
            ) : (
              <button type="button" className="ov-btn-primary" onClick={() => submit(true)} disabled={busy || total !== 100}>{busy ? <Loader2 className="ov-spin" /> : <Play size={14} />} Start A/B test</button>
            )}
            {!running && total !== 100 && <span className="ov-text-muted" style={{ fontSize: 12.5 }}>Shares add up to {total}%; they must total 100%.</span>}
          </div>
        </>
      )}
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }}>{msg}</div>}
    </div>
  );
}
