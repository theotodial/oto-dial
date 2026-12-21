import { useState, useEffect, useCallback } from "react";
import {
  Save,
  Send,
  ShieldAlert,
  Key,
  RefreshCw,
  Copy,
  Trash2,
  CheckCircle,
  XCircle,
  Clock,
  Code,
  Link,
} from "lucide-react";
import {
  getWebhookConfig,
  updateWebhookConfig,
  listWebhookDeliveries,
  sendTestWebhook,
  listApiKeys,
  createApiKey,
  rotateApiKey,
  revokeApiKey,
} from "../api";

export default function WebhooksAndApiKeysPanel() {
  const [webhookConfig, setWebhookConfig] = useState({
    url: "",
    secret: "",
    hasSecret: false,
  });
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
      setWebhookConfig({
        url: data.url ?? "",
        secret: data.secret ?? "",
        hasSecret: !!data.hasSecret,
      });
    } catch (err) {
      setWebhookMessage("Failed to load webhook config.");
      setWebhookMessageType("error");
    }
  }, []);

  const fetchDeliveries = useCallback(async () => {
    setDeliveriesLoading(true);
    try {
      const data = await listWebhookDeliveries();
      setDeliveries(data ?? []);
    } catch (err) {
      setDeliveries([]);
    } finally {
      setDeliveriesLoading(false);
    }
  }, []);

  const fetchApiKeys = useCallback(async () => {
    setApiKeysLoading(true);
    try {
      const data = await listApiKeys();
      setApiKeys(data ?? []);
    } catch (err) {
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
    } catch (err) {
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
      setWebhookMessage("Test payload sent. Check delivery log.");
      setWebhookMessageType("success");
      await fetchDeliveries();
    } catch (err) {
      setWebhookMessage("Failed to send test payload.");
      setWebhookMessageType("error");
    } finally {
      setWebhookLoading(false);
    }
  };

  const handleCreateApiKey = async () => {
    if (!newKeyLabel.trim()) return;
    setGenerateLoading(true);
    setKeyMessage("");
    setRevealedKey(null);
    try {
      const data = await createApiKey({ label: newKeyLabel.trim() });
      if (data.rawKey) {
        setRevealedKey({
          rawKey: data.rawKey,
          prefix: data.keyPrefix ?? data.rawKey.slice(0, 8),
          label: data.label ?? newKeyLabel,
        });
        setKeyMessage("API key generated. Copy it now; it will not be shown again.");
        setKeyMessageType("success");
      } else {
        setKeyMessage("API key created.");
        setKeyMessageType("success");
      }
      setNewKeyLabel("");
      await fetchApiKeys();
    } catch (err) {
      setKeyMessage("Failed to create API key.");
      setKeyMessageType("error");
    } finally {
      setGenerateLoading(false);
    }
  };

  const handleRotateApiKey = async (id) => {
    setGenerateLoading(true);
    setRevealedKey(null);
    try {
      const data = await rotateApiKey(id);
      if (data.rawKey) {
        setRevealedKey({
          rawKey: data.rawKey,
          prefix: data.keyPrefix ?? data.rawKey.slice(0, 8),
          label: data.label ?? "",
        });
        setKeyMessage("API key rotated. Copy the new key now.");
        setKeyMessageType("success");
      }
      await fetchApiKeys();
    } catch (err) {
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
    } catch (err) {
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

  return (
    <div className="ov-space-y-6">
      <section className="ov-card ov-p-6">
        <div className="ov-flex ov-items-center ov-gap-2 ov-mb-4">
          <ShieldAlert className="ov-w-5 ov-h-5" />
          <h2 className="ov-text-lg ov-font-semibold">Signed CRM Webhooks</h2>
        </div>
        <p className="ov-text-sm ov-text-muted-foreground ov-mb-4">
          Receive signed events at your HTTPS endpoint. OTO Voice signs payloads with your configured secret.
        </p>

        <form onSubmit={handleSaveWebhook} className="ov-grid ov-gap-4 ov-mb-4">
          <div className="ov-flex ov-items-center ov-gap-2">
            <label className="ov-text-sm ov-font-medium">Webhook URL</label>
            <span className="ov-text-xs ov-text-muted-foreground">https://...</span>
          </div>
          <input
            className="ov-input"
            value={webhookConfig.url}
            onChange={(e) =>
              setWebhookConfig((prev) => ({ ...prev, url: e.target.value }))
            }
            placeholder="https://your-crm.example.com/otovoice/webhooks"
            required
          />

          <div className="ov-flex ov-items-center ov-gap-2">
            <label className="ov-text-sm ov-font-medium">Signing Secret</label>
            {webhookConfig.hasSecret && (
              <span className="ov-text-xs ov-bg-success ov-text-success-foreground ov-px-2 ov-py-0.5 ov-rounded">
                Secret configured
              </span>
            )}
          </div>
          <input
            type="password"
            className="ov-input"
            value={webhookConfig.secret}
            onChange={(e) =>
              setWebhookConfig((prev) => ({ ...prev, secret: e.target.value }))
            }
            placeholder="Leave blank to keep existing secret"
          />

          <div className="ov-flex ov-items-center ov-gap-2">
            <button
              type="submit"
              className="ov-btn-primary"
              disabled={webhookLoading}
            >
              <Save className="ov-w-4 ov-h-4 ov-mr-2" />
              Save Webhook
            </button>
            <button
              type="button"
              className="ov-btn-ghost"
              onClick={handleSendTest}
              disabled={webhookLoading}
            >
              <Send className="ov-w-4 ov-h-4 ov-mr-2" />
              Send Test Payload
            </button>
          </div>
        </form>

        {webhookMessage && (
          <div
            className={`ov-p-3 ov-rounded ov-mb-4 ov-text-sm ${
              webhookMessageType === "success"
                ? "ov-bg-success ov-text-success-foreground"
                : "ov-bg-destructive ov-text-destructive-foreground"
            }`}
            role="alert"
          >
            {webhookMessage}
          </div>
        )}

        <div className="ov-flex ov-items-center ov-gap-2 ov-mb-2">
          <RefreshCw className="ov-w-4 ov-h-4" />
          <h3 className="ov-text-sm ov-font-semibold">Delivery Log</h3>
        </div>

        {deliveriesLoading ? (
          <p className="ov-text-sm ov-text-muted-foreground">Loading deliveries...</p>
        ) : deliveries.length === 0 ? (
          <p className="ov-text-sm ov-text-muted-foreground">No deliveries yet.</p>
        ) : (
          <table className="ov-w-full ov-border-collapse ov-text-sm">
            <thead>
              <tr className="ov-border-b">
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Time</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Event</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Status</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">HTTP</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Attempts</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Last Error</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.id} className="ov-border-b ov-hover:bg-muted/50">
                  <td className="ov-p-2 ov-text-muted-foreground">
                    {new Date(d.occurredAt).toLocaleString()}
                  </td>
                  <td className="ov-p-2">{d.event}</td>
                  <td className="ov-p-2">
                    <span
                      className={`ov-text-xs ov-font-medium ov-px-2 ov-py-1 ov-rounded-full ${
                        d.status === "delivered"
                          ? "ov-bg-success ov-text-success-foreground"
                          : "ov-bg-destructive ov-text-destructive-foreground"
                      }`}
                    >
                      {d.status}
                    </span>
                  </td>
                  <td className="ov-p-2">{d.httpStatus}</td>
                  <td className="ov-p-2">{d.attempts}</td>
                  <td className="ov-p-2 ov-text-muted-foreground">
                    {d.lastError ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="ov-card ov-p-6">
        <div className="ov-flex ov-items-center ov-gap-2 ov-mb-4">
          <Key className="ov-w-5 ov-h-5" />
          <h2 className="ov-text-lg ov-font-semibold">Inbound Trigger API Keys</h2>
        </div>
        <p className="ov-text-sm ov-text-muted-foreground ov-mb-4">
          Trigger inbound calls via{" "}
          <code className="ov-bg-muted ov-px-1 ov-py-0.5 ov-rounded">
            POST /api/otovoice/triggers/call
          </code>{" "}
          with header{" "}
          <code className="ov-bg-muted ov-px-1 ov-py-0.5 ov-rounded">
            X-OtoVoice-Api-Key
          </code>
          .
        </p>

        <div className="ov-flex ov-items-center ov-gap-2 ov-mb-4">
          <input
            className="ov-input"
            value={newKeyLabel}
            onChange={(e) => setNewKeyLabel(e.target.value)}
            placeholder="Label (e.g. CRM System)"
          />
          <button
            type="button"
            className="ov-btn-primary"
            onClick={handleCreateApiKey}
            disabled={generateLoading || !newKeyLabel.trim()}
          >
            Generate API Key
          </button>
        </div>

        {keyMessage && (
          <div
            className={`ov-p-3 ov-rounded ov-mb-4 ov-text-sm ${
              keyMessageType === "success"
                ? "ov-bg-success ov-text-success-foreground"
                : "ov-bg-destructive ov-text-destructive-foreground"
            }`}
            role="alert"
          >
            {keyMessage}
          </div>
        )}

        {revealedKey && (
          <div className="ov-bg-accent ov-border ov-border-accent ov-p-4 ov-rounded ov-mb-4">
            <div className="ov-flex ov-items-center ov-gap-2 ov-mb-2">
              <span className="ov-text-xs ov-font-medium">
                New API Key (shown once)
              </span>
              <button
                type="button"
                className="ov-btn-ghost ov-text-xs ov-mr-auto"
                onClick={() => copyToClipboard(revealedKey.rawKey)}
              >
                <Copy className="ov-w-3 ov-h-3 ov-mr-1" />
                Copy
              </button>
            </div>
            <div className="ov-mb-2 ov-font-mono ov-text-sm ov-break-all ov-bg-background ov-p-2 ov-rounded ov-border ov-border-border">
              {revealedKey.rawKey}
            </div>
            <pre className="ov-text-xs ov-text-muted-foreground ov-bg-muted ov-p-2 ov-rounded ov-overflow-auto">
              <code>
                {`curl -X POST https://api.otovoice.example.com/api/otovoice/triggers/call \\
  -H "Content-Type: application/json" \\
  -H "X-OtoVoice-Api-Key: ${revealedKey.rawKey}" \\
  -d '{"phone":"+15550000000","flowId":"welcome"}'`}
              </code>
            </pre>
          </div>
        )}

        <div className="ov-flex ov-items-center ov-gap-2 ov-mb-2">
          <RefreshCw className="ov-w-4 ov-h-4" />
          <h3 className="ov-text-sm ov-font-semibold">Keys</h3>
        </div>

        {apiKeysLoading ? (
          <p className="ov-text-sm ov-text-muted-foreground">Loading keys...</p>
        ) : apiKeys.length === 0 ? (
          <p className="ov-text-sm ov-text-muted-foreground">No API keys yet.</p>
        ) : (
          <table className="ov-w-full ov-border-collapse ov-text-sm">
            <thead>
              <tr className="ov-border-b">
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Label</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Key Prefix</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Status</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Last Used</th>
                <th className="ov-text-left ov-text-xs ov-font-medium ov-pb-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {apiKeys.map((k) => (
                <tr key={k.id} className="ov-border-b ov-hover:bg-muted/50">
                  <td className="ov-p-2">{k.label}</td>
                  <td className="ov-p-2 ov-font-mono ov-text-xs">
                    {k.keyPrefix}...
                  </td>
                  <td className="ov-p-2">
                    <span
                      className={`ov-text-xs ov-font-medium ov-px-2 ov-py-1 ov-rounded-full ${
                        k.active
                          ? "ov-bg-success ov-text-success-foreground"
                          : "ov-bg-destructive ov-text-destructive-foreground"
                      }`}
                    >
                      {k.active ? "Active" : "Revoked"}
                    </span>
                  </td>
                  <td className="ov-p-2 ov-text-muted-foreground">
                    {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "—"}
                  </td>
                  <td className="ov-p-2 ov-flex ov-gap-1">
                    {k.active && (
                      <button
                        type="button"
                        className="ov-btn-ghost ov-text-xs ov-text-warning ov-hover:bg-warning/10 ov-rounded ov-p-1.5"
                        onClick={() => handleRotateApiKey(k.id)}
                        disabled={generateLoading}
                      >
                        <RefreshCw className="ov-w-3 ov-h-3" />
                        Rotate
                      </button>
                    )}
                    <button
                      type="button"
                      className="ov-btn-ghost ov-text-xs ov-text-destructive ov-hover:bg-destructive/10 ov-rounded ov-p-1.5"
                      onClick={() => handleRevokeApiKey(k.id)}
                    >
                      <Trash2 className="ov-w-3 ov-h-3" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
