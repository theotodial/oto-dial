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
      setToast(`Billing mode set to ${mode === "payg" ? "Pay-As-You-Go" : "Subscription (Placeholder)"}`);
    } catch {
      setToast("Could not update billing mode");
    } finally {
      setSavingMode(false);
    }
  };

  if (loading) return <div className="p-8 text-slate-400">Loading OTO Voice wallet...</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Billing & AI Wallet</h1>
          <p className="text-sm text-slate-400">Isolated prepaid wallet for OTO Voice AI agents (separate from human dialer credits).</p>
        </div>
        {toast && <span className="px-3 py-1.5 rounded-lg bg-indigo-500/20 text-indigo-300 text-xs">{toast}</span>}
      </div>

      {/* Hard Balance Guard Banner */}
      <div className={`rounded-xl border p-4 flex items-start gap-3 ${sipGuard.allowed ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200" : "bg-amber-500/10 border-amber-500/30 text-amber-200"}`}>
        {sipGuard.allowed ? <ShieldCheck className="w-5 h-5 mt-0.5 shrink-0" /> : <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />}
        <div className="text-sm">
          <div className="font-semibold">
            {sipGuard.allowed ? "SIP Calling Eligible (Balance >= $0.50)" : "Hard Balance Check: Below $0.50 Minimum for Real SIP Calls"}
          </div>
          <p className="text-xs opacity-80 mt-0.5">
            Real SIP outbound/inbound calls require at least $0.50 in your OTO Voice wallet. Prompt Text Chat and Browser Voice Test Lab are always $0 free.
          </p>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2"><span>Prepaid Balance</span><Wallet className="w-4 h-4 text-indigo-400" /></div>
          <div className="text-2xl font-bold text-white">${Number(wallet.balanceUsd || 0).toFixed(2)}</div>
          <div className="text-xs text-slate-500 mt-1">Separate AI wallet</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2"><span>Billed AI Minutes</span><Clock className="w-4 h-4 text-sky-400" /></div>
          <div className="text-2xl font-bold text-white">{wallet.totalMinutesUsed || 0} min</div>
          <div className="text-xs text-slate-500 mt-1">60/60 full-minute rounding</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-2"><span>Total Spent</span><DollarSign className="w-4 h-4 text-emerald-400" /></div>
          <div className="text-2xl font-bold text-white">${Number(wallet.totalSpentUsd || 0).toFixed(2)}</div>
          <div className="text-xs text-slate-500 mt-1">Rate: ${Number(wallet.ratePerMinuteUsd || 0.08).toFixed(2)}/min</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-400 mb-2">Billing Mode (Phase 1 Scaffold)</div>
          <div className="flex gap-2 mt-1">
            <button
              type="button"
              disabled={savingMode}
              onClick={() => switchMode("payg")}
              className={`flex-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${wallet.billingMode === "payg" ? "bg-indigo-600 border-indigo-500 text-white" : "bg-slate-800 border-slate-700 text-slate-300"}`}
            >
              PAYG
            </button>
            <button
              type="button"
              disabled={savingMode}
              onClick={() => switchMode("subscription")}
              className={`flex-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${wallet.billingMode === "subscription" ? "bg-indigo-600 border-indigo-500 text-white" : "bg-slate-800 border-slate-700 text-slate-300"}`}
            >
              Subscription
            </button>
          </div>
          <div className="text-[11px] text-slate-500 mt-2">Stripe top-up hooks in Phase 2</div>
        </div>
      </div>

      {/* 60/60 Rounding Calculator */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
        <div className="flex items-center gap-2 text-white font-semibold mb-3">
          <Calculator className="w-4 h-4 text-indigo-400" />
          60/60 Minute Rounding Preview
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2 text-slate-300">
            Raw call seconds:
            <input
              type="number"
              min="0"
              value={calcSeconds}
              onChange={(e) => setCalcSeconds(Math.max(0, Number(e.target.value) || 0))}
              className="w-24 px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-white"
            />
          </label>
          <span className="text-slate-400">→</span>
          <span className="px-3 py-1.5 rounded-lg bg-indigo-500/15 text-indigo-300 font-medium">
            {billedPreview} billed min (${costPreview} USD)
          </span>
        </div>
      </div>

      {/* Usage Logs */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 text-sm font-semibold text-white">Recent Usage Logs</div>
        {usageLogs.length === 0 ? (
          <div className="p-6 text-sm text-slate-400">No billed SIP usage yet. Test Lab sessions are free and never deduct wallet balance.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-slate-950/60 text-slate-400 uppercase">
                <tr>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Call ID</th>
                  <th className="px-4 py-2.5">Mode</th>
                  <th className="px-4 py-2.5">Raw Sec</th>
                  <th className="px-4 py-2.5">Billed Min</th>
                  <th className="px-4 py-2.5">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {usageLogs.map((u) => (
                  <tr key={u._id}>
                    <td className="px-4 py-2.5">{new Date(u.createdAt).toLocaleString()}</td>
                    <td className="px-4 py-2.5 font-mono">{String(u.callId || "").slice(-8)}</td>
                    <td className="px-4 py-2.5">{u.mode}</td>
                    <td className="px-4 py-2.5">{u.rawSeconds}s</td>
                    <td className="px-4 py-2.5">{u.billedMinutes} min</td>
                    <td className="px-4 py-2.5">${Number(u.amountUsd || 0).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
