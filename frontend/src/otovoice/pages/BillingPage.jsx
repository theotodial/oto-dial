import { useEffect, useState } from "react";
import { Wallet, ShieldCheck, AlertTriangle, Calculator, Clock, DollarSign } from "lucide-react";
import { getWallet, updateWalletMode } from "../api";

export default function BillingPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingMode, setSavingMode] = useState(false);
  const [calcSeconds, setCalcSeconds] = useState(65);
  const [toast, setToast] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const res = await getWallet();
      setData(res);
    } catch (e) {
      setToast(e?.response?.data?.error || "Failed to load wallet");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const wallet = data?.wallet || { balanceUsd: 0, billingMode: "payg", minBalanceForSipUsd: 0.5, ratePerMinuteUsd: 0.08, totalMinutesUsed: 0, totalSpentUsd: 0 };
  const sipGuard = data?.sipGuard || { allowed: (wallet.balanceUsd || 0) >= 0.5, requiredUsd: 0.5 };
  const usageLogs = Array.isArray(data?.recentUsage)
    ? data.recentUsage
    : Array.isArray(data?.usageLogs)
      ? data.usageLogs
      : [];
  const billedPreview = calcSeconds > 0 ? Math.ceil(Number(calcSeconds) / 60) : 0;
  const costPreview = (billedPreview * (wallet.ratePerMinuteUsd || 0.08)).toFixed(2);

  const switchMode = async (mode) => {
    setSavingMode(true);
    try {
      await updateWalletMode(mode);
      setData((prev) => prev ? { ...prev, wallet: { ...prev.wallet, billingMode: mode } } : prev);
      setToast(`Billing mode set to ${mode === "payg" ? "Pay-As-You-Go" : "Subscription"}`);
    } catch {
      setToast("Could not update billing mode");
    } finally {
      setSavingMode(false);
    }
  };

  if (loading) return (
    <div className="p-8" style={{ color: 'var(--ov-text-soft)' }}>Loading OTO Voice wallet...</div>
  );

  const cardStyle = {
    backgroundColor: 'var(--ov-surface)',
    borderColor: 'var(--ov-border)',
    color: 'var(--ov-text)'
  };

  return (
    <div className="space-y-6" style={{ backgroundColor: 'var(--ov-bg)', color: 'var(--ov-text)', minHeight: '100vh' }}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: 'var(--ov-text)' }}>Billing & AI Wallet</h1>
          <p className="text-sm" style={{ color: 'var(--ov-text-soft)' }}>Isolated prepaid wallet for OTO Voice AI agents (separate from human dialer credits).</p>
        </div>
        {toast && (
          <span className="px-3 py-1.5 rounded-lg text-xs font-medium" style={{
            backgroundColor: 'var(--ov-accent-soft)',
            color: 'var(--ov-accent)',
            border: '1px solid var(--ov-accent)'
          }}>
            {toast}
          </span>
        )}
      </div>

      {data?.testMode && (
        <div className="rounded-xl border p-4 flex items-start gap-3" style={{
          backgroundColor: 'var(--ov-info-bg)',
          color: 'var(--ov-info-text)',
          borderColor: 'var(--ov-border)'
        }}>
          <div className="text-sm">
            <div className="font-semibold" style={{ color: 'var(--ov-info-text)' }}>Test Mode Active</div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ov-info-text)', opacity: 0.9 }}>
              No subscription or wallet balance required during development. WebRTC tests are always $0.00 free. Set OTOVOICE_TEST_MODE=false on the server when ready to enforce billing.
            </p>
          </div>
        </div>
      )}

      {/* Hard Balance Guard Banner */}
      <div className="rounded-xl border p-4 flex items-start gap-3" style={sipGuard.allowed
        ? { backgroundColor: 'var(--ov-success-bg)', color: 'var(--ov-success-text)', borderColor: 'var(--ov-border)' }
        : { backgroundColor: 'var(--ov-warn-bg)', color: 'var(--ov-warn-text)', borderColor: 'var(--ov-border)' }}>
        {sipGuard.allowed ? (
          <ShieldCheck className="w-5 h-5 mt-0.5 shrink-0" style={{ color: 'var(--ov-success-text)' }} />
        ) : (
          <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" style={{ color: 'var(--ov-warn-text)' }} />
        )}
        <div className="text-sm">
          <div className="font-semibold" style={{ color: 'var(--ov-text)' }}>
            {sipGuard.allowed ? "SIP Calling Eligible (Balance >= $0.50)" : "Hard Balance Check: Below $0.50 Minimum for Real SIP Calls"}
          </div>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ov-text-muted)', opacity: 0.9 }}>
            Real SIP outbound/inbound calls require at least $0.50 in your OTO Voice wallet. Prompt Text Chat and Browser Voice Test Lab are always $0 free.
          </p>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="ov-card p-5" style={cardStyle}>
          <div className="flex items-center justify-between text-xs mb-2" style={{ color: 'var(--ov-text-soft)' }}>
            <span>Prepaid Balance</span>
            <Wallet className="w-4 h-4" style={{ color: 'var(--ov-accent)' }} />
          </div>
          <div className="text-2xl font-bold" style={{ color: 'var(--ov-text)' }}>${Number(wallet.balanceUsd || 0).toFixed(2)}</div>
          <div className="text-xs mt-1" style={{ color: 'var(--ov-text-muted)' }}>Separate AI wallet</div>
        </div>
        <div className="ov-card p-5" style={cardStyle}>
          <div className="flex items-center justify-between text-xs mb-2" style={{ color: 'var(--ov-text-soft)' }}>
            <span>Billed AI Minutes</span>
            <Clock className="w-4 h-4" style={{ color: 'var(--ov-accent-soft)' }} />
          </div>
          <div className="text-2xl font-bold" style={{ color: 'var(--ov-text)' }}>{wallet.totalMinutesUsed || 0} min</div>
          <div className="text-xs mt-1" style={{ color: 'var(--ov-text-muted)' }}>60/60 full-minute rounding</div>
        </div>
        <div className="ov-card p-5" style={cardStyle}>
          <div className="flex items-center justify-between text-xs mb-2" style={{ color: 'var(--ov-text-soft)' }}>
            <span>Total Spent</span>
            <DollarSign className="w-4 h-4" style={{ color: 'var(--ov-success-text)' }} />
          </div>
          <div className="text-2xl font-bold" style={{ color: 'var(--ov-text)' }}>${Number(wallet.totalSpentUsd || 0).toFixed(2)}</div>
          <div className="text-xs mt-1" style={{ color: 'var(--ov-text-muted)' }}>Rate: ${Number(wallet.ratePerMinuteUsd || 0.08).toFixed(2)}/min</div>
        </div>
        <div className="ov-card p-5" style={cardStyle}>
          <div className="text-xs mb-2" style={{ color: 'var(--ov-text-soft)' }}>Billing Mode</div>
          <div className="flex gap-2 mt-1">
            <button
              type="button"
              disabled={savingMode}
              onClick={() => switchMode("payg")}
              className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border"
              style={{
                backgroundColor: wallet.billingMode === "payg" ? 'var(--ov-accent)' : 'var(--ov-surface-alt)',
                borderColor: wallet.billingMode === "payg" ? 'var(--ov-accent)' : 'var(--ov-border)',
                color: wallet.billingMode === "payg" ? 'var(--ov-text)' : 'var(--ov-text-soft)'
              }}
            >
              PAYG
            </button>
            <button
              type="button"
              disabled={savingMode}
              onClick={() => switchMode("subscription")}
              className="flex-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border"
              style={{
                backgroundColor: wallet.billingMode === "subscription" ? 'var(--ov-accent)' : 'var(--ov-surface-alt)',
                borderColor: wallet.billingMode === "subscription" ? 'var(--ov-accent)' : 'var(--ov-border)',
                color: wallet.billingMode === "subscription" ? 'var(--ov-text)' : 'var(--ov-text-soft)'
              }}
            >
              Subscription
            </button>
          </div>
        </div>
      </div>

      {/* 60/60 Rounding Calculator */}
      <div className="ov-card p-5" style={cardStyle}>
        <div className="flex items-center gap-2 font-semibold mb-3" style={{ color: 'var(--ov-text)' }}>
          <Calculator className="w-4 h-4" style={{ color: 'var(--ov-accent)' }} />
          60/60 Minute Rounding Preview
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2" style={{ color: 'var(--ov-text-soft)' }}>
            Raw call seconds:
            <input
              type="number"
              min="0"
              value={calcSeconds}
              onChange={(e) => setCalcSeconds(Math.max(0, Number(e.target.value) || 0))}
              className="ov-input w-24"
            />
          </label>
          <span style={{ color: 'var(--ov-text-muted)' }}>→</span>
          <span className="px-3 py-1.5 rounded-lg font-medium" style={{
            backgroundColor: 'var(--ov-accent-soft)',
            color: 'var(--ov-accent)'
          }}>
            {billedPreview} billed min (${costPreview} USD)
          </span>
        </div>
      </div>

      {/* Usage Logs */}
      <div className="ov-card overflow-hidden" style={cardStyle}>
        <div className="px-5 py-3.5 border-b text-sm font-semibold" style={{
          borderColor: 'var(--ov-border)',
          color: 'var(--ov-text)'
        }}>
          Recent Usage Logs
        </div>
        {usageLogs.length === 0 ? (
          <div className="p-6 text-sm" style={{ color: 'var(--ov-text-muted)' }}>
            No billed AI call usage yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="ov-table w-full text-left text-xs" style={{ color: 'var(--ov-text-soft)' }}>
              <thead style={{ color: 'var(--ov-text-muted)', backgroundColor: 'var(--ov-surface-alt)' }}>
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Call ID</th>
                  <th className="px-4 py-2.5">Mode</th>
                  <th className="px-4 py-2.5">Raw Sec</th>
                  <th className="px-4 py-2.5">Billed Min</th>
                  <th className="px-4 py-2.5">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ov-border)' }}>
                {Array.isArray(usageLogs) ? usageLogs.map((u) => (
                  <tr key={u._id} style={{ color: 'var(--ov-text-soft)' }}>
                    <td className="px-4 py-2.5">{new Date(u.createdAt).toLocaleString()}</td>
                    <td className="px-4 py-2.5 font-mono">{String(u.callId || "").slice(-8)}</td>
                    <td className="px-4 py-2.5">{u.mode}</td>
                    <td className="px-4 py-2.5">{u.rawSeconds}s</td>
                    <td className="px-4 py-2.5">{u.billedMinutes} min</td>
                    <td className="px-4 py-2.5">${Number(u.amountUsd || 0).toFixed(2)}</td>
                  </tr>
                )) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
