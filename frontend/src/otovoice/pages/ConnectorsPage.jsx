import { useState, useEffect, useMemo } from "react";
import { CalendarDays, Mail, MessageSquareText, Webhook, Brain, Mic, Volume2, Save, Eye, EyeOff, PlugZap, Cpu, ShieldAlert, ExternalLink, KeyRound, Loader2, Sparkles, Code2, FileSpreadsheet } from "lucide-react";
import WebhooksAndApiKeysPanel from "../components/WebhooksAndApiKeysPanel";
import HubspotCard from "../components/HubspotCard";
import { getIntegrations, updateIntegrations, getGoogleCalendarAuthUrl } from "../api";
import { PageHero, Card, SkeletonRows, Field, Switch, Tabs, useToasts, errMsg } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";

const PROVIDER_OPTIONS = {
  liveLlm: [
    { label: "Groq · GPT-OSS 120B (default) · 20B fallback", value: "groq_gpt_oss_20b" },
    { label: "NVIDIA · Nemotron 3 Ultra", value: "nvidia_nemotron_3_ultra" },
    { label: "Custom OpenAI-compatible", value: "custom_openai_compatible" },
  ],
  postCallLlm: [
    { label: "NVIDIA · Nemotron 3 Ultra", value: "nvidia_nemotron_3_ultra" },
    { label: "Groq · GPT-OSS 120B", value: "groq_gpt_oss_120b" },
  ],
  stt: [
    { label: "Groq · Whisper Turbo", value: "groq_whisper_turbo" },
    { label: "Local · Faster Whisper", value: "local_faster_whisper" },
    { label: "Deepgram (BYOK)", value: "deepgram_byok" },
  ],
  tts: [
    { label: "Deepgram Aura-2 · default", value: "deepgram" },
    { label: "Cartesia Sonic · expressive emotion", value: "cartesia", requires: "hasCartesiaEnv" },
    { label: "Microsoft Edge TTS · automatic fallback", value: "edge_tts" },
    { label: "Kokoro-82M · local, optional", value: "kokoro_local" },
    { label: "Google Chirp 3 HD · optional free tier", value: "google_chirp3_hd" },
    { label: "ElevenLabs (BYOK)", value: "elevenlabs_byok" },
  ],
};

const ROLES = [
  { role: "liveLlm", title: "Live conversation LLM", text: "Generates replies in real time during calls.", icon: Brain },
  { role: "postCallLlm", title: "Post-call reasoning LLM", text: "Summaries, QA scoring and outcome extraction.", icon: Sparkles },
  { role: "stt", title: "Speech-to-text", text: "Transcribes the caller as they speak.", icon: Mic },
  { role: "tts", title: "Text-to-speech", text: "Gives your agent its voice.", icon: Volume2 },
];

const KEYLESS = new Set(["edge_tts", "kokoro_local", "local_faster_whisper"]);

const emptyState = () => ({
  connectors: {
    googleCalendar: { status: "not_configured", checkAvailability: true, bookSlot: true, reschedule: false },
    email: { status: "not_configured", mode: "smtp", fromAddress: "", credentials: "" },
    sms10dlc: { status: "coming_soon", enabled: false },
    webhook: { status: "not_configured", url: "", secret: "" },
    googleSheets: { status: "not_configured", spreadsheetId: "", csvUrl: "", range: "Sheet1", gid: "0", appendEnabled: true },
  },
  providers: {
    liveLlm: { provider: "groq_gpt_oss_20b", model: "", baseUrl: "", apiKey: "" },
    postCallLlm: { provider: "nvidia_nemotron_3_ultra", apiKey: "" },
    stt: { provider: "groq_whisper_turbo", apiKey: "" },
    tts: { provider: "deepgram", apiKey: "" },
  },
});

function mergeServer(server) {
  const base = emptyState();
  for (const k of Object.keys(base.connectors)) base.connectors[k] = { ...base.connectors[k], ...(server?.connectors?.[k] || {}) };
  for (const k of Object.keys(base.providers)) base.providers[k] = { ...base.providers[k], ...(server?.providers?.[k] || {}), apiKey: "" };
  return base;
}

function SecretInput({ value, onChange, placeholder, configured }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <KeyRound size={15} className="ov-text-muted" style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)" }} />
      <input
        type={show ? "text" : "password"}
        className="ov-input ov-mono"
        style={{ paddingLeft: 36, paddingRight: 40, fontSize: 12.5 }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={configured ? "•••••••• saved · type to replace" : placeholder}
        autoComplete="new-password"
      />
      <button type="button" onClick={() => setShow((s) => !s)} className="ov-text-muted" style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: 0, cursor: "pointer", padding: 4 }} aria-label={show ? "Hide" : "Show"}>
        {show ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
}

function ConnStatus({ status, hasSecret }) {
  const s = status === "connected" || hasSecret ? "connected" : status;
  if (s === "connected") return <span className="ov-badge-live"><span className="ov-dot ov-dot-pulse" />Connected</span>;
  if (s === "coming_soon") return <span className="ov-badge-info">Coming soon</span>;
  return <span className="ov-badge-neutral">Not configured</span>;
}

const TABS = [
  { id: "ai", label: "AI providers", icon: Cpu },
  { id: "connectors", label: "Connectors", icon: PlugZap },
  { id: "developer", label: "Webhooks & API", icon: Code2 },
];

export default function ConnectorsPage() {
  const { status, refreshStatus } = useOtoVoice();
  const [tab, setTab] = useState("ai");
  const [state, setState] = useState(emptyState);
  const [server, setServer] = useState(null);
  const [env, setEnv] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState({});
  const [toast, toastNode] = useToasts();

  useEffect(() => {
    getIntegrations()
      .then((res) => {
        setServer(res);
        setState(mergeServer(res));
        setEnv({ groq: res.hasGroqEnv, nvidia: res.hasNvidiaEnv, encryption: res.hasEncryptionKey });
      })
      .catch((e) => toast(errMsg(e, "Failed to load connectors"), "error"))
      .finally(() => setLoading(false));
  }, [toast]);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get("gcal");
    if (p === "connected") {
      toast("Google Calendar connected");
      setTab("connectors");
    }
  }, [toast]);

  const set = (section, key, field, value) => {
    setState((prev) => ({ ...prev, [section]: { ...prev[section], [key]: { ...prev[section][key], [field]: value } } }));
    setDirty((d) => ({ ...d, [`${section}.${key}.${field}`]: true }));
  };

  const providerStatus = useMemo(() => Object.fromEntries((status?.providers || []).map((p) => [p.role, p])), [status]);

  const buildPayload = () => {
    const payload = { connectors: {}, providers: {} };
    for (const path of Object.keys(dirty)) {
      const [section, key, field] = path.split(".");
      payload[section][key] = payload[section][key] || {};
      payload[section][key][field] = state[section][key][field];
    }
    return payload;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await updateIntegrations(buildPayload());
      setServer(res);
      setState(mergeServer(res));
      setDirty({});
      refreshStatus();
      toast("Configuration saved");
    } catch (e) {
      toast(errMsg(e, "Failed to save configuration"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleConnectGoogle = async () => {
    try {
      const res = await getGoogleCalendarAuthUrl();
      if (res?.ok && res?.url) window.location.href = res.url;
      else toast("Set GOOGLE_CALENDAR_CLIENT_ID and GOOGLE_CALENDAR_CLIENT_SECRET on the server first.", "error");
    } catch (e) {
      toast(errMsg(e, "Could not start Google OAuth"), "error");
    }
  };

  const dirtyCount = Object.keys(dirty).length;
  const c = state.connectors;
  const sc = server?.connectors || {};

  return (
    <div className="flex flex-col gap-6" style={{ paddingBottom: dirtyCount ? 80 : 0 }}>
      {toastNode}
      <PageHero art="connectors" eyebrow="Integrations" eyebrowIcon={PlugZap} title="Plug in your AI stack and business tools" subtitle="Swap LLM, speech and voice providers without redeploying, connect calendars and email, and push call data to your CRM. Secrets are encrypted at rest." />

      {(env.groq === false || env.encryption === false) && (
        <div className="ov-card flex items-start gap-3 ov-animate-in" style={{ padding: 16, borderColor: "var(--ov-warn-border)" }}>
          <span className="ov-icon-tile" style={{ color: "var(--ov-warn-text)", background: "var(--ov-warn-bg)" }}>
            <ShieldAlert />
          </span>
          <div style={{ fontSize: 13, lineHeight: 1.6 }}>
            <div style={{ fontWeight: 700 }}>Server configuration needed</div>
            <div className="ov-text-muted">
              {env.groq === false && (
                <>
                  <span className="ov-kbd">GROQ_API_KEY</span> is not set: live LLM and Whisper run in sandbox mode unless you add your own key below.{" "}
                </>
              )}
              {env.encryption === false && (
                <>
                  <span className="ov-kbd">OTOVOICE_ENCRYPTION_KEY</span> is not set: a derived fallback key is being used.
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <Tabs tabs={TABS} value={tab} onChange={setTab} />

      <div key={tab} className="ov-animate-in">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <SkeletonRows rows={4} height={120} />
            <SkeletonRows rows={4} height={120} />
          </div>
        ) : tab === "ai" ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 ov-stagger">
            {ROLES.map(({ role, title, text, icon: Icon }) => {
              const p = state.providers[role];
              const live = providerStatus[role];
              const keyless = KEYLESS.has(p.provider);
              const hasKey = server?.providers?.[role]?.hasApiKey;
              const st = live?.status;
              return (
                <Card
                  key={role}
                  title={title}
                  subtitle={text}
                  icon={Icon}
                  className="ov-card-hover"
                  actions={
                    <span className={st === "live" ? "ov-badge-live" : st === "mock" ? "ov-badge-info" : "ov-badge-warn"}>
                      <span className={`ov-dot ${st === "live" ? "ov-dot-pulse" : ""}`} />
                      {st === "live" ? (live.byok ? "Live · your key" : "Live") : st === "mock" ? "Sandbox" : "Needs key"}
                    </span>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <Field label="Provider">
                      <select className="ov-select" value={p.provider} onChange={(e) => set("providers", role, "provider", e.target.value)}>
                        {PROVIDER_OPTIONS[role].filter((o) => !o.requires || server?.[o.requires] || o.value === p.provider).map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    {role === "liveLlm" && p.provider === "custom_openai_compatible" && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 ov-animate-in">
                        <Field label="Base URL">
                          <input className="ov-input" type="url" placeholder="https://api.example.com/v1" value={p.baseUrl || ""} onChange={(e) => set("providers", role, "baseUrl", e.target.value)} />
                        </Field>
                        <Field label="Model">
                          <input className="ov-input" placeholder="model-id" value={p.model || ""} onChange={(e) => set("providers", role, "model", e.target.value)} />
                        </Field>
                      </div>
                    )}
                    {p.provider === "cartesia" ? null : keyless ? (
                      <div className="ov-card-alt ov-text-muted" style={{ padding: "10px 12px", fontSize: 12.5 }}>
                        {p.provider === "kokoro_local"
                          ? "No API key. Kokoro only runs if the local service is already up. Otherwise calls fall back to Edge TTS."
                          : "No API key required for this provider."}
                      </div>
                    ) : (
                      <Field label="API key" help={live?.keyVar && !hasKey ? `Falls back to the server's ${live.keyVar} when empty.` : undefined}>
                        <SecretInput value={p.apiKey} onChange={(v) => set("providers", role, "apiKey", v)} placeholder="Paste your API key" configured={hasKey} />
                      </Field>
                    )}
                    {role === "tts" && p.provider === "cartesia" && (
                      <div className="ov-card-alt ov-text-muted" style={{ padding: "10px 12px", fontSize: 12.5 }}>Uses CARTESIA_API_KEY on the server. Live calls speak with a Cartesia Sonic voice (warm female or male, matched to each agent) with real emotion, sighs and laughter. Pick a specific Cartesia voice and its emotion (sympathetic, warm, friendly, calm…) per agent in Agents → Voice &amp; audio. If Cartesia fails, the call switches to Aura-2 automatically.</div>
                    )}
                    {role === "liveLlm" && p.provider === "groq_gpt_oss_20b" && (
                      <div className="ov-card-alt ov-text-muted" style={{ padding: "10px 12px", fontSize: 12.5 }}>The streaming engine uses GPT-OSS 120B for live calls (fewer invented answers) and falls back to 20B automatically. Each agent can switch to 20B in Agents → Voice &amp; audio → Live model.</div>
                    )}
                    {role === "tts" && p.provider === "deepgram" && (
                      <div className="ov-card-alt ov-text-muted" style={{ padding: "10px 12px", fontSize: 12.5 }}>Uses DEEPGRAM_API_KEY on the server, or the key saved here. Default voice is Aura-2 Thalia. If Deepgram is missing or errors, calls fall back to Edge TTS.</div>
                    )}
                    {role === "tts" && p.provider === "google_chirp3_hd" && (
                      <div className="ov-card-alt ov-text-muted" style={{ padding: "10px 12px", fontSize: 12.5 }}>Uses GOOGLE_TTS_API_KEY on the server, or the key saved here. The free tier is about 1 million characters a month. Missing key falls back to Edge TTS.</div>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        ) : tab === "connectors" ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 ov-stagger">
            <Card title="Google Calendar" subtitle="Check availability and book meetings during calls" icon={CalendarDays} className="ov-card-hover" actions={<ConnStatus status={sc.googleCalendar?.status} />}>
              <div className="flex flex-col gap-3">
                <button type="button" className="ov-btn-secondary" onClick={handleConnectGoogle}>
                  <ExternalLink /> {sc.googleCalendar?.status === "connected" ? "Reconnect Google account" : "Connect with Google"}
                </button>
                {[
                  ["checkAvailability", "Check availability", "Agent can look up free slots"],
                  ["bookSlot", "Book appointments", "Agent can create calendar events"],
                  ["reschedule", "Reschedule", "Agent can move existing events"],
                ].map(([field, label, hint]) => (
                  <div key={field} className="ov-card-alt flex items-center justify-between gap-3" style={{ padding: "10px 12px" }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{label}</div>
                      <div className="ov-text-muted" style={{ fontSize: 12 }}>{hint}</div>
                    </div>
                    <Switch checked={c.googleCalendar[field]} onChange={(v) => set("connectors", "googleCalendar", field, v)} label={label} />
                  </div>
                ))}
              </div>
            </Card>

            <Card title="Google Sheets" subtitle="Read live rows during calls and append a result after every call" icon={FileSpreadsheet} className="ov-card-hover" actions={<ConnStatus status={sc.googleSheets?.status} />}>
              <div className="flex flex-col gap-3">
                <Field label="Sheet ID" help="The long ID from the Google Sheets URL.">
                  <input className="ov-input ov-mono" value={c.googleSheets?.spreadsheetId || ""} onChange={(e) => set("connectors", "googleSheets", "spreadsheetId", e.target.value)} placeholder="1abc...xyz" />
                </Field>
                <Field label="CSV URL fallback" help="Use a published CSV URL if the Sheet is not shared with the Google account.">
                  <input className="ov-input ov-mono" value={c.googleSheets?.csvUrl || ""} onChange={(e) => set("connectors", "googleSheets", "csvUrl", e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/.../export?format=csv" />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Range">
                    <input className="ov-input" value={c.googleSheets?.range || "Sheet1"} onChange={(e) => set("connectors", "googleSheets", "range", e.target.value)} />
                  </Field>
                  <Field label="CSV gid">
                    <input className="ov-input" value={c.googleSheets?.gid || "0"} onChange={(e) => set("connectors", "googleSheets", "gid", e.target.value)} />
                  </Field>
                </div>
                <div className="ov-card-alt flex items-center justify-between gap-3" style={{ padding: "10px 12px" }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>Append after every call</div>
                    <div className="ov-text-muted" style={{ fontSize: 12 }}>timestamp, name, phone, email, outcome, summary, booked_time</div>
                  </div>
                  <Switch checked={c.googleSheets?.appendEnabled !== false} onChange={(v) => set("connectors", "googleSheets", "appendEnabled", v)} label="Append after every call" />
                </div>
                <p className="ov-text-muted" style={{ fontSize: 12 }}>Reconnect Google Calendar after this update so the account also grants Sheets access for live reads and appends.</p>
              </div>
            </Card>

            <Card title="Email confirmations" subtitle="Send follow-ups and booking confirmations" icon={Mail} className="ov-card-hover" actions={<ConnStatus status={sc.email?.status} hasSecret={sc.email?.hasSecret} />}>
              <div className="flex flex-col gap-3">
                <div className="ov-segmented" style={{ width: "100%" }}>
                  {[
                    ["smtp", "SMTP"],
                    ["gmail_oauth", "Gmail OAuth"],
                  ].map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={c.email.mode === id} onClick={() => set("connectors", "email", "mode", id)}>
                      {label}
                    </button>
                  ))}
                </div>
                <Field label="From address">
                  <input className="ov-input" type="email" placeholder="hello@yourdomain.com" value={c.email.fromAddress || ""} onChange={(e) => set("connectors", "email", "fromAddress", e.target.value)} />
                </Field>
                <Field label={c.email.mode === "smtp" ? "SMTP credentials" : "OAuth credentials"} help={c.email.mode === "smtp" ? "e.g. smtp://user:pass@smtp.host:587" : "Paste the OAuth client JSON."}>
                  <SecretInput value={c.email.credentials || ""} onChange={(v) => set("connectors", "email", "credentials", v)} placeholder="Encrypted on save" configured={sc.email?.hasSecret} />
                </Field>
              </div>
            </Card>

            <HubspotCard />

            <Card title="CRM webhook" subtitle="Legacy per-call webhook endpoint" icon={Webhook} className="ov-card-hover" actions={<ConnStatus status={sc.webhook?.status} hasSecret={sc.webhook?.hasSecret} />}>
              <div className="flex flex-col gap-3">
                <Field label="Endpoint URL">
                  <input className="ov-input" type="url" placeholder="https://hooks.example.com/crm" value={c.webhook.url || ""} onChange={(e) => set("connectors", "webhook", "url", e.target.value)} />
                </Field>
                <Field label="Secret">
                  <SecretInput value={c.webhook.secret || ""} onChange={(v) => set("connectors", "webhook", "secret", v)} placeholder="Shared secret" configured={sc.webhook?.hasSecret} />
                </Field>
                <p className="ov-text-muted" style={{ fontSize: 12 }}>For signed events with delivery logs, use the Webhooks & API tab.</p>
              </div>
            </Card>

            <Card title="SMS follow-up (10DLC)" subtitle="Text recaps and reminders after calls" icon={MessageSquareText} actions={<ConnStatus status="coming_soon" />}>
              <div className="ov-card-alt flex items-center justify-between gap-3" style={{ padding: "12px 14px", opacity: 0.6 }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>Enable SMS follow-up</div>
                  <div className="ov-text-muted" style={{ fontSize: 12 }}>10DLC registration is coming soon.</div>
                </div>
                <Switch checked={false} disabled label="SMS follow-up" />
              </div>
            </Card>
          </div>
        ) : (
          <WebhooksAndApiKeysPanel />
        )}
      </div>

      {dirtyCount > 0 && tab !== "developer" && (
        <div className="ov-animate-in" style={{ position: "sticky", bottom: 16, zIndex: 20 }}>
          <div className="ov-card flex flex-wrap items-center justify-between gap-3" style={{ padding: "12px 16px", boxShadow: "var(--ov-shadow-lg)", borderColor: "var(--ov-accent)" }}>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>
              {dirtyCount} unsaved change{dirtyCount > 1 ? "s" : ""}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className="ov-btn-ghost"
                onClick={() => {
                  setState(mergeServer(server));
                  setDirty({});
                }}
              >
                Discard
              </button>
              <button type="button" className="ov-btn-primary" onClick={handleSave} disabled={saving}>
                {saving ? <Loader2 className="ov-spin" /> : <Save />} Save changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
