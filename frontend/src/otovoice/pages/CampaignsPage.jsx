import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  Plus,
  Trash2,
  Play,
  Pause,
  OctagonX,
  RefreshCw,
  Download,
  Upload,
  Megaphone,
  Users,
  PhoneCall,
  CheckCircle2,
  CalendarCheck,
  Voicemail,
  PhoneMissed,
  XCircle,
  Ban,
  Clock,
  Loader2,
  X,
  FileSpreadsheet,
  Rocket,
  Bot,
  ListFilter,
} from "lucide-react";
import {
  listAgents,
  listCampaigns,
  createCampaign,
  getCampaign,
  deleteCampaign,
  importCampaignLeads,
  startCampaign,
  pauseCampaign,
  resumeCampaign,
  stopCampaign,
  markPhoneDnc,
  getCampaignExportUrl,
  otovoiceHttp as axiosInstance,
} from "../api";
import { PageHero, Card, EmptyState, SkeletonRows, Field, Switch, StatusBadge, useToasts, errMsg } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";

const STATS = [
  { key: "queued", label: "Queued", icon: Clock, color: "#94a3b8" },
  { key: "calling", label: "Calling", icon: PhoneCall, color: "#38bdf8" },
  { key: "completed", label: "Completed", icon: CheckCircle2, color: "#34d399" },
  { key: "booked", label: "Booked", icon: CalendarCheck, color: "#a78bfa" },
  { key: "voicemail", label: "Voicemail", icon: Voicemail, color: "#fbbf24" },
  { key: "no_answer", label: "No answer", icon: PhoneMissed, color: "#fb923c" },
  { key: "failed", label: "Failed", icon: XCircle, color: "#f87171" },
  { key: "dnc", label: "DNC", icon: Ban, color: "#ef4444" },
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LEAD_STATUSES = ["queued", "calling", "completed", "booked", "voicemail", "no_answer", "busy", "failed", "dnc"];
const MAP_FIELDS = [
  { key: "phone", label: "Phone" },
  { key: "firstName", label: "First name" },
  { key: "company", label: "Company" },
  { key: "email", label: "Email" },
  { key: "timezone", label: "Timezone" },
];

const idOf = (x) => x?._id || x?.id;

const initialForm = { name: "", agentId: "", startTime: "08:30", endTime: "19:30", daysOfWeek: [1, 2, 3, 4, 5], maxConcurrency: 1, maxAttempts: 2, delayMinutes: 240, simulateMode: true };

export default function CampaignsPage() {
  const navigate = useNavigate();
  const { testMode } = useOtoVoice();
  const [campaigns, setCampaigns] = useState([]);
  const [agents, setAgents] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState(initialForm);
  const [importFile, setImportFile] = useState(null);
  const [importText, setImportText] = useState("");
  const [mapping, setMapping] = useState({ phone: "", firstName: "", company: "", email: "", timezone: "" });
  const [importResult, setImportResult] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [toast, toastNode] = useToasts();
  const fileRef = useRef(null);

  const campaign = detail?.campaign || null;
  const stats = detail?.stats || {};
  const leads = Array.isArray(detail?.leads) ? detail.leads : [];

  const loadList = useCallback(async () => {
    try {
      const [camps, ags] = await Promise.all([listCampaigns(), listAgents()]);
      setCampaigns(camps);
      setAgents(ags);
      setSelectedId((cur) => cur || idOf(camps[0]) || null);
      if (!camps.length) setShowCreate(true);
    } catch (e) {
      toast(errMsg(e, "Failed to load campaigns"), "error");
    } finally {
      setListLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const fetchDetail = useCallback(async (id, silent) => {
    if (!id) return;
    if (!silent) setDetailLoading(true);
    try {
      setDetail(await getCampaign(id));
    } catch (e) {
      if (!silent) toast(errMsg(e), "error");
    } finally {
      if (!silent) setDetailLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    setDetail(null);
    setImportResult(null);
    fetchDetail(selectedId);
  }, [selectedId, fetchDetail]);

  useEffect(() => {
    if (campaign?.status !== "running") return undefined;
    const t = setInterval(() => fetchDetail(selectedId, true), 4000);
    return () => clearInterval(t);
  }, [campaign?.status, selectedId, fetchDetail]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!form.name.trim() || !form.agentId) return toast("Name and agent are required", "error");
    setBusy(true);
    try {
      const created = await createCampaign({
        name: form.name.trim(),
        agentId: form.agentId,
        callingWindow: { startTime: form.startTime, endTime: form.endTime, daysOfWeek: form.daysOfWeek },
        maxConcurrency: Number(form.maxConcurrency),
        retryConfig: { maxAttempts: Number(form.maxAttempts), delayMinutes: Number(form.delayMinutes) },
        simulateMode: form.simulateMode,
      });
      toast("Campaign created");
      setForm(initialForm);
      setShowCreate(false);
      await loadList();
      if (idOf(created)) setSelectedId(idOf(created));
    } catch (err) {
      toast(errMsg(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Delete this campaign and all of its leads?")) return;
    try {
      await deleteCampaign(id);
      toast("Campaign deleted");
      if (selectedId === id) setSelectedId(null);
      await loadList();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const handleControl = async (action) => {
    if (action === "stop" && !window.confirm("Emergency stop? All in-flight calls will be marked failed.")) return;
    setBusy(true);
    try {
      const fn = { start: startCampaign, pause: pauseCampaign, resume: resumeCampaign, stop: stopCampaign }[action];
      const res = await fn(selectedId);
      setDetail((d) => ({ ...(d || {}), campaign: res.campaign || d?.campaign, stats: res.stats || d?.stats }));
      setCampaigns((list) => list.map((c) => (idOf(c) === selectedId ? { ...c, status: res.campaign?.status || c.status } : c)));
      toast(`Campaign ${action === "stop" ? "stopped" : action === "start" ? "started" : action + "d"}`);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async () => {
    try {
      const res = await axiosInstance.get(getCampaignExportUrl(selectedId), { responseType: "blob" });
      const href = URL.createObjectURL(res.data);
      const a = document.createElement("a");
      a.href = href;
      a.download = `${(campaign?.name || "campaign").replace(/[^\w-]+/g, "_")}-leads.csv`;
      a.click();
      URL.revokeObjectURL(href);
    } catch (e) {
      toast(errMsg(e, "Export failed"), "error");
    }
  };

  const handleImport = async (e) => {
    e.preventDefault();
    if (!importFile && !importText.trim()) return toast("Choose a CSV file or paste CSV text", "error");
    const cleanMapping = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v.trim()));
    setBusy(true);
    try {
      const result = await importCampaignLeads(selectedId, importFile ? { file: importFile, mapping: cleanMapping } : { rawCsv: importText, mapping: cleanMapping });
      setImportResult(result);
      setImportFile(null);
      setImportText("");
      toast(`${result.imported ?? 0} leads imported`);
      await fetchDetail(selectedId, true);
      loadList();
    } catch (err) {
      toast(errMsg(err, "Import failed"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleMarkDnc = async (phone) => {
    if (!window.confirm(`Mark ${phone} as Do Not Call?`)) return;
    try {
      await markPhoneDnc(phone);
      toast(`${phone} marked DNC`);
      await fetchDetail(selectedId, true);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const toggleDay = (d) => setForm((f) => ({ ...f, daysOfWeek: f.daysOfWeek.includes(d) ? f.daysOfWeek.filter((x) => x !== d) : [...f.daysOfWeek, d].sort() }));

  const filteredLeads = leads.filter((l) => statusFilter === "all" || l.status === statusFilter);
  const total = stats.total || 0;
  const done = total - (stats.queued || 0) - (stats.calling || 0);
  const progress = total ? Math.round((done / total) * 100) : 0;

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero
        art="campaigns"
        eyebrow="Outbound automation"
        eyebrowIcon={Rocket}
        title="Launch AI calling campaigns in minutes"
        subtitle="Import a lead list, pick an agent, set calling hours and let OTO Voice dial, qualify and book for you."
        actions={
          <button type="button" className="ov-btn-primary ov-btn-lg" onClick={() => setShowCreate(true)}>
            <Plus /> New campaign
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-6 items-start">
        <div className="flex flex-col gap-4">
          {showCreate && (
            <Card
              title="New campaign"
              icon={Megaphone}
              className="ov-animate-in"
              actions={
                campaigns.length > 0 && (
                  <button type="button" className="ov-icon-btn" style={{ width: 30, height: 30 }} onClick={() => setShowCreate(false)} aria-label="Close">
                    <X />
                  </button>
                )
              }
            >
              {agents.length === 0 && !listLoading ? (
                <EmptyState icon={Bot} title="Create an agent first" text="Campaigns need an AI agent to make the calls." action={<button type="button" className="ov-btn-primary ov-btn-sm" onClick={() => navigate("/otovoice/agents")}><Plus /> Create agent</button>} />
              ) : (
                <form onSubmit={handleCreate} className="flex flex-col gap-3">
                  <Field label="Campaign name">
                    <input className="ov-input" placeholder="e.g. Q1 demo outreach" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  </Field>
                  <Field label="Agent">
                    <select className="ov-select" value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })}>
                      <option value="">Select an agent</option>
                      {agents.map((a) => (
                        <option key={idOf(a)} value={idOf(a)}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Start">
                      <input className="ov-input" type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
                    </Field>
                    <Field label="End">
                      <input className="ov-input" type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
                    </Field>
                  </div>
                  <div>
                    <span className="ov-label">Calling days</span>
                    <div className="flex gap-1">
                      {DAYS.map((d, i) => {
                        const on = form.daysOfWeek.includes(i);
                        return (
                          <button
                            key={d}
                            type="button"
                            onClick={() => toggleDay(i)}
                            style={{
                              flex: 1,
                              padding: "7px 0",
                              fontSize: 11.5,
                              fontWeight: 700,
                              borderRadius: 8,
                              border: `1px solid ${on ? "transparent" : "var(--ov-border)"}`,
                              background: on ? "var(--ov-brand-gradient)" : "var(--ov-surface-alt)",
                              color: on ? "#fff" : "var(--ov-text-muted)",
                              cursor: "pointer",
                              transition: "all .2s",
                            }}
                          >
                            {d.slice(0, 2)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <Field label="Concurrency">
                      <select className="ov-select" value={form.maxConcurrency} onChange={(e) => setForm({ ...form, maxConcurrency: e.target.value })}>
                        <option value={1}>1</option>
                        <option value={2}>2</option>
                      </select>
                    </Field>
                    <Field label="Attempts">
                      <input className="ov-input" type="number" min={0} max={5} value={form.maxAttempts} onChange={(e) => setForm({ ...form, maxAttempts: e.target.value })} />
                    </Field>
                    <Field label="Retry (min)">
                      <input className="ov-input" type="number" min={0} value={form.delayMinutes} onChange={(e) => setForm({ ...form, delayMinutes: e.target.value })} />
                    </Field>
                  </div>
                  <div className="ov-card-alt flex items-center justify-between gap-3" style={{ padding: 12 }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>Simulation mode</div>
                      <div className="ov-text-muted" style={{ fontSize: 12 }}>Dry-run without placing real calls</div>
                    </div>
                    <Switch checked={form.simulateMode} onChange={(v) => setForm({ ...form, simulateMode: v })} label="Simulation mode" />
                  </div>
                  <button className="ov-btn-primary" type="submit" disabled={busy}>
                    {busy ? <Loader2 className="ov-spin" /> : <Plus />} Create campaign
                  </button>
                </form>
              )}
            </Card>
          )}

          <Card title="Campaigns" subtitle={`${campaigns.length} total`} icon={ListFilter}>
            {listLoading ? (
              <SkeletonRows rows={3} height={62} />
            ) : campaigns.length === 0 ? (
              <EmptyState icon={Megaphone} title="No campaigns yet" text="Create your first campaign to start dialing." />
            ) : (
              <ul className="flex flex-col gap-2 ov-stagger">
                {campaigns.map((c) => {
                  const id = idOf(c);
                  const active = id === selectedId;
                  const cTotal = c.stats?.total || 0;
                  const cDone = cTotal - (c.stats?.queued || 0) - (c.stats?.calling || 0);
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(id)}
                        className="ov-card-alt w-full text-left group"
                        style={{ padding: 12, borderColor: active ? "var(--ov-accent)" : undefined, boxShadow: active ? "var(--ov-glow)" : undefined, transition: "all .2s" }}
                      >
                        <div className="flex items-center gap-2">
                          <div className="flex-1 min-w-0 truncate" style={{ fontWeight: 600, fontSize: 13.5 }}>{c.name}</div>
                          <StatusBadge status={c.status} />
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDelete(id);
                            }}
                            className="ov-icon-btn opacity-0 group-hover:opacity-100"
                            style={{ width: 26, height: 26, color: "var(--ov-danger-text)" }}
                            aria-label="Delete campaign"
                          >
                            <Trash2 />
                          </span>
                        </div>
                        <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 4 }}>
                          {cTotal} leads · {cDone} processed
                        </div>
                        <div className="ov-progress" style={{ marginTop: 8, height: 4 }}>
                          <span style={{ width: `${cTotal ? (cDone / cTotal) * 100 : 0}%` }} />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-6 min-w-0">
          {!selectedId ? (
            <div className="ov-card">
              <EmptyState icon={Megaphone} title="Select a campaign" text="Pick a campaign to manage leads, monitor progress and control dialing." />
            </div>
          ) : detailLoading && !campaign ? (
            <div className="ov-card" style={{ padding: 20 }}>
              <SkeletonRows rows={5} />
            </div>
          ) : campaign ? (
            <>
              <div className="ov-card" style={{ padding: 20 }}>
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4 min-w-0">
                    <span className="ov-icon-tile lg">
                      <Megaphone />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span style={{ fontWeight: 800, fontSize: 19, letterSpacing: "-0.02em" }}>{campaign.name}</span>
                        <StatusBadge status={campaign.status} />
                        {campaign.simulateMode && <span className="ov-badge-info">Simulation</span>}
                        {!campaign.simulateMode && testMode && <span className="ov-badge-warn">Test mode</span>}
                      </div>
                      <div className="ov-text-muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                        {agents.find((a) => idOf(a) === String(campaign.agentId))?.name || "Agent"} · {campaign.callingWindow?.startTime}–{campaign.callingWindow?.endTime} ·{" "}
                        {(campaign.callingWindow?.daysOfWeek || []).map((d) => DAYS[d]).join(", ")}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {campaign.status === "draft" && (
                      <button type="button" className="ov-btn-primary" disabled={busy || !total} onClick={() => handleControl("start")} title={!total ? "Import leads first" : undefined}>
                        <Play /> Start
                      </button>
                    )}
                    {campaign.status === "running" && (
                      <button type="button" className="ov-btn-secondary" disabled={busy} onClick={() => handleControl("pause")}>
                        <Pause /> Pause
                      </button>
                    )}
                    {campaign.status === "paused" && (
                      <button type="button" className="ov-btn-primary" disabled={busy} onClick={() => handleControl("resume")}>
                        <Play /> Resume
                      </button>
                    )}
                    {(campaign.status === "running" || campaign.status === "paused") && (
                      <button type="button" className="ov-btn-danger" disabled={busy} onClick={() => handleControl("stop")}>
                        <OctagonX /> Stop
                      </button>
                    )}
                    <button type="button" className="ov-icon-btn" onClick={() => fetchDetail(selectedId)} title="Refresh" aria-label="Refresh">
                      <RefreshCw className={detailLoading ? "ov-spin" : ""} />
                    </button>
                    <button type="button" className="ov-icon-btn" onClick={handleExport} title="Export CSV" aria-label="Export CSV">
                      <Download />
                    </button>
                  </div>
                </div>
                <div style={{ marginTop: 18 }}>
                  <div className="flex items-center justify-between" style={{ fontSize: 12.5, marginBottom: 6 }}>
                    <span className="ov-text-muted">
                      {campaign.status === "running" && <span className="ov-wave" style={{ height: 12, marginRight: 8, verticalAlign: "middle" }}>{[0, 1, 2, 3, 4].map((i) => <span key={i} />)}</span>}
                      {done} of {total} leads processed
                    </span>
                    <span style={{ fontWeight: 700 }}>{progress}%</span>
                  </div>
                  <div className="ov-progress" style={{ height: 8 }}>
                    <span style={{ width: `${progress}%` }} />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 2xl:grid-cols-8 gap-3 ov-stagger">
                {STATS.map((s) => {
                  const Icon = s.icon;
                  return (
                    <div key={s.key} className="ov-stat" style={{ padding: 14, "--ov-stat-glow": s.color }}>
                      <div className="flex items-center gap-2">
                        <Icon size={15} color={s.color} />
                        <span className="ov-text-muted" style={{ fontSize: 11.5, fontWeight: 600 }}>{s.label}</span>
                      </div>
                      <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, fontVariantNumeric: "tabular-nums" }}>{stats[s.key] ?? 0}</div>
                    </div>
                  );
                })}
              </div>

              <Card title="Import leads" subtitle="CSV with a phone column. Optional: name, company, email, timezone." icon={FileSpreadsheet}>
                <form onSubmit={handleImport} className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div
                      onClick={() => fileRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const f = e.dataTransfer.files?.[0];
                        if (f) setImportFile(f);
                      }}
                      className="flex flex-col items-center justify-center text-center cursor-pointer"
                      style={{ padding: 24, borderRadius: 14, border: "2px dashed var(--ov-border-strong)", background: importFile ? "var(--ov-accent-soft)" : "var(--ov-surface-alt)", transition: "all .2s" }}
                    >
                      <FileSpreadsheet size={28} className="ov-accent" />
                      <div style={{ fontWeight: 600, marginTop: 10, fontSize: 13.5 }}>{importFile ? importFile.name : "Drop CSV or click to upload"}</div>
                      <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 2 }}>Up to 5 MB</div>
                      {importFile && (
                        <button
                          type="button"
                          className="ov-btn-ghost ov-btn-sm"
                          style={{ marginTop: 6 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setImportFile(null);
                          }}
                        >
                          <X /> Remove
                        </button>
                      )}
                      <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => setImportFile(e.target.files?.[0] || null)} />
                    </div>
                    <textarea className="ov-textarea ov-mono" disabled={Boolean(importFile)} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={"phone,firstName,company\n+15551234567,Jane,Acme"} style={{ fontSize: 12.5, minHeight: 140 }} />
                  </div>
                  <details>
                    <summary className="ov-text-muted" style={{ fontSize: 12.5, cursor: "pointer", fontWeight: 600 }}>Custom column mapping (optional)</summary>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3" style={{ marginTop: 10 }}>
                      {MAP_FIELDS.map((f) => (
                        <Field key={f.key} label={f.label}>
                          <input className="ov-input" placeholder="auto" value={mapping[f.key]} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })} />
                        </Field>
                      ))}
                    </div>
                  </details>
                  <div className="flex flex-wrap items-center gap-3">
                    <button className="ov-btn-primary" type="submit" disabled={busy || (!importFile && !importText.trim())}>
                      {busy ? <Loader2 className="ov-spin" /> : <Upload />} Import leads
                    </button>
                    {importResult && (
                      <div className="flex flex-wrap gap-2 ov-animate-in">
                        <span className="ov-badge-live">{importResult.imported ?? 0} imported</span>
                        <span className="ov-badge-neutral">{importResult.duplicatesRemoved ?? 0} duplicates</span>
                        <span className="ov-badge-warn">{importResult.skippedInvalid ?? 0} invalid</span>
                        <span className="ov-badge-danger">{importResult.dncSkipped ?? 0} DNC</span>
                      </div>
                    )}
                  </div>
                </form>
              </Card>

              <Card
                title="Leads"
                subtitle={`Showing ${filteredLeads.length} of ${leads.length}${leads.length >= 200 ? " (latest 200)" : ""}`}
                icon={Users}
                actions={
                  <select className="ov-select" style={{ width: 170 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    <option value="all">All statuses</option>
                    {LEAD_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s.replace("_", " ")}
                      </option>
                    ))}
                  </select>
                }
              >
                {filteredLeads.length === 0 ? (
                  <EmptyState icon={Users} title={leads.length ? "No leads match this filter" : "No leads yet"} text={leads.length ? "Try a different status." : "Import a CSV above to add leads."} />
                ) : (
                  <div className="ov-table-wrap ov-scroll ov-stack-sm" style={{ maxHeight: 520 }}>
                    <table className="ov-table">
                      <thead>
                        <tr>
                          <th>Phone</th>
                          <th>Name</th>
                          <th>Company</th>
                          <th>Timezone</th>
                          <th>Status</th>
                          <th>Attempts</th>
                          <th>Outcome</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {filteredLeads.map((l) => (
                          <tr key={idOf(l) || l.phone}>
                            <td className="ov-mono ov-stack-wide" data-label="Phone" style={{ fontWeight: 600 }}>{l.phone}</td>
                            <td data-label="Name">{[l.firstName, l.lastName].filter(Boolean).join(" ") || "—"}</td>
                            <td data-label="Company">{l.company || "—"}</td>
                            <td className="ov-text-muted" data-label="Timezone">{l.timezone || "—"}</td>
                            <td data-label="Status">
                              <StatusBadge status={l.status} />
                            </td>
                            <td className="ov-mono" data-label="Attempts">{l.attempts ?? 0}</td>
                            <td data-label="Outcome" style={{ textTransform: "capitalize" }}>{l.outcome || "—"}</td>
                            <td style={{ textAlign: "right" }} className="ov-stack-actions">
                              {l.status !== "dnc" && (
                                <button type="button" className="ov-btn-ghost ov-btn-sm" style={{ color: "var(--ov-danger-text)" }} onClick={() => handleMarkDnc(l.phone)}>
                                  <Ban /> DNC
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
