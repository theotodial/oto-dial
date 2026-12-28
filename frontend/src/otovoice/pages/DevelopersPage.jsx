import { Code2, KeyRound, Webhook, PhoneOutgoing, ShieldCheck } from "lucide-react";
import { PageHero, Card, HERO_ART } from "../components/ui";
import WebhooksAndApiKeysPanel from "../components/WebhooksAndApiKeysPanel";

const origin = typeof window !== "undefined" ? window.location.origin : "https://otodial.com";

function Code({ children }) {
  return <pre className="ov-mono ov-card-alt" style={{ padding: 14, fontSize: 12.5, overflowX: "auto", whiteSpace: "pre", lineHeight: 1.55 }}>{children}</pre>;
}

export default function DevelopersPage() {
  const call = `curl -X POST ${origin}/api/otovoice/triggers/call \\
  -H "X-OtoVoice-Api-Key: ovk_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "agentId": "AGENT_ID",
    "phone": "+14155552671",
    "first_name": "Sam",
    "variables": { "appointment_time": "Tue 3 PM" },
    "simulate": false
  }'`;
  const response = `201 { "ok": true, "mode": "live", "callId": "…", "toNumber": "+14155552671", "fromNumber": "+18335550100" }
402 { "error": "insufficient_balance" }      409 { "error": "number_on_dnc" } / "Outside calling window"
429 { "error": "concurrency_limit" }          400 { "error": "caller_id_not_owned" | "us_canada_only" }`;
  const payload = `POST <your webhook URL>
X-OtoVoice-Event: call.completed
X-OtoVoice-Timestamp: 1798484400000
X-OtoVoice-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with your webhook secret>

{
  "callId": "…", "agentId": "…", "direction": "outbound",
  "to": "+14155552671", "from": "+18335550100", "durationSeconds": 94,
  "outcome": "booked", "sentiment": "Positive", "goalMet": true,
  "summary": "Booked a cleaning for Tuesday 3 PM.",
  "extractedFields": { "appointment_booked": true, "insurance": "Delta Dental" },
  "transcript": [ { "role": "assistant", "text": "…" }, { "role": "user", "text": "…" } ]
}`;
  const verify = `import crypto from "node:crypto";

export function verifyOtoVoice(rawBody, headers, secret) {
  const ts = headers["x-otovoice-timestamp"];
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(ts + "." + rawBody).digest("hex");
  const got = String(headers["x-otovoice-signature"] || "");
  const fresh = Math.abs(Date.now() - Number(ts)) < 5 * 60 * 1000;
  return fresh && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}`;
  return (
    <div className="flex flex-col gap-6">
      <PageHero art={HERO_ART.connectors} eyebrow="Settings" eyebrowIcon={Code2} title="Developers" subtitle="Start real calls from your own app and receive signed results on your server." />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title="Start a call" subtitle="POST /api/otovoice/triggers/call" icon={PhoneOutgoing}>
          <div className="flex flex-col gap-3" style={{ fontSize: 13.5 }}>
            <p>Authenticate with a workspace API key in <code>X-OtoVoice-Api-Key</code> (or <code>Authorization: Bearer</code>). Keys are shown once and stored hashed.</p>
            <Code>{call}</Code>
            <p className="ov-text-muted">Live calls ring from one of your own numbers (add <code>"from"</code> to pick one), honour your Do-Not-Call list and calling hours, need wallet balance, and run the agent's <b>published</b> version. <code>"simulate": true</code> logs a dry run without dialing. Limit: 30 requests a minute per key.</p>
            <Code>{response}</Code>
          </div>
        </Card>
        <Card title="Call results webhook" subtitle="Sent when the call ends and analysis finishes" icon={Webhook}>
          <div className="flex flex-col gap-3" style={{ fontSize: 13.5 }}>
            <Code>{payload}</Code>
            <p className="flex items-center gap-2"><ShieldCheck size={16} /> Verify every delivery before trusting it:</p>
            <Code>{verify}</Code>
            <p className="ov-text-muted">Failed deliveries retry with backoff; see each attempt below. Webhook URLs must be public https/http addresses.</p>
          </div>
        </Card>
      </div>
      <Card title="Keys and webhook" subtitle="Create, rotate or revoke keys and set your webhook" icon={KeyRound}>
        <WebhooksAndApiKeysPanel />
      </Card>
    </div>
  );
}
