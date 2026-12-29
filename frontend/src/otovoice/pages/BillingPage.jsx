import { useCallback, useEffect, useRef, useState } from "react";
import { Wallet, ShieldCheck, AlertTriangle, Clock, FlaskConical, Zap, Receipt, CreditCard, Gauge, Crown, Check, ExternalLink, Phone, Loader2 } from "lucide-react";
import { getBillingSummary, createBillingCheckout, openBillingPortal } from "../api";
import { PageHero, StatCard, Card, EmptyState, SkeletonRows, useToasts } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";

const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const billingErr = (e, fallback) => e?.response?.data?.message || e?.response?.data?.error || e?.message || fallback;
const LEDGER_LABELS = { topup: "Wallet top-up", call_usage: "AI call", sms_usage: "SMS", subscription_cycle: "Plan renewal", subscription_change: "Plan change", adjustment: "Adjustment" };
const PLAN_ACCENT = { starter: "#38bdf8", pro: "#a78bfa", elite: "#f59e0b" };

export default function BillingPage() {
  const { testMode, testModeAllowed, setTestMode } = useOtoVoice();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [toast, toastNode] = useToasts();
  const handledReturn = useRef(false);

  const load = useCallback(async () => {
    const res = await getBillingSummary();
    setData(res);
    return res;
  }, []);

  useEffect(() => {
    load().catch((e) => toast(billingErr(e, "Failed to load billing"), "error")).finally(() => setLoading(false));
  }, [load, toast]);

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
  const catalog = data?.catalog || { plans: [], topups: [], paygRates: {} };
  const balance = Number(w.balanceUsd || 0);
  const firstDepositDone = Number(w.completedPaygDeposits || 0) >= 1;
  const activePlan = w.planActive ? catalog.plans.find((p) => p.key === w.plan) : null;
  const incTotal = Number(w.includedMinutesTotal || 0);
  const incLeft = Number(w.includedMinutesRemaining || 0);
  const canStd = data?.canCall?.standard;

  const checkout = async (priceId, mode, label) => {
    if (!priceId) return;
    setBusy(label);
    try {
      const res = await createBillingCheckout(priceId, mode);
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

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero
        art="billing"
        eyebrow="Billing"
        eyebrowIcon={Wallet}
        title="Plans, wallet and AI calling costs"
        subtitle="OTO Voice billing is separate from your human dialer plan. Browser Test Lab calls are always free."
        actions={
          <button type="button" className="ov-btn-secondary" onClick={portal} disabled={!w.hasBillingAccount || !!busy} title={w.hasBillingAccount ? "Invoices, payment methods, plan changes" : "Available after your first payment"}>
            {spin("portal") || <ExternalLink />} Manage Billing
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-6" style={{ marginTop: 18 }}>
          <div>
            <div style={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#7dd3fc", fontWeight: 700 }}>Wallet</div>
            <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.03em", color: "#fff" }}>{loading ? "…" : money(balance)}</div>
          </div>
          <div style={{ width: 1, height: 40, background: "rgba(148,163,184,0.25)" }} />
          <div>
            <div style={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#c4b5fd", fontWeight: 700 }}>Plan</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: "#e2e8f0" }}>{loading ? "…" : activePlan ? activePlan.name : "Pay as you go"}</div>
          </div>
          {activePlan && (
            <>
              <div style={{ width: 1, height: 40, background: "rgba(148,163,184,0.25)" }} />
              <div>
                <div style={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#6ee7b7", fontWeight: 700 }}>Included minutes left</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: "#e2e8f0" }}>{incLeft.toLocaleString()} <span style={{ fontSize: 13, color: "#94a3b8" }}>/ {incTotal.toLocaleString()}</span></div>
              </div>
            </>
          )}
        </div>
      </PageHero>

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
              {loading ? "" : canStd?.allowed ? (activePlan ? `${activePlan.name} minutes are used first, then your wallet.` : `Billed from your wallet at ${money(catalog.paygRates.standard)}/min Standard, ${money(catalog.paygRates.cartesia)}/min Cartesia.`) : canStd?.message}
            </p>
            {activePlan ? (
              <>
                <div className="ov-progress" style={{ marginTop: 12 }}><span style={{ width: `${incTotal ? Math.min(100, (incLeft / incTotal) * 100) : 0}%` }} /></div>
                <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 6 }}>
                  {incLeft.toLocaleString()} of {incTotal.toLocaleString()} included minutes left{w.cycleEnd ? ` · renews ${new Date(w.cycleEnd).toLocaleDateString()}` : ""}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 ov-stagger">
        <StatCard loading={loading} label="Wallet balance" value={balance} format={(v) => money(v)} icon={Wallet} hint={firstDepositDone ? "Prepaid AI wallet" : "First deposit: $15 minimum"} glow="#38bdf8" />
        <StatCard loading={loading} label="Billed minutes" value={Number(w.totalMinutesUsed || 0)} icon={Clock} hint="60/60 full-minute rounding" glow="#a78bfa" />
        <StatCard loading={loading} label="Number quota" value={Number(w.includedNumbersQuota || 0)} icon={Phone} hint={activePlan ? `Included with ${activePlan.name}` : "Included with a plan"} glow="#34d399" />
      </div>

      <Card title="Add funds" subtitle={firstDepositDone ? "Top up your AI wallet. Funds never expire." : "Your first deposit is $15. $10 reloads unlock after it."} icon={CreditCard}>
        {loading ? <SkeletonRows rows={1} height={56} /> : (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {catalog.topups.map((t) => {
              const locked = t.reloadOnly && !firstDepositDone;
              const highlight = t.firstDeposit && !firstDepositDone;
              const key = "topup_" + t.key;
              return (
                <button key={t.key} type="button" className={highlight ? "ov-btn-primary" : "ov-btn-secondary"} style={{ justifyContent: "center", minHeight: 56, flexDirection: "column", gap: 2 }}
                  disabled={!t.priceId || locked || !!busy || !data?.checkoutReady} onClick={() => checkout(t.priceId, "payment", key)}
                  title={locked ? "Available after your first $15 deposit" : undefined}>
                  <span style={{ fontWeight: 800, fontSize: 18, display: "inline-flex", alignItems: "center", gap: 6 }}>{spin(key)}{money(t.amountUsd).replace(".00", "")}</span>
                  <span style={{ fontSize: 11, opacity: 0.8 }}>{t.firstDeposit ? (firstDepositDone ? "Top up" : "First deposit") : locked ? "After first deposit" : "Top up"}</span>
                </button>
              );
            })}
          </div>
        )}
        <p className="ov-text-muted" style={{ fontSize: 12, marginTop: 12 }}>
          Pay as you go: {money(catalog.paygRates.standard)}/min Standard voices, {money(catalog.paygRates.cartesia)}/min Cartesia voices, SMS {money(catalog.smsPerSegmentUsd)}/segment, email free.
        </p>
      </Card>

      <Card title="Monthly plans" subtitle="Included minutes reset every billing cycle. Overage comes from your wallet." icon={Gauge}
        actions={activePlan ? <span className="ov-badge-live"><span className="ov-dot" />{activePlan.name} active</span> : null}>
        {loading ? <SkeletonRows rows={2} height={120} /> : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {catalog.plans.map((p) => {
              const current = activePlan?.key === p.key;
              const key = "plan_" + p.key;
              return (
                <div key={p.key} className="ov-card-alt flex flex-col" style={{ padding: 20, borderColor: current ? PLAN_ACCENT[p.key] : undefined, boxShadow: current ? "var(--ov-glow)" : undefined }}>
                  <div className="flex items-center justify-between">
                    <span className="ov-icon-tile" style={{ color: PLAN_ACCENT[p.key] }}>{p.key === "elite" ? <Crown /> : <Zap />}</span>
                    {current && <span className="ov-badge-live"><span className="ov-dot" />Current</span>}
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 18, marginTop: 12 }}>{p.name}</div>
                  <div style={{ marginTop: 4 }}><span style={{ fontSize: 28, fontWeight: 800 }}>{money(p.monthlyUsd)}</span><span className="ov-text-muted" style={{ fontSize: 13 }}>/mo</span></div>
                  <ul style={{ listStyle: "none", padding: 0, margin: "12px 0 16px", display: "flex", flexDirection: "column", gap: 6, flex: 1 }}>
                    {p.features.map((f) => (
                      <li key={f} className="flex items-start gap-2" style={{ fontSize: 13, lineHeight: 1.45 }}><Check size={15} style={{ color: "var(--ov-success-text)", flexShrink: 0, marginTop: 2 }} />{f}</li>
                    ))}
                  </ul>
                  {current ? (
                    <button type="button" className="ov-btn-secondary" onClick={portal} disabled={!!busy}>{spin("portal") || <ExternalLink />} Manage plan</button>
                  ) : activePlan ? (
                    <button type="button" className="ov-btn-secondary" onClick={portal} disabled={!!busy}>{spin("portal") || <ExternalLink />} Switch in Manage Billing</button>
                  ) : (
                    <button type="button" className="ov-btn-primary" disabled={!p.priceId || !!busy || !data?.checkoutReady} onClick={() => checkout(p.priceId, "subscription", key)}>{spin(key)} Choose {p.name}</button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card title="Billing activity" subtitle="Top-ups, plan renewals and AI call charges" icon={Receipt}>
        {loading ? <SkeletonRows rows={4} /> : (data?.ledger || []).length === 0 ? (
          <EmptyState icon={Receipt} title="No billing activity yet" text="Deposits, plan renewals and billed calls will appear here." />
        ) : (
          <div className="ov-table-wrap">
            <table className="ov-table">
              <thead><tr><th>Date</th><th>Type</th><th>Details</th><th style={{ textAlign: "right" }}>Amount</th><th style={{ textAlign: "right" }}>Balance</th></tr></thead>
              <tbody>
                {data.ledger.map((e) => (
                  <tr key={e.id}>
                    <td>{new Date(e.createdAt).toLocaleString()}</td>
                    <td><span className="ov-badge-neutral">{LEDGER_LABELS[e.type] || e.type}</span></td>
                    <td className="ov-text-muted" style={{ fontSize: 13 }}>
                      {e.type === "call_usage" ? `${e.minutes} min ${e.tier || ""}${e.includedMinutesUsed ? ` · ${e.includedMinutesUsed} from plan` : ""}` : e.note}
                    </td>
                    <td className="ov-mono" style={{ textAlign: "right", fontWeight: 600, color: e.amountUsd > 0 ? "var(--ov-success-text)" : undefined }}>{e.amountUsd ? (e.amountUsd > 0 ? "+" : "−") + money(Math.abs(e.amountUsd)) : "—"}</td>
                    <td className="ov-mono" style={{ textAlign: "right" }}>{e.balanceAfterUsd == null ? "—" : money(e.balanceAfterUsd)}</td>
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
          <div className="ov-table-wrap">
            <table className="ov-table">
              <thead><tr><th>Date</th><th>Call</th><th>Type</th><th>Voice</th><th>Billed</th><th style={{ textAlign: "right" }}>Amount</th></tr></thead>
              <tbody>
                {data.usage.map((u) => (
                  <tr key={u.id}>
                    <td>{new Date(u.createdAt).toLocaleString()}</td>
                    <td className="ov-mono ov-text-muted">…{String(u.callId || "").slice(-8)}</td>
                    <td><span className="ov-badge-neutral">{u.mode}</span></td>
                    <td>{u.tier || "—"}</td>
                    <td className="ov-mono">{u.billedMinutes} min{u.includedMinutesUsed ? ` (${u.includedMinutesUsed} plan)` : ""}</td>
                    <td className="ov-mono" style={{ textAlign: "right", fontWeight: 600 }}>{money(u.costUsd)}</td>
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
