import { useEffect, useState } from "react";
import { Wallet, ShieldCheck, AlertTriangle, Calculator, Clock, DollarSign, FlaskConical, Zap, Receipt, Repeat, CreditCard, Gauge } from "lucide-react";
import { getWallet, updateWalletMode } from "../api";
import { PageHero, StatCard, Card, EmptyState, SkeletonRows, useToasts, errMsg } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";

const BILLING_MODES = [
  { id: "payg", icon: CreditCard, title: "Pay as you go", text: "Top up your AI wallet and pay only for the minutes you use." },
  { id: "subscription", icon: Repeat, title: "Subscription", text: "Monthly plan with included minutes for steady call volume." },
];

export default function BillingPage() {
  const { testMode, testModeAllowed, setTestMode } = useOtoVoice();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingMode, setSavingMode] = useState(false);
  const [calcSeconds, setCalcSeconds] = useState(65);
  const [toast, toastNode] = useToasts();

  useEffect(() => {
    getWallet()
      .then(setData)
      .catch((e) => toast(errMsg(e, "Failed to load wallet"), "error"))
      .finally(() => setLoading(false));
  }, [toast]);

  const wallet = { balanceUsd: 0, billingMode: "payg", minBalanceForSipUsd: 0.5, ratePerMinuteUsd: 0.08, totalMinutesUsed: 0, totalSpentUsd: 0, ...(data?.wallet || {}) };
  const minBalance = Number(wallet.minBalanceForSipUsd || 0.5);
  const balance = Number(wallet.balanceUsd || 0);
  const eligible = balance >= minBalance;
  const usageLogs = Array.isArray(data?.recentUsage) ? data.recentUsage : [];
  const rate = Number(wallet.ratePerMinuteUsd || 0.08);
  const billedPreview = calcSeconds > 0 ? Math.ceil(Number(calcSeconds) / 60) : 0;
  const costPreview = (billedPreview * rate).toFixed(2);

  const switchMode = async (mode) => {
    if (mode === wallet.billingMode) return;
    setSavingMode(true);
    try {
      await updateWalletMode(mode);
      setData((prev) => ({ ...(prev || {}), wallet: { ...(prev?.wallet || {}), billingMode: mode } }));
      toast(`Billing mode set to ${mode === "payg" ? "Pay as you go" : "Subscription"}`);
    } catch (e) {
      toast(errMsg(e, "Could not update billing mode"), "error");
    } finally {
      setSavingMode(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero
        art="billing"
        eyebrow="AI Wallet"
        eyebrowIcon={Wallet}
        title="Simple, transparent AI calling costs"
        subtitle="A prepaid wallet dedicated to OTO Voice, separate from your human dialer credits. Browser tests are always free."
      >
        <div className="flex flex-wrap items-center gap-6" style={{ marginTop: 18 }}>
          <div>
            <div style={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#7dd3fc", fontWeight: 700 }}>Balance</div>
            <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.03em", color: "#fff" }}>${balance.toFixed(2)}</div>
          </div>
          <div style={{ width: 1, height: 40, background: "rgba(148,163,184,0.25)" }} />
          <div>
            <div style={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "#c4b5fd", fontWeight: 700 }}>Rate</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: "#e2e8f0" }}>${rate.toFixed(2)}<span style={{ fontSize: 13, color: "#94a3b8" }}>/min</span></div>
          </div>
        </div>
      </PageHero>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 ov-stagger">
        <div className="ov-card flex items-start gap-4" style={{ padding: 20, borderColor: testMode ? "var(--ov-warn-border)" : "var(--ov-success-border)" }}>
          <span className="ov-icon-tile lg" style={{ color: testMode ? "var(--ov-warn-text)" : "var(--ov-success-text)", background: testMode ? "var(--ov-warn-bg)" : "var(--ov-success-bg)" }}>
            {testMode ? <FlaskConical /> : <Zap />}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div style={{ fontWeight: 700, fontSize: 15 }}>{testMode ? "Test mode is on" : "Live mode is on"}</div>
              <div className="ov-segmented">
                <button type="button" aria-pressed={testMode} disabled={!testModeAllowed} onClick={() => !testMode && setTestMode(true)}>
                  <FlaskConical /> Test
                </button>
                <button type="button" aria-pressed={!testMode} onClick={() => testMode && setTestMode(false)}>
                  <Zap /> Live
                </button>
              </div>
            </div>
            <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 6, lineHeight: 1.55 }}>
              {testMode
                ? "Phone test calls skip the wallet check, so you can build and iterate freely. Switch to Live when you're ready for real billing."
                : "Real phone calls are billed per full minute and need the minimum wallet balance."}
              {!testModeAllowed && " Test mode has been disabled on this server."}
            </p>
          </div>
        </div>

        <div className="ov-card flex items-start gap-4" style={{ padding: 20 }}>
          <span className="ov-icon-tile lg" style={{ color: eligible ? "var(--ov-success-text)" : "var(--ov-warn-text)", background: eligible ? "var(--ov-success-bg)" : "var(--ov-warn-bg)" }}>
            {eligible ? <ShieldCheck /> : <AlertTriangle />}
          </span>
          <div className="flex-1 min-w-0">
            <div style={{ fontWeight: 700, fontSize: 15 }}>{eligible ? "Ready for phone calls" : `Top up to $${minBalance.toFixed(2)} for live phone calls`}</div>
            <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 6, lineHeight: 1.55 }}>
              Live inbound and outbound calls need at least ${minBalance.toFixed(2)} in your wallet. Text chat and browser voice tests are always free.
            </p>
            <div className="ov-progress" style={{ marginTop: 12 }}>
              <span style={{ width: `${Math.min(100, (balance / minBalance) * 100)}%` }} />
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 ov-stagger">
        <StatCard loading={loading} label="Prepaid balance" value={balance} format={(v) => `$${v.toFixed(2)}`} icon={Wallet} hint="Dedicated AI wallet" glow="#38bdf8" />
        <StatCard loading={loading} label="Billed minutes" value={Number(wallet.totalMinutesUsed || 0)} icon={Clock} hint="60/60 full-minute rounding" glow="#a78bfa" />
        <StatCard loading={loading} label="Total spent" value={Number(wallet.totalSpentUsd || 0)} format={(v) => `$${v.toFixed(2)}`} icon={DollarSign} hint={`Rate $${rate.toFixed(2)}/min`} glow="#34d399" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <Card title="Billing plan" subtitle="How AI minutes are charged" icon={Gauge} className="xl:col-span-2">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {BILLING_MODES.map((m) => {
              const Icon = m.icon;
              const active = wallet.billingMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={savingMode}
                  onClick={() => switchMode(m.id)}
                  className="ov-card-alt ov-card-hover text-left"
                  style={{ padding: 18, borderColor: active ? "var(--ov-accent)" : undefined, boxShadow: active ? "var(--ov-glow)" : undefined }}
                >
                  <div className="flex items-center justify-between">
                    <span className="ov-icon-tile">
                      <Icon />
                    </span>
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 999,
                        border: `2px solid ${active ? "var(--ov-accent)" : "var(--ov-border-strong)"}`,
                        boxShadow: active ? "inset 0 0 0 3px var(--ov-surface-solid)" : undefined,
                        background: active ? "var(--ov-accent)" : "transparent",
                        transition: "all .2s",
                      }}
                    />
                  </div>
                  <div style={{ fontWeight: 700, fontSize: 15, marginTop: 12 }}>{m.title}</div>
                  <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 4, lineHeight: 1.5 }}>{m.text}</p>
                </button>
              );
            })}
          </div>
        </Card>

        <Card title="Cost calculator" subtitle="60/60 rounding preview" icon={Calculator}>
          <label className="ov-label">Call length (seconds)</label>
          <input type="number" min="0" value={calcSeconds} onChange={(e) => setCalcSeconds(Math.max(0, Number(e.target.value) || 0))} className="ov-input" />
          <input type="range" min="0" max="600" value={Math.min(600, calcSeconds)} onChange={(e) => setCalcSeconds(Number(e.target.value))} className="ov-range" style={{ marginTop: 12, '--ov-range-pct': `${(Math.min(600, calcSeconds) / 600) * 100}%` }} />
          <div className="ov-card-alt flex items-center justify-between" style={{ padding: 14, marginTop: 12 }}>
            <div>
              <div className="ov-text-muted" style={{ fontSize: 12 }}>Billed</div>
              <div style={{ fontWeight: 700, fontSize: 18 }}>{billedPreview} min</div>
            </div>
            <div className="text-right">
              <div className="ov-text-muted" style={{ fontSize: 12 }}>Cost</div>
              <div className="ov-gradient-text" style={{ fontWeight: 800, fontSize: 22 }}>${costPreview}</div>
            </div>
          </div>
        </Card>
      </div>

      <Card title="Usage history" subtitle="Recent billed AI calls" icon={Receipt}>
        {loading ? (
          <SkeletonRows rows={4} />
        ) : usageLogs.length === 0 ? (
          <EmptyState icon={Receipt} title="No billed usage yet" text="Billed phone calls will appear here with their exact rounded minutes and cost." />
        ) : (
          <div className="ov-table-wrap">
            <table className="ov-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Call</th>
                  <th>Type</th>
                  <th>Raw</th>
                  <th>Billed</th>
                  <th style={{ textAlign: "right" }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {usageLogs.map((u) => (
                  <tr key={u._id}>
                    <td>{new Date(u.createdAt).toLocaleString()}</td>
                    <td className="ov-mono ov-text-muted">…{String(u.callId || "").slice(-8)}</td>
                    <td>
                      <span className="ov-badge-neutral">{u.mode}</span>
                    </td>
                    <td className="ov-mono">{u.rawSeconds}s</td>
                    <td className="ov-mono">{u.billedMinutes} min</td>
                    <td className="ov-mono" style={{ textAlign: "right", fontWeight: 600 }}>${Number(u.amountUsd || 0).toFixed(2)}</td>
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
