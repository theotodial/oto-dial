import { useCallback, useEffect, useRef, useState } from "react";
import { Wallet, ShieldCheck, AlertTriangle, Clock, FlaskConical, Zap, Receipt, CreditCard, Crown, Check, ExternalLink, Phone, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { getBillingSummary, createBillingCheckout, openBillingPortal } from "../api";
import { StatCard, Card, EmptyState, SkeletonRows, useToasts } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";
import { trackCheckoutStarted } from "../../lib/analytics";
import ConcurrencyMeter from "../components/ConcurrencyMeter";

const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const billingErr = (e, fallback) => e?.response?.data?.message || e?.response?.data?.error || e?.message || fallback;
const LEDGER_LABELS = { topup: "Wallet top-up", call_usage: "AI call", sms_usage: "SMS", subscription_cycle: "Plan renewal", subscription_change: "Plan change", adjustment: "Adjustment" };
const PLAN_ACCENT = { starter: "#38bdf8", pro: "#a78bfa", elite: "#f59e0b" };

/** Static catalog: the page always shows plans and top-ups, even if the summary call fails. Mirrors backend billing/config.js. */
const STATIC_PLANS = [
  { key: "starter", name: "Starter", monthlyUsd: 25, includedMinutes: 200, includedNumbers: 1, tagline: "Standard voices included",
    features: ["1 US phone number", "200 Standard voice minutes / month", "Cartesia voice calls from wallet at $0.11/min", "Overage $0.08/min Standard"] },
  { key: "pro", name: "Pro", monthlyUsd: 99.99, includedMinutes: 900, includedNumbers: 1, popular: true, tagline: "Premium Cartesia voices included",
    features: ["1 dedicated US phone number", "900 minutes / month, Cartesia voices included", "Overage $0.08/min Standard, $0.11/min Cartesia"] },
  { key: "elite", name: "Elite", monthlyUsd: 299, includedMinutes: 3000, includedNumbers: 1, tagline: "High volume teams",
    features: ["1 dedicated US phone number", "3,000 minutes / month, Cartesia voices included", "Overage $0.07/min Standard, $0.10/min Cartesia"] },
];
const STATIC_TOPUPS = [
  { key: "payg_15", amountUsd: 15, firstDeposit: true },
  { key: "payg_10", amountUsd: 10, reloadOnly: true },
  { key: "payg_25", amountUsd: 25 },
  { key: "payg_50", amountUsd: 50 },
  { key: "payg_100", amountUsd: 100 },
];
const STATIC_RATES = { paygRates: { standard: 0.09, cartesia: 0.12 }, smsPerSegmentUsd: 0.02 };

export default function BillingPage() {
  const { testMode, testModeAllowed, setTestMode } = useOtoVoice();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [toast, toastNode] = useToasts();
  const handledReturn = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await getBillingSummary();
      setData(res);
      setLoadError("");
      return res;
    } catch (e) {
      setLoadError(billingErr(e, "Could not load your balance"));
      throw e;
    }
  }, []);

  useEffect(() => {
    load().catch(() => {}).finally(() => setLoading(false));
  }, [load]);

  // Back from Stripe Checkout: the webhook may land a moment later, so refresh a few times.
  useEffect(() => {
    if (handledReturn.current) return;
    const params = new URLSearchParams(window.location.search);
    const state = params.get("checkout");
    if (!state) return;
    handledReturn.current = true;
    window.history.replaceState({}, "", window.location.pathname);
    if (state === "cancelled") { toast("Checkout cancelled. Nothing was charged.", "error"); return; }
    toast("Payment received. Updating your balance…");
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      load().catch(() => {});
      if (tries >= 6) clearInterval(timer);
    }, 2500);
    return () => clearInterval(timer);
  }, [load, toast]);

  const w = data?.wallet || {};
  const server = data?.catalog || {};
  const plans = STATIC_PLANS.map((p) => ({ ...p, ...((server.plans || []).find((x) => x.key === p.key) || {}), features: p.features, tagline: p.tagline, popular: p.popular }));
  const topups = STATIC_TOPUPS.map((t) => ({ ...t, ...((server.topups || []).find((x) => x.key === t.key) || {}) }));
  const rates = { ...STATIC_RATES.paygRates, ...(server.paygRates || {}) };
  const smsRate = server.smsPerSegmentUsd ?? STATIC_RATES.smsPerSegmentUsd;
  const balance = Number(w.balanceUsd || 0);
  const firstDepositDone = Number(w.completedPaygDeposits || 0) >= 1;
  const activePlan = w.planActive ? plans.find((p) => p.key === w.plan) : null;
  const incTotal = Number(w.includedMinutesTotal || 0);
  const incLeft = Number(w.includedMinutesRemaining || 0);
  const canStd = data?.canCall?.standard;

  const checkout = async (payload, label) => {
    try {
      trackCheckoutStarted('otovoice', {
        kind: payload?.plan ? 'plan' : payload?.topup ? 'topup' : 'other',
        plan: payload?.plan || undefined,
        topup: payload?.topup || undefined,
      });
    } catch (_) { /* analytics never blocks checkout */ }
    setBusy(label);
    try {
      const res = await createBillingCheckout(payload);
      if (res.url) window.location.assign(res.url);
      else throw new Error("Checkout did not return a link");
    } catch (e) {
      toast(billingErr(e, "Could not start checkout"), "error");
      setBusy("");
    }
  };

  const portal = async () => {
    setBusy("portal");
    try {
      const res = await openBillingPortal();
      if (res.url) window.location.assign(res.url);
      else throw new Error("Portal did not return a link");
    } catch (e) {
      toast(billingErr(e, "Could not open billing portal"), "error");
      setBusy("");
    }
  };

  const spin = (key) => (busy === key ? <Loader2 className="animate-spin" /> : null);
  const chip = (label, value, color) => (
    <div className="ov-card-alt" style={{ padding: "10px 14px", minWidth: 130 }}>
      <div style={{ fontSize: 11, letterSpacing: "0.1em", textTransform: "uppercase", color, fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{value}</div>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {toastNode}

      <div className="ov-card" style={{ padding: 20 }}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div style={{ minWidth: 0 }}>
            <div className="flex items-center gap-2" style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--ov-accent)" }}><CreditCard size={14} /> Billing &amp; Plans</div>
            <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: "-0.02em", marginTop: 6 }}>Choose a plan or add funds</h1>
            <p className="ov-text-muted" style={{ fontSize: 14, marginTop: 4, lineHeight: 1.5 }}>OTO Voice (AI Receptionist) wallet and plans are separate from OTO DIAL. Pay securely with Stripe. Browser Test Lab calls are always free.</p>
          </div>
          <button type="button" className="ov-btn-secondary" onClick={portal} disabled={!w.hasBillingAccount || !!busy} title={w.hasBillingAccount ? "Invoices, payment methods, plan changes, cancel" : "Available after your first payment"}>
            {spin("portal") || <ExternalLink />} Manage Billing
          </button>
        </div>
        <div className="flex flex-wrap gap-3" style={{ marginTop: 16 }}>
          {chip("OTO Voice Wallet", loading ? "…" : money(balance), "#38bdf8")}
          {chip("Plan", loading ? "…" : activePlan ? activePlan.name : "Pay as you go", "#a78bfa")}
          {activePlan && chip("Minutes left", `${incLeft.toLocaleString()} / ${incTotal.toLocaleString()}`, "#34d399")}
        </div>
        {activePlan && (
          <div style={{ marginTop: 12 }}>
            <div className="ov-progress"><span style={{ width: `${incTotal ? Math.min(100, (incLeft / incTotal) * 100) : 0}%` }} /></div>
            <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 6 }}>{incLeft.toLocaleString()} of {incTotal.toLocaleString()} included minutes left{w.cycleEnd ? ` · renews ${new Date(w.cycleEnd).toLocaleDateString()}` : ""}</div>
          </div>
        )}
      </div>

      <ConcurrencyMeter />

      {loadError && (
        <div className="ov-card flex items-center justify-between gap-3 flex-wrap" style={{ padding: 14, borderColor: "var(--ov-warn-border)", background: "var(--ov-warn-bg)" }}>
          <div className="flex items-center gap-2" style={{ fontSize: 14 }}><AlertTriangle size={16} style={{ color: "var(--ov-warn-text)" }} /> Couldn't load your balance ({loadError}). Plans and top-ups below still work.</div>
          <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={() => load().catch(() => {})}><RefreshCw /> Retry</button>
        </div>
      )}

      {!loading && (w.aiRoutingPaused || ["past_due", "unpaid"].includes(w.subscriptionStatus)) && (
        <div className="ov-card flex items-start gap-3" style={{ padding: 16, borderColor: "var(--ov-warn-border)", background: "var(--ov-warn-bg)" }}>
          <AlertTriangle style={{ color: "var(--ov-warn-text)", flexShrink: 0 }} />
          <div style={{ fontSize: 14, lineHeight: 1.55 }}>
            {w.subscriptionStatus === "past_due" || w.subscriptionStatus === "unpaid"
              ? "Your last plan payment failed, so included minutes are paused. Update your card in Manage Billing or add wallet funds to keep AI calls running."
              : "Live AI calls are paused because your wallet is empty. Add funds below to resume."}
          </div>
        </div>
      )}

      <section aria-labelledby="ov-plans-h">
        <div className="flex items-end justify-between gap-3 flex-wrap" style={{ marginBottom: 12 }}>
          <div>
            <h2 id="ov-plans-h" style={{ fontSize: 20, fontWeight: 800 }}>Monthly plans</h2>
            <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 2 }}>Included minutes reset every billing cycle. Cancel or switch any time in Manage Billing.</p>
          </div>
          {activePlan && <span className="ov-badge-live"><span className="ov-dot" />{activePlan.name} active</span>}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {plans.map((p) => {
            const current = activePlan?.key === p.key;
            const key = "plan_" + p.key;
            return (
              <div key={p.key} className="ov-card flex flex-col" style={{ padding: 22, position: "relative", borderColor: current || p.popular ? PLAN_ACCENT[p.key] : undefined, boxShadow: current || p.popular ? "var(--ov-glow)" : undefined }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="ov-icon-tile" style={{ color: PLAN_ACCENT[p.key] }}>{p.key === "elite" ? <Crown /> : p.key === "pro" ? <Sparkles /> : <Zap />}</span>
                  {current ? <span className="ov-badge-live"><span className="ov-dot" />Current plan</span> : p.popular ? <span className="ov-badge-info">Most popular</span> : null}
                </div>
                <div style={{ fontWeight: 800, fontSize: 20, marginTop: 12 }}>{p.name}</div>
                <div className="ov-text-muted" style={{ fontSize: 13 }}>{p.tagline}</div>
                <div style={{ marginTop: 10 }}><span style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.02em" }}>{money(p.monthlyUsd)}</span><span className="ov-text-muted" style={{ fontSize: 14 }}> /month</span></div>
                <div className="flex gap-2 flex-wrap" style={{ marginTop: 8 }}>
                  <span className="ov-badge-neutral">{p.includedMinutes.toLocaleString()} min included</span>
                  <span className="ov-badge-neutral">{p.includedNumbers} number{p.includedNumbers > 1 ? "s" : ""}</span>
                </div>
                <ul style={{ listStyle: "none", padding: 0, margin: "14px 0 18px", display: "flex", flexDirection: "column", gap: 7, flex: 1 }}>
                  {p.features.map((f) => (
                    <li key={f} className="flex items-start gap-2" style={{ fontSize: 13, lineHeight: 1.45 }}><Check size={15} style={{ color: "var(--ov-success-text)", flexShrink: 0, marginTop: 2 }} />{f}</li>
                  ))}
                </ul>
                {current ? (
                  <button type="button" className="ov-btn-secondary ov-btn-lg" onClick={portal} disabled={!!busy}>{spin("portal") || <ExternalLink />} Manage plan</button>
                ) : activePlan ? (
                  <button type="button" className="ov-btn-secondary ov-btn-lg" onClick={portal} disabled={!!busy}>{spin("portal") || <ExternalLink />} Switch to {p.name}</button>
                ) : (
                  <button type="button" className="ov-btn-primary ov-btn-lg" disabled={!!busy} onClick={() => checkout({ plan: p.key }, key)}>{spin(key) || <CreditCard />} Subscribe to {p.name}</button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="ov-card" style={{ padding: 22 }} aria-labelledby="ov-payg-h">
        <div className="flex items-start gap-3">
          <span className="ov-icon-tile"><Wallet /></span>
          <div>
            <h2 id="ov-payg-h" style={{ fontSize: 20, fontWeight: 800 }}>Pay as you go: add funds</h2>
            <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 2 }}>
              {firstDepositDone ? "Top up your AI wallet. Funds never expire." : "No monthly fee. Your first deposit is $15; $10 reloads unlock after it."} Calls cost {money(rates.standard)}/min with Standard voices and {money(rates.cartesia)}/min with Cartesia voices; SMS {money(smsRate)}/segment; email free.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3" style={{ marginTop: 16 }}>
          {topups.map((t) => {
            const locked = t.reloadOnly && !firstDepositDone;
            const highlight = t.firstDeposit && !firstDepositDone;
            const key = "topup_" + t.key;
            return (
              <button key={t.key} type="button" className={highlight ? "ov-btn-primary" : "ov-btn-secondary"} style={{ justifyContent: "center", minHeight: 64, flexDirection: "column", gap: 2 }}
                disabled={locked || !!busy} onClick={() => checkout({ topup: t.key }, key)}
                title={locked ? "Available after your first $15 deposit" : undefined}>
                <span style={{ fontWeight: 800, fontSize: 20, display: "inline-flex", alignItems: "center", gap: 6 }}>{spin(key)}{money(t.amountUsd).replace(".00", "")}</span>
                <span style={{ fontSize: 11, opacity: 0.85 }}>{t.firstDeposit ? (firstDepositDone ? "Add funds" : "First deposit · Add funds") : locked ? "After first deposit" : "Add funds"}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 ov-stagger">
        <div className="ov-card flex items-start gap-4" style={{ padding: 20, borderColor: testMode ? "var(--ov-warn-border)" : "var(--ov-success-border)" }}>
          <span className="ov-icon-tile lg" style={{ color: testMode ? "var(--ov-warn-text)" : "var(--ov-success-text)", background: testMode ? "var(--ov-warn-bg)" : "var(--ov-success-bg)" }}>
            {testMode ? <FlaskConical /> : <Zap />}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div style={{ fontWeight: 700, fontSize: 15 }}>{testMode ? "Test mode is on" : "Live mode is on"}</div>
              <div className="ov-segmented">
                <button type="button" aria-pressed={testMode} disabled={!testModeAllowed} onClick={() => !testMode && setTestMode(true)}><FlaskConical /> Test</button>
                <button type="button" aria-pressed={!testMode} onClick={() => testMode && setTestMode(false)}><Zap /> Live</button>
              </div>
            </div>
            <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 6, lineHeight: 1.55 }}>
              {testMode
                ? "\"Call my phone\" tests are free (daily cap) and need no plan or wallet. Switch to Live for real billed calls."
                : "Live inbound, outbound, API and campaign calls use plan minutes first, then your wallet, billed per full minute."}
              {!testModeAllowed && " Test mode has been disabled on this server."}
            </p>
          </div>
        </div>

        <div className="ov-card flex items-start gap-4" style={{ padding: 20 }}>
          <span className="ov-icon-tile lg" style={{ color: canStd?.allowed ? "var(--ov-success-text)" : "var(--ov-warn-text)", background: canStd?.allowed ? "var(--ov-success-bg)" : "var(--ov-warn-bg)" }}>
            {canStd?.allowed ? <ShieldCheck /> : <AlertTriangle />}
          </span>
          <div className="flex-1 min-w-0">
            <div style={{ fontWeight: 700, fontSize: 15 }}>{loading ? "Checking…" : canStd?.allowed ? "Ready for live AI calls" : "Add funds or choose a plan for live calls"}</div>
            <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 6, lineHeight: 1.55 }}>
              {loading ? "" : canStd?.allowed ? (activePlan ? `${activePlan.name} minutes are used first, then your wallet.` : `Billed from your wallet at ${money(rates.standard)}/min Standard, ${money(rates.cartesia)}/min Cartesia.`) : (canStd?.message || "Live phone calls need a plan or at least $0.50 in your wallet.")}
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 ov-stagger">
        <StatCard loading={loading} label="Wallet balance" value={balance} format={(v) => money(v)} icon={Wallet} hint={firstDepositDone ? "Prepaid AI wallet" : "First deposit: $15 minimum"} glow="#38bdf8" />
        <StatCard loading={loading} label="Billed minutes" value={Number(w.totalMinutesUsed || 0)} icon={Clock} hint="60/60 full-minute rounding" glow="#a78bfa" />
        <StatCard loading={loading} label="Number quota" value={Number(w.includedNumbersQuota || 0)} icon={Phone} hint={activePlan ? `Included with ${activePlan.name}` : "Included with a plan"} glow="#34d399" />
      </div>

      <Card title="Billing activity" subtitle="Top-ups, plan renewals and AI call charges" icon={Receipt}>
        {loading ? <SkeletonRows rows={4} /> : (data?.ledger || []).length === 0 ? (
          <EmptyState icon={Receipt} title="No billing activity yet" text="Deposits, plan renewals and billed calls will appear here." />
        ) : (
          <div className="ov-table-wrap ov-stack-sm">
            <table className="ov-table">
              <thead><tr><th>Date</th><th>Type</th><th>Details</th><th style={{ textAlign: "right" }}>Amount</th><th style={{ textAlign: "right" }}>Balance</th></tr></thead>
              <tbody>
                {data.ledger.map((e) => (
                  <tr key={e.id}>
                    <td className="ov-stack-wide" data-label="Date">{new Date(e.createdAt).toLocaleString()}</td>
                    <td data-label="Type"><span className="ov-badge-neutral">{LEDGER_LABELS[e.type] || e.type}</span></td>
                    <td className="ov-text-muted ov-stack-wide" data-label="Details" style={{ fontSize: 13 }}>
                      {e.type === "call_usage" ? `${e.minutes} min ${e.tier || ""}${e.includedMinutesUsed ? ` · ${e.includedMinutesUsed} from plan` : ""}` : e.note}
                    </td>
                    <td className="ov-mono" data-label="Amount" style={{ textAlign: "right", fontWeight: 600, color: e.amountUsd > 0 ? "var(--ov-success-text)" : undefined }}>{e.amountUsd ? (e.amountUsd > 0 ? "+" : "−") + money(Math.abs(e.amountUsd)) : "—"}</td>
                    <td className="ov-mono" data-label="Balance" style={{ textAlign: "right" }}>{e.balanceAfterUsd == null ? "—" : money(e.balanceAfterUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Usage history" subtitle="Billed AI phone calls" icon={Clock}>
        {loading ? <SkeletonRows rows={3} /> : (data?.usage || []).length === 0 ? (
          <EmptyState icon={Clock} title="No billed calls yet" text="Live phone calls appear here with rounded minutes and cost. Test calls are free." />
        ) : (
          <div className="ov-table-wrap ov-stack-sm">
            <table className="ov-table">
              <thead><tr><th>Date</th><th>Call</th><th>Type</th><th>Voice</th><th>Billed</th><th style={{ textAlign: "right" }}>Amount</th></tr></thead>
              <tbody>
                {data.usage.map((u) => (
                  <tr key={u.id}>
                    <td className="ov-stack-wide" data-label="Date">{new Date(u.createdAt).toLocaleString()}</td>
                    <td className="ov-mono ov-text-muted" data-label="Call">…{String(u.callId || "").slice(-8)}</td>
                    <td data-label="Type"><span className="ov-badge-neutral">{u.mode}</span></td>
                    <td data-label="Voice">{u.tier || "—"}</td>
                    <td className="ov-mono" data-label="Billed">{u.billedMinutes} min{u.includedMinutesUsed ? ` (${u.includedMinutesUsed} plan)` : ""}</td>
                    <td className="ov-mono" data-label="Amount" style={{ textAlign: "right", fontWeight: 600 }}>{money(u.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
