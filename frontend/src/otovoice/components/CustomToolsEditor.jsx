import { useEffect, useState } from "react";
import { Plus, Trash2, Save, Loader2, Play, Webhook, ChevronDown, ChevronUp } from "lucide-react";
import { Field, errMsg } from "./ui";
import { getCustomTools, saveCustomTools, testCustomTool } from "../api";

const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const blank = () => ({ name: "", description: "", method: "POST", url: "", parameters: [], headers: [], timeoutMs: 5000, speakWhileWaiting: "", enabled: true, _open: true });

/** Agent > Tools: the customer's own HTTPS endpoints the agent can call during a live phone call. */
export default function CustomToolsEditor({ agentId }) {
  const [tools, setTools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [testArgs, setTestArgs] = useState({});
  const [testOut, setTestOut] = useState({});

  useEffect(() => {
    if (!agentId) { setLoading(false); return; }
    setLoading(true);
    getCustomTools(agentId).then((t) => setTools(t.map((x) => ({ ...x, _open: false })))).catch(() => setTools([])).finally(() => setLoading(false));
  }, [agentId]);

  if (!agentId) return <div className="ov-text-muted" style={{ fontSize: 13 }}>Save the agent first to add custom tools.</div>;
  const update = (i, patch) => setTools((list) => list.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const save = async () => {
    setBusy("save"); setMsg("");
    try {
      const saved = await saveCustomTools(agentId, tools.map(({ _open, ...t }) => t));
      setTools(saved.map((x) => ({ ...x, _open: false })));
      setMsg("Saved. Publish the agent to use these tools on live phone calls.");
    } catch (e) { setMsg(errMsg(e, "Could not save tools")); }
    finally { setBusy(""); }
  };
  const runTest = async (t) => {
    setBusy("test:" + t.id); setTestOut((o) => ({ ...o, [t.id]: null }));
    let args = {};
    try { args = JSON.parse(testArgs[t.id] || "{}"); } catch { setTestOut((o) => ({ ...o, [t.id]: { ok: false, error: "Arguments must be JSON" } })); setBusy(""); return; }
    try { const r = await testCustomTool(agentId, t.id, args); setTestOut((o) => ({ ...o, [t.id]: r })); }
    catch (e) { setTestOut((o) => ({ ...o, [t.id]: { ok: false, error: errMsg(e, "Test failed") } })); }
    finally { setBusy(""); }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><Webhook size={16} /> Custom function tools</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        Let the agent call your own API during a phone call, for example to check an order, look up a patient or create a lead. OTO Voice sends the arguments to your HTTPS endpoint (POST JSON, or GET query string) and the agent answers from the reply. Header values such as API keys are stored encrypted and never shown again.
      </div>
      {loading && <div className="ov-text-muted"><Loader2 className="ov-spin" size={16} /> Loading…</div>}
      {tools.map((t, i) => (
        <div key={t.id || i} className="ov-card-alt flex flex-col gap-3" style={{ padding: 12 }}>
          <div className="flex items-center justify-between gap-2">
            <button type="button" className="ov-btn-ghost" onClick={() => update(i, { _open: !t._open })}>
              {t._open ? <ChevronUp size={16} /> : <ChevronDown size={16} />} <span className="ov-mono">{t.name || "new_tool"}</span> <span className="ov-badge-neutral">{t.method}</span>
            </button>
            <div className="flex items-center gap-2">
              <label className="ov-text-muted" style={{ fontSize: 13 }}><input type="checkbox" checked={t.enabled !== false} onChange={(e) => update(i, { enabled: e.target.checked })} /> On</label>
              <button type="button" className="ov-icon-btn" aria-label="Remove tool" onClick={() => setTools((list) => list.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
            </div>
          </div>
          {t._open && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_0.4fr_2fr] gap-2">
                <Field label="Name"><input className="ov-input ov-mono" placeholder="check_order" value={t.name} onChange={(e) => update(i, { name: slug(e.target.value) })} /></Field>
                <Field label="Method"><select className="ov-select" value={t.method} onChange={(e) => update(i, { method: e.target.value })}><option>POST</option><option>GET</option></select></Field>
                <Field label="Endpoint URL (https)"><input className="ov-input ov-mono" placeholder="https://api.example.com/orders/lookup" value={t.url} onChange={(e) => update(i, { url: e.target.value })} /></Field>
              </div>
              <Field label="When should the agent use it?"><textarea className="ov-input" rows={2} maxLength={500} placeholder="Look up the status of an order when the caller gives an order number." value={t.description} onChange={(e) => update(i, { description: e.target.value })} /></Field>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <Field label="Say while waiting (optional)"><input className="ov-input" maxLength={120} placeholder="One sec, pulling that up." value={t.speakWhileWaiting || ""} onChange={(e) => update(i, { speakWhileWaiting: e.target.value })} /></Field>
                <Field label={`Timeout ${Math.round((t.timeoutMs || 5000) / 1000)} s`}><input type="range" min={1000} max={8000} step={500} value={t.timeoutMs || 5000} onChange={(e) => update(i, { timeoutMs: Number(e.target.value) })} /></Field>
              </div>
              <div className="flex flex-col gap-2">
                <div style={{ fontWeight: 600, fontSize: 13 }}>Arguments the agent collects</div>
                {(t.parameters || []).map((p, k) => (
                  <div key={k} className="grid grid-cols-1 md:grid-cols-[1fr_0.6fr_2fr_auto_auto] gap-2 items-center">
                    <input className="ov-input ov-mono" placeholder="order_id" value={p.name} onChange={(e) => update(i, { parameters: t.parameters.map((x, m) => (m === k ? { ...x, name: e.target.value.replace(/[^a-zA-Z0-9_]/g, "") } : x)) })} />
                    <select className="ov-select" value={p.type} onChange={(e) => update(i, { parameters: t.parameters.map((x, m) => (m === k ? { ...x, type: e.target.value } : x)) })}><option value="string">Text</option><option value="number">Number</option><option value="boolean">Yes/No</option></select>
                    <input className="ov-input" placeholder="What it is, e.g. the 6-digit order number" value={p.description || ""} onChange={(e) => update(i, { parameters: t.parameters.map((x, m) => (m === k ? { ...x, description: e.target.value } : x)) })} />
                    <label className="ov-text-muted" style={{ fontSize: 13 }}><input type="checkbox" checked={Boolean(p.required)} onChange={(e) => update(i, { parameters: t.parameters.map((x, m) => (m === k ? { ...x, required: e.target.checked } : x)) })} /> Required</label>
                    <button type="button" className="ov-icon-btn" aria-label="Remove argument" onClick={() => update(i, { parameters: t.parameters.filter((_, m) => m !== k) })}><Trash2 size={14} /></button>
                  </div>
                ))}
                {(t.parameters || []).length < 12 && <button type="button" className="ov-btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => update(i, { parameters: [...(t.parameters || []), { name: "", type: "string", description: "", required: true }] })}><Plus size={14} /> Add argument</button>}
              </div>
              <div className="flex flex-col gap-2">
                <div style={{ fontWeight: 600, fontSize: 13 }}>Headers (e.g. Authorization)</div>
                {(t.headers || []).map((hd, k) => (
                  <div key={k} className="grid grid-cols-1 md:grid-cols-[1fr_2fr_auto] gap-2">
                    <input className="ov-input ov-mono" placeholder="Authorization" value={hd.name} onChange={(e) => update(i, { headers: t.headers.map((x, m) => (m === k ? { ...x, name: e.target.value } : x)) })} />
                    <input className="ov-input ov-mono" type="password" autoComplete="off" placeholder="Bearer sk_live_..." value={hd.value} onChange={(e) => update(i, { headers: t.headers.map((x, m) => (m === k ? { ...x, value: e.target.value } : x)) })} />
                    <button type="button" className="ov-icon-btn" aria-label="Remove header" onClick={() => update(i, { headers: t.headers.filter((_, m) => m !== k) })}><Trash2 size={14} /></button>
                  </div>
                ))}
                {(t.headers || []).length < 8 && <button type="button" className="ov-btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => update(i, { headers: [...(t.headers || []), { name: "", value: "" }] })}><Plus size={14} /> Add header</button>}
              </div>
              {t.id && (
                <div className="flex flex-col gap-2">
                  <div className="flex gap-2">
                    <input className="ov-input ov-mono" placeholder='Test arguments as JSON, e.g. {"order_id":"10422"}' value={testArgs[t.id] || ""} onChange={(e) => setTestArgs((a) => ({ ...a, [t.id]: e.target.value }))} />
                    <button type="button" className="ov-btn-ghost" disabled={busy === "test:" + t.id} onClick={() => runTest(t)}>{busy === "test:" + t.id ? <Loader2 className="ov-spin" size={16} /> : <Play size={16} />} Test</button>
                  </div>
                  {testOut[t.id] && (
                    <pre className="ov-card-alt ov-mono" style={{ padding: 10, fontSize: 12, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}>
                      {testOut[t.id].ok ? `HTTP ${testOut[t.id].status} · ${testOut[t.id].ms} ms\n` : `Failed: ${testOut[t.id].error || "HTTP " + testOut[t.id].status}\n`}
                      {testOut[t.id].result != null ? (typeof testOut[t.id].result === "string" ? testOut[t.id].result : JSON.stringify(testOut[t.id].result, null, 2)) : ""}
                    </pre>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      ))}
      <div className="flex gap-2 flex-wrap">
        {tools.length < 10 && <button type="button" className="ov-btn-ghost" onClick={() => setTools((l) => [...l, blank()])}><Plus size={16} /> Add tool</button>}
        <button type="button" className="ov-btn-primary" disabled={busy === "save"} onClick={save}>{busy === "save" ? <Loader2 className="ov-spin" size={16} /> : <Save size={16} />} Save tools</button>
      </div>
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }}>{msg}</div>}
    </div>
  );
}
