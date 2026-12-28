import { useEffect, useState } from "react";
import { Plus, Trash2, Rocket, History, RotateCcw, Loader2, PhoneForwarded, Gauge, Voicemail, ListChecks } from "lucide-react";
import { Field, errMsg } from "./ui";
import { listAgentVersions, publishAgent, restoreAgentVersion } from "../api";

const FIELD_TYPES = [
  { id: "boolean", label: "Yes / No" },
  { id: "text", label: "Text" },
  { id: "number", label: "Number" },
  { id: "selector", label: "Pick one" },
];
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "field";

export function AnalysisFieldsEditor({ value = [], onChange }) {
  const list = Array.isArray(value) ? value : [];
  const update = (i, patch) => onChange(list.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><ListChecks size={16} /> Post-call extraction</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        After every call the AI fills these fields from the transcript. They appear in Call Logs, the CSV export and your webhook as <code>extractedFields</code>.
      </div>
      {list.map((f, i) => (
        <div key={i} className="ov-card-alt grid grid-cols-1 md:grid-cols-[1.2fr_0.8fr_2fr_auto] gap-2" style={{ padding: 10 }}>
          <input className="ov-input" placeholder="Label, e.g. Appointment booked" value={f.label || ""} onChange={(e) => update(i, { label: e.target.value, key: slug(e.target.value) })} />
          <select className="ov-select" value={f.type || "text"} onChange={(e) => update(i, { type: e.target.value })}>
            {FIELD_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <input className="ov-input" placeholder="What should the AI look for?" value={f.description || ""} onChange={(e) => update(i, { description: e.target.value })} />
          <button type="button" className="ov-icon-btn" aria-label="Remove field" onClick={() => onChange(list.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
          {f.type === "selector" && (
            <input className="ov-input md:col-span-4" placeholder="Options, comma separated (e.g. new patient, existing patient)" value={(f.options || []).join(", ")}
              onChange={(e) => update(i, { options: e.target.value.split(",").map((o) => o.trim()).filter(Boolean) })} />
          )}
        </div>
      ))}
      {list.length < 15 && (
        <button type="button" className="ov-btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => onChange([...list, { label: "", key: "", type: "boolean", description: "", options: [] }])}>
          <Plus size={16} /> Add field
        </button>
      )}
    </div>
  );
}

export function AgentVersionsCard({ agentId, onRestored }) {
  const [data, setData] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = () => agentId && listAgentVersions(agentId).then(setData).catch(() => setData({ versions: [] }));
  useEffect(() => { load(); }, [agentId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!agentId) return null;
  const publish = async () => {
    setBusy(true); setMsg("");
    try { const r = await publishAgent(agentId, note); setNote(""); setMsg(`Version ${r.publishedVersion} is live on phone calls.`); load(); }
    catch (e) { setMsg(errMsg(e, "Publish failed")); }
    finally { setBusy(false); }
  };
  const restore = async (v) => {
    if (!window.confirm(`Load version ${v} into the editor? Your unsaved draft changes are replaced.`)) return;
    try { const a = await restoreAgentVersion(agentId, v); onRestored?.(a); setMsg(`Version ${v} loaded into the draft. Publish to make it live.`); }
    catch (e) { setMsg(errMsg(e, "Restore failed")); }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><History size={16} /> Versions</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        Save your edits first, then publish. Real phone calls and campaigns use the published version; the Test Lab always uses your latest draft.
        {data ? <> Live now: <b>{data.publishedVersion ? `v${data.publishedVersion}` : "draft (nothing published yet)"}</b>.</> : null}
      </div>
      <div className="flex gap-2">
        <input className="ov-input" placeholder="What changed? (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        <button type="button" className="ov-btn-primary" onClick={publish} disabled={busy}>{busy ? <Loader2 className="ov-spin" /> : <Rocket size={16} />} Publish</button>
      </div>
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }}>{msg}</div>}
      {(data?.versions || []).length > 0 && (
        <div className="flex flex-col gap-1" style={{ fontSize: 13 }}>
          {data.versions.map((v) => (
            <div key={v.version} className="ov-card-alt flex items-center justify-between gap-2" style={{ padding: "8px 10px" }}>
              <span><b>v{v.version}</b>{v.version === data.publishedVersion ? " · live" : ""} · {new Date(v.publishedAt).toLocaleString()}{v.note ? ` · ${v.note}` : ""}</span>
              <button type="button" className="ov-btn-ghost" onClick={() => restore(v.version)}><RotateCcw size={14} /> Load</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AgentLiveCallSettings({ form, handleChange }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label={<span className="flex items-center gap-2"><Gauge size={14} /> Interruption sensitivity</span>} help="How quickly a caller can talk over the agent. High suits busy callers; low suits noisy rooms.">
          <select className="ov-select" value={form.interruptionSensitivity || "medium"} onChange={(e) => handleChange("interruptionSensitivity", e.target.value)} disabled={form.bargeIn === false}>
            <option value="low">Low (needs about 0.6 s of speech)</option>
            <option value="medium">Medium (about 0.4 s)</option>
            <option value="high">High (about 0.25 s)</option>
          </select>
        </Field>
        <Field label={<span className="flex items-center gap-2"><PhoneForwarded size={14} /> Transfer to a human</span>} help="US/Canada number the agent can hand live phone calls to. Leave empty to turn transfers off.">
          <input type="tel" className="ov-input ov-mono" placeholder="+1 415 555 0123" value={form.transferNumber || ""} onChange={(e) => handleChange("transferNumber", e.target.value)} />
        </Field>
      </div>
      {form.amdEnabled && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Field label={<span className="flex items-center gap-2"><Voicemail size={14} /> When voicemail answers</span>} help="Applies to outbound phone calls and campaigns.">
            <select className="ov-select" value={form.voicemailAction === "leave_tts" ? "leave_tts" : "hangup"} onChange={(e) => handleChange("voicemailAction", e.target.value)}>
              <option value="hangup">Hang up</option>
              <option value="leave_tts">Leave a message after the beep</option>
            </select>
          </Field>
          {form.voicemailAction === "leave_tts" && (
            <Field label="Voicemail message">
              <textarea className="ov-input" rows={3} maxLength={600} placeholder="Hi, this is Tessa from Bright Smile Dental..." value={form.voicemailMessage || ""} onChange={(e) => handleChange("voicemailMessage", e.target.value)} />
            </Field>
          )}
        </div>
      )}
      <AnalysisFieldsEditor value={form.analysisFields} onChange={(v) => handleChange("analysisFields", v)} />
    </div>
  );
}
