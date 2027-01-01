import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Lock, PhoneCall, PhoneIncoming, PhoneOutgoing, Search } from "lucide-react";
import { getCall, getRecentsEligibility, listRecents } from "../api";
import { Card, EmptyState, Modal, PageHero, useToasts, errMsg } from "../components/ui";

const fmtDur = (s) => `${Math.floor((s || 0) / 60)}:${String(Math.round((s || 0) % 60)).padStart(2, "0")}`;

export default function RecentsPage() {
  const navigate = useNavigate();
  const [elig, setElig] = useState(null);
  const [calls, setCalls] = useState([]);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [toast, toastNode] = useToasts();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const e = await getRecentsEligibility();
        if (cancelled) return;
        setElig(e);
        if (e.eligible) {
          const res = await listRecents({ filter, q, limit: 80 });
          if (!cancelled) setCalls(Array.isArray(res.calls) ? res.calls : []);
        }
      } catch (err) {
        if (!cancelled) toast(errMsg(err, "Could not load recents"), "error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [filter, q, toast]);

  const locked = elig && elig.eligible === false;
  const filtered = useMemo(() => calls, [calls]);

  if (locked) {
    return (
      <div className="flex flex-col gap-6">
        {toastNode}
        <PageHero art="calls" eyebrow="Recents" eyebrowIcon={Lock} title="Recents is locked on this plan" subtitle="Unlock full Recents & Dialer Access by upgrading to Pro/Elite or depositing $100+ total into your OTO Voice balance." />
        <div className="ov-card" style={{ padding: 0, overflow: "hidden", position: "relative" }}>
          <div style={{ filter: "blur(7px)", pointerEvents: "none", padding: 20, opacity: 0.7 }}>
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="flex items-center justify-between" style={{ padding: "12px 0", borderBottom: "1px solid var(--ov-border)" }}>
                <div><b>Caller {i}</b><div className="ov-text-muted">+1 415 555 01{i}0</div></div>
                <span className="ov-badge-neutral">Preview</span>
              </div>
            ))}
          </div>
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 24, background: "color-mix(in srgb, var(--ov-bg) 55%, transparent)" }}>
            <div className="ov-card" style={{ padding: 22, maxWidth: 420, textAlign: "center" }}>
              <Lock size={22} />
              <p style={{ marginTop: 10, lineHeight: 1.5 }}>Unlock full Recents & Dialer Access by upgrading to Pro/Elite or depositing $100+ total into your OTO Voice balance.</p>
              <button type="button" className="ov-btn-primary" style={{ marginTop: 12 }} onClick={() => navigate("/otovoice/billing")}>Open Billing</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero art="calls" eyebrow="OTO Voice Recents" eyebrowIcon={PhoneCall} title="Your AI call history" subtitle="Recordings, transcripts and callbacks for this OTO Voice account only." />
      <Card title="Recents" subtitle={`${filtered.length} calls`}>
        <div className="flex flex-wrap gap-2" style={{ marginBottom: 12 }}>
          <div style={{ position: "relative", flex: 1, minWidth: 180 }}>
            <Search size={14} className="ov-text-muted" style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)" }} />
            <input className="ov-input" style={{ paddingLeft: 30 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" />
          </div>
          {["all", "inbound", "outbound", "missed"].map((f) => (
            <button key={f} type="button" className={filter === f ? "ov-btn-primary ov-btn-sm" : "ov-btn-secondary ov-btn-sm"} onClick={() => setFilter(f)}>{f}</button>
          ))}
        </div>
        {loading ? <div className="ov-text-muted">Loading…</div> : !filtered.length ? (
          <EmptyState icon={PhoneCall} title="No calls yet" text="Inbound and outbound OTO Voice calls will show up here." />
        ) : (
          <div className="flex flex-col">
            {filtered.map((c) => {
              const inbound = c.direction === "inbound" || c.mode === "phone_inbound";
              const Icon = inbound ? PhoneIncoming : PhoneOutgoing;
              return (
                <button key={c._id} type="button" className="ov-row-click flex items-center justify-between gap-3" style={{ padding: "12px 4px", borderBottom: "1px solid var(--ov-border)", background: "transparent", textAlign: "left" }} onClick={async () => { try { setSelected(await getCall(c._id)); } catch { setSelected(c); } }}>
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="ov-icon-tile"><Icon size={16} /></span>
                    <div className="min-w-0">
                      <div style={{ fontWeight: 600 }}>{c.callerPhone || c.toNumber || "Unknown"}</div>
                      <div className="ov-text-muted" style={{ fontSize: 12 }}>{c.agentName} · {c.outcome || c.status}</div>
                    </div>
                  </div>
                  <div className="ov-text-muted ov-mono" style={{ fontSize: 12 }}>{fmtDur(c.rawDurationSeconds)} · {c.startedAt ? new Date(c.startedAt).toLocaleString() : ""}</div>
                </button>
              );
            })}
          </div>
        )}
      </Card>
      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.callerPhone || "Call"} subtitle={selected?.agentName || ""}>
        {selected && (
          <div className="flex flex-col gap-3">
            {selected.audioUrl ? <audio controls className="w-full" src={selected.audioUrl} /> : <div className="ov-text-muted">No recording stored.</div>}
            {selected.summary && <p style={{ fontSize: 13.5, lineHeight: 1.6 }}>{selected.summary}</p>}
            <div className="ov-card-alt" style={{ padding: 12, maxHeight: 240, overflow: "auto", fontSize: 13 }}>
              {(selected.transcript || []).map((t, i) => <div key={i}><b>{t.role}:</b> {t.text}</div>)}
            </div>
            <div className="flex gap-2">
              <button type="button" className="ov-btn-primary ov-btn-sm" onClick={() => navigate("/otovoice/test-lab")}>Call back</button>
              <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={() => navigate("/otovoice/followups")}>SMS follow-up</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
