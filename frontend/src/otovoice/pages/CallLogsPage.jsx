import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { PhoneCall, PhoneIncoming, Globe, PhoneOutgoing, MonitorSpeaker, Search, Bot, Mail, Code2, Loader2, Sparkles, AudioLines, MessageSquareText, ListChecks, Clock, DollarSign, Play, RefreshCw, Wrench, LayoutGrid } from "lucide-react";
import { listCalls, analyzeCall, pushCallToCrm, getCall } from "../api";
import CallQaRubricCard from "../components/CallQaRubricCard";
import CallLatencyBreakdownCard from "../components/CallLatencyBreakdownCard";
import { PageHero, StatCard, Card, EmptyState, SkeletonRows, Modal, Tabs, StatusBadge, useToasts, errMsg } from "../components/ui";

const MODES = {
  webrtc_test: { label: "Browser test", icon: MonitorSpeaker, cls: "ov-badge-info" },
  phone_outbound: { label: "Outbound", icon: PhoneOutgoing, cls: "ov-badge-neutral" },
  phone_inbound: { label: "Inbound", icon: PhoneIncoming, cls: "ov-badge-neutral" },
  web_widget: { label: "Website widget", icon: Globe, cls: "ov-badge-info" },
};

const OUTCOME_CLS = { booked: "ov-badge-live", success: "ov-badge-live", completed: "ov-badge-live", positive: "ov-badge-live", transferred: "ov-badge-info", failed: "ov-badge-danger", negative: "ov-badge-danger", voicemail: "ov-badge-warn", no_answer: "ov-badge-warn" };

const durationOf = (c) => Number(c?.rawDurationSeconds ?? c?.durationSeconds ?? 0) || 0;
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const costText = (c) => (c.mode === "webrtc_test" || !c.costUsd ? "Free" : `$${Number(c.costUsd).toFixed(2)}`);
const turnLatency = (c) => {
  const v = Number(c?.latency?.totalTurnLatencyMs ?? c?.latency?.totalMs);
  return Number.isFinite(v) && v > 0 ? v : null;
};
const roleLabel = (t) => (t.role === "user" ? "Caller" : t.role === "assistant" || t.role === "agent" ? "Agent" : t.speaker || t.role || "System");

const DETAIL_TABS = [
  { id: "overview", label: "Overview", icon: LayoutGrid },
  { id: "transcript", label: "Transcript", icon: MessageSquareText },
  { id: "data", label: "Data & tools", icon: Code2 },
];

function JsonBlock({ value }) {
  return (
    <pre className="ov-mono ov-scroll" style={{ fontSize: 12, lineHeight: 1.6, padding: 14, borderRadius: 12, background: "var(--ov-surface-alt)", border: "1px solid var(--ov-border)", maxHeight: 280, overflow: "auto", margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

function SectionTitle({ icon: Icon, children }) {
  return (
    <div className="flex items-center gap-2" style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>
      <Icon size={15} className="ov-accent" /> {children}
    </div>
  );
}

export default function CallLogsPage() {
  const navigate = useNavigate();
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [detailTab, setDetailTab] = useState("overview");
  const [analyzingId, setAnalyzingId] = useState(null);
  const [q, setQ] = useState("");
  const [modeFilter, setModeFilter] = useState("all");
  const [toast, toastNode] = useToasts();

  const load = async () => {
    setLoading(true);
    try {
      setCalls(await listCalls());
    } catch (e) {
      toast(errMsg(e, "Failed to load calls"), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // Deep link from Analytics (QA trends): /otovoice/calls?call=<id>
    const id = new URLSearchParams(window.location.search).get("call");
    if (id && /^[a-f0-9]{24}$/i.test(id)) {
      getCall(id).then((c) => { if (c?._id) { setSelected(c); setDetailTab("overview"); } }).catch(() => {});
    }
  }, []);

  const handleAnalyze = async (id) => {
    setAnalyzingId(id);
    try {
      const res = await analyzeCall(id);
      const merged = res?.call || res;
      setSelected((prev) => (prev && prev._id === id ? { ...prev, ...merged } : prev));
      setCalls((list) => list.map((c) => (c._id === id ? { ...c, ...merged } : c)));
      toast("Analysis complete");
    } catch (e) {
      toast(errMsg(e, "Analysis failed"), "error");
    } finally {
      setAnalyzingId(null);
    }
  };

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return calls.filter((c) => {
      if (modeFilter !== "all" && c.mode !== modeFilter) return false;
      if (!needle) return true;
      return [c._id, c.agentName, c.outcome, c.callerPhone, c.toNumber, c.summary].some((v) => String(v || "").toLowerCase().includes(needle));
    });
  }, [calls, q, modeFilter]);

  const totals = useMemo(() => {
    const secs = calls.reduce((s, c) => s + durationOf(c), 0);
    const lat = calls.map(turnLatency).filter(Boolean);
    return {
      count: calls.length,
      avgDur: calls.length ? secs / calls.length : 0,
      cost: calls.reduce((s, c) => s + (Number(c.costUsd) || 0), 0),
      avgLat: lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : 0,
    };
  }, [calls]);

  const openCall = (c) => {
    setSelected(c);
    setDetailTab("overview");
  };

  const transcript = Array.isArray(selected?.transcript) ? selected.transcript : selected?.transcript ? [{ role: "system", text: String(selected.transcript) }] : [];
  const toolCalls = Array.isArray(selected?.toolCalls) ? selected.toolCalls : [];
  const email = selected?.emailDraft;
  const hasEmail = email && (typeof email === "string" ? email.trim() : email.subject || email.body);

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero art="calls" eyebrow="Conversation intelligence" eyebrowIcon={AudioLines} title="Every call, recorded, transcribed and scored" subtitle="Replay conversations, read transcripts, inspect latency per turn and get AI quality reviews with next-step suggestions." />

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4 ov-stagger">
        <StatCard loading={loading} label="Calls" value={totals.count} icon={PhoneCall} glow="#38bdf8" />
        <StatCard loading={loading} label="Avg duration" value={totals.avgDur} format={(v) => fmtDur(v)} icon={Clock} glow="#a78bfa" />
        <StatCard loading={loading} label="Avg turn latency" value={totals.avgLat} format={(v) => (v ? `${Math.round(v)} ms` : "—")} icon={AudioLines} glow="#34d399" />
        <StatCard loading={loading} label="Total cost" value={totals.cost} format={(v) => `$${v.toFixed(2)}`} icon={DollarSign} glow="#fbbf24" />
      </div>

      <Card
        title="Call history"
        subtitle={`${filtered.length} of ${calls.length} calls`}
        icon={PhoneCall}
        actions={
          <button type="button" className="ov-icon-btn" onClick={load} aria-label="Refresh">
            <RefreshCw className={loading ? "ov-spin" : ""} />
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-3" style={{ marginBottom: 14 }}>
          <div className="relative flex-1" style={{ minWidth: 220 }}>
            <Search size={16} className="ov-text-muted" style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)" }} />
            <input className="ov-input" style={{ paddingLeft: 36 }} placeholder="Search agent, number, outcome or summary…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="ov-segmented">
            {[["all", "All"], ["webrtc_test", "Tests"], ["phone_inbound", "Inbound"], ["phone_outbound", "Outbound"], ["web_widget", "Website"]].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={modeFilter === id} onClick={() => setModeFilter(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <SkeletonRows rows={6} />
        ) : calls.length === 0 ? (
          <EmptyState
            icon={PhoneCall}
            title="No calls yet"
            text="Run a voice or text test in the Test Lab and the conversation will show up here with transcript and analytics."
            action={
              <button type="button" className="ov-btn-primary" onClick={() => navigate("/otovoice/test-lab")}>
                <Play /> Open Test Lab
              </button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState icon={Search} title="No matching calls" text="Try a different search or filter." />
        ) : (
          <div className="ov-table-wrap ov-stack-sm">
            <table className="ov-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Type</th>
                  <th>Duration</th>
                  <th>Latency</th>
                  <th>Outcome</th>
                  <th>Cost</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const M = MODES[c.mode] || { label: c.mode, icon: PhoneCall, cls: "ov-badge-neutral" };
                  const MIcon = M.icon;
                  const lat = turnLatency(c);
                  const secs = durationOf(c);
                  return (
                    <tr key={c._id} className="ov-row-click" onClick={() => openCall(c)}>
                      <td className="ov-stack-wide" data-label="Agent">
                        <div className="flex items-center gap-3">
                          <span className="ov-icon-tile" style={{ width: 32, height: 32 }}>
                            <Bot size={15} />
                          </span>
                          <div className="min-w-0">
                            <div style={{ fontWeight: 600 }}>{c.agentName || "Unknown agent"}</div>
                            <div className="ov-text-muted ov-mono" style={{ fontSize: 11 }}>{c.callerPhone || c.toNumber || `…${String(c._id).slice(-8)}`}</div>
                          </div>
                        </div>
                      </td>
                      <td data-label="Type">
                        <span className={M.cls}>
                          <MIcon size={12} /> {M.label}
                        </span>
                      </td>
                      <td className="ov-mono" data-label="Duration">
                        {fmtDur(secs)}
                        <div className="ov-text-muted" style={{ fontSize: 11 }}>{Math.ceil(secs / 60)} billed min</div>
                      </td>
                      <td className="ov-mono" data-label="Latency">{lat ? <span style={{ color: lat < 900 ? "var(--ov-success-text)" : lat < 1600 ? "var(--ov-text)" : "var(--ov-warn-text)" }}>{Math.round(lat)} ms</span> : "—"}</td>
                      <td data-label="Outcome">
                        <span className={OUTCOME_CLS[String(c.outcome).toLowerCase()] || "ov-badge-neutral"} style={{ textTransform: "capitalize" }}>{c.outcome ? String(c.outcome).replace(/_/g, " ") : "—"}</span>
                      </td>
                      <td className="ov-mono" data-label="Cost">{costText(c)}</td>
                      <td className="ov-text-muted" data-label="When" style={{ whiteSpace: "nowrap" }}>{c.startedAt ? new Date(c.startedAt).toLocaleString() : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected?.agentName || "Call detail"}
        subtitle={selected ? `${MODES[selected.mode]?.label || selected.mode} · ${fmtDur(durationOf(selected))} · ${costText(selected)} · ${selected.startedAt ? new Date(selected.startedAt).toLocaleString() : ""}` : ""}
        actions={
          selected && (
            <button type="button" onClick={() => handleAnalyze(selected._id)} disabled={analyzingId === selected._id} className="ov-btn-primary ov-btn-sm">
              {analyzingId === selected._id ? <Loader2 className="ov-spin" /> : <Sparkles />}
              {analyzingId === selected._id ? "Analyzing…" : "Run AI analysis"}
            </button>
          )
        }
      >
        {selected && (
          <div className="flex flex-col gap-5">
            <Tabs tabs={DETAIL_TABS.map((t) => (t.id === "transcript" ? { ...t, count: transcript.length } : t.id === "data" ? { ...t, count: toolCalls.length } : t))} value={detailTab} onChange={setDetailTab} />

            <div key={detailTab} className="ov-animate-in flex flex-col gap-5">
              {detailTab === "overview" && (
                <>
                  <div className="ov-card-alt" style={{ padding: 16 }}>
                    <SectionTitle icon={AudioLines}>Recording</SectionTitle>
                    {selected.audioUrl ? (
                      <audio controls className="w-full" src={selected.audioUrl} />
                    ) : (
                      <div className="flex items-center gap-3 ov-text-muted" style={{ fontSize: 13 }}>
                        <span className="ov-wave idle">{[0, 1, 2, 3, 4].map((i) => <span key={i} />)}</span>
                        No recording stored for this call.
                      </div>
                    )}
                  </div>

                  <div className="ov-card-alt" style={{ padding: 16 }}>
                    <SectionTitle icon={Sparkles}>AI summary</SectionTitle>
                    {selected.summary ? <p style={{ fontSize: 13.5, lineHeight: 1.65 }}>{selected.summary}</p> : <p className="ov-text-muted" style={{ fontSize: 13 }}>No summary yet. Run AI analysis to generate one.</p>}
                    {selected.extracted && typeof selected.extracted === "object" && Object.keys(selected.extracted).length > 0 && (
                      <div style={{ marginTop: 14 }}>
                        <SectionTitle icon={ListChecks}>Extracted fields</SectionTitle>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" style={{ fontSize: 13 }}>
                          {Object.entries(selected.extracted).map(([k, v]) => (
                            <div key={k} className="flex justify-between gap-2" style={{ borderBottom: "1px solid var(--ov-border)", padding: "4px 0" }}>
                              <span className="ov-text-muted">{k.replace(/_/g, " ")}</span>
                              <b>{v === null || v === undefined ? "—" : v === true ? "Yes" : v === false ? "No" : String(v)}</b>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {(selected.endReason || selected.carrier?.hangupCause || selected.testCall) && (
                      <p className="ov-text-muted" style={{ fontSize: 12, marginTop: 10 }}>
                        {selected.testCall ? "Free test call. " : ""}{selected.endReason ? `Ended: ${String(selected.endReason).replace(/_/g, " ")}` : ""}{selected.agentVersion ? ` · agent v${selected.agentVersion}` : ""}
                      </p>
                    )}
                    {Array.isArray(selected.actionItems) && selected.actionItems.length > 0 && (
                      <div style={{ marginTop: 14 }}>
                        <SectionTitle icon={ListChecks}>Action items</SectionTitle>
                        <ul className="flex flex-col gap-2">
                          {selected.actionItems.map((item, i) => (
                            <li key={i} className="flex items-start gap-2" style={{ fontSize: 13.5 }}>
                              <span style={{ width: 6, height: 6, borderRadius: 999, background: "var(--ov-accent)", marginTop: 7, flexShrink: 0 }} />
                              {item}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <CallQaRubricCard qaResult={selected.qaResult} />
                    <CallLatencyBreakdownCard latency={selected.latency} turnLatencies={selected.turnLatencies} />
                  </div>

                  {hasEmail && (
                    <div className="ov-card-alt" style={{ padding: 16 }}>
                      <SectionTitle icon={Mail}>Follow-up email draft</SectionTitle>
                      {typeof email === "string" ? (
                        <p style={{ fontSize: 13.5, whiteSpace: "pre-wrap" }}>{email}</p>
                      ) : (
                        <div style={{ borderRadius: 12, border: "1px solid var(--ov-border)", background: "var(--ov-surface)", overflow: "hidden" }}>
                          <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--ov-border)", fontSize: 12.5 }}>
                            {email.to && (
                              <div>
                                <span className="ov-text-muted">To:</span> {email.to}
                              </div>
                            )}
                            <div style={{ fontWeight: 700 }}>
                              <span className="ov-text-muted" style={{ fontWeight: 400 }}>Subject:</span> {email.subject || "(no subject)"}
                            </div>
                          </div>
                          <p style={{ padding: 14, fontSize: 13.5, whiteSpace: "pre-wrap", lineHeight: 1.65 }}>{email.body}</p>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {detailTab === "transcript" &&
                (transcript.length === 0 ? (
                  <EmptyState icon={MessageSquareText} title="No transcript" text="This call has no recorded turns." />
                ) : (
                  <div className="flex flex-col gap-3">
                    {transcript.map((t, i) => {
                      const isUser = t.role === "user";
                      return (
                        <div key={i} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
                          <span className="ov-text-muted" style={{ fontSize: 11, fontWeight: 600, margin: "0 6px 4px" }}>
                            {roleLabel(t)}
                            {t.ts ? ` · ${new Date(t.ts).toLocaleTimeString()}` : ""}
                          </span>
                          <div className={`ov-chat-bubble ${isUser ? "user" : "agent"}`} style={{ animationDelay: `${Math.min(i, 12) * 0.03}s` }}>{t.text}</div>
                        </div>
                      );
                    })}
                  </div>
                ))}

              {detailTab === "data" && (
                <>
                  {(selected.voicemail?.detected || selected.transfer || selected.compliance || selected.handoffs?.length > 0 || selected.crmSync) && (
                    <div>
                      <SectionTitle icon={Code2}>Call events</SectionTitle>
                      <div className="flex flex-col gap-2" style={{ fontSize: 13 }}>
                        {selected.voicemail?.detected && (
                          <div className="ov-card-alt" style={{ padding: 12 }}>
                            <b>Answering machine detected</b>{" · "}
                            {selected.voicemail.left
                              ? `voicemail left (${({ recording: "your recording", agent_voice: "agent voice", carrier_tts: "carrier voice" })[selected.voicemail.via] || "message"})`
                              : selected.voicemail.action === "hangup" ? "hung up without a message" : "message not completed (call ended first)"}
                            {selected.voicemail.beep ? ` · beep: ${String(selected.voicemail.beep).replace(/_/g, " ")}` : ""}
                          </div>
                        )}
                        {selected.compliance && (
                          <div className="ov-card-alt" style={{ padding: 12 }}>
                            <b>Compliance</b>
                            {selected.compliance.disclosureRequired ? (selected.compliance.disclosureGiven ? " · required disclosure said" : " · required disclosure NOT said") : ""}
                            {selected.compliance.identityVerificationRequired ? (selected.extracted?.identity_verified === true ? " · identity verified" : selected.extracted?.identity_verified === false ? " · identity NOT verified" : " · identity check required") : ""}
                            {selected.compliance.recordingNotice ? " · recording notice given" : ""}
                            {selected.compliance.piiRedacted ? " · sensitive numbers redacted" : ""}
                            {selected.retentionPurgedAt ? " · transcript erased by retention policy" : selected.compliance.retentionDays ? ` · transcript kept ${selected.compliance.retentionDays} days` : ""}
                          </div>
                        )}
                        {selected.crmSync && (
                          <div className="ov-card-alt flex items-center justify-between gap-2" style={{ padding: 12 }}>
                            <div>
                              <b>HubSpot</b>{" · "}
                              {selected.crmSync.status === "synced"
                                ? `call logged${selected.crmSync.contactId ? (selected.crmSync.contactCreated ? " on a new contact" : " on the existing contact") : " (no phone or email to match a contact)"}`
                                : `not sent: ${selected.crmSync.error || "error"}`}
                            </div>
                            {selected.crmSync.status !== "synced" && (
                              <button type="button" className="ov-btn-ghost" onClick={async () => {
                                try { const d = await pushCallToCrm(selected._id); setSelected((x) => ({ ...x, crmSync: d.crmSync })); }
                                catch (e) { toast(errMsg(e, "Could not send to HubSpot"), "error"); }
                              }}>Retry</button>
                            )}
                          </div>
                        )}
                        {(selected.handoffs || []).map((h, i) => (
                          <div key={"h" + i}>
                            <b>Handoff</b> {h.fromName || "Agent"} → {h.toName || "specialist"}{h.label && h.label !== h.toName ? ` (${h.label})` : ""}
                            {h.summary ? <div className="ov-text-muted" style={{ marginTop: 4 }}>Context passed: {h.summary}</div> : null}
                          </div>
                        ))}
                        {selected.transfer && (
                          <div className="ov-card-alt" style={{ padding: 12 }}>
                            <b>{selected.transfer.mode === "warm" ? "Warm transfer" : "Transfer"}</b> to <span className="ov-mono">{selected.transfer.to}</span>{" · "}
                            {({ bridged: "connected to the human", dialing: "dialing", briefing: "briefing the human", no_answer: "human did not answer", failed: "failed", transferred: "handed off" })[selected.transfer.status] || selected.transfer.status}
                            {selected.transfer.fallback ? ` · fallback: ${String(selected.transfer.fallback).replace(/_/g, " ")}` : ""}
                            {selected.transfer.summary ? <div className="ov-text-muted" style={{ marginTop: 4 }}>Briefing: {selected.transfer.summary}</div> : null}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  <div>
                    <SectionTitle icon={Wrench}>Tool calls</SectionTitle>
                    {toolCalls.length === 0 ? (
                      <p className="ov-text-muted" style={{ fontSize: 13 }}>No tools were called.</p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {toolCalls.map((tc, i) => (
                          <div key={i} className="ov-card-alt" style={{ padding: 14 }}>
                            <div className="flex items-center justify-between gap-2" style={{ marginBottom: 8 }}>
                              <span className="ov-mono" style={{ fontWeight: 700, fontSize: 13 }}>{tc.name || "tool"}</span>
                              {tc.mode && <span className="ov-badge-neutral">{tc.mode}</span>}
                            </div>
                            <JsonBlock value={{ args: tc.args ?? tc.arguments ?? {}, result: tc.result }} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <SectionTitle icon={Code2}>Outcome JSON</SectionTitle>
                    {selected.outcomeJson != null ? <JsonBlock value={selected.outcomeJson} /> : <p className="ov-text-muted" style={{ fontSize: 13 }}>No structured outcome extracted.</p>}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
