import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bot, Plus, Trash2, Copy, Play, Search, Volume2, ChevronDown, Loader2, Save, RotateCcw,
  FileText, Workflow, AudioLines, Wrench, SlidersHorizontal, CalendarCheck, PhoneOutgoing,
  PhoneIncoming, Mail, Webhook, Sparkles, Braces, Check, Brain,
} from 'lucide-react';
import SelfLearningCard from '../components/SelfLearningCard';
import AgentLiveCallSettings, { AgentVersionsCard } from '../components/AgentLiveCallSettings';
import AbTestCard from '../components/AbTestCard';
import WidgetCard from '../components/WidgetCard';
import SipCard from '../components/SipCard';
import CustomToolsEditor from '../components/CustomToolsEditor';
import ClinicKnowledgeEditor from '../components/ClinicKnowledgeEditor';
import {
  listAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  getAgentReferences,
  duplicateAgent,
  getVoices,
  previewVoice,
  listKnowledgeBases,
  migrateAgentsToDeepgram,
} from '../api';
import { AgentModeAndFlowSection, AgentPhase3Accordion } from '../components/AgentPhase3Sections';
import ProTemplatesGallery from '../components/ProTemplatesGallery';
import { PageHero, Card, EmptyState, Field, Switch, Tabs, Modal, SkeletonRows, useToasts, errMsg } from '../components/ui';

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

const VARIABLES = ['{{first_name}}', '{{agent_name}}', '{{company_name}}', '{{company}}', '{{offer_summary}}', '{{business_hours}}', '{{tone}}', '{{service_type}}', '{{target_outcome}}', '{{calendar_link_or_tool}}', '{{fallback_phone}}', '{{last_call_summary}}', '{{date_time}}', '{{timezone}}', '{{caller_memory}}'];

const BUSINESS_VARS = [
  ['company_name', 'Company name'],
  ['agent_name', 'Agent name'],
  ['offer_summary', 'Offer summary'],
  ['business_hours', 'Business hours'],
  ['tone', 'Tone'],
  ['service_type', 'Service type'],
  ['target_outcome', 'Target outcome'],
  ['calendar_link_or_tool', 'Calendar link or tool'],
  ['fallback_phone', 'Fallback phone'],
];

const getAgentId = (a) => a?._id || a?.id;

const initialForm = () => ({
  name: '',
  description: '',
  callType: 'custom',
  language: 'en-US',
  voice: 'aura-2-thalia-en',
  speechRate: 4,
  speechPitch: 0,
  firstMessage: '',
  systemPrompt: '',
  silenceThresholdMs: 500,
  bargeIn: true,
  maxDurationMinutes: 5,
  amdEnabled: false,
  interruptionSensitivity: 'medium',
  transferNumber: '',
  transferEnabled: false,
  transferConditions: '',
  transferMode: 'cold',
  postCallSmsEnabled: false,
  postCallSmsTemplate: 'Hi {{caller_name}}, thanks for calling {{business_name}}. {{summary}} Book: {{booking_link}}',
  postCallEmailEnabled: false,
  replyToEmail: '',
  calendarProvider: 'none',
  calApiKey: '',
  calEventTypeId: '',
  bookingWebhookUrl: '',
  bookingWebhookSecret: '',
  bookingLink: '',
  transferWhisper: '',
  transferFallback: 'resume_ai',
  transferTimeoutSecs: 25,
  transferDestinations: [],
  compliance: null,
  memoryEnabled: true,
  analysisFields: [],
  comfortNoise: true,
  comfortNoiseDb: -38,
  active: true,
  mode: 'single_prompt',
  guardrails: { neverDo: [], alwaysDo: [] },
  flowSteps: [],
  knowledgeBaseIds: [],
  tools: { calendar: true, email: true, sheets: false, transfer: false, dtmf: false },
  sheets: { spreadsheetId: '', csvUrl: '', range: 'Sheet1', gid: '0', appendEnabled: true },
  speechShaping: {
    enabled: true,
    maxSentences: 2,
    fillerPhrases: ['Just a second...', 'Let me check that real quick...'],
    silenceRepromptSeconds: 12,
    silenceRepromptText: 'Are you still there?',
    maxSilenceReprompts: 1,
  },
  voicemailAction: 'hangup',
  voicemailMessage: '',
  voicemailAudioUrl: '',
  qaRubric: [],
  scenarios: [],
  postCall: { autoAnalyze: true, sendFollowUpEmail: false, webhookUrl: '' },
  templateId: '',
  profileFields: [],
  faqs: [],
  humanStyle: 'natural',
  llmModel: 'openai/gpt-oss-120b',
  voiceEmotion: 'auto',
  selfLearning: { enabled: false },
  variableDefaults: {
    company_name: '',
    agent_name: '',
    offer_summary: '',
    business_hours: '',
    tone: 'warm, witty, and emotionally aware',
    service_type: '',
    target_outcome: '',
    calendar_link_or_tool: '',
    fallback_phone: '',
  },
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

const PRESET_META = {
  appointment_setter: { icon: CalendarCheck, text: 'Books meetings and confirms details', glow: '#17A2B8' },
  outbound: { icon: PhoneOutgoing, text: 'Qualifies leads and books follow-ups', glow: '#7C5CFF' },
  inbound: { icon: PhoneIncoming, text: 'Greets callers and routes requests', glow: '#10b981' },
};

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg,#17A2B8,#7C5CFF)',
  'linear-gradient(135deg,#7C5CFF,#ec4899)',
  'linear-gradient(135deg,#10b981,#17A2B8)',
  'linear-gradient(135deg,#f59e0b,#ef4444)',
  'linear-gradient(135deg,#3b82f6,#7C5CFF)',
];
const avatarFor = (name = '') => AVATAR_GRADIENTS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_GRADIENTS.length];
const callTypeLabel = (v) => CALL_TYPES.find((c) => c.value === v)?.label || v || 'Custom';

const EDITOR_TABS = [
  { id: 'basics', label: 'Basics', icon: FileText },
  { id: 'prompt', label: 'Prompt & flow', icon: Workflow },
  { id: 'voice', label: 'Voice & audio', icon: AudioLines },
  { id: 'knowledge', label: 'Knowledge & learning', icon: Brain },
  { id: 'tools', label: 'Tools & post-call', icon: Wrench },
  { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
];

const CARTESIA_EMOTIONS = [
  { value: 'auto', label: "Auto (follows the caller's mood)" },
  { value: 'content', label: 'Warm' },
  { value: 'happy', label: 'Friendly' },
  { value: 'sympathetic', label: 'Sympathetic' },
  { value: 'calm', label: 'Calm' },
  { value: 'enthusiastic', label: 'Enthusiastic' },
  { value: 'affectionate', label: 'Caring' },
  { value: 'confident', label: 'Confident' },
];

function VoicePicker({ value, onChange, onPreview, voices, previewing }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const wrapperRef = useRef(null);

  const selectedVoice = voices.find((v) => v.id === value) || {};
  const label = selectedVoice.label || selectedVoice.name || selectedVoice.id || 'Select voice';
  const subtitle = [selectedVoice.gender, selectedVoice.accent, selectedVoice.languageName || selectedVoice.language].filter(Boolean).join(' · ');

  const groups = useMemo(() => {
    const q = search.toLowerCase();
    const out = {};
    voices
      .filter((v) => !q || [v.name, v.label, v.languageName, v.language, v.lang, v.gender, v.accent, v.id].map((x) => String(x ?? '').toLowerCase()).join(' ').includes(q))
      .forEach((v) => {
        const g = v.languageName || v.language || v.lang || 'Other';
        (out[g] ||= []).push(v);
      });
    return out;
  }, [voices, search]);
  const empty = Object.keys(groups).length === 0;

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

  const selectVoice = (v) => {
    onChange(v.id);
    setOpen(false);
  };

  return (
    <div ref={wrapperRef} style={{ position: 'relative' }}>
      <div className="ov-input flex items-center gap-3" style={{ cursor: 'pointer', paddingTop: 8, paddingBottom: 8 }} role="button" tabIndex={0} aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } }}
      >
        <span className="ov-icon-tile" style={{ width: 32, height: 32, borderRadius: 10 }}><AudioLines size={16} /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate" style={{ fontWeight: 600, fontSize: 14 }}>{label}</div>
          {subtitle && <div className="ov-text-muted truncate" style={{ fontSize: 12 }}>{subtitle}</div>}
        </div>
        <button type="button" className="ov-icon-btn" title="Preview voice" disabled={!value}
          onClick={(e) => { e.stopPropagation(); onPreview(value || voices[0]?.id); }}
        >
          {previewing === value && value ? <span className="ov-wave" style={{ height: 14 }}>{[0, 1, 2].map((i) => <span key={i} />)}</span> : <Volume2 />}
        </button>
        <ChevronDown size={16} className="ov-text-muted shrink-0" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} />
      </div>
      {open && (
        <div className="ov-animate-in" style={{ position: 'absolute', top: 'calc(100% + 6px)', left: 0, right: 0, zIndex: 50, maxHeight: 340, overflow: 'auto', background: 'var(--ov-surface-solid)', border: '1px solid var(--ov-border-strong)', borderRadius: 14, boxShadow: '0 20px 50px -12px rgba(0,0,0,.45)', animationDuration: '.2s' }}>
          <div style={{ position: 'sticky', top: 0, padding: 10, background: 'var(--ov-surface-solid)', borderBottom: '1px solid var(--ov-border)', zIndex: 1 }}>
            <div style={{ position: 'relative' }}>
              <Search size={15} className="ov-text-muted" style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }} />
              <input autoFocus className="ov-input" style={{ paddingLeft: 34 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search voices, accents, languages…" />
            </div>
          </div>
          {Object.entries(groups).map(([group, items]) => (
            <div key={group}>
              <div className="ov-text-muted" style={{ padding: '10px 14px 6px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{group}</div>
              {items.map((v) => {
                const sel = value === v.id;
                return (
                  <div key={v.id} role="option" aria-selected={sel} tabIndex={0}
                    className="flex items-center gap-3 ov-hover:bg-muted"
                    style={{ padding: '8px 14px', cursor: 'pointer', background: sel ? 'var(--ov-accent-bg)' : undefined }}
                    onClick={() => selectVoice(v)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectVoice(v); } }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate" style={{ fontSize: 13.5, fontWeight: sel ? 650 : 500 }}>{v.label || v.name || v.id}</div>
                      <div className="ov-text-muted truncate" style={{ fontSize: 12 }}>{[v.gender, v.accent, v.languageName || v.language].filter(Boolean).join(' · ')}</div>
                    </div>
                    {sel && <Check size={15} className="ov-accent" />}
                    <button type="button" className="ov-icon-btn" style={{ width: 28, height: 28 }} title="Preview" onClick={(e) => { e.stopPropagation(); onPreview(v.id); }}>
                      <Volume2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
          {empty && <div className="ov-text-muted" style={{ padding: 18, fontSize: 13, textAlign: 'center' }}>No voices found</div>}
        </div>
      )}
    </div>
  );
}

function ToggleRow({ icon: Icon, title, text, checked, onChange }) {
  return (
    <div className="ov-card-alt flex items-center gap-3" style={{ padding: '12px 14px' }}>
      {Icon && <span className="ov-icon-tile" style={{ width: 34, height: 34, borderRadius: 10 }}><Icon size={16} /></span>}
      <div className="min-w-0 flex-1">
        <div style={{ fontWeight: 600, fontSize: 14 }}>{title}</div>
        {text && <div className="ov-text-muted" style={{ fontSize: 12.5 }}>{text}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  );
}

function RangeField({ label, value, unit, min, max, onChange, error, help }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div>
      <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
        <span className="ov-label" style={{ margin: 0 }}>{label}</span>
        <span className="ov-badge-info ov-mono">{value} {unit}</span>
      </div>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="ov-range" style={{ '--ov-range-pct': `${pct}%` }} />
      {help && <div className="ov-help">{help}</div>}
      {error && <div style={{ color: 'var(--ov-danger-text)', fontSize: 12, marginTop: 4 }}>{error}</div>}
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
  const [listLoading, setListLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(initialForm());
  const [formErrors, setFormErrors] = useState({});
  const [previewing, setPreviewing] = useState(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('basics');
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleteRefs, setDeleteRefs] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [toast, toastNode] = useToasts();
  const audioRef = useRef(null);
  const editorRef = useRef(null);

  const loadAgents = useCallback(async () => {
    try {
      const res = await listAgents();
      setAgents(Array.isArray(res) ? res : []);
    } catch (e) {
      toast(errMsg(e, 'Failed to load agents'), 'error');
    } finally {
      setListLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadAgents();
    getVoices()
      .then((res) => {
        const vs = Array.isArray(res) ? res : [];
        setVoices(vs);
        if (vs.length > 0) {
          setForm((prev) => (prev.voice ? prev : { ...prev, voice: vs.some((v) => v.id === 'aura-2-thalia-en') ? 'aura-2-thalia-en' : vs[0].id }));
        }
      })
      .catch(() => toast('Failed to load voices', 'error'));
    listKnowledgeBases().then((res) => setKnowledgeBases(Array.isArray(res) ? res : [])).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const defaultVoice = () => (voices.some((v) => v.id === 'en-US-AriaNeural') ? 'en-US-AriaNeural' : voices[0]?.id || '');

  const scrollToEditor = () => requestAnimationFrame(() => {
    if (window.matchMedia('(max-width: 1279px)').matches) editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const selectAgent = (agent) => {
    setSelectedId(getAgentId(agent));
    setIsCreating(false);
    setTab('basics');
    setForm({
      name: agent.name ?? '',
      description: agent.description ?? '',
      callType: agent.callType ?? 'custom',
      language: agent.language ?? 'en-US',
      voice: agent.voice ?? 'aura-2-thalia-en',
      speechRate: agent.speechRate ?? 4,
      speechPitch: agent.speechPitch ?? 0,
      firstMessage: agent.firstMessage ?? '',
      systemPrompt: agent.systemPrompt ?? '',
      silenceThresholdMs: agent.silenceThresholdMs ?? 500,
      bargeIn: agent.bargeIn ?? true,
      maxDurationMinutes: agent.maxDurationMinutes ?? 5,
      amdEnabled: agent.amdEnabled ?? false,
      interruptionSensitivity: agent.interruptionSensitivity ?? 'medium',
      transferNumber: agent.transferNumber ?? '',
      transferEnabled: Boolean(agent.transferEnabled || agent.transferNumber),
      transferConditions: agent.transferConditions ?? '',
      transferMode: agent.transferMode === 'warm_whisper' ? 'warm_whisper' : agent.transferMode === 'warm' ? 'warm' : 'cold',
      postCallSmsEnabled: Boolean(agent.postCallSmsEnabled),
      postCallSmsTemplate: agent.postCallSmsTemplate || 'Hi {{caller_name}}, thanks for calling {{business_name}}. {{summary}} Book: {{booking_link}}',
      postCallEmailEnabled: Boolean(agent.postCallEmailEnabled || agent.postCall?.sendFollowUpEmail),
      replyToEmail: agent.replyToEmail ?? '',
      calendarProvider: ['calcom', 'webhook'].includes(agent.calendarProvider) ? agent.calendarProvider : 'none',
      calApiKey: agent.calApiKey || '',
      calEventTypeId: agent.calEventTypeId ?? '',
      bookingWebhookUrl: agent.bookingWebhookUrl ?? '',
      bookingWebhookSecret: agent.bookingWebhookSecret || '',
      bookingLink: agent.bookingLink ?? '',
      transferWhisper: agent.transferWhisper ?? '',
      transferFallback: agent.transferFallback === 'end_call' ? 'end_call' : 'resume_ai',
      transferTimeoutSecs: agent.transferTimeoutSecs ?? 25,
      transferDestinations: Array.isArray(agent.transferDestinations) ? agent.transferDestinations : [],
      handoffTargets: Array.isArray(agent.handoffTargets) ? agent.handoffTargets : [],
      compliance: agent.compliance || null,
      memoryEnabled: agent.memoryEnabled !== false,
      analysisFields: Array.isArray(agent.analysisFields) ? agent.analysisFields : [],
      comfortNoise: agent.comfortNoise ?? true,
      comfortNoiseDb: agent.comfortNoiseDb ?? -38,
      active: agent.active ?? true,
      mode: agent.mode ?? 'single_prompt',
      guardrails: {
        neverDo: Array.isArray(agent.guardrails?.neverDo) ? agent.guardrails.neverDo : [],
        alwaysDo: Array.isArray(agent.guardrails?.alwaysDo) ? agent.guardrails.alwaysDo : [],
      },
      flowSteps: Array.isArray(agent.flowSteps) ? agent.flowSteps : [],
      knowledgeBaseIds: Array.isArray(agent.knowledgeBaseIds) ? agent.knowledgeBaseIds.map((x) => String(x?._id || x)) : [],
      tools: { calendar: true, email: true, sheets: false, transfer: false, dtmf: false, ...(agent.tools || {}) },
      sheets: { spreadsheetId: '', csvUrl: '', range: 'Sheet1', gid: '0', appendEnabled: true, ...(agent.sheets || {}) },
      speechShaping: {
        enabled: true,
        maxSentences: 2,
        fillerPhrases: ['Just a second...', 'Let me check that real quick...'],
        silenceRepromptSeconds: 12,
        silenceRepromptText: 'Are you still there?',
        maxSilenceReprompts: 1,
        ...(agent.speechShaping || {}),
      },
      voicemailAction: agent.voicemailAction ?? 'hangup',
      voicemailMessage: agent.voicemailMessage ?? '',
      voicemailAudioUrl: agent.voicemailAudioUrl ?? '',
      qaRubric: Array.isArray(agent.qaRubric) ? agent.qaRubric : [],
      scenarios: Array.isArray(agent.scenarios) ? agent.scenarios : [],
      postCall: agent.postCall ?? { autoAnalyze: true, sendFollowUpEmail: false, webhookUrl: '' },
      templateId: agent.templateId ?? '',
      profileFields: Array.isArray(agent.profileFields) ? agent.profileFields : [],
      faqs: Array.isArray(agent.faqs) ? agent.faqs : [],
      humanStyle: agent.humanStyle ?? 'natural',
      llmModel: agent.llmModel ?? 'openai/gpt-oss-120b',
      voiceEmotion: agent.voiceEmotion ?? 'auto',
      selfLearning: { enabled: Boolean(agent.selfLearning?.enabled) },
      variableDefaults: {
        company_name: '',
        agent_name: '',
        offer_summary: '',
        business_hours: '',
        tone: 'warm, witty, and emotionally aware',
        service_type: '',
        target_outcome: '',
        calendar_link_or_tool: '',
        fallback_phone: '',
        ...(agent.variableDefaults || {}),
      },
    });
    setFormErrors({});
    scrollToEditor();
  };

  const newAgent = () => {
    setSelectedId(null);
    setIsCreating(true);
    setTab('basics');
    setForm({ ...initialForm(), voice: defaultVoice() });
    setFormErrors({});
    scrollToEditor();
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
    setForm((prev) => ({ ...prev, [section]: { ...prev[section], [key]: value } }));
  };

  const insertVariable = (variable) => {
    setForm((prev) => ({ ...prev, systemPrompt: prev.systemPrompt ? `${prev.systemPrompt} ${variable}` : variable }));
  };

  const applyPreset = (type) => {
    const p = PRESETS[type];
    if (p) setForm((prev) => ({ ...prev, ...p }));
  };

  const validate = () => {
    const errs = {};
    if (!form.name.trim()) errs.name = 'Name is required';
    if (form.silenceThresholdMs < 100 || form.silenceThresholdMs > 3000) errs.silenceThresholdMs = 'Must be between 100 and 3000 ms';
    if (form.maxDurationMinutes < 1 || form.maxDurationMinutes > 60) errs.maxDurationMinutes = 'Must be between 1 and 60 minutes';
    setFormErrors(errs);
    if (errs.name) setTab('basics');
    else if (errs.silenceThresholdMs || errs.maxDurationMinutes) setTab('voice');
    return Object.keys(errs).length === 0;
  };

  const saveAgent = async (e) => {
    e?.preventDefault();
    if (!validate()) return;
    try {
      setSaving(true);
      if (selectedId) {
        await updateAgent(selectedId, form);
        toast('Agent saved');
      } else {
        const created = await createAgent(form);
        setSelectedId(getAgentId(created));
        setIsCreating(false);
        toast('Agent created');
      }
      await loadAgents();
    } catch (err) {
      toast(errMsg(err, 'Failed to save agent'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const askDelete = (id) => {
    if (!id) return;
    setDeleteError('');
    setDeleteRefs(null);
    setConfirmDelete(id);
    getAgentReferences(id).then(setDeleteRefs).catch(() => setDeleteRefs({ numbers: [], routes: [], campaigns: [], handoffAgents: [], unavailable: true }));
  };

  const closeDelete = () => {
    if (deletingRef.current) return;
    setConfirmDelete(null);
    setDeleteError('');
    setDeleteRefs(null);
  };

  const handleDelete = async () => {
    const id = confirmDelete;
    if (!id || deletingRef.current) return; // one request per confirm, even on a double tap
    deletingRef.current = true;
    setDeleting(true);
    setDeleteError('');
    let removed = false;
    try {
      const res = await deleteAgent(id);
      removed = true;
      const n = res?.unassigned || {};
      const extra = [n.numbers ? `${n.numbers} number${n.numbers > 1 ? 's' : ''} unassigned` : '', n.handoffs ? 'removed from handoffs' : ''].filter(Boolean).join(', ');
      toast(extra ? `Agent deleted (${extra})` : 'Agent deleted');
    } catch (err) {
      if (err?.response?.status === 404) {
        removed = true; // already gone (deleted in another tab or a repeated tap)
        toast('Agent deleted');
      } else {
        setDeleteError(errMsg(err, 'Could not delete this agent. Try again.'));
      }
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
    if (removed) {
      setAgents((list) => list.filter((a) => getAgentId(a) !== id));
      if (selectedId === id) {
        setSelectedId(null);
        setIsCreating(false);
      }
      setConfirmDelete(null);
      setDeleteRefs(null);
      loadAgents();
    }
  };

  const handleDuplicate = async (id) => {
    try {
      const created = await duplicateAgent(id);
      await loadAgents();
      if (created) selectAgent(created);
      toast('Agent duplicated');
    } catch (err) {
      toast(errMsg(err, 'Failed to duplicate agent'), 'error');
    }
  };

  const stopPreview = useCallback(() => {
    if (audioRef.current) {
      try { audioRef.current.pause(); } catch {}
      audioRef.current = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setPreviewing(null);
  }, []);

  useEffect(() => stopPreview, [stopPreview]);

  const handlePreview = useCallback(async (voiceId) => {
    const vid = voiceId || form.voice;
    if (!vid) return;
    stopPreview();
    setPreviewing(vid);
    const text = form.firstMessage?.replace(/\{\{\w+\}\}/g, '').trim() || 'Hello, this is a voice preview.';
    try {
      const res = await previewVoice({ voice: vid, text, rate: form.speechRate ?? 4, pitch: form.speechPitch ?? 0, emotion: form.voiceEmotion || 'auto' });
      const b64 = res?.audioBase64 ?? res?.audio_base64;
      if (!b64) throw new Error('no audio');
      const audio = new Audio(`data:${res.mimeType || 'audio/mpeg'};base64,${b64}`);
      audioRef.current = audio;
      audio.onended = () => setPreviewing(null);
      audio.play().catch(() => setPreviewing(null));
    } catch {
      if ('speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(text);
        u.onend = () => setPreviewing(null);
        window.speechSynthesis.speak(u);
      } else {
        toast('Voice preview unavailable', 'error');
        setPreviewing(null);
      }
    }
  }, [form.voice, form.firstMessage, form.speechRate, form.speechPitch, form.voiceEmotion, stopPreview, toast]);

  const filtered = agents.filter((a) => {
    const q = query.trim().toLowerCase();
    return !q || [a.name, a.callType, a.language, a.description].some((x) => String(x ?? '').toLowerCase().includes(q));
  });
  const activeCount = agents.filter((a) => a.active !== false).length;
  const isOpen = isCreating || selectedId != null;

  // New users see templates first; once there are agents, "Your agents" + the editor come first (templates below).
  const templatesGallery = (
    <ProTemplatesGallery
      onUseTemplate={(tpl) => {
        setSelectedId(null);
        setIsCreating(true);
        setTab('basics');
        setForm({
          ...initialForm(),
          name: tpl.name || '',
          description: tpl.description || tpl.summary || '',
          callType: tpl.callType || 'outbound',
          language: tpl.language || 'en-US',
          voice: tpl.voice || 'aura-2-thalia-en',
          speechRate: tpl.speechRate ?? 4,
          speechPitch: tpl.speechPitch ?? 0,
          firstMessage: tpl.firstMessage || '',
          systemPrompt: tpl.systemPrompt || '',
          silenceThresholdMs: Math.min(3000, Math.max(100, tpl.silenceThresholdMs || 700)),
          bargeIn: tpl.bargeIn !== false,
          maxDurationMinutes: tpl.maxDurationMinutes || 8,
          amdEnabled: Boolean(tpl.amdEnabled),
          comfortNoise: tpl.comfortNoise !== false,
          comfortNoiseDb: tpl.comfortNoiseDb ?? -38,
          mode: tpl.mode || 'conversation_flow',
          guardrails: {
            neverDo: Array.isArray(tpl.guardrails?.neverDo) ? tpl.guardrails.neverDo : [],
            alwaysDo: Array.isArray(tpl.guardrails?.alwaysDo) ? tpl.guardrails.alwaysDo : [],
          },
          flowSteps: Array.isArray(tpl.flowSteps) ? tpl.flowSteps : [],
          tools: { calendar: true, email: true, sheets: false, transfer: false, dtmf: false, ...(tpl.tools || {}) },
          sheets: { ...initialForm().sheets, ...(tpl.sheets || {}) },
          speechShaping: { ...initialForm().speechShaping, ...(tpl.speechShaping || {}) },
          voicemailAction: tpl.voicemailAction || 'hangup',
          voicemailMessage: tpl.voicemailMessage || '',
          qaRubric: Array.isArray(tpl.qaRubric) ? tpl.qaRubric : [],
          scenarios: Array.isArray(tpl.scenarios) ? tpl.scenarios : [],
          templateId: tpl.templateId || tpl.id || '',
          profileFields: Array.isArray(tpl.profileFields) ? tpl.profileFields : [],
          faqs: Array.isArray(tpl.faqs) ? structuredClone(tpl.faqs) : [],
          humanStyle: tpl.humanStyle || 'natural',
          llmModel: tpl.llmModel || 'openai/gpt-oss-120b',
          voiceEmotion: tpl.voiceEmotion || 'auto',
          selfLearning: { enabled: Boolean(tpl.selfLearning?.enabled) },
          variableDefaults: { ...initialForm().variableDefaults, ...(tpl.variableDefaults || {}) },
        });
        setFormErrors({});
        toast('Template loaded. Edit any field, then save.');
        scrollToEditor();
      }}
    />
  );

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero
        art="agents"
        eyebrow="Voice agents"
        eyebrowIcon={Bot}
        title="Agents that sound human"
        subtitle="Design the personality, voice, knowledge and tools for every AI agent that answers or places your calls."
        actions={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="ov-btn-secondary ov-btn-lg"
              onClick={async () => {
                try {
                  const res = await migrateAgentsToDeepgram();
                  toast(`Switched ${res.updated || 0} agents to Deepgram Aura-2`, 'success');
                  loadAgents();
                } catch (e) {
                  toast(errMsg(e, 'Could not switch agents to Deepgram'), 'error');
                }
              }}
            >
              Use Aura-2 voices
            </button>
            <button type="button" className="ov-btn-primary ov-btn-lg" onClick={newAgent}>
              <Plus /> New agent
            </button>
          </div>
        }
      >
        <div className="flex flex-wrap gap-2" style={{ marginTop: 16 }}>
          <span className="ov-badge-neutral"><Bot size={12} /> {agents.length} agents</span>
          <span className="ov-badge-live"><span className="ov-dot ov-dot-pulse" /> {activeCount} active</span>
          <span className="ov-badge-neutral"><AudioLines size={12} /> {voices.length} voices</span>
        </div>
      </PageHero>

      {!listLoading && agents.length === 0 && templatesGallery}

      <div className="grid grid-cols-1 xl:grid-cols-[340px_1fr] gap-6 items-start">
        <Card
          title="Your agents"
          subtitle={`${agents.length} total`}
          icon={Bot}
          className="xl:sticky"
          style={{ top: 0 }}
          actions={<button type="button" className="ov-icon-btn" onClick={newAgent} title="New agent"><Plus /></button>}
        >
          <div style={{ position: 'relative', marginBottom: 12 }}>
            <Search size={15} className="ov-text-muted" style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }} />
            <input className="ov-input" style={{ paddingLeft: 34 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search agents…" />
          </div>
          {listLoading ? (
            <SkeletonRows rows={4} height={62} />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Bot}
              title={agents.length ? 'No matches' : 'No agents yet'}
              text={agents.length ? 'Try a different search.' : 'Create your first agent or start from a Pro template.'}
              action={!agents.length && <button type="button" className="ov-btn-primary ov-btn-sm" onClick={newAgent}><Plus /> Create agent</button>}
            />
          ) : (
            <div className="flex flex-col gap-2 ov-stagger" style={{ maxHeight: 560, overflowY: 'auto', margin: '0 -4px', padding: '0 4px' }}>
              {filtered.map((agent) => {
                const id = getAgentId(agent);
                const sel = id === selectedId;
                return (
                  <div
                    key={id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={sel}
                    onClick={() => selectAgent(agent)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectAgent(agent); } }}
                    className="group flex items-center gap-3 ov-card-hover"
                    style={{
                      padding: 10,
                      borderRadius: 14,
                      cursor: 'pointer',
                      border: `1px solid ${sel ? 'var(--ov-accent)' : 'var(--ov-border)'}`,
                      background: sel ? 'var(--ov-accent-bg)' : 'var(--ov-surface-alt)',
                      boxShadow: sel ? '0 0 0 3px color-mix(in srgb, var(--ov-accent) 18%, transparent)' : undefined,
                      transition: 'all .2s',
                    }}
                  >
                    <span style={{ width: 40, height: 40, borderRadius: 12, background: avatarFor(agent.name), color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700, flexShrink: 0, position: 'relative' }}>
                      {(agent.name || '?').trim().charAt(0).toUpperCase()}
                      <span style={{ position: 'absolute', right: -2, bottom: -2, width: 11, height: 11, borderRadius: '50%', border: '2px solid var(--ov-surface-solid)', background: agent.active !== false ? '#10b981' : 'var(--ov-text-muted)' }} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate" style={{ fontWeight: 600, fontSize: 14 }}>{agent.name || 'Untitled agent'}</div>
                      <div className="ov-text-muted truncate" style={{ fontSize: 12 }}>{callTypeLabel(agent.callType)} · {agent.language}</div>
                    </div>
                    <div className="flex items-center gap-1 opacity-60 group-hover:opacity-100" style={{ transition: 'opacity .2s' }}>
                      <button type="button" className="ov-icon-btn" style={{ width: 30, height: 30 }} title="Duplicate" onClick={(e) => { e.stopPropagation(); handleDuplicate(id); }}>
                        <Copy size={14} />
                      </button>
                      <button type="button" className="ov-icon-btn hover:ov-text-red" style={{ width: 30, height: 30 }} title="Delete" aria-label={`Delete ${agent.name || 'agent'}`} onClick={(e) => { e.stopPropagation(); askDelete(id); }}>
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <div ref={editorRef} style={{ scrollMarginTop: 16, minWidth: 0 }}>
          {!isOpen ? (
            <div className="ov-card">
              <EmptyState
                icon={Sparkles}
                title="Select an agent to edit"
                text="Pick an agent from the list, clone a Pro template, or start fresh with a new agent."
                action={<button type="button" className="ov-btn-primary" onClick={newAgent}><Plus /> New agent</button>}
              />
            </div>
          ) : (
            <form onSubmit={saveAgent} noValidate className="ov-card ov-animate-in" key={selectedId || 'new'}>
              <div className="ov-card-head" style={{ flexWrap: 'wrap', gap: 12 }}>
                <div className="flex items-center gap-3 min-w-0">
                  <span style={{ width: 46, height: 46, borderRadius: 14, background: avatarFor(form.name), color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: 18, flexShrink: 0 }}>
                    {(form.name || '?').trim().charAt(0).toUpperCase() || '?'}
                  </span>
                  <div className="min-w-0">
                    <div className="ov-card-title truncate">{form.name || (isCreating ? 'New agent' : 'Untitled agent')}</div>
                    <div className="ov-card-sub">{isCreating ? 'Not saved yet' : `${callTypeLabel(form.callType)} · ${form.language}`}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <label className="flex items-center gap-2" style={{ fontSize: 13, fontWeight: 600, marginRight: 4 }}>
                    <Switch checked={form.active} onChange={(v) => handleChange('active', v)} label="Active" />
                    <span className={form.active ? '' : 'ov-text-muted'}>{form.active ? 'Active' : 'Paused'}</span>
                  </label>
                  {!isCreating && (
                    <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => handleDuplicate(selectedId)}>
                      <Copy /> Duplicate
                    </button>
                  )}
                  {!isCreating && (
                    <button type="button" className="ov-btn-ghost ov-btn-sm ov-btn-danger-ghost" onClick={() => askDelete(selectedId)}>
                      <Trash2 /> Delete
                    </button>
                  )}
                  <button type="button" className="ov-btn-secondary ov-btn-sm" disabled={!selectedId} onClick={() => navigate(`/otovoice/test-lab?agentId=${selectedId}`)}>
                    <Play /> Test in lab
                  </button>
                  <button type="submit" className="ov-btn-primary ov-btn-sm" disabled={saving}>
                    {saving ? <Loader2 className="ov-spin" /> : <Save />} {isCreating ? 'Create' : 'Save'}
                  </button>
                </div>
              </div>

              <div className="ov-scroll-x" style={{ padding: '14px 20px 0' }}>
                <Tabs tabs={EDITOR_TABS} value={tab} onChange={setTab} />
              </div>

              <div className="ov-card-body">
                {tab !== 'basics' ? null : form.profileFields?.length > 0 ? (
                <div className="ov-card-alt" style={{ padding: 14, marginBottom: 16 }}>
                  <span className="ov-label">Clinic profile</span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {form.profileFields.map((f) => (
                      <Field key={f.key} label={f.label || f.key} className={f.multiline ? 'md:col-span-2' : ''} help={f.multiline ? 'One item per line.' : undefined}>
                        {f.multiline ? (
                          <textarea
                            className="ov-textarea"
                            style={{ minHeight: 76, fontSize: 13 }}
                            value={form.variableDefaults?.[f.key] || ''}
                            onChange={(e) => handleChange('variableDefaults', { ...(form.variableDefaults || {}), [f.key]: e.target.value })}
                            placeholder={f.placeholder || `{{${f.key}}}`}
                          />
                        ) : (
                          <input
                            className="ov-input"
                            value={form.variableDefaults?.[f.key] || ''}
                            onChange={(e) => {
                              const next = { ...(form.variableDefaults || {}), [f.key]: e.target.value };
                              if (f.key === 'clinic_name') next.company_name = e.target.value;
                              handleChange('variableDefaults', next);
                            }}
                            placeholder={f.placeholder || `{{${f.key}}}`}
                          />
                        )}
                      </Field>
                    ))}
                  </div>
                </div>
                ) : (
                <div className="ov-card-alt" style={{ padding: 14, marginBottom: 16 }}>
                  <span className="ov-label">Business profile</span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {BUSINESS_VARS.filter(([key]) => ['company_name', 'agent_name', 'offer_summary', 'business_hours', 'tone'].includes(key)).map(([key, label]) => (
                      <Field key={key} label={label}>
                        <input
                          className="ov-input"
                          value={form.variableDefaults?.[key] || ''}
                          onChange={(e) => handleChange('variableDefaults', { ...(form.variableDefaults || {}), [key]: e.target.value })}
                          placeholder={key === 'tone' ? 'warm, witty, and emotionally aware' : `{{${key}}}`}
                        />
                      </Field>
                    ))}
                  </div>
                </div>
                )}
                {tab === 'knowledge' && (
                  <div className="flex flex-col gap-5 ov-animate-in" key="knowledge">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <Field label="Self-learning" help="After each call, Nemotron drafts answers to questions the agent couldn't handle. You approve them; nothing goes live automatically.">
                        <label className="flex items-center gap-2" style={{ fontSize: 13, fontWeight: 600 }}>
                          <Switch checked={Boolean(form.selfLearning?.enabled)} onChange={(v) => handleChange('selfLearning', { enabled: v })} label="Self-learning" />
                          <span>{form.selfLearning?.enabled ? 'On' : 'Off'}</span>
                        </label>
                      </Field>
                    </div>
                    {selectedId ? (
                      <SelfLearningCard
                        agentId={selectedId}
                        enabled={Boolean(form.selfLearning?.enabled)}
                        toast={toast}
                        onApproved={(agent) => {
                          if (agent?.faqs) setForm((prev) => ({ ...prev, faqs: agent.faqs }));
                          loadAgents();
                        }}
                      />
                    ) : (
                      <div className="ov-text-muted" style={{ fontSize: 13 }}>Save the agent first. Self-Learning Suggestions appear here after real calls.</div>
                    )}
                    <ClinicKnowledgeEditor faqs={form.faqs} onChange={(faqs) => handleChange('faqs', faqs)} />
                  </div>
                )}
                {tab === 'basics' && (
                  <div className="flex flex-col gap-5 ov-animate-in" key="basics">
                    {isCreating && (
                      <div>
                        <span className="ov-label">Start from a preset</span>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                          {Object.entries(PRESETS).map(([key, p]) => {
                            const meta = PRESET_META[key];
                            const Icon = meta.icon;
                            const on = form.callType === p.callType && form.name === p.name;
                            return (
                              <button key={key} type="button" onClick={() => applyPreset(key)} className="ov-card-alt ov-card-hover flex items-start gap-3 text-left"
                                style={{ padding: 14, cursor: 'pointer', color: 'inherit', borderColor: on ? meta.glow : undefined }}
                              >
                                <span className="ov-icon-tile" style={{ color: meta.glow, background: `color-mix(in srgb, ${meta.glow} 14%, transparent)` }}><Icon /></span>
                                <span className="min-w-0">
                                  <span className="block" style={{ fontWeight: 600, fontSize: 14 }}>{p.name}</span>
                                  <span className="block ov-text-muted" style={{ fontSize: 12.5 }}>{meta.text}</span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <Field label={<>Name <span style={{ color: 'var(--ov-danger-text)' }}>*</span></>}>
                        <input className="ov-input" value={form.name} onChange={(e) => handleChange('name', e.target.value)} placeholder="e.g. Ava – Front desk"
                          style={formErrors.name ? { borderColor: 'var(--ov-danger-text)' } : undefined}
                        />
                        {formErrors.name && <span className="block" style={{ color: 'var(--ov-danger-text)', fontSize: 12, marginTop: 4 }}>{formErrors.name}</span>}
                      </Field>
                      <Field label="Call type">
                        <select className="ov-select" value={form.callType} onChange={(e) => handleChange('callType', e.target.value)}>
                          {CALL_TYPES.map((ct) => <option key={ct.value} value={ct.value}>{ct.label}</option>)}
                        </select>
                      </Field>
                      <Field label="Language">
                        <select className="ov-select" value={form.language} onChange={(e) => handleChange('language', e.target.value)}>
                          {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                        </select>
                      </Field>
                      <Field label="First message" help="The first thing the agent says when the call connects.">
                        <input className="ov-input" value={form.firstMessage} onChange={(e) => handleChange('firstMessage', e.target.value)} placeholder="Hello, how can I help you?" />
                      </Field>
                    </div>
                    <Field label="Description" help="Internal note — not spoken to callers.">
                      <textarea className="ov-textarea" style={{ minHeight: 90 }} value={form.description} onChange={(e) => handleChange('description', e.target.value)} placeholder="What this agent is for…" />
                    </Field>
                  </div>
                )}

                {tab === 'prompt' && (
                  <div className="flex flex-col gap-5 ov-animate-in" key="prompt">
                    <AgentModeAndFlowSection form={form} onChange={handleChange} />
                    <div>
                      <div className="flex items-center justify-between flex-wrap gap-2" style={{ marginBottom: 8 }}>
                        <span className="ov-label" style={{ margin: 0 }}>System prompt</span>
                        <span className="ov-text-muted ov-mono" style={{ fontSize: 11.5 }}>{form.systemPrompt.length.toLocaleString()} chars</span>
                      </div>
                      <textarea className="ov-textarea ov-mono" style={{ minHeight: 260, fontSize: 13 }} value={form.systemPrompt} onChange={(e) => handleChange('systemPrompt', e.target.value)} placeholder="You are a helpful voice assistant…" />
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {BUSINESS_VARS.map(([key, label]) => (
                          <Field key={key} label={label}>
                            <input
                              className="ov-input"
                              value={form.variableDefaults?.[key] || ''}
                              onChange={(e) => handleChange('variableDefaults', { ...(form.variableDefaults || {}), [key]: e.target.value })}
                            />
                          </Field>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-2" style={{ marginTop: 10 }}>
                        <span className="ov-text-muted flex items-center gap-1" style={{ fontSize: 12 }}><Braces size={13} /> Insert variable:</span>
                        {VARIABLES.map((v) => (
                          <button key={v} type="button" className="ov-badge-info ov-mono" style={{ cursor: 'pointer', border: 0 }} onClick={() => insertVariable(v)} title={`Insert ${v}`}>
                            {v}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {tab === 'voice' && (
                  <div className="flex flex-col gap-5 ov-animate-in" key="voice">
                    <Field label="Human expressiveness" help="How much the agent reacts, laughs lightly, and thinks out loud (Hmm, Mm-hmm, Haha). Pace also adapts to the caller's mood.">
                      <select className="ov-select" value={form.humanStyle || 'natural'} onChange={(e) => handleChange('humanStyle', e.target.value)}>
                        <option value="subtle">Subtle (polished, few fillers)</option>
                        <option value="natural">Natural (warm, light reactions)</option>
                        <option value="expressive">Expressive (most human, recommended for OtoDental)</option>
                      </select>
                    </Field>
                    <Field label="Live model" help="GPT-OSS 120B answers more carefully and won't guess on things missing from your knowledge base. GPT-OSS 20B is the automatic fallback.">
                      <select className="ov-select" value={form.llmModel || 'openai/gpt-oss-120b'} onChange={(e) => handleChange('llmModel', e.target.value)}>
                        <option value="openai/gpt-oss-120b">Groq · GPT-OSS 120B (default, most accurate)</option>
                        <option value="openai/gpt-oss-20b">Groq · GPT-OSS 20B (fastest)</option>
                      </select>
                    </Field>
                    <Field label="Voice" help={voices.some((v) => v.provider === 'cartesia') ? "Aura-2 voices are listed first. Cartesia Sonic voices add real emotion, sighs and laughter; if Cartesia ever fails, the call switches to a matching Aura-2 voice." : "Natural phone voices are listed first. Helena (warm) and Andromeda (casual) sound the most human. Use Preview to hear the current rate and pitch."}>
                      <VoicePicker value={form.voice} onChange={(id) => handleChange('voice', id)} onPreview={handlePreview} voices={voices} previewing={previewing} />
                    </Field>
                    {String(form.voice || '').startsWith('cartesia:') && (
                      <Field label="Voice emotion" help="Cartesia Sonic emotion. Auto follows the caller's mood: sympathetic when they're hurting, calm when nervous, apologetic when upset.">
                        <select className="ov-select" value={form.voiceEmotion || 'auto'} onChange={(e) => handleChange('voiceEmotion', e.target.value)}>
                          {CARTESIA_EMOTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </Field>
                    )}
                    <div className="flex items-center gap-2">
                      <button type="button" className="ov-btn-secondary" disabled={!form.voice || Boolean(previewing)} onClick={() => handlePreview(form.voice)}>
                        <Volume2 /> {previewing ? 'Playing preview…' : 'Preview voice'}
                      </button>
                      {previewing && (
                        <button type="button" className="ov-btn-ghost" onClick={stopPreview}>Stop</button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      <RangeField label="Speaking rate" value={form.speechRate ?? 4} unit="%" min={-10} max={15}
                        onChange={(v) => handleChange('speechRate', v)}
                        help="Slightly faster than default sounds more conversational. +2% to +5% is the usual range."
                      />
                      <RangeField label="Pitch" value={form.speechPitch ?? 0} unit="Hz" min={-8} max={8}
                        onChange={(v) => handleChange('speechPitch', v)}
                        help="Small shifts only. Leave at 0 unless the voice sounds too bright or too low."
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      <RangeField label="Endpointing threshold" value={form.silenceThresholdMs} unit="ms" min={100} max={3000}
                        onChange={(v) => handleChange('silenceThresholdMs', v)} error={formErrors.silenceThresholdMs}
                        help="How long the caller must be silent before the agent replies."
                      />
                      <RangeField label="Max call duration" value={form.maxDurationMinutes} unit="min" min={1} max={60}
                        onChange={(v) => handleChange('maxDurationMinutes', v)} error={formErrors.maxDurationMinutes}
                        help="Calls are ended gracefully after this limit."
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <ToggleRow title="Barge-in" text="Caller can interrupt the agent" checked={form.bargeIn} onChange={(v) => handleChange('bargeIn', v)} />
                      <ToggleRow title="Voicemail detection" text="Answering machine detection" checked={form.amdEnabled} onChange={(v) => handleChange('amdEnabled', v)} />
                      <ToggleRow title="Comfort noise" text="Quiet room tone so pauses are not dead silence" checked={form.comfortNoise} onChange={(v) => handleChange('comfortNoise', v)} />
                    </div>
                    {form.comfortNoise && (
                      <RangeField label="Comfort noise level" value={form.comfortNoiseDb ?? -38} unit="dB" min={-40} max={-35}
                        onChange={(v) => handleChange('comfortNoiseDb', v)}
                        help="Keep this very low. -38 dB is a soft office bed under the voice."
                      />
                    )}
                    <AgentLiveCallSettings form={form} handleChange={handleChange} agentId={selectedId} agents={agents} />
                    {selectedId && <AgentVersionsCard agentId={selectedId} onRestored={() => window.location.reload()} />}
                    {selectedId && <AbTestCard agentId={selectedId} />}
                    {selectedId && <WidgetCard agentId={selectedId} />}
                    {selectedId && <SipCard agentId={selectedId} />}
                  </div>
                )}

                {tab === 'tools' && (
                  <div className="flex flex-col gap-5 ov-animate-in" key="tools">
                    <div>
                      <span className="ov-label">Live tools</span>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <ToggleRow icon={CalendarCheck} title="Calendar" text="Check availability and book slots" checked={form.tools.calendar} onChange={(v) => handleNestedChange('tools', 'calendar', v)} />
                        <ToggleRow icon={Mail} title="Email" text="Send confirmations during the call" checked={form.tools.email} onChange={(v) => handleNestedChange('tools', 'email', v)} />
                        <ToggleRow icon={FileText} title="Google Sheets" text="Read live rows and append call results" checked={Boolean(form.tools.sheets)} onChange={(v) => handleNestedChange('tools', 'sheets', v)} />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <Field label="Google Sheet ID" help="Used to read live pricing, services, and leads.">
                        <input className="ov-input ov-mono" value={form.sheets?.spreadsheetId || ''} onChange={(e) => handleChange('sheets', { ...(form.sheets || {}), spreadsheetId: e.target.value })} placeholder="Spreadsheet ID" />
                      </Field>
                      <Field label="CSV URL fallback" help="Public CSV export URL if the Sheet API is unavailable.">
                        <input className="ov-input ov-mono" value={form.sheets?.csvUrl || ''} onChange={(e) => handleChange('sheets', { ...(form.sheets || {}), csvUrl: e.target.value })} placeholder="https://docs.google.com/spreadsheets/d/.../export?format=csv" />
                      </Field>
                    </div>
                    <div>
                      <span className="ov-label">After the call</span>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <ToggleRow icon={Sparkles} title="Auto-analyze" text="Summary, QA score and outcomes" checked={form.postCall.autoAnalyze} onChange={(v) => handleNestedChange('postCall', 'autoAnalyze', v)} />
                        <ToggleRow icon={Mail} title="Follow-up email" text="Draft and send a recap email" checked={form.postCall.sendFollowUpEmail} onChange={(v) => { handleNestedChange('postCall', 'sendFollowUpEmail', v); handleChange('postCallEmailEnabled', v); }} />
                        <ToggleRow icon={Mail} title="Post-call SMS" text="Text the caller after the call ends" checked={Boolean(form.postCallSmsEnabled)} onChange={(v) => handleChange('postCallSmsEnabled', v)} />
                      </div>
                    </div>
                    {form.postCallSmsEnabled && (
                      <Field label="SMS template" help="Variables: {{caller_name}}, {{business_name}}, {{booking_link}}, {{summary}}">
                        <textarea className="ov-input" rows={3} maxLength={800} value={form.postCallSmsTemplate || ''} onChange={(e) => handleChange('postCallSmsTemplate', e.target.value)} />
                      </Field>
                    )}
                    {(form.postCallEmailEnabled || form.postCall.sendFollowUpEmail) && (
                      <Field label="Reply-to email" help="Your business inbox. Recipients reply here; mail is sent from OTO Voice.">
                        <input className="ov-input" type="email" placeholder="frontdesk@yourbusiness.com" value={form.replyToEmail || ''} onChange={(e) => handleChange('replyToEmail', e.target.value)} />
                      </Field>
                    )}
                    <div className="ov-card-alt flex flex-col gap-3" style={{ padding: 12 }}>
                      <div style={{ fontWeight: 700 }}>Calendar integration</div>
                      <Field label="Provider">
                        <select className="ov-select" value={form.calendarProvider || 'none'} onChange={(e) => handleChange('calendarProvider', e.target.value)}>
                          <option value="none">None (Google Calendar connector if linked)</option>
                          <option value="calcom">Cal.com API</option>
                          <option value="webhook">Custom booking webhook (Zapier / Make / GHL / n8n)</option>
                        </select>
                      </Field>
                      {form.calendarProvider === 'calcom' && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <Field label="Cal.com API key"><input className="ov-input ov-mono" type="password" value={form.calApiKey || ''} onChange={(e) => handleChange('calApiKey', e.target.value)} placeholder="cal_live_..." /></Field>
                          <Field label="Event type ID"><input className="ov-input ov-mono" value={form.calEventTypeId || ''} onChange={(e) => handleChange('calEventTypeId', e.target.value)} /></Field>
                        </div>
                      )}
                      {form.calendarProvider === 'webhook' && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <Field label="Booking webhook URL"><input className="ov-input ov-mono" value={form.bookingWebhookUrl || ''} onChange={(e) => handleChange('bookingWebhookUrl', e.target.value)} placeholder="https://hooks.example.com/book" /></Field>
                          <Field label="Signing secret"><input className="ov-input ov-mono" type="password" value={form.bookingWebhookSecret || ''} onChange={(e) => handleChange('bookingWebhookSecret', e.target.value)} /></Field>
                        </div>
                      )}
                      <Field label="Booking link" help="Used in post-call SMS and email templates.">
                        <input className="ov-input" value={form.bookingLink || ''} onChange={(e) => handleChange('bookingLink', e.target.value)} placeholder="https://cal.com/your-team/intro" />
                      </Field>
                    </div>
                    <Field label="Webhook URL" help="We POST the call outcome JSON here when the call ends.">
                      <div style={{ position: 'relative' }}>
                        <Webhook size={15} className="ov-text-muted" style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)' }} />
                        <input className="ov-input ov-mono" style={{ paddingLeft: 34, fontSize: 13 }} value={form.postCall.webhookUrl} onChange={(e) => handleNestedChange('postCall', 'webhookUrl', e.target.value)} placeholder="https://example.com/webhook" />
                      </div>
                    </Field>
                    <CustomToolsEditor agentId={selectedId} />
                  </div>
                )}

                {tab === 'advanced' && (
                  <div className="ov-animate-in" key="advanced">
                    <AgentPhase3Accordion form={form} onChange={handleChange} knowledgeBases={knowledgeBases} />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap" style={{ padding: '14px 20px', borderTop: '1px solid var(--ov-border)' }}>
                <span className="ov-text-muted" style={{ fontSize: 12.5 }}>Changes apply to new calls immediately after saving.</span>
                <div className="flex items-center gap-2">
                  <button type="button" className="ov-btn-ghost" onClick={() => {
                    const current = agents.find((a) => getAgentId(a) === selectedId);
                    if (current) selectAgent(current); else newAgent();
                  }}>
                    <RotateCcw /> Reset
                  </button>
                  <button type="submit" className="ov-btn-primary" disabled={saving}>
                    {saving ? <Loader2 className="ov-spin" /> : <Save />} {saving ? 'Saving…' : isCreating ? 'Create agent' : 'Save agent'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>

      {(listLoading || agents.length > 0) && templatesGallery}

      <Modal
        open={!!confirmDelete}
        onClose={closeDelete}
        title="Delete agent?"
        subtitle={agents.find((a) => getAgentId(a) === confirmDelete)?.name}
        maxWidth={460}
      >
        <p className="ov-text-soft" style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.6 }}>
          This permanently removes the agent, its prompt, versions, website widget and SIP address. Past call logs stay.
        </p>
        {!deleteRefs ? (
          <div className="ov-text-muted flex items-center gap-2" style={{ fontSize: 13, marginBottom: 14 }}><Loader2 size={14} className="ov-spin" /> Checking where this agent is used…</div>
        ) : (deleteRefs.numbers?.length || deleteRefs.routes?.length || deleteRefs.campaigns?.length || deleteRefs.handoffAgents?.length) ? (
          <div className="ov-card-alt" style={{ padding: 12, marginBottom: 14, fontSize: 13, lineHeight: 1.6 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Used by</div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {deleteRefs.numbers?.map((n) => <li key={n.id}>Number {n.phoneNumber} <span className="ov-text-muted">(will be unassigned)</span></li>)}
              {deleteRefs.routes?.map((r) => <li key={r.phoneNumber}>OTO DIAL number {r.phoneNumber} <span className="ov-text-muted">(will be unassigned)</span></li>)}
              {deleteRefs.campaigns?.map((c) => (
                <li key={c.id}>Campaign "{c.name}" <span className={c.blocking ? 'ov-text-danger' : 'ov-text-muted'}>({c.status}{c.blocking ? ', stop it or switch its agent first' : ''})</span></li>
              ))}
              {deleteRefs.handoffAgents?.map((a) => <li key={a.id}>Handoff target of {a.name} <span className="ov-text-muted">(will be removed)</span></li>)}
            </ul>
          </div>
        ) : null}
        {deleteError && (
          <div role="alert" className="ov-badge-danger" style={{ display: 'block', padding: '10px 12px', borderRadius: 10, marginBottom: 14, fontSize: 13, lineHeight: 1.5, whiteSpace: 'normal' }}>{deleteError}</div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="ov-btn-ghost" onClick={closeDelete} disabled={deleting}>Cancel</button>
          <button
            type="button"
            className="ov-btn-primary"
            style={{ background: 'linear-gradient(135deg,#ef4444,#dc2626)' }}
            onClick={handleDelete}
            disabled={deleting || Boolean(deleteRefs?.campaigns?.some((c) => c.blocking))}
          >
            {deleting ? <Loader2 className="ov-spin" /> : <Trash2 />} {deleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
