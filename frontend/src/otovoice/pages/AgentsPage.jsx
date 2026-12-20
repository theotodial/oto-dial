import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  List, Plus, Trash2, Copy, Play, Settings, User, Phone, Mic, Volume2,
  Mail, Calendar, Link, AlertCircle, CheckCircle, Info,
} from 'lucide-react';
import {
  listAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  duplicateAgent,
  getVoices,
  previewVoice,
} from '../api';

const LANGUAGES = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'es-ES', label: 'Spanish (ES)' },
  { code: 'fr-FR', label: 'French (FR)' },
  { code: 'de-DE', label: 'German (DE)' },
];

const CALL_TYPES = [
  { value: 'appointment_setter', label: 'Appointment Setter' },
  { value: 'inbound', label: 'Inbound' },
  { value: 'outbound', label: 'Outbound' },
  { value: 'support', label: 'Support' },
  { value: 'custom', label: 'Custom' },
];

const VARIABLES = ['{{first_name}}', '{{company}}', '{{date_time}}', '{{timezone}}'];

const getAgentId = (a) => a?._id || a?.id;

const initialForm = () => ({
  name: '',
  description: '',
  callType: 'custom',
  language: 'en-US',
  voice: '',
  firstMessage: '',
  systemPrompt: '',
  silenceThresholdMs: 500,
  bargeIn: true,
  maxDurationMinutes: 5,
  amdEnabled: false,
  comfortNoise: false,
  active: true,
  tools: { calendar: true, email: true },
  postCall: { autoAnalyze: true, sendFollowUpEmail: false, webhookUrl: '' },
});

const PRESETS = {
  appointment_setter: {
    callType: 'appointment_setter',
    name: 'Appointment Setter',
    firstMessage: 'Hi! I can help you schedule an appointment. What works best for you?',
    systemPrompt: 'You are a friendly appointment-setting assistant. Help {{first_name}} book a time at {{company}}. Collect name, phone, preferred date/time, and confirm the booking.',
  },
  outbound: {
    callType: 'outbound',
    name: 'Outbound Cold Caller',
    firstMessage: 'Hello {{first_name}}, this is a quick call from {{company}}. Do you have a minute?',
    systemPrompt: 'You are an outbound sales agent calling {{first_name}} at {{company}}. Introduce the value proposition briefly, qualify interest, and book a follow-up.',
  },
  inbound: {
    callType: 'inbound',
    name: 'Inbound Receptionist',
    firstMessage: 'Thanks for calling {{company}}, this is {{first_name}}. How can I help you today?',
    systemPrompt: 'You are an inbound receptionist for {{company}}. Greet callers warmly, answer common questions, and route or take messages as needed.',
  },
};

export default function AgentsPage() {
  const navigate = useNavigate();
  const [agents, setAgents] = useState([]);
  const [voices, setVoices] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [isCreating, setIsCreating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);
  const [statusType, setStatusType] = useState('info');
  const [form, setForm] = useState(initialForm());
  const [formErrors, setFormErrors] = useState({});

  const showStatus = useCallback((msg, type = 'info') => {
    setStatus(msg);
    setStatusType(type);
    setTimeout(() => setStatus(null), 5000);
  }, []);

  useEffect(() => {
    loadAgents();
    loadVoices();
  }, []);

  const loadAgents = async () => {
    try {
      setLoading(true);
      const res = await listAgents();
      setAgents(Array.isArray(res) ? res : []);
    } catch {
      setError('Failed to load agents');
    } finally {
      setLoading(false);
    }
  };

  const loadVoices = async () => {
    try {
      const res = await getVoices();
      setVoices(Array.isArray(res) ? res : []);
    } catch {
      setError('Failed to load voices');
    }
  };

  const selectAgent = (agent) => {
    setSelectedId(getAgentId(agent));
    setIsCreating(false);
    setForm({
      name: agent.name ?? '',
      description: agent.description ?? '',
      callType: agent.callType ?? 'custom',
      language: agent.language ?? 'en-US',
      voice: agent.voice ?? '',
      firstMessage: agent.firstMessage ?? '',
      systemPrompt: agent.systemPrompt ?? '',
      silenceThresholdMs: agent.silenceThresholdMs ?? 500,
      bargeIn: agent.bargeIn ?? true,
      maxDurationMinutes: agent.maxDurationMinutes ?? 5,
      amdEnabled: agent.amdEnabled ?? false,
      comfortNoise: agent.comfortNoise ?? false,
      active: agent.active ?? true,
      tools: agent.tools ?? { calendar: true, email: true },
      postCall: agent.postCall ?? { autoAnalyze: true, sendFollowUpEmail: false, webhookUrl: '' },
    });
    setFormErrors({});
  };

  const newAgent = () => {
    setSelectedId(null);
    setIsCreating(true);
    setForm(initialForm());
    setFormErrors({});
    setStatus(null);
  };

  const handleChange = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (formErrors[key]) setFormErrors((prev) => ({ ...prev, [key]: '' }));
  };

  const handleNestedChange = (section, key, value) => {
    setForm((prev) => ({
      ...prev,
      [section]: { ...prev[section], [key]: value },
    }));
  };

  const insertVariable = (variable) => {
    setForm((prev) => ({
      ...prev,
      systemPrompt: prev.systemPrompt ? `${prev.systemPrompt} ${variable}` : variable,
    }));
  };

  const applyPreset = (type) => {
    const p = PRESETS[type];
    if (!p) return;
    setForm((prev) => ({ ...prev, ...p }));
  };

  const validate = () => {
    const errs = {};
    if (!form.name.trim()) errs.name = 'Name is required';
    if (form.silenceThresholdMs < 100 || form.silenceThresholdMs > 3000) {
      errs.silenceThresholdMs = 'Must be between 100 and 3000 ms';
    }
    if (form.maxDurationMinutes < 1 || form.maxDurationMinutes > 60) {
      errs.maxDurationMinutes = 'Must be between 1 and 60 minutes';
    }
    setFormErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const saveAgent = async (e) => {
    e.preventDefault();
    if (!validate()) return;
    try {
      setLoading(true);
      if (selectedId) {
        await updateAgent(selectedId, form);
        showStatus('Agent updated', 'success');
      } else {
        const created = await createAgent(form);
        await loadAgents();
        setSelectedId(getAgentId(created));
        setIsCreating(false);
        showStatus('Agent created', 'success');
      }
    } catch {
      setError('Failed to save agent');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this agent?')) return;
    try {
      await deleteAgent(id);
      await loadAgents();
      if (selectedId === id) {
        setSelectedId(null);
        setIsCreating(false);
      }
    } catch {
      setError('Failed to delete agent');
    }
  };

  const handleDuplicate = async (id) => {
    try {
      const created = await duplicateAgent(id);
      await loadAgents();
      setSelectedId(getAgentId(created));
      setIsCreating(false);
      showStatus('Agent duplicated', 'success');
    } catch {
      setError('Failed to duplicate agent');
    }
  };

  const handlePreview = useCallback(async () => {
    if (!form.voice) return;
    try {
      const res = await previewVoice({ voiceId: form.voice, text: form.firstMessage || 'Hello' });
      const b64 = res?.audioBase64 ?? res?.audio_base64;
      if (b64) {
        const audio = new Audio(`data:audio/mp3;base64,${b64}`);
        audio.play();
      } else {
        throw new Error('no audio');
      }
    } catch {
      if ('speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(form.firstMessage || 'Hello');
        window.speechSynthesis.speak(u);
      }
    }
  }, [form.voice, form.firstMessage]);

  const s = {
    container: { minHeight: '100vh', backgroundColor: 'var(--ov-bg)', color: 'var(--ov-text)', padding: '1rem', paddingBottom: '3rem' },
    wrap: { maxWidth: '72rem', margin: '0 auto' },
    row: { display: 'flex', flexDirection: 'column', gap: '1.5rem', md: { flexDirection: 'row' } },
    panel: { flex: 1, backgroundColor: 'var(--ov-surface)', border: '1px solid var(--ov-border)', borderRadius: '0.75rem', padding: '1.5rem' },
    header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' },
    title: { fontSize: '1.125rem', fontWeight: '600' },
    list: { display: 'flex', flexDirection: 'column', gap: '0.5rem' },
    rowItem: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '0.75rem 1rem', borderRadius: '0.5rem', border: '1px solid var(--ov-border)',
      backgroundColor: 'var(--ov-surface-alt)', cursor: 'pointer', transition: 'all 0.2s',
    },
    rowItemSelected: { backgroundColor: 'var(--ov-accent-soft)', borderColor: 'var(--ov-accent)' },
    rowInfo: { display: 'flex', flexDirection: 'column', gap: '0.25rem' },
    rowName: { fontWeight: '500' },
    rowMeta: { fontSize: '0.75rem', color: 'var(--ov-text-muted)' },
    actions: { display: 'flex', gap: '0.5rem' },
    iconBtn: { padding: '0.375rem', borderRadius: '0.375rem', border: 'none', background: 'transparent', color: 'var(--ov-text-soft)', cursor: 'pointer' },
    iconBtnDanger: { color: 'var(--ov-text-muted)' },
    empty: { padding: '2rem', textAlign: 'center', color: 'var(--ov-text-muted)', fontSize: '0.875rem' },
    editorHeader: { display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1.5rem', flexWrap: 'wrap' },
    form: { display: 'flex', flexDirection: 'column', gap: '1.5rem' },
    grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' },
    field: { display: 'flex', flexDirection: 'column', gap: '0.5rem' },
    label: { fontSize: '0.875rem', fontWeight: '500', color: 'var(--ov-text-soft)' },
    input: {
      width: '100%', padding: '0.5rem 0.75rem', borderRadius: '0.5rem',
      border: '1px solid var(--ov-input-border)', backgroundColor: 'var(--ov-input-bg)',
      color: 'var(--ov-text)', outline: 'none',
    },
    select: {
      width: '100%', padding: '0.5rem 0.75rem', borderRadius: '0.5rem',
      border: '1px solid var(--ov-input-border)', backgroundColor: 'var(--ov-input-bg)',
      color: 'var(--ov-text)', outline: 'none',
    },
    textarea: {
      width: '100%', minHeight: '12rem', padding: '0.5rem 0.75rem', borderRadius: '0.5rem',
      border: '1px solid var(--ov-input-border)', backgroundColor: 'var(--ov-input-bg)',
      color: 'var(--ov-text)', fontFamily: 'monospace', fontSize: '0.875rem', outline: 'none',
    },
    textareaWrap: { position: 'relative' },
    chips: { position: 'absolute', right: '0.75rem', top: '0.75rem', display: 'flex', gap: '0.25rem' },
    chip: {
      fontSize: '0.7rem', padding: '0.15rem 0.5rem', borderRadius: '0.375rem',
      border: '1px solid var(--ov-border)', backgroundColor: 'var(--ov-surface-hover)',
      color: 'var(--ov-text)', cursor: 'pointer',
    },
    rangeLabel: { display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem', fontWeight: '500', color: 'var(--ov-text-soft)' },
    toggle: { display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', color: 'var(--ov-text-soft)', cursor: 'pointer' },
    section: { borderTop: '1px solid var(--ov-border)', paddingTop: '1rem' },
    sectionTitle: { display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', fontWeight: '600', marginBottom: '1rem', color: 'var(--ov-text-soft)' },
    presetButtons: { display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' },
    presetBtn: {
      padding: '0.4rem 0.75rem', borderRadius: '0.5rem', border: '1px solid var(--ov-border)',
      backgroundColor: 'var(--ov-surface-alt)', color: 'var(--ov-text)', fontSize: '0.8rem', cursor: 'pointer',
    },
    footer: { display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' },
    errorText: { color: 'var(--ov-danger-text)', fontSize: '0.75rem', marginTop: '0.25rem' },
    status: {
      padding: '0.75rem 1rem', borderRadius: '0.5rem', marginBottom: '1rem', fontSize: '0.875rem',
      backgroundColor: 'var(--ov-info-bg)', color: 'var(--ov-info-text)',
    },
    statusSuccess: { backgroundColor: 'var(--ov-success-bg)', color: 'var(--ov-success-text)' },
    statusWarn: { backgroundColor: 'var(--ov-warn-bg)', color: 'var(--ov-warn-text)' },
    statusDanger: { backgroundColor: 'var(--ov-danger-bg)', color: 'var(--ov-danger-text)' },
  };

  const isOpen = isCreating || selectedId != null;

  return (
    <div style={s.container}>
      <div style={s.wrap}>
        {error && (
          <div style={{ ...s.status, ...s.statusDanger }}>{error}</div>
        )}
        <div style={s.row}>
          <div style={s.panel} className="ov-card">
            <div style={s.header}>
              <h2 style={s.title} className="flex items-center gap-2">
                <List size={20} /> Agents
              </h2>
              <button
                onClick={newAgent}
                className="ov-btn-primary"
                style={{ fontSize: '0.875rem', padding: '0.5rem 1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
              >
                <Plus size={16} /> Create New
              </button>
            </div>

            {status && (
              <div style={{ ...s.status, marginBottom: '1rem', [statusType === 'success' ? 'backgroundColor' : 'backgroundColor']: statusType === 'success' ? 'var(--ov-success-bg)' : statusType === 'warn' ? 'var(--ov-warn-bg)' : statusType === 'danger' ? 'var(--ov-danger-bg)' : 'var(--ov-info-bg)', color: statusType === 'success' ? 'var(--ov-success-text)' : statusType === 'warn' ? 'var(--ov-warn-text)' : statusType === 'danger' ? 'var(--ov-danger-text)' : 'var(--ov-info-text)' }}>
                {status}
              </div>
            )}

            <div style={s.list}>
              {agents.length === 0 ? (
                <div style={s.empty}>No agents found. Click "Create New" to add one.</div>
              ) : (
                agents.map((agent) => {
                  const id = getAgentId(agent);
                  const sel = id === selectedId;
                  return (
                    <div key={id} style={sel ? { ...s.rowItem, ...s.rowItemSelected } : s.rowItem}>
                      <div style={s.rowInfo}>
                        <div style={s.rowName}>{agent.name}</div>
                        <div style={s.rowMeta}>
                          {agent.callType} &bull; {agent.language} &bull;
                          <span
                            style={{
                              display: 'inline-block', width: '6px', height: '6px', borderRadius: '50%',
                              backgroundColor: agent.active ? 'var(--ov-accent)' : 'var(--ov-text-muted)',
                              marginLeft: '0.5rem',
                            }}
                          />
                          {agent.active ? 'Active' : 'Inactive'}
                        </div>
                      </div>
                      <div style={s.actions}>
                        <button
                          onClick={(e) => { e.stopPropagation(); handleDuplicate(id); }}
                          style={s.iconBtn}
                          title="Duplicate"
                        >
                          <Copy size={16} />
                        </button>
                        <button
                          onClick={(e) => { e.stopPropagation(); handleDelete(id); }}
                          style={{ ...s.iconBtn, ...s.iconBtnDanger }}
                          title="Delete"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                      <button
                        onClick={() => selectAgent(agent)}
                        style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
                        aria-label={`Select ${agent.name}`}
                      />
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {isOpen && (
            <div style={s.panel} className="ov-card">
              <div style={s.editorHeader}>
                <h2 style={s.title}>{isCreating ? 'Create New Agent' : 'Edit Agent'}</h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginLeft: 'auto' }}>
                  <label style={s.toggle}>
                    <input
                      type="checkbox"
                      checked={form.active}
                      onChange={(e) => handleChange('active', e.target.checked)}
                      className="rounded"
                    />
                    Active
                  </label>
                  {!isCreating && (
                    <button
                      onClick={() => handleDuplicate(selectedId)}
                      className="ov-btn-secondary"
                      style={{ fontSize: '0.875rem', padding: '0.4rem 0.8rem' }}
                    >
                      <Copy size={16} /> Duplicate
                    </button>
                  )}
                  <button
                    onClick={() => navigate(`/otovoice/test-lab?agentId=${selectedId}`)}
                    className="ov-btn-secondary"
                    style={{ fontSize: '0.875rem', padding: '0.4rem 0.8rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
                  >
                    <Play size={16} /> Test in Lab
                  </button>
                </div>
              </div>

              {isCreating && (
                <div style={s.presetButtons}>
                  {Object.entries(PRESETS).map(([key, p]) => (
                    <button
                      key={key}
                      onClick={() => applyPreset(key)}
                      style={s.presetBtn}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              )}

              <form onSubmit={saveAgent} style={s.form} noValidate>
                <div style={s.grid2}>
                  <div style={s.field}>
                    <label style={s.label}>Name <span style={{ color: 'var(--ov-danger-text)' }}>*</span></label>
                    <input
                      className="ov-input"
                      style={s.input}
                      value={form.name}
                      onChange={(e) => handleChange('name', e.target.value)}
                      placeholder="Agent name"
                    />
                    {formErrors.name && <div style={s.errorText}>{formErrors.name}</div>}
                  </div>
                  <div style={s.field}>
                    <label style={s.label}>Call Type</label>
                    <select className="ov-select" style={s.select} value={form.callType} onChange={(e) => handleChange('callType', e.target.value)}>
                      {CALL_TYPES.map((ct) => (
                        <option key={ct.value} value={ct.value}>{ct.label}</option>
                      ))}
                    </select>
                  </div>
                  <div style={s.field}>
                    <label style={s.label}>Language</label>
                    <select className="ov-select" style={s.select} value={form.language} onChange={(e) => handleChange('language', e.target.value)}>
                      {LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>{l.label}</option>
                      ))}
                    </select>
                  </div>
                  <div style={s.field}>
                    <label style={s.label}>Voice</label>
                    <div style={{ position: 'relative', width: '100%' }}>
                      <select
                        className="ov-select"
                        style={s.select}
                        value={form.voice}
                        onChange={(e) => handleChange('voice', e.target.value)}
                      >
                        <option value="">Select voice</option>
                        {voices.map((v) => (
                          <option key={v.id ?? v.name} value={v.id ?? v.name}>{v.name || v.id}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handlePreview}
                        disabled={!form.voice || loading}
                        style={{
                          position: 'absolute', right: '0.5rem', top: '0.5rem',
                          padding: '0.35rem', borderRadius: '0.375rem', border: 'none',
                          background: 'transparent', color: 'var(--ov-text-soft)', cursor: 'pointer',
                        }}
                        title="Preview voice"
                      >
                        <Volume2 size={16} />
                      </button>
                    </div>
                  </div>
                  <div style={s.field}>
                    <label style={s.label}>First Message</label>
                    <input
                      className="ov-input"
                      style={s.input}
                      value={form.firstMessage}
                      onChange={(e) => handleChange('firstMessage', e.target.value)}
                      placeholder="Hello, how can I help you?"
                    />
                  </div>
                </div>

                <div style={s.field}>
                  <label style={s.label}>Description</label>
                    <textarea
                    className="ov-textarea"
                    style={s.textarea}
                    value={form.description}
                    onChange={(e) => handleChange('description', e.target.value)}
                    placeholder="Optional description"
                  />
                </div>

                <div style={s.textareaWrap}>
                  <div style={s.field}>
                    <label style={s.label}>System Prompt</label>
                    <textarea
                      className="ov-textarea"
                      style={s.textarea}
                      value={form.systemPrompt}
                      onChange={(e) => handleChange('systemPrompt', e.target.value)}
                      placeholder="You are a helpful voice assistant..."
                    />
                    <div style={s.chips}>
                      {VARIABLES.map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => insertVariable(v)}
                          style={s.chip}
                          title={`Insert ${v}`}
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                    <p style={{ fontSize: '0.75rem', color: 'var(--ov-text-muted)', marginTop: '0.25rem' }}>
                      Click variable chips to insert into the prompt.
                    </p>
                  </div>
                </div>

                <div style={s.section}>
                  <div style={s.sectionTitle}>
                    <Settings size={16} /> Turn-Taking & Audio
                  </div>
                  <div style={s.grid2}>
                    <div style={s.field}>
                      <div style={s.rangeLabel}>
                        <span>Silence / Endpointing Threshold</span>
                        <span>{form.silenceThresholdMs} ms</span>
                      </div>
                      <input
                        type="range"
                        min="100"
                        max="3000"
                        value={form.silenceThresholdMs}
                        onChange={(e) => handleChange('silenceThresholdMs', Number(e.target.value))}
                        style={{ width: '100%', accentColor: 'var(--ov-accent)' }}
                      />
                      {formErrors.silenceThresholdMs && <div style={s.errorText}>{formErrors.silenceThresholdMs}</div>}
                    </div>
                    <div style={s.field}>
                      <div style={s.rangeLabel}>
                        <span>Max Duration</span>
                        <span>{form.maxDurationMinutes} min</span>
                      </div>
                      <input
                        type="range"
                        min="1"
                        max="60"
                        value={form.maxDurationMinutes}
                        onChange={(e) => handleChange('maxDurationMinutes', Number(e.target.value))}
                        style={{ width: '100%', accentColor: 'var(--ov-accent)' }}
                      />
                      {formErrors.maxDurationMinutes && <div style={s.errorText}>{formErrors.maxDurationMinutes}</div>}
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.bargeIn}
                          onChange={(e) => handleChange('bargeIn', e.target.checked)}
                          className="rounded"
                        />
                        Barge-in (allow interruption)
                      </label>
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.amdEnabled}
                          onChange={(e) => handleChange('amdEnabled', e.target.checked)}
                          className="rounded"
                        />
                        AMD (Voicemail Detection)
                      </label>
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.comfortNoise}
                          onChange={(e) => handleChange('comfortNoise', e.target.checked)}
                          className="rounded"
                        />
                        Comfort Noise
                      </label>
                    </div>
                  </div>
                </div>

                <div style={s.section}>
                  <div style={s.sectionTitle}>
                    <Phone size={16} /> Tools & Post-Call
                  </div>
                  <div style={s.grid2}>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.tools.calendar}
                          onChange={(e) => handleNestedChange('tools', 'calendar', e.target.checked)}
                          className="rounded"
                        />
                        Calendar Tool
                      </label>
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.tools.email}
                          onChange={(e) => handleNestedChange('tools', 'email', e.target.checked)}
                          className="rounded"
                        />
                        Email Tool
                      </label>
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.postCall.autoAnalyze}
                          onChange={(e) => handleNestedChange('postCall', 'autoAnalyze', e.target.checked)}
                          className="rounded"
                        />
                        Auto-Analyze After Call
                      </label>
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.toggle}>
                        <input
                          type="checkbox"
                          checked={form.postCall.sendFollowUpEmail}
                          onChange={(e) => handleNestedChange('postCall', 'sendFollowUpEmail', e.target.checked)}
                          className="rounded"
                        />
                        Send Follow-Up Email
                      </label>
                    </div>
                    <div style={s.field} style={{ gridColumn: 'span 2' }}>
                      <label style={s.label}>Webhook URL</label>
                      <input
                        className="ov-input"
                        style={s.input}
                        value={form.postCall.webhookUrl}
                        onChange={(e) => handleNestedChange('postCall', 'webhookUrl', e.target.value)}
                        placeholder="https://example.com/webhook"
                      />
                    </div>
                  </div>
                </div>

                <div style={s.footer}>
                  <button
                    type="button"
                    onClick={newAgent}
                    className="ov-btn-ghost"
                    style={{ fontSize: '0.875rem', padding: '0.5rem 1rem' }}
                  >
                    Reset
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="ov-btn-primary"
                    style={{ fontSize: '0.875rem', padding: '0.5rem 1rem', opacity: loading ? 0.6 : 1 }}
                  >
                    {loading ? 'Saving...' : isCreating ? 'Create Agent' : 'Save Agent'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
