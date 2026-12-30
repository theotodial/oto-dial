import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceIntegrationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    workspaceId: { type: String, default: "" },
    connectors: {
      googleCalendar: {
        status: { type: String, default: "not_configured" },
        encryptedCredentials: { type: String, default: "" },
        checkAvailability: { type: Boolean, default: true },
        bookSlot: { type: Boolean, default: true },
        reschedule: { type: Boolean, default: false },
      },
      email: {
        status: { type: String, default: "not_configured" },
        mode: { type: String, default: "smtp" },
        encryptedCredentials: { type: String, default: "" },
        fromAddress: { type: String, default: "" },
      },
      sms10dlc: {
        status: { type: String, default: "coming_soon" },
        enabled: { type: Boolean, default: false },
      },
      webhook: {
        status: { type: String, default: "not_configured" },
        url: { type: String, default: "" },
        encryptedSecret: { type: String, default: "" },
      },
      // HubSpot CRM: post-call contact + Call engagement push (private app token, encrypted).
      hubspot: {
        status: { type: String, default: "not_configured" },
        encryptedToken: { type: String, default: "" },
        tokenHint: { type: String, default: "" },
        pushCalls: { type: Boolean, default: true },
        connectedAt: { type: Date, default: null },
        lastSyncAt: { type: Date, default: null },
        lastError: { type: String, default: "" },
      },
      googleSheets: {
        status: { type: String, default: "not_configured" },
        spreadsheetId: { type: String, default: "" },
        csvUrl: { type: String, default: "" },
        range: { type: String, default: "Sheet1" },
        gid: { type: String, default: "0" },
        appendEnabled: { type: Boolean, default: true },
      },
    },
    providers: {
      liveLlm: {
        provider: { type: String, default: "groq_gpt_oss_20b" },
        model: { type: String, default: "" },
        baseUrl: { type: String, default: "" },
        encryptedApiKey: { type: String, default: "" },
      },
      postCallLlm: {
        provider: { type: String, default: "nvidia_nemotron_3_ultra" },
        model: { type: String, default: "" },
        baseUrl: { type: String, default: "" },
        encryptedApiKey: { type: String, default: "" },
      },
      stt: {
        provider: { type: String, default: "groq_whisper_turbo" },
        encryptedApiKey: { type: String, default: "" },
      },
      tts: {
        provider: { type: String, default: "deepgram" },
        voice: { type: String, default: "aura-2-thalia-en" },
        encryptedApiKey: { type: String, default: "" },
      },
    },
    numberRoutes: [
      {
        phoneNumber: { type: String, required: true, trim: true },
        agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent", default: null },
        direction: { type: String, enum: ["inbound", "outbound", "both"], default: "both" },
        enabled: { type: Boolean, default: true },
        updatedAt: { type: Date, default: Date.now },
      },
    ],
  },
  { collection: "otovoice_integrations", timestamps: true }
);

export const OtoVoiceIntegration = models.OtoVoiceIntegration || model("OtoVoiceIntegration", OtoVoiceIntegrationSchema);
export default OtoVoiceIntegration;
