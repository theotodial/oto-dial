import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Voicemail-drop audio for OTO Voice agents: uploaded recordings and messages rendered in the agent's own voice.
 * Served to the carrier at /api/otovoice-public/voicemail/<token> (64-hex unguessable token, no auth).
 */
const OtoVoiceVoicemailAudioSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    agentId: { type: Schema.Types.ObjectId, ref: "OtoVoiceAgent", index: true },
    kind: { type: String, enum: ["upload", "tts"], required: true },
    cacheKey: { type: String, default: "", index: true },
    token: { type: String, required: true, unique: true },
    mimeType: { type: String, default: "audio/mpeg" },
    bytes: { type: Number, default: 0 },
    data: { type: Buffer, required: true },
    text: { type: String, default: "" },
    voice: { type: String, default: "" },
  },
  { collection: "otovoice_voicemail_audio", timestamps: true }
);

export default mongoose.models.OtoVoiceVoicemailAudio || mongoose.model("OtoVoiceVoicemailAudio", OtoVoiceVoicemailAudioSchema);
