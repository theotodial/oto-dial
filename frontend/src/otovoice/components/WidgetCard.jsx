import { useEffect, useState } from "react";
import { Globe, Loader2, Copy, RefreshCw, ExternalLink, Save } from "lucide-react";
import { errMsg } from "./ui";
import { getWidget, saveWidget, rotateWidgetKey } from "../api";

const DEFAULTS = { enabled: false, allowedDomains: [], buttonLabel: "Talk to us", color: "#2563eb", position: "right", maxMinutes: 5, callsPerIpPerHour: 6, dailyCap: 100, maxConcurrent: 3 };

/** Website call widget: visitors talk to this agent's published version from a button on the customer's site. */
export default function WidgetCard({ agentId }) {
  const [view, setView] = useState(null);
  const [w, setW] = useState(DEFAULTS);
  const [domains, setDomains] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const apply = (d) => {
    setView(d);
    const next = { ...DEFAULTS, ...(d.widget || {}) };
    setW(next);
    setDomains((next.allowedDomains || []).join("\n"));
  };
  useEffect(() => {
    if (!agentId) return;
    setMsg("");
    getWidget(agentId).then(apply).catch(() => setView({ widget: null }));
  }, [agentId]);
  if (!agentId) return null;
  const set = (p) => setW((x) => ({ ...x, ...p }));
  const save = async (enabled = w.enabled) => {
    setBusy(true); setMsg("");
    try {
      const d = await saveWidget(agentId, { ...w, enabled, allowedDomains: domains.split(/[\s,]+/).filter(Boolean) });
      apply(d);
      setMsg(enabled ? "Saved. The widget is live on the listed domains." : "Saved. The widget is off.");
    } catch (e) { setMsg(errMsg(e, "Could not save the widget")); }
    finally { setBusy(false); }
  };
  const rotate = async () => {
    if (!window.confirm("Make a new key? Pages that use the old snippet stop working until you update them.")) return;
    setBusy(true); setMsg("");
    try { apply(await rotateWidgetKey(agentId)); setMsg("New key made. Update the snippet on your site."); }
    catch (e) { setMsg(errMsg(e, "Could not rotate the key")); }
    finally { setBusy(false); }
  };
  const copy = () => navigator.clipboard?.writeText(view?.embed || "").then(() => setMsg("Snippet copied."), () => setMsg("Select the snippet and copy it."));
  const num = (k, min, max) => (e) => set({ [k]: Math.max(min, Math.min(max, Number(e.target.value) || min)) });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><Globe size={16} /> Website call widget {w.enabled && view?.widget?.enabled ? <span className="ov-badge ov-badge-live">live</span> : null}</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        Add a "talk to us" button to your website. Visitors speak with this agent in the browser (no phone number needed).
        It uses the published version, is billed from your wallet per minute like live calls (free while Test mode is on, within the daily cap),
        and only works on the domains you list.
      </div>
      {!view?.published && <div className="ov-text-muted" style={{ fontSize: 13 }}>Publish this agent first. The widget always runs the published version.</div>}
      <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={!!w.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Widget on
      </label>
      <div>
        <span className="ov-label">Allowed website domains (one per line)</span>
        <textarea className="ov-input" rows={3} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder={"example.com\nwww.example.com"} />
        <div className="ov-text-muted" style={{ fontSize: 12 }}>Subdomains must be listed separately. Up to 10.</div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div><span className="ov-label">Button text</span><input className="ov-input" maxLength={40} value={w.buttonLabel} onChange={(e) => set({ buttonLabel: e.target.value })} /></div>
        <div><span className="ov-label">Button color</span><input type="color" className="ov-input" style={{ height: 38, padding: 2 }} value={w.color} onChange={(e) => set({ color: e.target.value })} /></div>
        <div><span className="ov-label">Position</span>
          <select className="ov-select" value={w.position} onChange={(e) => set({ position: e.target.value })}><option value="right">Bottom right</option><option value="left">Bottom left</option></select>
        </div>
        <div><span className="ov-label">Max call length (min)</span><input type="number" className="ov-input" min={1} max={15} value={w.maxMinutes} onChange={num("maxMinutes", 1, 15)} /></div>
        <div><span className="ov-label">Calls per visitor per hour</span><input type="number" className="ov-input" min={1} max={30} value={w.callsPerIpPerHour} onChange={num("callsPerIpPerHour", 1, 30)} /></div>
        <div><span className="ov-label">Calls per day (all visitors)</span><input type="number" className="ov-input" min={1} max={1000} value={w.dailyCap} onChange={num("dailyCap", 1, 1000)} /></div>
        <div><span className="ov-label">Calls at the same time</span><input type="number" className="ov-input" min={1} max={10} value={w.maxConcurrent} onChange={num("maxConcurrent", 1, 10)} /></div>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" className="ov-btn-primary" onClick={() => save()} disabled={busy}>{busy ? <Loader2 className="ov-spin" /> : <Save size={14} />} Save widget</button>
        {view?.widget?.publicKey && <button type="button" className="ov-btn-ghost" onClick={rotate} disabled={busy}><RefreshCw size={14} /> New key</button>}
        {view?.previewUrl && view?.widget?.enabled && <a className="ov-btn-ghost" href={view.previewUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Preview</a>}
      </div>
      {view?.embed && (
        <div>
          <span className="ov-label">Paste this before &lt;/body&gt; on your site</span>
          <div className="flex items-start gap-2">
            <textarea className="ov-input" rows={2} readOnly value={view.embed} onFocus={(e) => e.target.select()} style={{ fontFamily: "monospace", fontSize: 12 }} />
            <button type="button" className="ov-btn-ghost" onClick={copy} aria-label="Copy snippet"><Copy size={14} /></button>
          </div>
          <div className="ov-text-muted" style={{ fontSize: 12 }}>Website calls in the last 24 hours: {view.callsLast24h || 0}. They appear in Call Logs as "Website widget".</div>
        </div>
      )}
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }} role="status">{msg}</div>}
    </div>
  );
}
