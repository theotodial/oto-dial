import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  List, Plus, Trash2, Copy, Play, Settings, User, Phone, Mic, Volume2,
  Mail, Calendar, Link, AlertCircle, CheckCircle, Info, ChevronDown,
} from 'lucide-react';
import {
  listAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  duplicateAgent,
  getVoices,
  previewVoice,
  listKnowledgeBases,
} from '../api';
import { AgentModeAndFlowSection, AgentPhase3Accordion } from '../components/AgentPhase3Sections';
import ProTemplatesGallery from '../components/ProTemplatesGallery';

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

const VARIABLES = ['{{first_name}}', '{{company}}', '{{last_call_summary}}', '{{date_time}}', '{{timezone}}', '{{caller_memory}}'];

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
  mode: 'single_prompt',
  guardrails: { neverDo: [], alwaysDo: [] },
  flowSteps: [],
  knowledgeBaseIds: [],
  tools: { calendar: true, email: true, transfer: false, dtmf: false },
  speechShaping: {
    enabled: true,
    maxSentences: 2,
    fillerPhrases: ['Just a second...', 'Let me check that real quick...'],
    silenceRepromptSeconds: 8,
    silenceRepromptText: 'Hey, are you still there?',
    maxSilenceReprompts: 2,
  },
  voicemailAction: 'hangup',
  voicemailMessage: '',
  voicemailAudioUrl: '',
  qaRubric: [],
  scenarios: [],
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

function VoicePicker({ value, onChange, onPreview, voices, s, loading }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const wrapperRef = useRef(null);

  const selectedVoice = voices.find((v) => v.id === value) || {};
  const label = selectedVoice.label || selectedVoice.name || selectedVoice.id || 'Select voice';
  const subtitle = [selectedVoice.gender, selectedVoice.accent].filter(Boolean).join(' · ');

  const filtered = voices.filter((v) => {
    const q = search.toLowerCase();
    if (!q) return true;
    const haystack = [v.name, v.label, v.languageName, v.language, v.lang, v.gender, v.accent, v.id]
      .map((x) => String(x ?? '').toLowerCase())
      .join(' ');
    return haystack.includes(q);
  });

  const groups = {};
  filtered.forEach((v) => {
    const g = v.languageName || v.language || v.lang || 'Other';
    if (!groups[g]) groups[g] = [];
    groups[g].push(v);
  });

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) setOpen(false);
    };
    const handleKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  const toggle = () => setOpen((o) => !o);
  const selectVoice = (v) => {
    onChange(v.id);
    setOpen(false);
  };

  return (
    <div style={s.voicePickerWrap} ref={wrapperRef}>
      <div
        style={s.voicePickerControl}
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); toggle(); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
      >
        <div style={s.voicePickerLabel}>
          <div style={s.voicePickerValue}>{label}</div>
          {subtitle && <div style={s.voicePickerSubtitle}>{subtitle}</div>}
        </div>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onPreview(value || (voices[0]?.id)); }}
          disabled={!value || loading}
          className="ov-btn-secondary"
          style={s.voicePreviewBtn}
          title="Preview voice"
        >
          <Volume2 size={16} />
        </button>
        <ChevronDown size={16} style={{ color: 'var(--ov-text-soft)', flexShrink: 0 }} />
      </div>
      {open && (
        <div style={s.voicePickerPanel}>
          <input
            className="ov-input"
            style={s.voicePickerSearch}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search voices..."
            onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
          />
          {Object.entries(groups).map(([group, items]) => (
            <div key={group}>
              <div style={s.voicePickerGroup}>{group}</div>
              {items.map((v) => (
                <div
                  key={v.id}
                  style={s.voicePickerItem}
                  role="option"
                  aria-selected={value === v.id}
                  onClick={(e) => { e.stopPropagation(); selectVoice(v); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectVoice(v); }
                  }}
                  tabIndex={0}
                >
                  <div style={s.voicePickerItemInfo}>
                    <div style={s.voicePickerItemName}>{v.label || v.name || v.id}</div>
                    <div style={s.voicePickerItemMeta}>{[v.gender, v.accent, v.languageName || v.language].filter(Boolean).join(' · ')}</div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onPreview(v.id); }}
                    className="ov-btn-secondary"
                    style={s.voicePickerItemPreview}
                    title="Preview"
                  >
                    <Volume2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          ))}
          {filtered.length === 0 && <div style={s.voicePickerEmpty}>No voices found</div>}
        </div>
      )}
    </div>
  );
}

export default function AgentsPage() {
  const navigate = useNavigate();
  const [agents, setAgents] = useState([]);
  const [voices, setVoices] = useState([]);
  const [knowledgeBases, setKnowledgeBases] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [isCreating, setIsCreating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);
  const [statusType, setStatusType] = useState('info');
  const [form, setForm] = useState(initialForm());
  const [formErrors, setFormErrors] = useState({});
  const [previewing, setPreviewing] = useState(null);
  const [previewError, setPreviewError] = useState(null);
  const audioRef = useRef(null);

  const showStatus = useCallback((msg, type = 'info') => {
    setStatus(msg);
    setStatusType(type);
    setTimeout(() => setStatus(null), 5000);
  }, []);

  useEffect(() => {
    loadAgents();
    loadVoices();
    listKnowledgeBases().then((res) => setKnowledgeBases(Array.isArray(res) ? res : [])).catch(() => {});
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
      const vs = Array.isArray(res) ? res : [];
      setVoices(vs);
      if (vs.length > 0) {
        setForm((prev) => (prev.voice ? prev : { ...prev, voice: vs.some((v) => v.id === 'en-US-AriaNeural') ? 'en-US-AriaNeural' : vs[0].id }));
      }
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
      mode: agent.mode ?? 'single_prompt',
      guardrails: {
        neverDo: Array.isArray(agent.guardrails?.neverDo) ? agent.guardrails.neverDo : [],
        alwaysDo: Array.isArray(agent.guardrails?.alwaysDo) ? agent.guardrails.alwaysDo : [],
      },
      flowSteps: Array.isArray(agent.flowSteps) ? agent.flowSteps : [],
      knowledgeBaseIds: Array.isArray(agent.knowledgeBaseIds) ? agent.knowledgeBaseIds.map((x) => String(x?._id || x)) : [],
      tools: { calendar: true, email: true, transfer: false, dtmf: false, ...(agent.tools || {}) },
      speechShaping: {
        enabled: true,
        maxSentences: 2,
        fillerPhrases: ['Just a second...', 'Let me check that real quick...'],
        silenceRepromptSeconds: 8,
        silenceRepromptText: 'Hey, are you still there?',
        maxSilenceReprompts: 2,
        ...(agent.speechShaping || {}),
      },
      voicemailAction: agent.voicemailAction ?? 'hangup',
      voicemailMessage: agent.voicemailMessage ?? '',
      voicemailAudioUrl: agent.voicemailAudioUrl ?? '',
      qaRubric: Array.isArray(agent.qaRubric) ? agent.qaRubric : [],
      scenarios: Array.isArray(agent.scenarios) ? agent.scenarios : [],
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
    if (Array.isArray(key)) {
      setForm((prev) => {
        const next = structuredClone(prev);
        let cur = next;
        for (let i = 0; i < key.length - 1; i++) {
          if (cur[key[i]] == null) cur[key[i]] = typeof key[i + 1] === 'number' ? [] : {};
          cur = cur[key[i]];
        }
        cur[key[key.length - 1]] = value;
        return next;
      });
      return;
    }
    setForm((prev) => ({ ...prev, [key]: value }));
    if (formErrors[key]) setFormErrors((prev) => ({ ...prev, [key]: null }));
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

  const stopPreview = useCallback(() => {
    if (audioRef.current) {
      try { audioRef.current.pause(); } catch {}
      audioRef.current.src = '';
      audioRef.current.load();
    }
    setPreviewing(null);
    setPreviewError(null);
  }, []);

  const handlePreview = useCallback(async (voiceId) => {
    const vid = voiceId || form.voice;
    if (!vid) return;
    stopPreview();
    setPreviewing(vid);
    setPreviewError(null);
    try {
      const res = await previewVoice({ voice: vid, text: form.firstMessage || 'Hello, this is a voice preview.' });
      const b64 = res?.audioBase64 ?? res?.audio_base64;
      if (b64) {
        const audio = new Audio(`data:${(res.mimeType || 'audio/mpeg')};base64,${b64}`);
        audioRef.current = audio;
        audio.play().catch(() => {});
      } else {
        throw new Error('no audio');
      }
    } catch {
      if ('speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(form.firstMessage || 'Hello, this is a voice preview.');
        window.speechSynthesis.speak(u);
      } else {
        setPreviewError('Preview unavailable');
        setPreviewing(null);
      }
    }
  }, [form.voice, form.firstMessage, stopPreview]);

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
    voicePickerWrap: { position: 'relative', width: '100%', display: 'flex', flexDirection: 'column' },
    voicePickerControl: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%',
      padding: '0.5rem 0.75rem', borderRadius: '0.5rem', border: '1px solid var(--ov-input-border)',
      backgroundColor: 'var(--ov-input-bg)', color: 'var(--ov-text)', cursor: 'pointer', gap: '0.5rem',
    },
    voicePickerLabel: { display: 'flex', flexDirection: 'column', gap: '0.125rem', minWidth: 0 },
    voicePickerValue: { fontSize: '0.875rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
    voicePickerSubtitle: { fontSize: '0.75rem', color: 'var(--ov-text-muted)' },
    voicePreviewBtn: {
      padding: '0.35rem', borderRadius: '0.375rem', border: '1px solid var(--ov-border)',
      background: 'transparent', color: 'var(--ov-text-soft)', cursor: 'pointer', flexShrink: 0,
    },
    voicePickerPanel: {
      position: 'absolute', top: 'calc(100% + 0.25rem)', left: 0, right: 0, zIndex: 50,
      maxHeight: '320px', overflow: 'auto', border: '1px solid var(--ov-border)',
      borderRadius: '0.5rem', backgroundColor: 'var(--ov-surface)',
      boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
    },
    voicePickerSearch: {
      width: '100%', padding: '0.5rem 0.75rem', borderRadius: '0.5rem',
      border: '1px solid var(--ov-input-border)', backgroundColor: 'var(--ov-input-bg)',
      color: 'var(--ov-text)', fontSize: '0.875rem', marginBottom: '0.5rem',
    },
    voicePickerGroup: {
      padding: '0.5rem 0.75rem', fontSize: '0.7rem', fontWeight: '600',
      color: 'var(--ov-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em',
      backgroundColor: 'var(--ov-surface-alt)',
    },
    voicePickerItem: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '0.5rem 0.75rem', borderBottom: '1px solid var(--ov-border)', cursor: 'pointer', gap: '0.5rem',
    },
    voicePickerItemInfo: { minWidth: 0 },
    voicePickerItemName: { fontSize: '0.875rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
    voicePickerItemMeta: { fontSize: '0.75rem', color: 'var(--ov-text-muted)' },
    voicePickerItemPreview: {
      padding: '0.25rem', borderRadius: '0.25rem', border: '1px solid var(--ov-border)',
      background: 'transparent', color: 'var(--ov-text-soft)', cursor: 'pointer', flexShrink: 0,
    },
    voicePickerEmpty: { padding: '0.75rem', fontSize: '0.875rem', color: 'var(--ov-text-muted)', textAlign: 'center' },
  };

  const isOpen = isCreating || selectedId != null;

  return (
    <div style={s.container}>
      <div style={s.wrap}>
        {error && (
          <div style={{ ...s.status, ...s.statusDanger }}>{error}</div>
        )}
        <div style={{ marginBottom: '1.25rem' }}>
          <ProTemplatesGallery
            onCloned={async (created) => {
              await loadAgents();
              const cid = getAgentId(created?.agent || created);
              if (cid) {
                setSelectedId(cid);
                setIsCreating(false);
              }
              showStatus('Pro Template cloned into your agents', 'success');
            }}
          />
        </div>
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
                    <div
                      key={id}
                      style={sel ? { ...s.rowItem, ...s.rowItemSelected } : s.rowItem}
                      role="button"
                      tabIndex={0}
                      aria-pressed={sel}
                      aria-label={`Select ${agent.name}`}
                      onClick={() => selectAgent(agent)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') selectAgent(agent); }}
                    >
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
                    <VoicePicker
                      value={form.voice}
                      onChange={(id) => handleChange('voice', id)}
                      onPreview={handlePreview}
                      voices={voices}
                      s={s}
                      loading={loading}
                    />
                    {previewing && <div style={{ fontSize: '0.75rem', color: 'var(--ov-accent)', marginTop: '0.25rem' }}>Playing {previewing}</div>}
                    {previewError && <div style={s.errorText}>{previewError}</div>}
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

                <AgentModeAndFlowSection form={form} onChange={handleChange} s={s} />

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

                <AgentPhase3Accordion form={form} onChange={handleChange} knowledgeBases={knowledgeBases} s={s} />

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
