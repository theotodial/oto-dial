import WebhooksAndApiKeysPanel from '../components/WebhooksAndApiKeysPanel';
import { useState, useEffect, useCallback } from 'react';
import {
  ShieldAlert,
  Calendar,
  Mail,
  Smartphone,
  Link,
  Brain,
  Mic,
  Volume2,
  Save,
  ChevronDown,
  Eye,
  EyeOff,
  CheckCircle,
  AlertCircle,
} from 'lucide-react';
import { asObject, getIntegrations, updateIntegrations, getGoogleCalendarAuthUrl, getProviderStatus } from '../api';

const PROVIDERS = {
  liveLLM: [
    { label: 'Groq GPT-OSS 20B', value: 'groq_gpt_oss_20b' },
    { label: 'NVIDIA Nemotron 3 Ultra', value: 'nvidia_nemotron_3_ultra' },
    { label: 'Custom OpenAI Compatible', value: 'custom_openai_compatible' },
  ],
  reasoningLLM: [
    { label: 'NVIDIA Nemotron 3 Ultra', value: 'nvidia_nemotron_3_ultra' },
    { label: 'Groq GPT-OSS 120B', value: 'groq_gpt_oss_120b' },
  ],
  stt: [
    { label: 'Groq Whisper Turbo', value: 'groq_whisper_turbo' },
    { label: 'Local Faster Whisper', value: 'local_faster_whisper' },
    { label: 'Deepgram BYOK', value: 'deepgram_byok' },
  ],
  tts: [
    { label: 'Edge TTS', value: 'edge_tts' },
    { label: 'Kokoro Local', value: 'kokoro_local' },
    { label: 'ElevenLabs BYOK', value: 'elevenlabs_byok' },
  ],
};

const initialConfig = () => ({
  googleCalendar: {
    connected: false,
    oauthToken: '',
    checkAvailability: true,
    bookSlot: false,
    reschedule: false,
  },
  email: { mode: 'smtp', fromAddress: '', credentials: '', configured: false },
  sms: { enabled: false, comingSoon: true },
  webhook: { url: '', secret: '', configured: false },
  ai: {
    liveLLM: { provider: 'groq_gpt_oss_20b', apiKey: '', baseUrl: '', model: '' },
    reasoningLLM: { provider: 'nvidia_nemotron_3_ultra', apiKey: '' },
    stt: { provider: 'groq_whisper_turbo', apiKey: '' },
    tts: { provider: 'edge_tts', apiKey: '' },
  },
});

const maskSecret = (value) => {
  if (!value) return '';
  return '••••••••' + value.slice(-4);
};

const SecretInput = ({ value, onChange, placeholder = 'Encrypted value' }) => {
  const [show, setShow] = useState(false);
  return (
    <div className="relative w-full">
      {!show && value ? (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-xs truncate" style={{ color: 'var(--ov-text-muted)' }}>
            {maskSecret(value)}
          </span>
          <button
            onClick={() => setShow(true)}
            className="ov-btn-ghost"
            style={{ color: 'var(--ov-text-muted)', fontSize: '0.75rem', padding: '0.125rem 0.5rem' }}
          >
            Reveal
          </button>
        </div>
      ) : (
        <input
          type={show ? 'text' : 'password'}
          value={show ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={show ? placeholder : ''}
          className="ov-input"
          style={{
            color: 'var(--ov-text)',
            backgroundColor: 'var(--ov-input-bg)',
            borderColor: 'var(--ov-input-border)',
          }}
        />
      )}
      {value && (
        <button
          onClick={() => setShow(false)}
          className="ov-btn-ghost"
          style={{
            position: 'absolute',
            right: '0.75rem',
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'var(--ov-text-muted)',
            padding: '0.125rem',
          }}
        >
          {show ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      )}
    </div>
  );
};

const Badge = ({ status }) => {
  const cls =
    status === 'Connected'
      ? 'ov-badge-live'
      : status === 'Not Configured'
        ? 'ov-badge-neutral'
        : status === 'Coming Soon'
          ? 'ov-badge-info'
          : 'ov-badge-neutral';
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${cls}`}>
      {status}
    </span>
  );
};

export default function ConnectorsPage() {
  const [config, setConfig] = useState(initialConfig());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [envMissing, setEnvMissing] = useState({ groq: false, encryption: false });
  const [providers, setProviders] = useState([]);
  const [toasts, setToasts] = useState([]);

  const addToast = useCallback((msg, type = 'success') => {
    const id = Date.now();
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3000);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await getIntegrations();
        if (cancelled) return;
        const data = res?.data ?? res ?? {};
        const env = asObject(data.env ?? data);
        setEnvMissing({
          groq: typeof env.hasGroqEnv === 'boolean' ? !env.hasGroqEnv : !env.GROQ_API_KEY,
          encryption: typeof env.hasEncryptionKey === 'boolean' ? !env.hasEncryptionKey : !env.OTOVOICE_ENCRYPTION_KEY,
        });
        setConfig((prev) => ({
          ...prev,
          ...(data.integrations ?? data),
        }));
      } catch (err) {
        console.error(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await getProviderStatus();
        if (cancelled) return;
        setProviders(data?.providers ?? []);
      } catch (err) {
        console.error(err);
        setProviders([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const setField = useCallback((path, val) => {
    setConfig((prev) => {
      const [top, sub] = path.split('.');
      if (!sub) return { ...prev, [top]: val };
      return { ...prev, [top]: { ...prev[top], [sub]: val } };
    });
  }, []);

  const gcalStatus = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('gcal') : null;

  const handleConnectGoogleCalendar = async () => {
    try {
      const res = await getGoogleCalendarAuthUrl();
      if (res?.ok && res?.url) {
        window.location.href = res.url;
      } else {
        addToast('Set GOOGLE_CALENDAR_CLIENT_ID & GOOGLE_CALENDAR_CLIENT_SECRET in backend .env first.', 'error');
      }
    } catch {
      addToast('Could not initiate Google Calendar OAuth', 'error');
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateIntegrations(config);
      addToast('Configuration saved successfully', 'success');
    } catch (err) {
      addToast('Failed to save configuration', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: 'var(--ov-bg)' }}>
        <div className="flex flex-col items-center gap-2">
          <div className="h-8 w-8 border-4 border-t-transparent rounded-full animate-spin" style={{ borderColor: 'var(--ov-accent)' }} />
          <p className="text-sm" style={{ color: 'var(--ov-text-soft)' }}>Loading connectors…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen p-4 md:p-6" style={{ backgroundColor: 'var(--ov-bg)', color: 'var(--ov-text)' }}>
      <div className="max-w-7xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold" style={{ color: 'var(--ov-text)' }}>Connectors</h1>
          <p className="text-sm" style={{ color: 'var(--ov-text-soft)' }}>Manage integrations, BYOK AI providers, and encrypted secrets.</p>
        </div>

        {!((envMissing.groq || envMissing.encryption) === false) && (
          <div className="mb-4 flex flex-wrap gap-2">
            {envMissing.groq && (
              <span className="ov-badge-warn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border">
                <ShieldAlert size={14} /> Missing server env: GROQ_API_KEY
              </span>
            )}
            {envMissing.encryption && (
              <span className="ov-badge-warn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border">
                <ShieldAlert size={14} /> Missing server env: OTOVOICE_ENCRYPTION_KEY
              </span>
            )}
          </div>
        )}

        {gcalStatus === 'connected' && (
          <div className="mb-4 px-4 py-2.5 rounded-lg text-sm font-medium border" style={{
            backgroundColor: 'var(--ov-info-bg)',
            color: 'var(--ov-info-text)',
            borderColor: 'var(--ov-border)',
          }}>
            Google Calendar connected via OAuth! Live availability, booking, and rescheduling are now active.
          </div>
        )}
        <div className="mb-4">
          <button
            type="button"
            onClick={handleConnectGoogleCalendar}
            className="ov-btn-primary inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium"
          >
            Connect Google Calendar (OAuth)
          </button>
        </div>

        <div className="mb-8">
          <h2 className="text-lg font-semibold mb-4 flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
            <ShieldAlert size={18} style={{ color: 'var(--ov-accent)' }} /> Provider Stack
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {(Array.isArray(providers) ? providers : []).map((p) => (
              <div key={p.name || p.provider} className="ov-card">
                <div className="flex justify-between items-start mb-2">
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>{p.name}</h3>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                      p.status === 'live'
                        ? 'ov-badge-live'
                        : p.status === 'missing_key'
                          ? 'ov-badge-warn'
                          : 'ov-badge-neutral'
                    }`}
                  >
                    {p.status === 'live' ? 'live' : p.status === 'missing_key' ? 'Missing Key' : 'Mock'}
                  </span>
                </div>
                <p className="text-xs mb-1" style={{ color: 'var(--ov-text-muted)' }}>Provider: {p.provider}</p>
                <p className="text-xs" style={{ color: 'var(--ov-text-muted)' }}>
                  {p.keyStatus === 'NOT_REQUIRED'
                    ? 'No key required'
                    : `${p.keyVar} ${p.keyStatus}`}
                </p>
              </div>
            ))}
          </div>
        </div>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-4 flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
            <Calendar size={18} style={{ color: 'var(--ov-accent)' }} /> Section 1 — Connectors
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">

            {/* Google Calendar */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Calendar className="h-5 w-5" style={{ color: 'var(--ov-accent)' }} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>Google Calendar</h3>
                </div>
                <Badge status={config.googleCalendar.connected ? 'Connected' : 'Not Configured'} />
              </div>
              <p className="text-xs mb-3" style={{ color: 'var(--ov-text-muted)' }}>Encrypted OAuth JSON / token</p>
              <SecretInput
                value={config.googleCalendar.oauthToken}
                onChange={(v) => setField('googleCalendar.oauthToken', v)}
                placeholder="Paste OAuth JSON…"
              />
              <div className="mt-4 space-y-2">
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none" style={{ color: 'var(--ov-text-soft)' }}>
                  <input
                    type="checkbox"
                    checked={config.googleCalendar.checkAvailability}
                    onChange={(e) => setField('googleCalendar.checkAvailability', e.target.checked)}
                    className="rounded" style={{ accentColor: 'var(--ov-accent)' }}
                  />
                  Check Availability
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none" style={{ color: 'var(--ov-text-soft)' }}>
                  <input
                    type="checkbox"
                    checked={config.googleCalendar.bookSlot}
                    onChange={(e) => setField('googleCalendar.bookSlot', e.target.checked)}
                    className="rounded" style={{ accentColor: 'var(--ov-accent)' }}
                  />
                  Book Slot
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer select-none" style={{ color: 'var(--ov-text-soft)' }}>
                  <input
                    type="checkbox"
                    checked={config.googleCalendar.reschedule}
                    onChange={(e) => setField('googleCalendar.reschedule', e.target.checked)}
                    className="rounded" style={{ accentColor: 'var(--ov-accent)' }}
                  />
                  Reschedule
                </label>
              </div>
            </div>

            {/* Email Confirmations */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Mail className="h-5 w-5" style={{ color: 'var(--ov-accent)' }} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>Email Confirmations</h3>
                </div>
                <Badge status={config.email.configured ? 'Connected' : 'Not Configured'} />
              </div>
              <div className="flex gap-2 mb-3">
                <button
                  onClick={() => setField('email.mode', 'smtp')}
                  className={`ov-btn-secondary px-3 py-1.5 text-sm rounded-md border ${config.email.mode === 'smtp' ? 'ov-btn-primary' : 'ov-btn-ghost'}`}
                >
                  SMTP
                </button>
                <button
                  onClick={() => setField('email.mode', 'gmail_oauth')}
                  className={`ov-btn-secondary px-3 py-1.5 text-sm rounded-md border ${config.email.mode === 'gmail_oauth' ? 'ov-btn-primary' : 'ov-btn-ghost'}`}
                >
                  Gmail OAuth
                </button>
              </div>
              <input
                type="email"
                value={config.email.fromAddress}
                onChange={(e) => setField('email.fromAddress', e.target.value)}
                placeholder="from@yourdomain.com"
                className="ov-input w-full px-3 py-2 text-sm mb-3"
              />
              <SecretInput
                value={config.email.credentials}
                onChange={(v) => setField('email.credentials', v)}
                placeholder="Encrypted SMTP / OAuth credentials…"
              />
            </div>

            {/* SMS / 10DLC */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-5 w-5" style={{ color: 'var(--ov-accent)' }} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>SMS / 10DLC Follow-up</h3>
                </div>
                <Badge status="Coming Soon" />
              </div>
              <div className="flex items-center justify-between text-sm" style={{ color: 'var(--ov-text-soft)' }}>
                <span>Enable SMS follow-up</span>
                <button disabled className="w-12 h-6 rounded-full" style={{ backgroundColor: 'var(--ov-surface-hover)', color: 'var(--ov-text-muted)', cursor: 'not-allowed', opacity: 0.5 }} />
              </div>
              <p className="mt-2 text-xs" style={{ color: 'var(--ov-text-muted)' }}>10DLC registration coming soon.</p>
            </div>

            {/* Custom Webhook / CRM */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Link className="h-5 w-5" style={{ color: 'var(--ov-accent)' }} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>Custom Webhook / CRM</h3>
                </div>
                <Badge status={config.webhook.configured ? 'Connected' : 'Not Configured'} />
              </div>
              <input
                type="url"
                value={config.webhook.url}
                onChange={(e) => setField('webhook.url', e.target.value)}
                placeholder="https://hooks.example.com/crm"
                className="ov-input w-full px-3 py-2 text-sm mb-3"
              />
              <SecretInput
                value={config.webhook.secret}
                onChange={(v) => setField('webhook.secret', v)}
                placeholder="Encrypted webhook secret…"
              />
            </div>

          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-4 flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
            <Brain size={18} style={{ color: 'var(--ov-accent)' }} /> Section 2 — Admin / BYOK AI Provider Switches
          </h2>
          <p className="text-sm mb-4" style={{ color: 'var(--ov-text-soft)' }}>Switch providers at runtime without redeploy. Secrets are encrypted and never revealed in plain text.</p>
          <div className="space-y-4">

            {/* Live Conversation LLM */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
                  <Mic size={16} style={{ color: 'var(--ov-accent)' }} /> Live Conversation LLM
                </span>
              </div>
              <select
                value={config.ai.liveLLM.provider}
                onChange={(e) => setField('ai.liveLLM.provider', e.target.value)}
                className="ov-select w-full px-3 py-2 text-sm mb-3"
              >
                {PROVIDERS.liveLLM.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              {config.ai.liveLLM.provider === 'custom_openai_compatible' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
                  <input
                    type="url"
                    value={config.ai.liveLLM.baseUrl}
                    onChange={(e) => setField('ai.liveLLM.baseUrl', e.target.value)}
                    placeholder="Base URL"
                    className="ov-input px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    value={config.ai.liveLLM.model}
                    onChange={(e) => setField('ai.liveLLM.model', e.target.value)}
                    placeholder="Model ID"
                    className="ov-input px-3 py-2 text-sm"
                  />
                </div>
              )}
              <SecretInput
                value={config.ai.liveLLM.apiKey}
                onChange={(v) => setField('ai.liveLLM.apiKey', v)}
                placeholder="API Key"
              />
            </div>

            {/* Post-Call / Reasoning LLM */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
                  <Brain size={16} style={{ color: 'var(--ov-accent)' }} /> Post-Call / Reasoning LLM
                </span>
              </div>
              <select
                value={config.ai.reasoningLLM.provider}
                onChange={(e) => setField('ai.reasoningLLM.provider', e.target.value)}
                className="ov-select w-full px-3 py-2 text-sm mb-3"
              >
                {PROVIDERS.reasoningLLM.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <SecretInput
                value={config.ai.reasoningLLM.apiKey}
                onChange={(v) => setField('ai.reasoningLLM.apiKey', v)}
                placeholder="API Key"
              />
            </div>

            {/* STT */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
                  <Mic size={16} style={{ color: 'var(--ov-accent)' }} /> Speech-to-Text
                </span>
              </div>
              <select
                value={config.ai.stt.provider}
                onChange={(e) => setField('ai.stt.provider', e.target.value)}
                className="ov-select w-full px-3 py-2 text-sm mb-3"
              >
                {PROVIDERS.stt.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <SecretInput
                value={config.ai.stt.apiKey}
                onChange={(v) => setField('ai.stt.apiKey', v)}
                placeholder="API Key"
              />
            </div>

            {/* TTS */}
            <div className="ov-card">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold flex items-center gap-2" style={{ color: 'var(--ov-text)' }}>
                  <Volume2 size={16} style={{ color: 'var(--ov-accent)' }} /> Text-to-Speech
                </span>
              </div>
              <select
                value={config.ai.tts.provider}
                onChange={(e) => setField('ai.tts.provider', e.target.value)}
                className="ov-select w-full px-3 py-2 text-sm mb-3"
              >
                {PROVIDERS.tts.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <SecretInput
                value={config.ai.tts.apiKey}
                onChange={(v) => setField('ai.tts.apiKey', v)}
                placeholder="API Key"
              />
            </div>

          </div>
        </section>

        <form onSubmit={handleSave} className="mt-8">
          <button
            type="submit"
            disabled={saving}
            className="ov-btn-primary w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg font-semibold"
          >
            <Save size={18} /> {saving ? 'Saving…' : 'Save Configuration'}
          </button>
        </form>

        {toasts.map((t) => (
          <div
            key={t.id}
            className="fixed top-5 right-5 px-4 py-3 rounded-lg shadow-lg text-sm font-medium flex items-center gap-2 z-50 border"
            style={{
              backgroundColor: t.type === 'success' ? 'var(--ov-success-bg)' : 'var(--ov-danger-bg)',
              color: t.type === 'success' ? 'var(--ov-success-text)' : 'var(--ov-danger-text)',
              borderColor: 'var(--ov-border)',
            }}
          >
            {t.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
            {t.msg}
          </div>
        ))}
      </div>
          <div style={{ marginTop: '1.5rem' }}><WebhooksAndApiKeysPanel /></div>
    </div>
  );
}
