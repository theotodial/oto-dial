// Local harness: Node engine proxy (auth + agent config) in front of a running Pipecat worker.
// Stubs Mongo models so it needs no database. Usage:
//   USE_PIPECAT_ENGINE=true JWT_SECRET=x node scripts/verify-otovoice-engine.mjs  (prints a token, listens on :5055)
import http from "node:http";
import jwt from "jsonwebtoken";
import OtoVoiceAgent from "../src/models/otovoice/OtoVoiceAgent.js";
import OtoVoiceCall from "../src/models/otovoice/OtoVoiceCall.js";
import { attachOtoVoiceEngineProxy } from "../src/services/otovoice/engine/engineProxy.js";

const agent = {
  _id: "harness-agent",
  userId: "harness-user",
  name: "Sarah",
  systemPrompt: "You are Sarah, the friendly receptionist at {{company_name}}. Whitening is 199 dollars. Friday openings: 2pm, 3pm, 4pm. Collect the caller's name and book them.",
  firstMessage: "Hi, thanks for calling {{company_name}}, this is {{agent_name}}!",
  voice: "aura-2-thalia-en",
  variableDefaults: { company_name: "Bright Smile Dental" },
  silenceThresholdMs: 500,
};
OtoVoiceAgent.findOne = (q) => ({ lean: async () => (String(q.userId) === agent.userId ? agent : null) });
OtoVoiceCall.create = async (doc) => {
  console.log("HARNESS_SAVED_CALL", JSON.stringify({ turns: doc.turnLatencies.length, transcript: doc.transcript.length, avgTtfa: doc.latency.totalMs }));
  return { _id: "harness-call" };
};
OtoVoiceCall.findByIdAndUpdate = async () => null;

const server = http.createServer((_req, res) => res.end("ok"));
attachOtoVoiceEngineProxy(server);
server.listen(5055, "127.0.0.1", () => {
  console.log("HARNESS_TOKEN " + jwt.sign({ userId: agent.userId }, process.env.JWT_SECRET, { expiresIn: "10m" }));
});
