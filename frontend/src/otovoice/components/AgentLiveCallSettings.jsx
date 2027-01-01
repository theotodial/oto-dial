import { useEffect, useRef, useState } from "react";
import { Plus, Trash2, Rocket, History, RotateCcw, Loader2, PhoneForwarded, Gauge, Voicemail, ListChecks, Upload, Play, Users } from "lucide-react";
import { Field, errMsg } from "./ui";
import ComplianceSettings from "./ComplianceSettings";
import { listAgentVersions, publishAgent, restoreAgentVersion, uploadVoicemailAudio, previewVoicemail } from "../api";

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

export function TransferSettings({ form, handleChange }) {
  const warm = form.transferMode === "warm" || form.transferMode === "warm_whisper";
  const dests = Array.isArray(form.transferDestinations) ? form.transferDestinations : [];
  const on = Boolean(form.transferEnabled) && (String(form.transferNumber || "").trim().length > 0 || dests.some((d) => String(d.number || "").trim()));
  const setDest = (i, patch) => handleChange("transferDestinations", dests.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  return (
    <div className="ov-card-alt flex flex-col gap-3" style={{ padding: 12 }}>
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><PhoneForwarded size={16} /> Transfer to a human</div>
      <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={Boolean(form.transferEnabled)} onChange={(e) => handleChange("transferEnabled", e.target.checked)} />
        Enable transfer to a human on any phone number (mobile, landline, or VoIP)
      </label>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label="Transfer number" help="E.164 number the agent can hand live phone calls to. Any country. Leave empty to use departments only.">
          <input type="tel" className="ov-input ov-mono" placeholder="+1 415 555 0123" value={form.transferNumber || ""} onChange={(e) => handleChange("transferNumber", e.target.value)} disabled={!form.transferEnabled} />
        </Field>
        <Field label="Transfer style" help={form.transferMode === "warm_whisper" ? "Caller hears hold music. The human hears a short whisper and presses 1 to connect." : warm ? "Caller hears hold music while the agent rings your team and briefs them, then they are connected." : "The caller is handed straight to the number (no briefing)."}>
          <select className="ov-select" value={form.transferMode === "warm_whisper" ? "warm_whisper" : warm ? "warm" : "cold"} disabled={!form.transferEnabled} onChange={(e) => handleChange("transferMode", e.target.value)}>
            <option value="cold">Cold transfer (direct hand-off)</option>
            <option value="warm">Warm transfer (brief the human first)</option>
            <option value="warm_whisper">Warm whisper (press 1 to connect)</option>
          </select>
        </Field>
      </div>
      <Field label="When to transfer" help="Plain language the agent follows, e.g. Caller asks for a human, mentions billing dispute, or requests urgent dispatch.">
        <textarea className="ov-input" rows={2} maxLength={500} disabled={!form.transferEnabled} placeholder="Caller asks for a human, mentions billing dispute, or requests urgent dispatch" value={form.transferConditions || ""} onChange={(e) => handleChange("transferConditions", e.target.value)} />
      </Field>
      <div className="flex flex-col gap-2">
        <div style={{ fontWeight: 600, fontSize: 13 }}>Route by department (AI IVR / dispatch)</div>
        <div className="ov-text-muted" style={{ fontSize: 12 }}>Optional. The agent picks the right team from what the caller says, so callers never press 1 for billing. The transfer number above stays the default.</div>
        {dests.map((d, i) => (
          <div key={i} className="grid grid-cols-1 md:grid-cols-[1fr_1fr_2fr_auto] gap-2">
            <input className="ov-input" placeholder="Billing" maxLength={40} value={d.name || ""} onChange={(e) => setDest(i, { name: e.target.value })} />
            <input type="tel" className="ov-input ov-mono" placeholder="+1 415 555 0199" value={d.number || ""} onChange={(e) => setDest(i, { number: e.target.value })} />
            <input className="ov-input" placeholder="When to use it, e.g. invoices, refunds, payments" maxLength={200} value={d.description || ""} onChange={(e) => setDest(i, { description: e.target.value })} />
            <button type="button" className="ov-icon-btn" aria-label="Remove destination" onClick={() => handleChange("transferDestinations", dests.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
        ))}
        {dests.length < 8 && <button type="button" className="ov-btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => handleChange("transferDestinations", [...dests, { name: "", number: "", description: "" }])}><Plus size={14} /> Add department</button>}
      </div>
      <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={Boolean(form.tools?.dtmf)} onChange={(e) => handleChange("tools", { ...(form.tools || {}), dtmf: e.target.checked })} />
        Let the agent press keypad keys to get through other companies' phone menus (outbound calls)
      </label>
      {on && warm && (
        <>
          <Field label="Whisper intro (optional)" help="Heard only by your team member before connecting, followed by the agent's one-line summary of the caller. Default: 'Call transfer from your AI receptionist <agent name>.'">
            <input className="ov-input" maxLength={300} placeholder="New caller from the website line." value={form.transferWhisper || ""} onChange={(e) => handleChange("transferWhisper", e.target.value)} />
          </Field>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Field label="If nobody answers" help="No answer, busy, or the human's voicemail picks up.">
              <select className="ov-select" value={form.transferFallback === "end_call" ? "end_call" : "resume_ai"} onChange={(e) => handleChange("transferFallback", e.target.value)}>
                <option value="resume_ai">Agent comes back and takes a message</option>
                <option value="end_call">Apologise and end the call</option>
              </select>
            </Field>
            <Field label={`Ring your team for ${form.transferTimeoutSecs || 25} s`}>
              <input type="range" min={10} max={40} step={5} value={form.transferTimeoutSecs || 25} onChange={(e) => handleChange("transferTimeoutSecs", Number(e.target.value))} />
            </Field>
          </div>
        </>
      )}
    </div>
  );
}

export function VoicemailDropSettings({ form, handleChange, agentId }) {
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const fileRef = useRef(null);
  const action = ["leave_tts", "leave_audio"].includes(form.voicemailAction) ? form.voicemailAction : "hangup";
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !agentId) return;
    setBusy("upload"); setMsg("");
    try {
      const r = await uploadVoicemailAudio(agentId, file);
      handleChange("voicemailAudioUrl", r.voicemailAudioUrl);
      handleChange("voicemailAction", "leave_audio");
      setMsg("Recording uploaded. Save and publish the agent to use it on live calls.");
    } catch (err) { setMsg(errMsg(err, "Upload failed")); }
    finally { setBusy(""); }
  };
  const preview = async () => {
    if (!agentId) return;
    setBusy("preview"); setMsg("");
    try { const r = await previewVoicemail(agentId, form.voicemailMessage); setPreviewUrl(r.url); }
    catch (err) { setMsg(errMsg(err, "Preview failed")); }
    finally { setBusy(""); }
  };
  return (
    <div className="ov-card-alt flex flex-col gap-3" style={{ padding: 12 }}>
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><Voicemail size={16} /> Voicemail drop</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        On outbound phone calls the carrier listens for an answering machine. When it hears one, the agent goes quiet at once, waits for the beep, leaves your message, hangs up, and the call is logged with the outcome <b>voicemail</b>. Human pickups talk to the agent as normal.
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label="When a machine answers">
          <select className="ov-select" value={action} onChange={(e) => handleChange("voicemailAction", e.target.value)}>
            <option value="hangup">Hang up without a message</option>
            <option value="leave_tts">Leave a message in the agent's voice</option>
            <option value="leave_audio">Play my recording</option>
          </select>
        </Field>
        {action === "leave_audio" && (
          <Field label="Recording (MP3 or WAV, up to 3 MB)" help={agentId ? "Or paste an https:// link to your own file." : "Save the agent first, then upload."}>
            <div className="flex gap-2">
              <input className="ov-input" placeholder="https://.../voicemail.mp3" value={form.voicemailAudioUrl || ""} onChange={(e) => handleChange("voicemailAudioUrl", e.target.value)} />
              <input ref={fileRef} type="file" accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,.mp3,.wav" style={{ display: "none" }} onChange={onFile} />
              <button type="button" className="ov-btn-ghost" disabled={!agentId || busy === "upload"} onClick={() => fileRef.current?.click()}>{busy === "upload" ? <Loader2 className="ov-spin" size={16} /> : <Upload size={16} />} Upload</button>
            </div>
          </Field>
        )}
      </div>
      {(action === "leave_tts" || action === "leave_audio") && (
        <Field label={action === "leave_tts" ? "Voicemail message" : "Fallback text (used only if the recording cannot play)"}>
          <textarea className="ov-input" rows={3} maxLength={600} placeholder="Hi, this is Tessa from Bright Smile Dental. Please call us back at..." value={form.voicemailMessage || ""} onChange={(e) => handleChange("voicemailMessage", e.target.value)} />
        </Field>
      )}
      {action === "leave_tts" && (
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" className="ov-btn-ghost" disabled={!agentId || !String(form.voicemailMessage || "").trim() || busy === "preview"} onClick={preview}>{busy === "preview" ? <Loader2 className="ov-spin" size={16} /> : <Play size={16} />} Hear it in the agent's voice</button>
          {previewUrl && <audio controls src={previewUrl} style={{ height: 36 }} />}
        </div>
      )}
      {action === "leave_audio" && /^https:\/\//.test(form.voicemailAudioUrl || "") && <audio controls src={form.voicemailAudioUrl} style={{ height: 36 }} />}
      {!form.amdEnabled && <div className="ov-text-muted" style={{ fontSize: 13 }}>Turn on <b>Voicemail detection</b> above to use this.</div>}
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }}>{msg}</div>}
    </div>
  );
}

/** Agent-to-agent handoff: other agents on this account that can take over a live call, keeping the conversation. */
export function HandoffSettings({ form, handleChange, agentId, agents = [] }) {
  const targets = Array.isArray(form.handoffTargets) ? form.handoffTargets : [];
  const others = agents.filter((a) => String(a?._id || a?.id || "") && String(a?._id || a?.id) !== String(agentId || ""));
  const byId = new Map(targets.map((t) => [String(t.agentId), t]));
  const toggle = (a, on) => {
    const id = String(a._id || a.id);
    if (on) handleChange("handoffTargets", [...targets.filter((t) => String(t.agentId) !== id), { agentId: id, name: String(a.name || "").slice(0, 40), description: "" }].slice(0, 5));
    else handleChange("handoffTargets", targets.filter((t) => String(t.agentId) !== id));
  };
  const patch = (id, p) => handleChange("handoffTargets", targets.map((t) => (String(t.agentId) === id ? { ...t, ...p } : t)));
  return (
    <div className="ov-card-alt flex flex-col gap-3" style={{ padding: 12 }}>
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><Users size={16} /> Hand off to another AI agent</div>
      <p className="ov-text-muted" style={{ margin: 0, fontSize: 12.5 }}>
        Let this agent bring in a specialist agent mid-call (for example receptionist to billing). The caller stays on the same line, the
        specialist hears the whole conversation and continues in its own voice, prompt and tools. Phone calls use the specialist's published
        version; the Test Lab uses its draft. Up to 5 specialists, 3 handoffs per call.
      </p>
      {!others.length ? (
        <p className="ov-text-muted" style={{ margin: 0, fontSize: 12.5 }}>Create another agent first; it will show up here.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {others.map((a) => {
            const id = String(a._id || a.id);
            const t = byId.get(id);
            return (
              <div key={id} className="flex flex-col gap-2" style={{ borderTop: "1px solid var(--ov-border)", paddingTop: 8 }}>
                <label className="flex items-start gap-2" style={{ fontSize: 13, cursor: "pointer" }}>
                  <input type="checkbox" style={{ marginTop: 2 }} checked={Boolean(t)} disabled={!t && targets.length >= 5} onChange={(e) => toggle(a, e.target.checked)} />
                  <span className="min-w-0">
                    <b>{a.name}</b>
                    <span className="ov-text-muted" style={{ display: "block", fontSize: 12 }}>{a.publishedVersion ? `v${a.publishedVersion} live` : "Not published yet (phone calls use the published version)"}</span>
                  </span>
                </label>
                {t && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3" style={{ paddingLeft: 22 }}>
                    <Field label="Name the agent uses" help="What this agent calls the specialist, e.g. Billing.">
                      <input className="ov-input" maxLength={40} value={t.name || ""} onChange={(e) => patch(id, { name: e.target.value })} placeholder="Billing" />
                    </Field>
                    <Field label="When to hand off" help="Plain words, e.g. invoices, refunds, payment plans.">
                      <input className="ov-input" maxLength={200} value={t.description || ""} onChange={(e) => patch(id, { description: e.target.value })} placeholder="invoices, refunds, payment plans" />
                    </Field>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function AgentLiveCallSettings({ form, handleChange, agentId, agents = [] }) {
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
      </div>
      <label className="ov-card-alt flex items-start gap-2" style={{ padding: 12, fontSize: 13 }}>
        <input type="checkbox" style={{ marginTop: 3 }} checked={form.memoryEnabled !== false} onChange={(e) => handleChange("memoryEnabled", e.target.checked)} />
        <span><b>Remember callers across calls</b><br /><span className="ov-text-muted">After each phone call the agent saves a short note per phone number (outcome, key facts, objections, next step) and uses it on the next call, so callers never repeat themselves. Saved callers are greeted by name.</span></span>
      </label>
      <TransferSettings form={form} handleChange={handleChange} />
      <HandoffSettings form={form} handleChange={handleChange} agentId={agentId} agents={agents} />
      <VoicemailDropSettings form={form} handleChange={handleChange} agentId={agentId} />
      <ComplianceSettings form={form} handleChange={handleChange} />
      <AnalysisFieldsEditor value={form.analysisFields} onChange={(v) => handleChange("analysisFields", v)} />
    </div>
  );
}
