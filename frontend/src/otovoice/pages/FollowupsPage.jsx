import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, Mail, MessageSquare, PhoneCall, Reply, Search, X } from "lucide-react";
import { getFollowup, listFollowups, patchFollowup, sendFollowupEmail, sendFollowupSms } from "../api";
import { Card, EmptyState, PageHero, StatCard, useToasts, errMsg } from "../components/ui";

const RANGES = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 Days" },
  { id: "30d", label: "30 Days" },
];

const STATUS_LABEL = {
  needs_follow_up: "Needs Follow-Up",
  callback_scheduled: "Callback Scheduled",
  sms_sent: "SMS Sent",
  email_sent: "Email Sent",
  replied: "Replied",
  booked: "Booked",
  closed: "Closed",
};

export default function FollowupsPage() {
  const [range, setRange] = useState("7d");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [data, setData] = useState({ items: [], kpis: {}, total: 0 });
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);
  const [detail, setDetail] = useState(null);
  const [memo, setMemo] = useState("");
  const [callbackAt, setCallbackAt] = useState("");
  const [smsText, setSmsText] = useState("");
  const [toast, toastNode] = useToasts();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listFollowups({ range, q, status, limit: 50 }));
    } catch (e) {
      toast(errMsg(e, "Could not load follow-ups"), "error");
    } finally {
      setLoading(false);
    }
  }, [range, q, status, toast]);

  useEffect(() => { load(); }, [load]);

  const openDrawer = async (row) => {
    setOpen(row);
    setMemo(row.memo || "");
    setCallbackAt(row.callbackAt ? new Date(row.callbackAt).toISOString().slice(0, 16) : "");
    setSmsText("");
    try { setDetail(await getFollowup(row._id)); } catch { setDetail({ item: row, calls: [], messages: [] }); }
  };

  const save = async (patch) => {
    if (!open?._id) return;
    try {
      const res = await patchFollowup(open._id, patch);
      setOpen(res.item);
      toast("Saved");
      load();
    } catch (e) {
      toast(errMsg(e, "Save failed"), "error");
    }
  };

  const k = data.kpis || {};
  const items = Array.isArray(data.items) ? data.items : [];
  const timeline = useMemo(() => {
    const calls = (detail?.calls || []).map((c) => ({ at: c.startedAt, kind: "call", text: `${c.agentName || "Agent"} · ${c.outcome || c.status || "call"} · ${c.summary || ""}` }));
    const msgs = (detail?.messages || []).map((m) => ({ at: m.createdAt, kind: m.channel, text: `${m.direction === "inbound" ? "Reply" : m.channel.toUpperCase()} · ${m.status} · ${m.body || m.subject || ""}` }));
    return [...calls, ...msgs].sort((a, b) => new Date(b.at) - new Date(a.at));
  }, [detail]);

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero art="calls" eyebrow="Follow-ups" eyebrowIcon={PhoneCall} title="Customer follow-ups and outcomes" subtitle="Queue callbacks, send SMS or email, and see bookings, replies and missed transfers in one place." />

      <div className="flex flex-wrap gap-2">
        {RANGES.map((r) => (
          <button key={r.id} type="button" className={range === r.id ? "ov-btn-primary ov-btn-sm" : "ov-btn-secondary ov-btn-sm"} onClick={() => setRange(r.id)}>{r.label}</button>
        ))}
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-6 gap-3 ov-stagger">
        <StatCard loading={loading} label="Follow-ups needed" value={k.followUpsNeeded || 0} hint={`${k.overdue || 0} overdue`} icon={PhoneCall} />
        <StatCard loading={loading} label="SMS sent" value={k.smsSent || 0} hint={`${k.smsDelivered || 0} delivered`} icon={MessageSquare} />
        <StatCard loading={loading} label="Emails sent" value={k.emailsSent || 0} hint={`${k.emailsDelivered || 0} delivered · ${k.emailsOpened || 0} opened`} icon={Mail} />
        <StatCard loading={loading} label="Replies" value={k.replies || 0} icon={Reply} />
        <StatCard loading={loading} label="Appointments booked" value={k.appointmentsBooked || 0} icon={CalendarClock} />
        <StatCard loading={loading} label="Missed / callbacks" value={k.missedCallbacks || 0} icon={PhoneCall} />
      </div>

      <Card title="Follow-up queue" subtitle={`${data.total || 0} contacts`}>
        <div className="flex flex-wrap gap-2" style={{ marginBottom: 12 }}>
          <div style={{ position: "relative", flex: 1, minWidth: 200 }}>
            <Search size={14} className="ov-text-muted" style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)" }} />
            <input className="ov-input" style={{ paddingLeft: 30 }} placeholder="Search name, phone, email" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="ov-select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        {!items.length && !loading ? (
          <EmptyState icon={PhoneCall} title="No follow-ups yet" text="Calls that need a callback, a missed transfer, or a booking will land here." />
        ) : (
          <div className="ov-table-wrap">
            <table className="ov-table">
              <thead>
                <tr>
                  <th>Contact</th><th>Agent</th><th>Last outcome</th><th>Status</th><th>Callback</th><th></th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row._id} className="ov-row-click" onClick={() => openDrawer(row)}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{row.name || "Unknown"}</div>
                      <div className="ov-text-muted ov-mono" style={{ fontSize: 12 }}>{row.phone}{row.email ? ` · ${row.email}` : ""}</div>
                    </td>
                    <td>{row.agentName || "—"}</td>
                    <td>{row.lastCallOutcome || "—"}</td>
                    <td><span className="ov-badge-neutral">{STATUS_LABEL[row.status] || row.status}{row.overdue ? " · Overdue" : ""}</span></td>
                    <td className="ov-text-muted">{row.callbackAt ? new Date(row.callbackAt).toLocaleString() : "—"}</td>
                    <td><button type="button" className="ov-btn-ghost ov-btn-sm" onClick={(e) => { e.stopPropagation(); openDrawer(row); }}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {open && (
        <div className="ov-scrim" onClick={() => setOpen(null)} style={{ zIndex: 40 }}>
          <aside className="ov-card" onClick={(e) => e.stopPropagation()} style={{ position: "fixed", top: 0, right: 0, height: "100%", width: "min(440px, 100%)", borderRadius: 0, overflow: "auto", zIndex: 41, padding: 20 }}>
            <div className="flex items-center justify-between" style={{ marginBottom: 12 }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 18 }}>{open.name || "Customer"}</div>
                <div className="ov-text-muted ov-mono" style={{ fontSize: 12 }}>{open.phone}</div>
              </div>
              <button type="button" className="ov-icon-btn" onClick={() => setOpen(null)} aria-label="Close"><X size={16} /></button>
            </div>
            <label className="ov-label">Customer memo</label>
            <textarea className="ov-input" rows={4} value={memo} onChange={(e) => setMemo(e.target.value)} />
            <button type="button" className="ov-btn-secondary ov-btn-sm" style={{ marginTop: 8 }} onClick={() => save({ memo })}>Save memo</button>
            <label className="ov-label" style={{ marginTop: 14 }}>Callback</label>
            <input className="ov-input" type="datetime-local" value={callbackAt} onChange={(e) => setCallbackAt(e.target.value)} />
            <button type="button" className="ov-btn-secondary ov-btn-sm" style={{ marginTop: 8 }} onClick={() => save({ callbackAt: callbackAt ? new Date(callbackAt).toISOString() : null, status: "callback_scheduled" })}>Schedule callback</button>
            <label className="ov-label" style={{ marginTop: 14 }}>Status</label>
            <select className="ov-select" value={open.status} onChange={(e) => save({ status: e.target.value })}>
              {Object.entries(STATUS_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <div className="flex flex-col gap-2" style={{ marginTop: 16 }}>
              <textarea className="ov-input" rows={2} placeholder="SMS follow-up" value={smsText} onChange={(e) => setSmsText(e.target.value)} />
              <button type="button" className="ov-btn-primary ov-btn-sm" onClick={async () => { try { await sendFollowupSms(open._id, { text: smsText }); toast("SMS queued"); load(); } catch (e) { toast(errMsg(e, "SMS failed"), "error"); } }}>Send SMS</button>
              <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={async () => { try { await sendFollowupEmail(open._id, {}); toast("Email queued"); load(); } catch (e) { toast(errMsg(e, "Email failed"), "error"); } }}>Send email</button>
            </div>
            <div style={{ marginTop: 18, fontWeight: 700 }}>Timeline</div>
            <div className="flex flex-col gap-2" style={{ marginTop: 8 }}>
              {timeline.map((t, i) => (
                <div key={i} className="ov-card-alt" style={{ padding: 10, fontSize: 13 }}>
                  <div className="ov-text-muted" style={{ fontSize: 11 }}>{t.at ? new Date(t.at).toLocaleString() : ""} · {t.kind}</div>
                  <div>{t.text}</div>
                </div>
              ))}
              {!timeline.length && <div className="ov-text-muted" style={{ fontSize: 13 }}>No activity yet.</div>}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
