import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceCallSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: String, default: "" },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent" },
    agentName: { type: String, default: "" },
    mode: { type: String, enum: ["webrtc_test", "phone_outbound", "phone_inbound", "web_widget"], default: "webrtc_test" },
    status: { type: String, enum: ["queued", "ringing", "active", "completed", "failed", "no_answer", "busy"], default: "completed" },
    testCall: { type: Boolean, default: false },
    endReason: { type: String, default: "" },
    carrier: {
      provider: { type: String, default: "" },
      callControlId: { type: String, default: "", index: true },
      answeredAt: { type: Date },
      hangupCause: { type: String, default: "" },
      amdResult: { type: String, default: "" },
      channel: { type: String, default: "" }, // "sip" for BYO SIP inbound
    },
    extracted: { type: Schema.Types.Mixed, default: null },
    // CRM push result: { provider: "hubspot", status: synced | failed, contactId, contactCreated, engagementId, error, at }
    crmSync: { type: Schema.Types.Mixed, default: null },
    // Voicemail drop: { detected, action, result, beep, via (recording | agent_voice | carrier_tts), left, at }
    voicemail: { type: Schema.Types.Mixed, default: null },
    // Transfers: { mode (cold | warm), to, status (dialing | briefing | bridged | no_answer | failed), reason, summary, at, bridgedAt }
    transfer: { type: Schema.Types.Mixed, default: null },
    // Agent-to-agent handoffs on this call: [{ fromAgentId, fromName, toAgentId, toName, label, summary, at }]
    handoffs: { type: [Schema.Types.Mixed], default: undefined },
    // { disclosureRequired, disclosureGiven, recordingNotice, identityVerificationRequired, piiRedacted, retentionDays }
    compliance: { type: Schema.Types.Mixed, default: null },
    retentionPurgedAt: { type: Date },
    agentVersion: { type: Number, default: 0 },
    // A/B test: the published version this call was assigned (0/absent = not part of a test).
    abVariant: { type: Number },
    rawDurationSeconds: { type: Number, default: 0 },
    billedMinutes: { type: Number, default: 0 },
    costUsd: { type: Number, default: 0 },
    latency: {
      vadEndToSttMs: { type: Number },
      sttMs: { type: Number },
      llmTtftMs: { type: Number },
      ttsMs: { type: Number },
      ttsFirstByteMs: { type: Number },
      totalMs: { type: Number },
      totalTurnLatencyMs: { type: Number },
    },
    outcome: { type: String, default: "neutral" },
    summary: { type: String, default: "" },
    actionItems: { type: [String], default: [] },
    outcomeJson: { type: Schema.Types.Mixed },
    emailDraft: {
      to: { type: String, default: "" },
      subject: { type: String, default: "" },
      body: { type: String, default: "" },
    },
    audioUrl: { type: String, default: "" },
    transcript: [
      {
        role: { type: String },
        text: { type: String },
        ts: { type: Date },
        toolCalls: { type: Schema.Types.Mixed },
      },
    ],
    toolCalls: [
      {
        name: { type: String },
        args: { type: Schema.Types.Mixed },
        result: { type: Schema.Types.Mixed },
        mode: { type: String },
        ts: { type: Date },
      },
    ],
    startedAt: { type: Date },
    endedAt: { type: Date },
    callerPhone: { type: String, default: "" },
    contactId: { type: Schema.Types.ObjectId, ref: "OtoVoiceContact" },
    selfLearning: { type: Schema.Types.Mixed, default: null },
    qaResult: {
      sentiment: { type: String, enum: ["Positive", "Neutral", "Negative", ""], default: "" },
      goalAchieved: { type: Boolean, default: false },
      score: { type: Number, default: 0 },
      checklist: [{ criterion: String, passed: Boolean, reason: String }],
      evaluatedAt: Date,
    },
    campaignId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCampaign", default: null },
    campaignLeadId: { type: Schema.Types.ObjectId, ref: "OtoVoiceCampaignLead", default: null },
    direction: { type: String, enum: ["inbound", "outbound", ""], default: "" },
    toNumber: { type: String, default: "" },
    fromNumber: { type: String, default: "" },
    calendarEventId: { type: String, default: "" },
    bookingStatus: { type: String, default: "" },
    bookingEventId: { type: String, default: "" },
    bookingStart: { type: Date, default: null },
    postCallSms: { type: Schema.Types.Mixed, default: null },
    postCallEmail: { type: Schema.Types.Mixed, default: null },
    concurrencyLimitHit: { type: Boolean, default: false },
    turnLatencies: [
      {
        turn: { type: Number },
        vadEndToSttMs: { type: Number },
        sttMs: { type: Number },
        llmTtftMs: { type: Number },
        ttsFirstByteMs: { type: Number },
        totalTurnLatencyMs: { type: Number },
        ts: { type: Date },
      },
    ],
  },
  { collection: "otovoice_calls", timestamps: true }
);

export const OtoVoiceCall = models.OtoVoiceCall || model("OtoVoiceCall", OtoVoiceCallSchema);
export default OtoVoiceCall;
