import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PhoneCall, Plus, Loader2 } from "lucide-react";
import { addExtraLine, getConcurrency } from "../api";
import { errMsg } from "./ui";

export default function ConcurrencyMeter({ compact = false }) {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = () => getConcurrency().then(setData).catch(() => setData(null));
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, []);

  const active = Number(data?.active || 0);
  const max = Number(data?.max || 1);
  const pct = max ? Math.min(100, (active / max) * 100) : 0;

  const addLine = async () => {
    setBusy(true); setMsg("");
    try {
      const res = await addExtraLine();
      if (res.url) { window.location.assign(res.url); return; }
      setMsg("Extra line added. $8/mo is billed on your OTO Voice subscription.");
      await load();
    } catch (e) {
      setMsg(errMsg(e, "Could not add an extra line"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ov-card" style={{ padding: compact ? 14 : 18 }}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2" style={{ fontWeight: 700 }}>
          <PhoneCall size={16} /> Active Lines: {data ? `${active} / ${max}` : "…"}
        </div>
        <button type="button" className="ov-btn-secondary ov-btn-sm" disabled={busy} onClick={addLine}>
          {busy ? <Loader2 className="ov-spin" size={14} /> : <Plus size={14} />} Add Extra Line ($8/mo)
        </button>
      </div>
      <div className="ov-progress" style={{ marginTop: 10 }}><span style={{ width: `${pct}%` }} /></div>
      <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 6 }}>
        {data ? `${data.included || 0} included on your plan + ${data.extra || 0} extra` : "Checking live lines"}
        {" · "}
        <button type="button" className="ov-btn-ghost ov-btn-sm" style={{ padding: 0, height: "auto" }} onClick={() => navigate("/otovoice/billing")}>Billing</button>
      </div>
      {msg && <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 6 }}>{msg}</div>}
    </div>
  );
}
