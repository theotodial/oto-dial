import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceAgentSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    language: { type: String, default: "en-US" },
    callType: {
      type: String,
      enum: ["inbound", "outbound", "appointment_setter", "support", "custom"],
      default: "appointment_setter",
    },
    firstMessage: { type: String, default: "" },
    voice: { type: String, default: "aura-2-thalia-en" },
    speechRate: { type: Number, default: 4 },
    speechPitch: { type: Number, default: 0 },
    systemPrompt: { type: String, default: "" },
    variables: [{ type: String }],
    variableDefaults: { type: Schema.Types.Mixed, default: {} },
    tools: {
      calendar: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      sheets: { type: Boolean, default: false },
      transfer: { type: Boolean, default: false },
      dtmf: { type: Boolean, default: false },
    },
    postCall: {
      autoAnalyze: { type: Boolean, default: true },
      sendFollowUpEmail: { type: Boolean, default: false },
      webhookUrl: { type: String, default: "" },
    },
    postCallSmsEnabled: { type: Boolean, default: false },
    postCallSmsTemplate: { type: String, default: "" },
    postCallEmailEnabled: { type: Boolean, default: false },
    replyToEmail: { type: String, default: "" },
    calendarProvider: { type: String, enum: ["none", "calcom", "webhook"], default: "none" },
    calApiKeyEnc: { type: String, default: "" },
    calEventTypeId: { type: String, default: "" },
    bookingWebhookUrl: { type: String, default: "" },
    bookingWebhookSecretEnc: { type: String, default: "" },
    bookingLink: { type: String, default: "" },
    silenceThresholdMs: { type: Number, default: 500 },
    // How quickly the caller can cut the agent off: low = needs ~0.6 s of speech, high = ~0.25 s.
    interruptionSensitivity: { type: String, enum: ["low", "medium", "high"], default: "medium" },
    // Live transfer target for real phone calls (E.164, US/Canada). Empty = transfer tool off.
    transferNumber: { type: String, default: "" },
    // cold = blind hand-off; warm = hold the caller, brief the human with the AI's summary, then connect.
    transferMode: { type: String, enum: ["cold", "warm", "warm_whisper"], default: "cold" },
    transferEnabled: { type: Boolean, default: false },
    transferConditions: { type: String, default: "" },
    // Custom function tools (customer HTTPS endpoints). Header values encrypted (headersEnc); see tools/customTools.js.
    customTools: { type: [Schema.Types.Mixed], default: [] },
    // Regulated-industry controls (see compliance/compliance.js): disclosure, recording notice, ID verification, PII redaction, retention.
    compliance: { type: Schema.Types.Mixed, default: null },
    // Cross-call memory per phone number (recall on the next call, update after each call).
    memoryEnabled: { type: Boolean, default: true },
    transferWhisper: { type: String, default: "" },
    transferFallback: { type: String, enum: ["resume_ai", "end_call"], default: "resume_ai" },
    transferTimeoutSecs: { type: Number, default: 25 },
    // AI IVR / dispatch: named departments the agent can route to (transfer_call "destination").
    transferDestinations: [{ _id: false, id: String, name: String, number: String, description: { type: String, default: "" } }],
    // Agent-to-agent handoff: other agents on this account that can take over a live call (handoff_to_agent tool).
    handoffTargets: [{ _id: false, agentId: String, name: String, description: { type: String, default: "" } }],
    // Custom post-call extraction fields (boolean / text / number / selector).
    analysisFields: [
      {
        _id: false,
        key: String,
        label: String,
        type: { type: String, enum: ["boolean", "text", "number", "selector"], default: "text" },
        description: { type: String, default: "" },
        options: { type: [String], default: [] },
      },
    ],
    // Versioning: real phone calls use the published snapshot; the Test Lab always uses the draft.
    publishedVersion: { type: Number, default: 0 },
    // A/B test of published versions: { enabled, variants: [{ version, weight }], startedAt, stoppedAt }. Not part of snapshots.
    abTest: { type: Schema.Types.Mixed, default: null },
    // Website call widget: { enabled, publicKey, allowedDomains, buttonLabel, color, position, maxMinutes, callsPerIpPerHour, dailyCap, maxConcurrent }
    widget: { type: Schema.Types.Mixed, default: null },
    // BYO SIP inbound address: { enabled, user (ov + 20 hex), callsPerHour }
    sipUri: { type: Schema.Types.Mixed, default: null },
    versions: [
      {
        _id: false,
        version: Number,
        note: { type: String, default: "" },
        publishedAt: Date,
        snapshot: { type: Schema.Types.Mixed },
      },
    ],
    bargeIn: { type: Boolean, default: true },
    maxDurationMinutes: { type: Number, default: 5 },
    amdEnabled: { type: Boolean, default: false },
    comfortNoise: { type: Boolean, default: true },
    comfortNoiseDb: { type: Number, default: -38 },
    active: { type: Boolean, default: true },
    mode: { type: String, enum: ["single_prompt", "conversation_flow"], default: "single_prompt" },
    guardrails: {
      neverDo: { type: [String], default: [] },
      alwaysDo: { type: [String], default: [] },
    },
    flowSteps: [
      {
        id: String,
        name: String,
        instruction: String,
        transitionCondition: String,
        allowedTools: { type: [String], default: [] },
        fallbackPrompt: String,
        nextStepId: { type: String, default: "" },
      },
    ],
    knowledgeBaseIds: [{ type: Schema.Types.ObjectId, ref: "OtoVoiceKnowledgeBase" }],
    templateId: { type: String, default: "" },
    // Template-defined editable profile fields rendered at the top of the editor (values live in variableDefaults).
    profileFields: [
      {
        _id: false,
        key: String,
        label: String,
        placeholder: { type: String, default: "" },
        multiline: { type: Boolean, default: false },
      },
    ],
    // Built-in editable Q&A knowledge, always in the live prompt (OtoDental dental FAQs, approved self-learning entries).
    faqs: [
      {
        _id: false,
        id: String,
        topic: { type: String, default: "" },
        question: { type: String, default: "" },
        answer: { type: String, default: "" },
        source: { type: String, default: "template" },
      },
    ],
    humanStyle: { type: String, enum: ["subtle", "natural", "expressive"], default: "natural" },
    // Live LLM for the streaming engine (Groq). 120b answers more carefully; 20b stays as the automatic fallback.
    llmModel: { type: String, enum: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"], default: "openai/gpt-oss-120b" },
    // Cartesia Sonic emotion preset (only used with a cartesia:* voice). "auto" follows the caller's mood.
    voiceEmotion: { type: String, enum: ["auto", "content", "happy", "sympathetic", "calm", "enthusiastic", "affectionate", "confident"], default: "auto" },
    selfLearning: {
      enabled: { type: Boolean, default: false },
    },
    speechShaping: {
      enabled: { type: Boolean, default: true },
      maxSentences: { type: Number, default: 2 },
      fillerPhrases: {
        type: [String],
        default: ["Just a second...", "Let me check that real quick..."],
      },
      silenceRepromptSeconds: { type: Number, default: 12 },
      silenceRepromptText: { type: String, default: "Are you still there?" },
      maxSilenceReprompts: { type: Number, default: 1 },
    },
    sheets: {
      spreadsheetId: { type: String, default: "" },
      csvUrl: { type: String, default: "" },
      range: { type: String, default: "Sheet1" },
      gid: { type: String, default: "0" },
      appendEnabled: { type: Boolean, default: true },
    },
    voicemailAction: {
      type: String,
      enum: ["hangup", "leave_tts", "leave_audio"],
      default: "hangup",
    },
    voicemailMessage: { type: String, default: "" },
    voicemailAudioUrl: { type: String, default: "" },
    qaRubric: [
      {
        id: String,
        criterion: String,
        description: { type: String, default: "" },
      },
    ],
    scenarios: [
      {
        id: String,
        name: String,
        userPrompt: String,
        expectedBehavior: { type: String, default: "" },
        expectedTools: { type: [String], default: [] },
        forbiddenPhrases: { type: [String], default: [] },
      },
    ],
  },
  { collection: "otovoice_agents", timestamps: true }
);

// Public lookups: website widget key and BYO SIP user.
OtoVoiceAgentSchema.index({ "widget.publicKey": 1 }, { sparse: true });
OtoVoiceAgentSchema.index({ "sipUri.user": 1 }, { sparse: true });

export const OtoVoiceAgent = models.OtoVoiceAgent || model("OtoVoiceAgent", OtoVoiceAgentSchema);
export default OtoVoiceAgent;
