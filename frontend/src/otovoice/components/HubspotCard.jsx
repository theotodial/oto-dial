import { useEffect, useState } from "react";
import { Users, Loader2, PlugZap, Unplug, CheckCircle2 } from "lucide-react";
import { Card, Field, Switch, errMsg } from "./ui";
import { getHubspot, saveHubspot, disconnectHubspot, testHubspot } from "../api";

/** HubSpot CRM: after every real call, find-or-create the contact and log the call with summary, outcome and extracted fields. */
export default function HubspotCard() {
  const [h, setH] = useState(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { getHubspot().then((d) => setH(d.hubspot)).catch(() => setH({ status: "not_configured", pushCalls: true })); }, []);
  const run = async (kind, fn, ok) => {
    setBusy(kind); setMsg("");
    try { const d = await fn(); if (d?.hubspot) setH(d.hubspot); setMsg(ok); if (kind === "save") setToken(""); }
    catch (e) { setMsg(errMsg(e, "HubSpot request failed")); }
    finally { setBusy(""); }
  };
  const connected = h?.status === "connected";
  return (
    <Card title="HubSpot CRM" subtitle="Log every call on the contact in HubSpot" icon={Users} className="ov-card-hover"
      actions={connected ? <span className="ov-badge-live"><span className="ov-dot ov-dot-pulse" />Connected</span> : <span className="ov-badge-neutral">Not configured</span>}>
      <div className="flex flex-col gap-3">
        <p className="ov-text-muted" style={{ fontSize: 12 }}>
          After each phone or website call, OTO Voice finds the contact by phone number (or email the caller gave), creates it if new,
          and adds a Call activity with the summary, outcome and extracted fields. Works on HubSpot's free CRM.
          Create a private app in HubSpot (Settings › Integrations › Private apps) with the scopes <b>crm.objects.contacts.read</b> and <b>crm.objects.contacts.write</b>, then paste its access token.
        </p>
        <Field label={connected ? "Replace access token" : "Private app access token"} help={connected && h.portalHint ? "Saved token: " + h.portalHint : "Encrypted on save; never shown again."}>
          <input className="ov-input" type="password" autoComplete="off" placeholder="pat-na1-…" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        {connected && (
          <div className="ov-card-alt flex items-center justify-between gap-3" style={{ padding: "10px 14px" }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Send calls to HubSpot</div>
              <div className="ov-text-muted" style={{ fontSize: 12 }}>Test Lab browser tests are never sent.</div>
            </div>
            <Switch checked={h.pushCalls !== false} label="Send calls to HubSpot" onChange={(v) => run("toggle", () => saveHubspot({ pushCalls: v }), v ? "Calls will be sent to HubSpot." : "Call push paused.")} />
          </div>
        )}
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" className="ov-btn-primary" disabled={!token.trim() || !!busy} onClick={() => run("save", () => saveHubspot({ token }), "HubSpot connected.")}>
            {busy === "save" ? <Loader2 className="ov-spin" /> : <PlugZap size={14} />} {connected ? "Save token" : "Connect HubSpot"}
          </button>
          {connected && <button type="button" className="ov-btn-ghost" disabled={!!busy} onClick={() => run("test", testHubspot, "Token works.")}>{busy === "test" ? <Loader2 className="ov-spin" /> : <CheckCircle2 size={14} />} Test</button>}
          {connected && <button type="button" className="ov-btn-ghost" disabled={!!busy} onClick={() => window.confirm("Disconnect HubSpot? Calls stop syncing.") && run("off", disconnectHubspot, "HubSpot disconnected.")}><Unplug size={14} /> Disconnect</button>}
        </div>
        {connected && (h.lastSyncAt || h.lastError) && (
          <div className="ov-text-muted" style={{ fontSize: 12 }}>
            {h.lastSyncAt ? "Last sync: " + new Date(h.lastSyncAt).toLocaleString() : ""}{h.lastError ? " · Last error: " + h.lastError : ""}
          </div>
        )}
        <p className="ov-text-muted" style={{ fontSize: 12 }}>Using Zapier, Make, Pipedrive or another CRM? Add a webhook in the Webhooks & API tab; every call sends the same data as a signed call.completed event.</p>
        {msg && <div className="ov-text-muted" style={{ fontSize: 13 }} role="status">{msg}</div>}
      </div>
    </Card>
  );
}
