import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PhoneCall, PhoneOff, Loader2, FlaskConical, Radio, CheckCircle2, AlertTriangle, PhoneIncoming } from "lucide-react";
import { Card, Field, errMsg } from "./ui";
import { callMyPhoneToTest, getCall, getPhoneCallStatus, getPhoneNumbers, hangupCall } from "../api";

const LIVE = ["queued", "ringing", "active"];
const STATUS_TEXT = {
  queued: "Connecting to the carrier…",
  ringing: "Ringing your phone…",
  active: "Live: answer and talk naturally",
  completed: "Call finished",
  no_answer: "No answer",
  busy: "Line busy",
  failed: "Call failed",
};
const ERRORS = {
  phone_calls_not_configured: "Real phone calls are not switched on for this workspace yet.",
  caller_id_not_owned: "That caller ID is not one of your numbers.",
  no_number_on_account: "Buy a US/Canada number first. Your agent calls from one of your own numbers.",
  us_canada_only: "Test calls can go to US and Canada numbers only.",
  invalid_to_number: "Enter a full phone number, for example +1 415 555 2671.",
  number_on_dnc: "That number is on your Do-Not-Call list.",
  daily_test_call_limit: "You reached today's free test-call limit. Switch to live mode to keep calling.",
  insufficient_balance: "Your OTO Voice wallet is too low for a live call. Add funds or choose a plan in Billing & Plans, or switch to test mode.",
  ai_routing_paused: "Live AI calls are paused until you add funds or fix your plan payment in Billing & Plans.",
  concurrency_limit: "Too many calls are live right now. Try again in a moment.",
  engine_down: "The voice engine is restarting. Try again in a few seconds.",
  engine_busy: "The voice engine is at capacity. Try again in a few seconds.",
  carrier_rejected: "The carrier rejected the call.",
};

const explain = (e) => {
  const code = e?.response?.data?.error;
  const detail = e?.response?.data?.detail;
  return (ERRORS[code] || errMsg(e, "Could not place the call")) + (code === "carrier_rejected" && detail ? ` (${detail})` : "");
};

export default function PhoneTestCallPanel({ selectedAgent, testMode }) {
  const [phone, setPhone] = useState(() => localStorage.getItem("ov_test_phone") || "");
  const [numbers, setNumbers] = useState([]);
  const [from, setFrom] = useState("");
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [call, setCall] = useState(null);
  const timer = useRef(null);

  useEffect(() => {
    getPhoneCallStatus().then(setStatus).catch(() => setStatus({ enabled: false }));
    getPhoneNumbers().then((r) => {
      const list = (r.numbers || []).filter((n) => /^\+1/.test(n.phoneNumber));
      setNumbers(list);
      if (list[0]) setFrom(list[0].phoneNumber);
    }).catch(() => {});
    return () => clearInterval(timer.current);
  }, []);

  const poll = (id) => {
    clearInterval(timer.current);
    timer.current = setInterval(async () => {
      try {
        const c = await getCall(id);
        setCall(c);
        if (!LIVE.includes(c.status) && (c.status !== "completed" || c.summary || (c.transcript || []).length)) clearInterval(timer.current);
      } catch {
        clearInterval(timer.current);
      }
    }, 1500);
  };

  const start = async () => {
    if (!selectedAgent || !phone.trim()) return;
    setBusy(true);
    setError("");
    setCall(null);
    localStorage.setItem("ov_test_phone", phone.trim());
    try {
      const res = await callMyPhoneToTest({ agentId: selectedAgent._id || selectedAgent.id, toNumber: phone.trim(), fromNumber: from });
      setCall({ _id: res.callId, status: "queued", toNumber: res.toNumber, fromNumber: res.fromNumber });
      poll(res.callId);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!call?._id) return;
    try { await hangupCall(call._id); } catch {}
  };

  const live = call && LIVE.includes(call.status);
  const transcript = (call?.transcript || []).filter((t) => t.text);
  const avgMs = call?.latency?.totalTurnLatencyMs;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr] gap-6">
      <Card title="Call my phone" subtitle="Your agent calls your real phone over the carrier, on the same voice engine as production" icon={PhoneCall}>
        <div className="flex flex-col gap-4">
          {status && !status.enabled && (
            <div className="ov-badge-danger" style={{ padding: "10px 12px", borderRadius: 10, fontSize: 13, whiteSpace: "normal" }}>
              {ERRORS.phone_calls_not_configured}
            </div>
          )}
          <Field label="Your phone number" help="US or Canada. We'll ring this number.">
            <input type="tel" inputMode="tel" autoComplete="tel" className="ov-input ov-mono" placeholder="+1 415 555 2671" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ fontSize: 16, padding: "12px 14px" }} />
          </Field>
          <Field label="Call from" help={numbers.length ? "One of your OTODIAL numbers" : "You need a US/Canada number on your account"}>
            <select className="ov-select" value={from} onChange={(e) => setFrom(e.target.value)} disabled={!numbers.length}>
              {numbers.map((n) => <option key={n.phoneNumber} value={n.phoneNumber}>{n.phoneNumber}{n.friendlyName ? ` · ${n.friendlyName}` : ""}</option>)}
            </select>
          </Field>
          {!live ? (
            <button type="button" className="ov-btn-primary ov-btn-lg" disabled={busy || !selectedAgent || !phone.trim() || !numbers.length || (status && !status.enabled)} onClick={start}>
              {busy ? <Loader2 className="ov-spin" /> : <PhoneCall />} {busy ? "Dialing…" : `Have ${selectedAgent?.name || "the agent"} call me`}
            </button>
          ) : (
            <button type="button" className="ov-btn-danger ov-btn-lg" onClick={stop}><PhoneOff /> Hang up</button>
          )}
          {error && <div className="ov-badge-danger" style={{ padding: "10px 12px", borderRadius: 10, fontSize: 13, whiteSpace: "normal" }}><AlertTriangle size={14} /> {error}{/Billing & Plans/.test(error) && <> <Link to="/otovoice/billing" style={{ textDecoration: "underline", fontWeight: 700 }}>Open Billing &amp; Plans</Link></>}</div>}
          {call && (
            <div className="ov-card-alt" style={{ padding: 14 }}>
              <div className="flex items-center gap-2" style={{ fontWeight: 700 }}>
                {live ? <Loader2 className="ov-spin" size={16} /> : call.status === "completed" ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                {STATUS_TEXT[call.status] || call.status}
              </div>
              <div className="ov-text-muted ov-mono" style={{ fontSize: 12, marginTop: 4 }}>
                {call.fromNumber} → {call.toNumber}{call.rawDurationSeconds ? ` · ${call.rawDurationSeconds}s` : ""}{avgMs ? ` · avg reply ${avgMs} ms` : ""}
              </div>
              {call.endReason && !LIVE.includes(call.status) && call.status !== "completed" && <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 4 }}>{call.endReason}</div>}
              {transcript.length > 0 && (
                <div className="flex flex-col gap-1" style={{ marginTop: 10, fontSize: 13, maxHeight: 260, overflowY: "auto" }}>
                  {transcript.map((t, i) => (
                    <div key={i}><b>{t.role === "assistant" ? selectedAgent?.name || "Agent" : "You"}:</b> {t.text}</div>
                  ))}
                </div>
              )}
              {call.summary && <div style={{ marginTop: 10, fontSize: 13 }}><b>Summary:</b> {call.summary}</div>}
            </div>
          )}
        </div>
      </Card>
      <div className="ov-card flex flex-col justify-center gap-4" style={{ padding: 24 }}>
        <div className="flex items-center gap-3">
          <span className="ov-icon-tile lg" style={testMode ? { color: "var(--ov-warn-text)", background: "var(--ov-warn-bg)" } : { color: "var(--ov-success-text)", background: "var(--ov-success-bg)" }}>
            {testMode ? <FlaskConical /> : <Radio />}
          </span>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{testMode ? "Test mode: free test calls" : "Live mode: billed per minute"}</div>
            <div className="ov-text-muted" style={{ fontSize: 13 }}>
              {testMode ? `No wallet needed. Up to ${status?.testCallsPerDay ?? 25} test calls a day.` : "Needs at least $0.50 in your AI wallet. Use the switch in the header to change modes."}
            </div>
          </div>
        </div>
        <ul className="flex flex-col gap-2 ov-text-muted" style={{ fontSize: 13 }}>
          <li>• Real carrier call from your own number: the same path your customers hear.</li>
          <li>• Same agent, voice, knowledge and barge-in as the browser Test Lab.</li>
          <li>• Transcript, timing and summary land in Call Logs when you hang up.</li>
          <li className="flex items-center gap-2"><PhoneIncoming size={14} /> Inbound: assign a number to this agent on Overview to have it answer calls.</li>
        </ul>
      </div>
    </div>
  );
}
