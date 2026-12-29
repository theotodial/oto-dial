import { useEffect, useState } from "react";
import { Search, Loader2, ShoppingCart, X, RefreshCw, Trash2 } from "lucide-react";
import { errMsg } from "./ui";
import { getOwnedOtoVoiceNumbers, searchOtoVoiceNumbers, purchaseOtoVoiceNumber, retryOtoVoiceNumber, releaseOtoVoiceNumber } from "../api";

const STATUS = { pending_payment: "Waiting for payment", provisioning: "Setting up", failed: "Needs attention", past_due: "Payment failed" };

/** Overview > Phone numbers: buy a US/Canada number for AI calls (plan-included or monthly add-on). */
export default function GetNumberPanel({ agents = [], onChanged }) {
  const [open, setOpen] = useState(false);
  const [owned, setOwned] = useState({ numbers: [], offer: null });
  const [form, setForm] = useState({ country: "US", type: "local", areaCode: "", contains: "" });
  const [results, setResults] = useState(null);
  const [agentId, setAgentId] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const load = () => getOwnedOtoVoiceNumbers().then(setOwned).catch(() => {});
  useEffect(() => { load(); }, []);
  const offer = owned.offer;
  const pending = (owned.numbers || []).filter((n) => n.status !== "active");
  const addon = (type) => (offer?.addons || []).find((a) => a.type === type);

  const search = async (e) => {
    e?.preventDefault();
    setBusy("search"); setMsg(""); setResults(null);
    try { const r = await searchOtoVoiceNumbers(form); setResults(r.numbers || []); if (r.offer) setOwned((o) => ({ ...o, offer: r.offer })); }
    catch (err) { setMsg(errMsg(err, "Search failed")); }
    finally { setBusy(""); }
  };
  const buy = async (n) => {
    setBusy("buy:" + n.phoneNumber); setMsg("");
    try {
      const r = await purchaseOtoVoiceNumber({ phoneNumber: n.phoneNumber, type: n.type, country: n.country, agentId: agentId || undefined });
      if (r.checkoutUrl) { window.location.href = r.checkoutUrl; return; }
      setMsg(`${n.phoneNumber} is yours${agentId ? " and routed to your agent" : ""}. Inbound calls reach the AI right away.`);
      setResults(null); load(); onChanged?.();
    } catch (err) { setMsg(errMsg(err, "Could not buy that number")); load(); }
    finally { setBusy(""); }
  };
  const retry = async (n) => {
    const next = window.prompt("That number was taken. Enter another available number from the search (e.g. +14155550123):", "");
    if (!next) return;
    setBusy("retry:" + n.id);
    try { await retryOtoVoiceNumber(n.id, next); load(); onChanged?.(); }
    catch (err) { setMsg(errMsg(err, "Retry failed")); }
    finally { setBusy(""); }
  };
  const cancel = async (n) => {
    if (!window.confirm(`Cancel ${n.phoneNumber}?`)) return;
    setBusy("rel:" + n.id);
    try { await releaseOtoVoiceNumber(n.id); load(); onChanged?.(); }
    catch (err) { setMsg(errMsg(err, "Could not cancel")); }
    finally { setBusy(""); }
  };
  const priceLine = (type) => {
    if (!offer) return "";
    if (offer.includedAvailable) return `Included in your plan (${offer.includedUsed}/${offer.includedQuota} used)`;
    const a = addon(type);
    if (a?.available) return `$${a.monthlyUsd.toFixed(2)}/month add-on, billed through Stripe`;
    return offer.includedQuota ? "Plan numbers used up: upgrade in Billing" : "Choose a plan in Billing to get a number";
  };

  return (
    <div className="flex flex-col gap-3">
      {pending.map((n) => (
        <div key={n.id} className="ov-card-alt flex items-center justify-between gap-2 flex-wrap" style={{ padding: 12, fontSize: 13 }}>
          <span><span className="ov-mono" style={{ fontWeight: 600 }}>{n.phoneNumber}</span> · {STATUS[n.status] || n.status}{n.error ? ` · ${n.error}` : ""}</span>
          <span className="flex gap-2">
            {n.status === "failed" && <button type="button" className="ov-btn-ghost ov-btn-sm" disabled={busy === "retry:" + n.id} onClick={() => retry(n)}><RefreshCw size={14} /> Pick another</button>}
            <button type="button" className="ov-btn-ghost ov-btn-sm" disabled={busy === "rel:" + n.id} onClick={() => cancel(n)}><Trash2 size={14} /> Cancel</button>
          </span>
        </div>
      ))}
      {!open ? (
        <button type="button" className="ov-btn-primary" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)} disabled={offer && !offer.enabled}>
          <ShoppingCart size={16} /> Get a number for AI calls
        </button>
      ) : (
        <div className="ov-card-alt flex flex-col gap-3" style={{ padding: 14 }}>
          <div className="flex items-center justify-between">
            <b>Get a US or Canada number</b>
            <button type="button" className="ov-icon-btn" aria-label="Close" onClick={() => { setOpen(false); setResults(null); }}><X size={16} /></button>
          </div>
          <form className="grid grid-cols-2 md:grid-cols-[0.8fr_1fr_0.8fr_1fr_auto] gap-2" onSubmit={search}>
            <select className="ov-select" value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })}><option value="US">United States</option><option value="CA">Canada</option></select>
            <select className="ov-select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}><option value="local">Local</option><option value="toll_free">Toll-free</option></select>
            <input className="ov-input ov-mono" inputMode="numeric" maxLength={3} placeholder="Area code" disabled={form.type !== "local"} value={form.areaCode} onChange={(e) => setForm({ ...form, areaCode: e.target.value.replace(/\D/g, "") })} />
            <input className="ov-input ov-mono" inputMode="numeric" maxLength={7} placeholder="Contains digits" value={form.contains} onChange={(e) => setForm({ ...form, contains: e.target.value.replace(/\D/g, "") })} />
            <button type="submit" className="ov-btn-secondary" disabled={busy === "search"}>{busy === "search" ? <Loader2 className="ov-spin" size={16} /> : <Search size={16} />} Search</button>
          </form>
          <div className="flex items-center gap-2 flex-wrap" style={{ fontSize: 13 }}>
            <span className="ov-text-muted">Answer calls with</span>
            <select className="ov-select" style={{ maxWidth: 260 }} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">No agent yet</option>
              {agents.map((a) => <option key={a._id || a.id} value={a._id || a.id}>{a.name || "Agent"}</option>)}
            </select>
            <span className="ov-text-muted">· {priceLine(form.type)}</span>
          </div>
          {results && results.length === 0 && <div className="ov-text-muted" style={{ fontSize: 13 }}>No numbers matched. Try another area code.</div>}
          {results && results.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {results.map((n) => (
                <div key={n.phoneNumber} className="ov-card flex items-center justify-between gap-2" style={{ padding: 10 }}>
                  <div className="min-w-0">
                    <div className="ov-mono" style={{ fontWeight: 600 }}>{n.phoneNumber}</div>
                    <div className="ov-text-muted" style={{ fontSize: 12 }}>{[n.region, n.type === "toll_free" ? "Toll-free" : "Local", n.sms ? "SMS capable" : ""].filter(Boolean).join(" · ")}</div>
                  </div>
                  <button type="button" className="ov-btn-primary ov-btn-sm" disabled={Boolean(busy)} onClick={() => buy(n)}>
                    {busy === "buy:" + n.phoneNumber ? <Loader2 className="ov-spin" size={14} /> : null} {offer?.includedAvailable ? "Claim" : "Buy"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {msg && <div className="ov-text-muted" style={{ fontSize: 13 }}>{msg}</div>}
    </div>
  );
}
