import { useState } from 'react';
import {
  ToggleLeft,
  ToggleRight,
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  FileText,
  Phone,
  Mic,
  CheckCheck,
} from 'lucide-react';

const ALLOWED_TOOLS = [
  'check_calendar_availability',
  'book_calendar_slot',
  'reschedule_calendar_slot',
  'send_email_confirmation',
  'transfer_call',
  'send_dtmf',
];

const DEFAULT_STEPS = [
  { name: 'Greeting', instruction: 'Greet the customer warmly and introduce yourself.', transitionCondition: '', fallbackPrompt: '', allowedTools: [] },
  { name: 'Qualify', instruction: 'Ask discovery questions to qualify the lead.', transitionCondition: '', fallbackPrompt: '', allowedTools: [] },
  { name: 'Handle Objection', instruction: 'Listen to objections and respond with empathy.', transitionCondition: '', fallbackPrompt: '', allowedTools: [] },
  { name: 'Book Calendar', instruction: 'Offer available calendar slots and book the meeting.', transitionCondition: '', fallbackPrompt: '', allowedTools: ['check_calendar_availability', 'book_calendar_slot'] },
  { name: 'Confirm', instruction: 'Send email confirmation and recap next steps.', transitionCondition: '', fallbackPrompt: '', allowedTools: ['send_email_confirmation'] },
  { name: 'End / Transfer', instruction: 'Thank the customer or transfer if needed.', transitionCondition: '', fallbackPrompt: '', allowedTools: ['transfer_call', 'send_dtmf'] },
];

const DEFAULT_RUBRIC = [
  { criterion: 'Greeting & Introduction', description: 'Agent greeted the customer and introduced themselves clearly.' },
  { criterion: 'Qualification', description: 'Agent asked relevant discovery questions to qualify the lead.' },
  { criterion: 'Call Closure', description: 'Agent confirmed next steps or transferred appropriately.' },
];

const t = (s, key, fallback) => (s && s[key]) || fallback;

export function AgentModeAndFlowSection({ form, onChange, s }) {
  const [guardrailsOpen, setGuardrailsOpen] = useState(false);
  const mode = form.mode || 'single_prompt';
  const isSingle = mode === 'single_prompt';

  const setMode = (m) => onChange('mode', m);

  const updateGuardrails = (field) => (e) => {
    onChange(['guardrails', field], e.target.value.split('\n').filter(Boolean));
  };

  const addStep = () => {
    const steps = [...(form.flowSteps || [])];
    steps.push({
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: `Step ${steps.length + 1}`,
      instruction: '',
      transitionCondition: '',
      fallbackPrompt: '',
      allowedTools: [],
    });
    onChange('flowSteps', steps);
  };

  const loadStandardFlow = () => {
    onChange(
      'flowSteps',
      DEFAULT_STEPS.map((step, i) => ({ ...step, id: `std-${i}` }))
    );
  };

  const moveStep = (from, to) => {
    const steps = [...(form.flowSteps || [])];
    const [removed] = steps.splice(from, 1);
    steps.splice(to, 0, removed);
    onChange('flowSteps', steps);
  };

  const deleteStep = (index) => {
    const steps = [...(form.flowSteps || [])];
    steps.splice(index, 1);
    onChange('flowSteps', steps);
  };

  const toggleTool = (stepIndex, tool) => {
    const steps = [...(form.flowSteps || [])];
    const current = steps[stepIndex].allowedTools || [];
    steps[stepIndex].allowedTools = current.includes(tool)
      ? current.filter((t) => t !== tool)
      : [...current, tool];
    onChange('flowSteps', steps);
  };

  const updateStepField = (stepIndex, field) => (e) => {
    onChange(['flowSteps', stepIndex, field], e.target.value);
  };

  return (
    <section className="ov-space-y-4">
      <div className="ov-flex ov-items-center ov-gap-2 ov-border ov-rounded ov-surface-alt ov-p-2">
        <button type="button" className={`ov-flex-1 ov-py-2 ov-rounded ov-text-sm font-medium transition ${isSingle ? 'ov-accent-bg ov-accent' : 'ov-text-muted hover:ov-text'}`}
          onClick={() => setMode('single_prompt')}
        >
          <ToggleLeft className="ov-w-4 ov-h-4 ov-mr-2" />
          {t(s, 'modeSingle', 'Single Prompt (Default)')}
        </button>
        <button type="button" className={`ov-flex-1 ov-py-2 ov-rounded ov-text-sm font-medium transition ${!isSingle ? 'ov-accent-bg ov-accent' : 'ov-text-muted hover:ov-text'}`}
          onClick={() => setMode('conversation_flow')}
        >
          <ToggleRight className="ov-w-4 ov-h-4 ov-mr-2" />
          {t(s, 'modeFlow', 'Conversation Flow (Multi-Step)')}
        </button>
      </div>

      {isSingle ? (
        <div className="ov-border ov-rounded ov-surface-alt ov-p-4 ov-space-y-3">
          <button type="button" className="ov-flex ov-items-center ov-gap-2 ov-w-full ov-py-2 ov-px-3 ov-text-left ov-text-sm ov-text-muted hover:ov-text ov-btn-ghost"
            onClick={() => setGuardrailsOpen(!guardrailsOpen)}
          >
            {guardrailsOpen ? (
              <ChevronUp className="ov-w-4 ov-h-4" />
            ) : (
              <ChevronDown className="ov-w-4 ov-h-4" />
            )}
            {t(s, 'guardrails', 'Guardrails (Always Do / Never Do)')}
          </button>
          {guardrailsOpen && (
            <div className="ov-space-y-3">
              <div>
                <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                  {t(s, 'alwaysDo', 'Always Do')}
                </label>
                <textarea
                  className="ov-input ov-w-full ov-min-h-[80px]"
                  value={(form.guardrails?.alwaysDo || []).join('\n')}
                  onChange={updateGuardrails('alwaysDo')}
                />
              </div>
              <div>
                <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                  {t(s, 'neverDo', 'Never Do')}
                </label>
                <textarea
                  className="ov-input ov-w-full ov-min-h-[80px]"
                  value={(form.guardrails?.neverDo || []).join('\n')}
                  onChange={updateGuardrails('neverDo')}
                />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="ov-border ov-rounded ov-surface-alt ov-p-4 ov-space-y-4">
          <div className="ov-flex ov-items-center ov-justify-between ov-gap-2">
            <h3 className="ov-text-sm ov-font-semibold ov-text">
              {t(s, 'flowSteps', 'Flow Steps')}
            </h3>
            <div className="ov-flex ov-items-center ov-gap-2">
              <button type="button" className="ov-btn-ghost ov-text-sm ov-flex ov-items-center ov-gap-1"
                onClick={addStep}
              >
                <Plus className="ov-w-4 ov-h-4" />
                {t(s, 'addStep', 'Add Step')}
              </button>
              <button type="button" className="ov-btn-ghost ov-text-sm ov-flex ov-items-center ov-gap-1"
                onClick={loadStandardFlow}
              >
                <FileText className="ov-w-4 ov-h-4" />
                {t(s, 'loadStandard', 'Load Standard Sales Flow')}
              </button>
            </div>
          </div>

          {(form.flowSteps || []).map((step, i) => (
            <div
              key={step.id || i}
              className="ov-border ov-rounded ov-p-3 ov-space-y-3 ov-bg-white/30"
            >
              <div className="ov-flex ov-items-center ov-justify-between ov-gap-2">
                <span className="ov-text-xs ov-font-mono ov-text-muted">
                  {i + 1}
                </span>
                <div className="ov-flex ov-items-center ov-gap-1">
                  {i > 0 && (
                    <button type="button" className="ov-btn-ghost ov-p-1 ov-text-xs"
                      onClick={() => moveStep(i, i - 1)}
                      disabled={i === 0}
                    >
                      <ArrowUp className="ov-w-3 ov-h-3" />
                    </button>
                  )}
                  {i < (form.flowSteps || []).length - 1 && (
                    <button type="button" className="ov-btn-ghost ov-p-1 ov-text-xs"
                      onClick={() => moveStep(i, i + 1)}
                      disabled={i === (form.flowSteps || []).length - 1}
                    >
                      <ArrowDown className="ov-w-3 ov-h-3" />
                    </button>
                  )}
                  <button type="button" className="ov-btn-ghost ov-p-1 ov-text-xs ov-text-muted hover:ov-text-red"
                    onClick={() => deleteStep(i)}
                  >
                    <Trash2 className="ov-w-3 ov-h-3" />
                  </button>
                </div>
              </div>
              <div className="ov-grid ov-grid-cols-1 sm:ov-grid-cols-2 ov-gap-3">
                <div>
                  <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                    {t(s, 'stepName', 'Step Name')}
                  </label>
                  <input
                    className="ov-input ov-w-full"
                    value={step.name || ''}
                    onChange={updateStepField(i, 'name')}
                  />
                </div>
                <div>
                  <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                    {t(s, 'transitionCondition', 'Transition Condition')}
                  </label>
                  <input
                    className="ov-input ov-w-full"
                    value={step.transitionCondition || ''}
                    onChange={updateStepField(i, 'transitionCondition')}
                  />
                </div>
              </div>
              <div>
                <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                  {t(s, 'instruction', 'Instruction')}
                </label>
                <textarea
                  className="ov-input ov-w-full ov-min-h-[80px]"
                  value={step.instruction || ''}
                  onChange={updateStepField(i, 'instruction')}
                />
              </div>
              <div>
                <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                  {t(s, 'fallbackPrompt', 'Fallback Prompt')}
                </label>
                <input
                  className="ov-input ov-w-full"
                  value={step.fallbackPrompt || ''}
                  onChange={updateStepField(i, 'fallbackPrompt')}
                />
              </div>
              <div className="ov-grid ov-grid-cols-1 sm:ov-grid-cols-3 ov-gap-2">
                {ALLOWED_TOOLS.map((tool) => (
                  <label
                    key={tool}
                    className="ov-flex ov-items-center ov-gap-2 ov-text-xs ov-text-muted ov-cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      className="ov-input ov-w-4 ov-h-4 ov-shrink-0"
                      checked={(step.allowedTools || []).includes(tool)}
                      onChange={() => toggleTool(i, tool)}
                    />
                    {tool}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function AgentPhase3Accordion({ form, onChange, knowledgeBases = [], s }) {
  const [openSection, setOpenSection] = useState(null);

  const toggleSection = (key) =>
    setOpenSection(openSection === key ? null : key);
  const isOpen = (key) => openSection === key;

  const toggleKb = (kbId) => {
    const ids = form.knowledgeBaseIds || [];
    onChange(
      'knowledgeBaseIds',
      ids.includes(kbId) ? ids.filter((id) => id !== kbId) : [...ids, kbId]
    );
  };

  const toggleTool = (tool) => {
    const tools = form.tools || {};
    onChange('tools', { ...tools, [tool]: !tools[tool] });
  };

  const toggleSpeech = () => {
    const ss = form.speechShaping || {};
    onChange('speechShaping', { ...ss, enabled: !ss.enabled });
  };

  const updateSpeechField = (field) => (e) => {
    onChange(['speechShaping', field], e.target.value);
  };

  const addCriterion = () => {
    const rubric = form.qaRubric || [];
    onChange('qaRubric', [
      ...rubric,
      { id: `crit-${Date.now()}`, criterion: '', description: '' },
    ]);
  };

  const removeCriterion = (id) => {
    onChange(
      'qaRubric',
      (form.qaRubric || []).filter((c) => c.id !== id)
    );
  };

  const updateCriterion = (id, field, value) => {
    onChange(
      'qaRubric',
      (form.qaRubric || []).map((c) =>
        c.id === id ? { ...c, [field]: value } : c
      )
    );
  };

  const loadDefaultRubric = () => {
    onChange(
      'qaRubric',
      DEFAULT_RUBRIC.map((c, i) => ({ ...c, id: `rubric-${i}` }))
    );
  };

  return (
    <section className="ov-space-y-4">
      <AccordionCard
        title={t(s, 'kb', 'Knowledge Bases (RAG)')}
        key="kb"
        isOpen={isOpen('kb')}
        onToggle={() => toggleSection('kb')}
      >
        <div className="ov-space-y-3">
          <div className="ov-flex ov-items-center ov-gap-2 ov-text-sm ov-text-muted">
            <FileText className="ov-w-4 ov-h-4" />
            <span>{t(s, 'kbAttached', 'Attached')}</span>:{' '}
            <span className="ov-text ov-font-medium">
              {form.knowledgeBaseIds?.length || 0}
            </span>{' / '}
            {knowledgeBases.length}
          </div>
          {knowledgeBases.length === 0 ? (
            <p className="ov-text-xs ov-text-muted">
              {t(s, 'kbNone', 'No knowledge bases found. Create one in Knowledge Base first.')}
            </p>
          ) : (
            <div className="ov-grid ov-grid-cols-1 sm:ov-grid-cols-2 ov-gap-2">
              {knowledgeBases.map((kb) => (
                <label
                  key={(kb._id || kb.id)}
                  className="ov-flex ov-items-center ov-gap-2 ov-text-sm ov-cursor-pointer"
                >
                  <input
                    type="checkbox"
                    className="ov-input ov-w-4 ov-h-4 ov-shrink-0"
                    checked={(form.knowledgeBaseIds || []).includes((kb._id || kb.id))}
                    onChange={() => toggleKb((kb._id || kb.id))}
                  />
                  {kb.name || (kb._id || kb.id)}
                </label>
              ))}
            </div>
          )}
        </div>
      </AccordionCard>

      <AccordionCard
        title={t(s, 'telephony', 'Telephony Actions (Transfer & IVR/DTMF)')}
        key="telephony"
        isOpen={isOpen('telephony')}
        onToggle={() => toggleSection('telephony')}
      >
        <div className="ov-space-y-3">
          <ToggleRow
            label={t(s, 'transfer', 'Call Transfer — Cold & Warm via FreeSWITCH')}
            checked={!!(form.tools?.transfer)}
            onChange={() => toggleTool('transfer')}
            icon={<Phone className="ov-w-4 ov-h-4" />}
          />
          <ToggleRow
            label={t(s, 'dtmf', 'IVR / Keypad Navigation — send_dtmf 0-9, *, #')}
            checked={!!(form.tools?.dtmf)}
            onChange={() => toggleTool('dtmf')}
            icon={<Mic className="ov-w-4 ov-h-4" />}
          />
        </div>
      </AccordionCard>

      <AccordionCard
        title={t(s, 'speech', 'Speech Shaping, Silence & Voicemail')}
        key="speech"
        isOpen={isOpen('speech')}
        onToggle={() => toggleSection('speech')}
      >
        <div className="ov-space-y-3">
          <div
            className="ov-flex ov-items-center ov-gap-2 ov-text-sm ov-cursor-pointer"
            onClick={toggleSpeech}
          >
            <input
              type="checkbox"
              className="ov-input ov-w-4 ov-h-4 ov-shrink-0"
              checked={!!(form.speechShaping?.enabled)}
              readOnly
            />
            <span>
              {t(s, 'speechShaping', 'Colloquial Speech Shaping — spoken numbers/dates/currency, contractions, 1-2 sentences, zero markdown')}
            </span>
          </div>
          <div>
            <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
              {t(s, 'fillerPhrases', 'Filler Phrases (comma-separated)')}
            </label>
            <input
              className="ov-input ov-w-full"
              value={form.speechShaping?.fillerPhrases || ''}
              onChange={updateSpeechField('fillerPhrases')}
            />
          </div>
          <div className="ov-grid ov-grid-cols-1 sm:ov-grid-cols-2 ov-gap-3">
            <div>
              <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                {t(s, 'silenceRepromptSeconds', 'Silence Reprompt Seconds')}
              </label>
              <input
                className="ov-input ov-w-full"
                type="number"
                min="0"
                value={form.speechShaping?.silenceRepromptSeconds ?? 8}
                onChange={(e) =>
                  onChange(['speechShaping', 'silenceRepromptSeconds'], Number(e.target.value) || 8)
                }
              />
            </div>
            <div>
              <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                {t(s, 'silenceRepromptText', 'Silence Reprompt Text')}
              </label>
              <input
                className="ov-input ov-w-full"
                value={form.speechShaping?.silenceRepromptText || 'Hey, are you still there?'}
                onChange={updateSpeechField('silenceRepromptText')}
              />
            </div>
          </div>
          <div>
            <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
              {t(s, 'voicemailAction', 'Voicemail Action')}
            </label>
            <select
              className="ov-select ov-w-full"
              value={form.voicemailAction || 'hangup'}
              onChange={(e) => onChange('voicemailAction', e.target.value)}
            >
              <option value="hangup">
                {t(s, 'vmHangup', 'Hang Up Immediately')}
              </option>
              <option value="leave_tts">
                {t(s, 'vmTts', 'Leave TTS Voicemail')}
              </option>
              <option value="leave_audio">
                {t(s, 'vmAudio', 'Leave Pre-Recorded Voicemail')}
              </option>
            </select>
          </div>
          {form.voicemailAction === 'leave_tts' && (
            <div>
              <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                {t(s, 'voicemailMessage', 'Voicemail Message (TTS)')}
              </label>
              <textarea
                className="ov-input ov-w-full ov-min-h-[80px]"
                value={form.voicemailMessage || ''}
                onChange={(e) => onChange('voicemailMessage', e.target.value)}
              />
            </div>
          )}
          {form.voicemailAction === 'leave_audio' && (
            <div>
              <label className="ov-block ov-text-xs ov-text-muted ov-mb-1">
                {t(s, 'voicemailAudioUrl', 'Pre-Recorded Audio URL')}
              </label>
              <input
                className="ov-input ov-w-full"
                value={form.voicemailAudioUrl || ''}
                onChange={(e) => onChange('voicemailAudioUrl', e.target.value)}
              />
            </div>
          )}
        </div>
      </AccordionCard>

      <AccordionCard
        title={t(s, 'qa', 'Post-Call AI QA Rubric')}
        key="qa"
        isOpen={isOpen('qa')}
        onToggle={() => toggleSection('qa')}
      >
        <div className="ov-space-y-3">
          <div className="ov-flex ov-items-center ov-justify-between ov-gap-2">
            <button type="button" className="ov-btn-ghost ov-text-sm ov-flex ov-items-center ov-gap-1"
              onClick={addCriterion}
            >
              <Plus className="ov-w-4 ov-h-4" />
              {t(s, 'addCriterion', 'Add Criterion')}
            </button>
            <button type="button" className="ov-btn-ghost ov-text-sm ov-flex ov-items-center ov-gap-1"
              onClick={loadDefaultRubric}
            >
              <CheckCheck className="ov-w-4 ov-h-4" />
              {t(s, 'loadDefaultRubric', 'Load Default Rubric')}
            </button>
          </div>
          {(form.qaRubric || []).map((c) => (
            <div
              key={c.id}
              className="ov-grid ov-grid-cols-1 sm:ov-grid-cols-12 ov-gap-2 ov-items-end"
            >
              <div className="sm:ov-col-span-5">
                <input
                  className="ov-input ov-w-full"
                  value={c.criterion}
                  onChange={(e) => updateCriterion(c.id, 'criterion', e.target.value)}
                />
              </div>
              <div className="sm:ov-col-span-5">
                <input
                  className="ov-input ov-w-full"
                  value={c.description}
                  onChange={(e) => updateCriterion(c.id, 'description', e.target.value)}
                />
              </div>
              <div className="sm:ov-col-span-2">
                <button type="button" className="ov-btn-ghost ov-text-xs ov-text-muted hover:ov-text-red ov-w-full"
                  onClick={() => removeCriterion(c.id)}
                >
                  <Trash2 className="ov-w-3 ov-h-3 ov-mr-1" />
                  {t(s, 'remove', 'Remove')}
                </button>
              </div>
            </div>
          ))}
        </div>
      </AccordionCard>
    </section>
  );
}

function AccordionCard({ title, children, isOpen, onToggle }) {
  return (
    <div className="ov-border ov-rounded ov-surface-alt ov-overflow-hidden">
      <button type="button" className="ov-flex ov-items-center ov-justify-between ov-w-full ov-px-4 ov-py-3 ov-text-left ov-text-sm ov-font-semibold ov-text ov-transition"
        onClick={onToggle}
      >
        {title}
        <ChevronDown
          className={`ov-w-4 ov-h-4 ov-transition-transform ${isOpen ? 'ov-rotate-180' : ''}`}
        />
      </button>
      {isOpen && (
        <div className="ov-border-t ov-border ov-p-4 ov-space-y-3">
          {children}
        </div>
      )}
    </div>
  );
}

function ToggleRow({ label, checked, onChange, icon }) {
  return (
    <div
      className="ov-flex ov-items-center ov-gap-3 ov-text-sm ov-cursor-pointer ov-select-none"
      onClick={onChange}
    >
      {icon}
      <span>{label}</span>
      <input
        type="checkbox"
        className="ov-input ov-w-4 ov-h-4 ov-shrink-0 ov-ml-auto"
        checked={checked}
        readOnly
      />
    </div>
  );
}
