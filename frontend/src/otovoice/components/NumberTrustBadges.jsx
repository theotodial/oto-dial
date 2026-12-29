import { useState } from "react";
import { setOtoVoiceCallerName } from "../api";

const STATUS = { pending: "registering (12-72 h)", live: "live", failed: "carrier rejected it" };

/** Branded caller name (CNAM), STIR/SHAKEN attestation and spam-label registration for an OTO Voice number. */
export default function NumberTrustBadges({ num, onSaved }) {
  const t = num.otovoice?.trust || {};
  const [name, setName] = useState(t.callerName || "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  if (!num.otovoice || num.otovoice.status !== "active") return null;
  const save = async () => {
    setBusy(true); setMsg("");
    try { await setOtoVoiceCallerName(num.otovoice.id, name); setMsg(name ? "Saved. Carriers show it within 12-72 hours." : "Caller name removed."); onSaved?.(); }
    catch (e) { setMsg(e?.response?.data?.message || "Could not save the caller name."); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-1" style={{ fontSize: 12, marginTop: 6 }}>
      <div className="flex flex-wrap gap-2">
        {t.stirShaken && <span className="ov-badge" title="Outbound calls from this number are signed with STIR/SHAKEN full (A) attestation.">Verified caller · STIR/SHAKEN {t.stirShaken}</span>}
        {t.callerName && <span className="ov-badge">Caller name: {t.callerName} · {STATUS[t.callerNameStatus] || "registering"}</span>}
      </div>
      {t.cnamSupported !== false ? (
        <div className="flex items-center gap-2">
          <input className="ov-input" style={{ maxWidth: 190, padding: "4px 8px", fontSize: 12 }} maxLength={15} placeholder="Branded name, e.g. OTODIAL" value={name} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9 ]/g, ""))} />
          <button type="button" className="ov-btn-ghost ov-btn-sm" style={{ padding: "2px 8px", fontSize: 12 }} disabled={busy || name === (t.callerName || "")} onClick={save}>{busy ? "Saving..." : "Save name"}</button>
        </div>
      ) : <span className="ov-text-muted">Toll-free numbers can't show a caller name.</span>}
      <span className="ov-text-muted">Avoid "Spam likely": register this number free at <a href="https://www.freecallerregistry.com/fcr/" target="_blank" rel="noreferrer">freecallerregistry.com</a> (Hiya, TNS, First Orion).</span>
      {msg && <span className="ov-text-muted">{msg}</span>}
    </div>
  );
}
