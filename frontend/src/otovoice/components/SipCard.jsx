import { useEffect, useState } from "react";
import { PhoneForwarded, Loader2, Copy, RefreshCw, Save } from "lucide-react";
import { errMsg } from "./ui";
import { getSip, saveSip, rotateSip } from "../api";

/** BYO SIP: an inbound SIP address for this agent so a customer's own PBX / SIP trunk / softphone can send calls to it. */
export default function SipCard({ agentId }) {
  const [v, setV] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [perHour, setPerHour] = useState(30);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const apply = (d) => { setV(d); setEnabled(!!d.sipUri?.enabled); setPerHour(d.sipUri?.callsPerHour || 30); };
  useEffect(() => { if (agentId) { setMsg(""); getSip(agentId).then(apply).catch(() => setV({ available: false })); } }, [agentId]);
  if (!agentId || !v) return null;
  const run = async (fn, ok) => {
    setBusy(true); setMsg("");
    try { apply(await fn()); setMsg(ok); } catch (e) { setMsg(errMsg(e, "Could not save")); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2" style={{ fontWeight: 700 }}><PhoneForwarded size={16} /> Your own phone system (SIP) {v.sipUri?.enabled ? <span className="ov-badge ov-badge-live">on</span> : null}</div>
      <div className="ov-text-muted" style={{ fontSize: 13 }}>
        Already have phone numbers on another carrier, a PBX (3CX, FreePBX, RingCentral) or a SIP trunk? Forward calls to this agent's private SIP address.
        The agent answers like an inbound call: same published version, Call Logs, AI QA and per-minute billing. No new number needed.
      </div>
      {!v.available ? (
        <div className="ov-text-muted" style={{ fontSize: 13 }}>SIP addresses are not switched on for this account yet.</div>
      ) : (
        <>
          <label className="flex items-center gap-2" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Accept SIP calls
          </label>
          <div style={{ maxWidth: 240 }}>
            <span className="ov-label">Max SIP calls per hour</span>
            <input type="number" className="ov-input" min={1} max={200} value={perHour} onChange={(e) => setPerHour(e.target.value)} />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" className="ov-btn-primary" disabled={busy} onClick={() => run(() => saveSip(agentId, { enabled, callsPerHour: Number(perHour) }), enabled ? "Saved. SIP calls to the address below reach this agent." : "Saved. SIP calls are off.")}>
              {busy ? <Loader2 className="ov-spin" /> : <Save size={14} />} Save
            </button>
            {v.sipUri?.user && <button type="button" className="ov-btn-ghost" disabled={busy} onClick={() => window.confirm("Make a new SIP address? The old one stops working right away.") && run(() => rotateSip(agentId), "New address made. Update your phone system.")}><RefreshCw size={14} /> New address</button>}
          </div>
          {v.address && (
            <div>
              <span className="ov-label">SIP address (keep it private)</span>
              <div className="flex items-center gap-2">
                <input className="ov-input ov-mono" readOnly value={v.address} onFocus={(e) => e.target.select()} style={{ fontSize: 12 }} />
                <button type="button" className="ov-btn-ghost" aria-label="Copy SIP address" onClick={() => navigator.clipboard?.writeText(v.address).then(() => setMsg("Copied."))}><Copy size={14} /></button>
              </div>
              <div className="ov-text-muted" style={{ fontSize: 12 }}>In your PBX, add a SIP route or forwarding rule to this address (UDP/TCP 5060 or TLS 5061, G.711). Calls show in Call Logs as Inbound.</div>
            </div>
          )}
          {!v.published && <div className="ov-text-muted" style={{ fontSize: 12 }}>Publish the agent so SIP calls use a fixed version.</div>}
        </>
      )}
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }} role="status">{msg}</div>}
    </div>
  );
}
