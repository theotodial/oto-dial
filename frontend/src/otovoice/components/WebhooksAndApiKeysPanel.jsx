import { useState, useEffect, useCallback } from "react";
import { Save, Send, Webhook, Key, RefreshCw, Copy, Trash2, Plus, Loader2, CheckCircle2, AlertCircle, History } from "lucide-react";
import { getWebhookConfig, updateWebhookConfig, listWebhookDeliveries, sendTestWebhook, listApiKeys, createApiKey, rotateApiKey, revokeApiKey } from "../api";
import { Card, EmptyState, SkeletonRows, Field } from "./ui";

function Notice({ type, children }) {
  if (!children) return null;
  const ok = type === "success";
  return (
    <div className="flex items-center gap-2 ov-animate-in" role="alert" style={{ padding: "10px 12px", borderRadius: 10, fontSize: 13, background: ok ? "var(--ov-success-bg)" : "var(--ov-danger-bg)", color: ok ? "var(--ov-success-text)" : "var(--ov-danger-text)", border: `1px solid ${ok ? "var(--ov-success-border)" : "var(--ov-danger-border)"}` }}>
      {ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
      {children}
    </div>
  );
}

export default function WebhooksAndApiKeysPanel() {
  const [webhookConfig, setWebhookConfig] = useState({ url: "", secret: "", hasSecret: false });
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [webhookMessage, setWebhookMessage] = useState("");
  const [webhookMessageType, setWebhookMessageType] = useState("success");
  const [deliveries, setDeliveries] = useState([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [apiKeys, setApiKeys] = useState([]);
  const [apiKeysLoading, setApiKeysLoading] = useState(false);
  const [newKeyLabel, setNewKeyLabel] = useState("");
  const [generateLoading, setGenerateLoading] = useState(false);
  const [revealedKey, setRevealedKey] = useState(null);
  const [keyMessage, setKeyMessage] = useState("");
  const [keyMessageType, setKeyMessageType] = useState("success");

  const fetchWebhookConfig = useCallback(async () => {
    try {
      const data = await getWebhookConfig();
      setWebhookConfig({ url: data.url ?? "", secret: "", hasSecret: !!data.hasSecret });
    } catch {
      setWebhookMessage("Failed to load webhook config.");
      setWebhookMessageType("error");
    }
  }, []);

  const fetchDeliveries = useCallback(async () => {
    setDeliveriesLoading(true);
    try {
      setDeliveries((await listWebhookDeliveries()) ?? []);
    } catch {
      setDeliveries([]);
    } finally {
      setDeliveriesLoading(false);
    }
  }, []);

  const fetchApiKeys = useCallback(async () => {
    setApiKeysLoading(true);
    try {
      setApiKeys((await listApiKeys()) ?? []);
    } catch {
      setApiKeys([]);
    } finally {
      setApiKeysLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchWebhookConfig();
    fetchDeliveries();
    fetchApiKeys();
  }, [fetchWebhookConfig, fetchDeliveries, fetchApiKeys]);

  const handleSaveWebhook = async (e) => {
    e.preventDefault();
    setWebhookLoading(true);
    setWebhookMessage("");
    try {
      const payload = { url: webhookConfig.url };
      if (webhookConfig.secret.trim()) payload.secret = webhookConfig.secret;
      await updateWebhookConfig(payload);
      setWebhookMessage("Webhook configuration saved.");
      setWebhookMessageType("success");
      await fetchWebhookConfig();
    } catch {
      setWebhookMessage("Failed to save webhook configuration.");
      setWebhookMessageType("error");
    } finally {
      setWebhookLoading(false);
    }
  };

  const handleSendTest = async () => {
    setWebhookLoading(true);
    setWebhookMessage("");
    try {
      await sendTestWebhook();
      setWebhookMessage("Test payload sent. Check the delivery log.");
      setWebhookMessageType("success");
      await fetchDeliveries();
    } catch {
      setWebhookMessage("Failed to send test payload.");
      setWebhookMessageType("error");
    } finally {
      setWebhookLoading(false);
    }
  };

  const revealFrom = (data, label) => {
    if (!data?.rawKey) return false;
    setRevealedKey({ rawKey: data.rawKey, prefix: data.keyPrefix ?? data.rawKey.slice(0, 8), label: data.label ?? label });
    return true;
  };

  const handleCreateApiKey = async () => {
    if (!newKeyLabel.trim()) return;
    setGenerateLoading(true);
    setKeyMessage("");
    setRevealedKey(null);
    try {
      const data = await createApiKey({ label: newKeyLabel.trim() });
      setKeyMessage(revealFrom(data, newKeyLabel) ? "API key generated. Copy it now; it won't be shown again." : "API key created.");
      setKeyMessageType("success");
      setNewKeyLabel("");
      await fetchApiKeys();
    } catch {
      setKeyMessage("Failed to create API key.");
      setKeyMessageType("error");
    } finally {
      setGenerateLoading(false);
    }
  };

  const handleRotateApiKey = async (id) => {
    if (!window.confirm("Rotate this key? The current key stops working immediately.")) return;
    setGenerateLoading(true);
    setRevealedKey(null);
    try {
      if (revealFrom(await rotateApiKey(id), "")) {
        setKeyMessage("API key rotated. Copy the new key now.");
        setKeyMessageType("success");
      }
      await fetchApiKeys();
    } catch {
      setKeyMessage("Failed to rotate API key.");
      setKeyMessageType("error");
    } finally {
      setGenerateLoading(false);
    }
  };

  const handleRevokeApiKey = async (id) => {
    if (!window.confirm("Revoke this API key?")) return;
    try {
      await revokeApiKey(id);
      setKeyMessage("API key revoked.");
      setKeyMessageType("success");
      await fetchApiKeys();
    } catch {
      setKeyMessage("Failed to revoke API key.");
      setKeyMessageType("error");
    }
  };

  const copyToClipboard = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setKeyMessage("Key copied to clipboard.");
      setKeyMessageType("success");
    } catch {
      setKeyMessage("Failed to copy key.");
      setKeyMessageType("error");
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <div className="grid grid-cols-1 2xl:grid-cols-2 gap-6">
      <Card title="Signed CRM webhooks" subtitle="Receive HMAC-signed call events at your HTTPS endpoint" icon={Webhook}>
        <form onSubmit={handleSaveWebhook} className="flex flex-col gap-3">
          <Field label="Webhook URL">
            <input className="ov-input" value={webhookConfig.url} onChange={(e) => setWebhookConfig((p) => ({ ...p, url: e.target.value }))} placeholder="https://your-crm.example.com/otovoice/webhooks" required />
          </Field>
          <Field
            label={
              <span className="flex items-center gap-2">
                Signing secret {webhookConfig.hasSecret && <span className="ov-badge-live">Configured</span>}
              </span>
            }
          >
            <input type="password" className="ov-input" value={webhookConfig.secret} onChange={(e) => setWebhookConfig((p) => ({ ...p, secret: e.target.value }))} placeholder={webhookConfig.hasSecret ? "Leave blank to keep the existing secret" : "Enter a signing secret"} autoComplete="new-password" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="ov-btn-primary" disabled={webhookLoading}>
              {webhookLoading ? <Loader2 className="ov-spin" /> : <Save />} Save webhook
            </button>
            <button type="button" className="ov-btn-secondary" onClick={handleSendTest} disabled={webhookLoading || !webhookConfig.url}>
              <Send /> Send test
            </button>
          </div>
          <Notice type={webhookMessageType}>{webhookMessage}</Notice>
        </form>

        <div className="flex items-center justify-between" style={{ margin: "20px 0 10px" }}>
          <div className="flex items-center gap-2" style={{ fontWeight: 700, fontSize: 13.5 }}>
            <History size={15} className="ov-accent" /> Delivery log
          </div>
          <button type="button" className="ov-icon-btn" style={{ width: 30, height: 30 }} onClick={fetchDeliveries} aria-label="Refresh deliveries">
            <RefreshCw className={deliveriesLoading ? "ov-spin" : ""} />
          </button>
        </div>
        {deliveriesLoading && !deliveries.length ? (
          <SkeletonRows rows={3} height={38} />
        ) : deliveries.length === 0 ? (
          <p className="ov-text-muted" style={{ fontSize: 13 }}>No deliveries yet. Send a test to verify your endpoint.</p>
        ) : (
          <div className="ov-table-wrap ov-scroll ov-stack-sm" style={{ maxHeight: 300 }}>
            <table className="ov-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Status</th>
                  <th>HTTP</th>
                  <th>Tries</th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id} title={d.lastError || undefined}>
                    <td className="ov-text-muted ov-stack-wide" data-label="Time" style={{ whiteSpace: "nowrap" }}>{new Date(d.occurredAt).toLocaleString()}</td>
                    <td className="ov-mono" data-label="Event" style={{ fontSize: 12 }}>{d.event}</td>
                    <td data-label="Status">
                      <span className={d.status === "delivered" ? "ov-badge-live" : "ov-badge-danger"}>
                        <span className="ov-dot" />
                        {d.status}
                      </span>
                    </td>
                    <td className="ov-mono" data-label="HTTP">{d.httpStatus ?? "—"}</td>
                    <td className="ov-mono" data-label="Tries">{d.attempts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Inbound trigger API keys" subtitle="Start calls from your own systems" icon={Key}>
        <p className="ov-text-muted" style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 14 }}>
          Send <span className="ov-kbd">POST /api/otovoice/triggers/call</span> with the <span className="ov-kbd">X-OtoVoice-Api-Key</span> header.
        </p>
        <div className="flex gap-2">
          <input className="ov-input" value={newKeyLabel} onChange={(e) => setNewKeyLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handleCreateApiKey()} placeholder="Key label, e.g. HubSpot" />
          <button type="button" className="ov-btn-primary" onClick={handleCreateApiKey} disabled={generateLoading || !newKeyLabel.trim()}>
            {generateLoading ? <Loader2 className="ov-spin" /> : <Plus />} Generate
          </button>
        </div>
        <div style={{ marginTop: 12 }}>
          <Notice type={keyMessageType}>{keyMessage}</Notice>
        </div>

        {revealedKey && (
          <div className="ov-animate-in" style={{ marginTop: 12, padding: 14, borderRadius: 14, background: "var(--ov-brand-gradient-soft)", border: "1px solid var(--ov-accent)" }}>
            <div className="flex items-center justify-between gap-2" style={{ marginBottom: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>New key{revealedKey.label ? ` · ${revealedKey.label}` : ""} (shown once)</span>
              <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={() => copyToClipboard(revealedKey.rawKey)}>
                <Copy /> Copy
              </button>
            </div>
            <div className="ov-mono" style={{ fontSize: 12.5, wordBreak: "break-all", padding: 10, borderRadius: 10, background: "var(--ov-surface-solid)", border: "1px solid var(--ov-border)" }}>{revealedKey.rawKey}</div>
            <pre className="ov-mono ov-scroll" style={{ fontSize: 11.5, marginTop: 10, padding: 10, borderRadius: 10, background: "var(--ov-surface-alt)", overflow: "auto", color: "var(--ov-text-soft)" }}>
              {`curl -X POST ${origin}/api/otovoice/triggers/call \\
  -H "Content-Type: application/json" \\
  -H "X-OtoVoice-Api-Key: ${revealedKey.rawKey}" \\
  -d '{"phone":"+15550000000","flowId":"welcome"}'`}
            </pre>
          </div>
        )}

        <div style={{ marginTop: 18 }}>
          {apiKeysLoading && !apiKeys.length ? (
            <SkeletonRows rows={2} height={44} />
          ) : apiKeys.length === 0 ? (
            <EmptyState icon={Key} title="No API keys" text="Generate a key to trigger AI calls from your CRM or backend." />
          ) : (
            <div className="ov-table-wrap ov-stack-sm">
              <table className="ov-table">
                <thead>
                  <tr>
                    <th>Label</th>
                    <th>Key</th>
                    <th>Status</th>
                    <th>Last used</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {apiKeys.map((k) => (
                    <tr key={k.id}>
                      <td className="ov-stack-wide" data-label="Label" style={{ fontWeight: 600 }}>{k.label}</td>
                      <td className="ov-mono ov-text-muted" data-label="Key" style={{ fontSize: 12 }}>{k.keyPrefix}…</td>
                      <td data-label="Status">
                        <span className={k.active ? "ov-badge-live" : "ov-badge-neutral"}>{k.active ? "Active" : "Revoked"}</span>
                      </td>
                      <td className="ov-text-muted" data-label="Last used">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "Never"}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }} className="ov-stack-actions">
                        {k.active && (
                          <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => handleRotateApiKey(k.id)} disabled={generateLoading} title="Rotate">
                            <RefreshCw />
                          </button>
                        )}
                        <button type="button" className="ov-btn-ghost ov-btn-sm" style={{ color: "var(--ov-danger-text)" }} onClick={() => handleRevokeApiKey(k.id)} title="Revoke">
                          <Trash2 />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
