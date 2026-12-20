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
          <span className="flex-1 text-xs text-gray-500 truncate">{maskSecret(value)}</span>
          <button
            onClick={() => setShow(true)}
            className="text-xs text-gray-400 hover:text-gray-600 underline"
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
          className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-gray-50"
        />
      )}
      {value && (
        <button
          onClick={() => setShow(false)}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-opacity"
        >
          {show ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      )}
    </div>
  );
};

const Badge = ({ status }) => {
  const styles = {
    Connected: 'bg-green-100 text-green-800 border border-green-200',
    'Not Configured': 'bg-yellow-100 text-yellow-800 border border-yellow-200',
    'Coming Soon': 'bg-gray-100 text-gray-600 border border-gray-200',
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${styles[status] || styles['Not Configured']}`}>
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
        // Backend reports server env presence as booleans; fall back to masked key fields.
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
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex flex-col items-center gap-2">
          <div className="h-8 w-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm text-gray-600">Loading connectors…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-6">
      <div className="max-w-7xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900">Connectors</h1>
          <p className="text-gray-600">Manage integrations, BYOK AI providers, and encrypted secrets.</p>
        </div>

        {!((envMissing.groq || envMissing.encryption) === false) && (
          <div className="mb-4 flex flex-wrap gap-2">
            {envMissing.groq && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-100 text-amber-800 text-xs font-medium border border-amber-200">
                <ShieldAlert size={14} /> Missing server env: GROQ_API_KEY
              </span>
            )}
            {envMissing.encryption && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-100 text-amber-800 text-xs font-medium border border-amber-200">
                <ShieldAlert size={14} /> Missing server env: OTOVOICE_ENCRYPTION_KEY
              </span>
            )}
          </div>
        )}

        {gcalStatus === 'connected' && (
          <div className="mb-4 px-4 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium">
            Google Calendar connected via OAuth! Live availability, booking, and rescheduling are now active.
          </div>
        )}
        <div className="mb-4">
          <button
            type="button"
            onClick={handleConnectGoogleCalendar}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium shadow-sm"
          >
            Connect Google Calendar (OAuth)
          </button>
        </div>

        <div className="mb-8">
          <h2 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <ShieldAlert size={18} /> Provider Stack
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {(Array.isArray(providers) ? providers : []).map((p) => (
              <div key={p.name || p.provider} className="bg-white border border-gray-200 rounded-xl p-5">
                <div className="flex justify-between items-start mb-2">
                  <h3 className="font-semibold text-gray-900">{p.name}</h3>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                      p.status === "live"
                        ? "bg-green-100 text-green-800 border border-green-200"
                        : p.status === "missing_key"
                        ? "bg-yellow-100 text-yellow-800 border border-yellow-200"
                        : "bg-gray-100 text-gray-600 border border-gray-200"
                    }`}
                  >
                    {p.status === "live" ? "live" : p.status === "missing_key" ? "Missing Key" : "Mock"}
                  </span>
                </div>
                <p className="text-xs text-gray-500 mb-1">Provider: {p.provider}</p>
                <p className="text-xs text-gray-500">
                  {p.keyStatus === "NOT_REQUIRED"
                    ? "No key required"
                    : `${p.keyVar} ${p.keyStatus}`}
                </p>
              </div>
            ))}
          </div>
        </div>

        <section className="mb-8">
          <h2 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Calendar size={18} /> Section 1 — Connectors
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">

            {/* Google Calendar */}
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Calendar className="h-5 w-5 text-blue-600" />
                  <h3 className="font-semibold text-gray-900">Google Calendar</h3>
                </div>
                <Badge status={config.googleCalendar.connected ? 'Connected' : 'Not Configured'} />
              </div>
              <p className="text-xs text-gray-500 mb-3">Encrypted OAuth JSON / token</p>
              <SecretInput
                value={config.googleCalendar.oauthToken}
                onChange={(v) => setField('googleCalendar.oauthToken', v)}
                placeholder="Paste OAuth JSON…"
              />
              <div className="mt-4 space-y-2">
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={config.googleCalendar.checkAvailability}
                    onChange={(e) => setField('googleCalendar.checkAvailability', e.target.checked)}
                    className="rounded bg-gray-50 border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  Check Availability
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={config.googleCalendar.bookSlot}
                    onChange={(e) => setField('googleCalendar.bookSlot', e.target.checked)}
                    className="rounded bg-gray-50 border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  Book Slot
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={config.googleCalendar.reschedule}
                    onChange={(e) => setField('googleCalendar.reschedule', e.target.checked)}
                    className="rounded bg-gray-50 border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  Reschedule
                </label>
              </div>
            </div>

            {/* Email Confirmations */}
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Mail className="h-5 w-5 text-blue-600" />
                  <h3 className="font-semibold text-gray-900">Email Confirmations</h3>
                </div>
                <Badge status={config.email.configured ? 'Connected' : 'Not Configured'} />
              </div>
              <div className="flex gap-2 mb-3">
                <button
                  onClick={() => setField('email.mode', 'smtp')}
                  className={`px-3 py-1.5 text-sm rounded-md border ${
                    config.email.mode === 'smtp'
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  SMTP
                </button>
                <button
                  onClick={() => setField('email.mode', 'gmail_oauth')}
                  className={`px-3 py-1.5 text-sm rounded-md border ${
                    config.email.mode === 'gmail_oauth'
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  Gmail OAuth
                </button>
              </div>
              <input
                type="email"
                value={config.email.fromAddress}
                onChange={(e) => setField('email.fromAddress', e.target.value)}
                placeholder="from@yourdomain.com"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 mb-3"
              />
              <SecretInput
                value={config.email.credentials}
                onChange={(v) => setField('email.credentials', v)}
                placeholder="Encrypted SMTP / OAuth credentials…"
              />
            </div>

            {/* SMS / 10DLC */}
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-5 w-5 text-blue-600" />
                  <h3 className="font-semibold text-gray-900">SMS / 10DLC Follow-up</h3>
                </div>
                <Badge status="Coming Soon" />
              </div>
              <div className="flex items-center justify-between text-sm text-gray-700">
                <span>Enable SMS follow-up</span>
                <button disabled className="w-12 h-6 rounded-full bg-gray-200 after:w-5 after:h-5 after:bg-white after:rounded-full after:mt-0.5 after:ml-0.5 after:transition after:content-[''] cursor-not-allowed opacity-50" />
              </div>
              <p className="mt-2 text-xs text-gray-400">10DLC registration coming soon.</p>
            </div>

            {/* Custom Webhook / CRM */}
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Link className="h-5 w-5 text-blue-600" />
                  <h3 className="font-semibold text-gray-900">Custom Webhook / CRM</h3>
                </div>
                <Badge status={config.webhook.configured ? 'Connected' : 'Not Configured'} />
              </div>
              <input
                type="url"
                value={config.webhook.url}
                onChange={(e) => setField('webhook.url', e.target.value)}
                placeholder="https://hooks.example.com/crm"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 mb-3"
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
          <h2 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Brain size={18} /> Section 2 — Admin / BYOK AI Provider Switches
          </h2>
          <p className="text-sm text-gray-600 mb-4">Switch providers at runtime without redeploy. Secrets are encrypted and never revealed in plain text.</p>
          <div className="space-y-4">

            {/* Live Conversation LLM */}
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold text-gray-900 flex items-center gap-2">
                  <Mic size={16} /> Live Conversation LLM
                </span>
              </div>
              <select
                value={config.ai.liveLLM.provider}
                onChange={(e) => setField('ai.liveLLM.provider', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-gray-50 mb-3"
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
                    className="px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <input
                    type="text"
                    value={config.ai.liveLLM.model}
                    onChange={(e) => setField('ai.liveLLM.model', e.target.value)}
                    placeholder="Model ID"
                    className="px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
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
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold text-gray-900 flex items-center gap-2">
                  <Brain size={16} /> Post-Call / Reasoning LLM
                </span>
              </div>
              <select
                value={config.ai.reasoningLLM.provider}
                onChange={(e) => setField('ai.reasoningLLM.provider', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-gray-50 mb-3"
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
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold text-gray-900 flex items-center gap-2">
                  <Mic size={16} /> Speech-to-Text
                </span>
              </div>
              <select
                value={config.ai.stt.provider}
                onChange={(e) => setField('ai.stt.provider', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-gray-50 mb-3"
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
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <span className="font-semibold text-gray-900 flex items-center gap-2">
                  <Volume2 size={16} /> Text-to-Speech
                </span>
              </div>
              <select
                value={config.ai.tts.provider}
                onChange={(e) => setField('ai.tts.provider', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-gray-50 mb-3"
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
            className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-blue-600 text-white rounded-lg font-semibold hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed transition"
          >
            <Save size={18} /> {saving ? 'Saving…' : 'Save Configuration'}
          </button>
        </form>

        {toasts.map((t) => (
          <div
            key={t.id}
            className={`fixed top-5 right-5 px-4 py-3 rounded-lg shadow-lg text-sm font-medium flex items-center gap-2 z-50 border ${
              t.type === 'success'
                ? 'bg-green-900 text-green-100 border-green-700'
                : 'bg-red-900 text-red-100 border-red-700'
            }`}
          >
            {t.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
