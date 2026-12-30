import { ShieldCheck } from "lucide-react";
import { Field } from "./ui";

const MINI_MIRANDA = "This is an attempt to collect a debt, and any information obtained will be used for that purpose.";

export default function ComplianceSettings({ form, handleChange }) {
  const c = form.compliance || {};
  const set = (patch) => handleChange("compliance", { ...c, ...patch });
  const fields = Array.isArray(c.verificationFields) ? c.verificationFields.join(", ") : String(c.verificationFields || "");
  return (
    <div className="ov-card-alt flex flex-col gap-3" style={{ padding: 12 }}>
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><ShieldCheck size={16} /> Compliance (healthcare, collections, insurance, finance)</div>
      <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={Boolean(c.recordingNotice)} onChange={(e) => set({ recordingNotice: e.target.checked })} />
        Start every call with a recording and AI notice
      </label>
      <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={Boolean(c.verifyIdentity)} onChange={(e) => set({ verifyIdentity: e.target.checked })} />
        Verify the caller's identity before sharing any account, patient or policy details
      </label>
      {c.verifyIdentity && (
        <Field label="Verify with" help="Up to 4 items, comma separated. The call log shows whether the caller passed.">
          <input className="ov-input" placeholder="date of birth, ZIP code" value={fields} onChange={(e) => set({ verificationFields: e.target.value.split(",").map((s) => s.trimStart()).slice(0, 4) })} />
        </Field>
      )}
      {c.verifyIdentity && (
        <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
          <input type="checkbox" checked={Boolean(c.keypadPin)} onChange={(e) => set({ keypadPin: e.target.checked })} />
          Caller types a PIN on the keypad (then #). The transcript shows it masked as ••••.
        </label>
      )}
      <Field label="Required disclosure (optional)" help="Said word for word, e.g. the FDCPA mini-Miranda for collections. Each call log shows whether the agent said it.">
        <textarea className="ov-input" rows={2} maxLength={500} placeholder={MINI_MIRANDA} value={c.disclosure || ""} onChange={(e) => set({ disclosure: e.target.value })} />
      </Field>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label="When to say it">
          <select className="ov-select" value={c.disclosureTiming === "after_verification" ? "after_verification" : "greeting"} disabled={!c.disclosure} onChange={(e) => set({ disclosureTiming: e.target.value })}>
            <option value="greeting">In the greeting</option>
            <option value="after_verification" disabled={!c.verifyIdentity}>Right after identity is verified (recommended for collections)</option>
          </select>
        </Field>
        <Field label="Keep transcripts for" help="Older transcripts, summaries and extracted data are erased automatically. Call times and outcomes stay.">
          <select className="ov-select" value={Number(c.retentionDays) || 0} onChange={(e) => set({ retentionDays: Number(e.target.value) })}>
            <option value={0}>Forever</option>
            <option value={7}>7 days</option>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
            <option value={180}>180 days</option>
            <option value={365}>1 year</option>
          </select>
        </Field>
      </div>
      <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
        <input type="checkbox" checked={Boolean(c.redactPii)} onChange={(e) => set({ redactPii: e.target.checked })} />
        Redact card numbers, SSNs, account numbers and dates of birth from transcripts, summaries and webhooks
      </label>
      {!c.disclosure && <button type="button" className="ov-btn-ghost" style={{ alignSelf: "flex-start", fontSize: 12 }} onClick={() => set({ disclosure: MINI_MIRANDA, verifyIdentity: true, disclosureTiming: "after_verification" })}>Use the FDCPA mini-Miranda</button>}
    </div>
  );
}
