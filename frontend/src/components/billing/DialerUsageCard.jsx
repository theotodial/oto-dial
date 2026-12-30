import { useNavigate } from 'react-router-dom';

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const usd = (n) => `$${Number(n || 0).toFixed(2)}`;

function Bar({ percent, tone }) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  const color = tone === 'red' ? 'bg-rose-500' : tone === 'amber' ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-slate-700" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full rounded-full ${color} transition-all`} style={{ width: `${p}%` }} />
    </div>
  );
}

function Tile({ label, children, footer, className = '' }) {
  return (
    <div className={`rounded-2xl border border-gray-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800/60 ${className}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">{label}</p>
      {children}
      {footer && <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">{footer}</p>}
    </div>
  );
}

/**
 * Fair-use usage for Basic/Super: Voice (fair use), Today's calls, SMS credits, Prepaid wallet.
 * Renders nothing for accounts that are not on Basic/Super.
 */
export default function DialerUsageCard({ usage, compact = false, onTopUp }) {
  const navigate = useNavigate();
  if (!usage?.fairUse) return null;
  const { voice, calls, sms, wallet, guard, planKey } = usage;
  const voiceTone = voice.used >= voice.cap ? 'red' : voice.percent >= 80 ? 'amber' : 'green';
  const callTone = calls.today >= calls.dailyCap ? 'red' : calls.today / Math.max(1, calls.dailyCap) >= 0.8 ? 'amber' : 'green';
  const walletEmpty = Number(wallet?.balanceMills || 0) < 15;
  const overCapNoFunds = voice.used >= voice.cap && walletEmpty;
  const topUp = onTopUp || (() => navigate('/billing#wallet'));

  return (
    <div>
      {guard?.paused && (
        <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-900/20 dark:text-rose-200">
          Outbound calling is paused on this account for a compliance review. Please contact support.
        </div>
      )}
      {overCapNoFunds && !guard?.paused && (
        <div className="mb-3 flex flex-col gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 sm:flex-row sm:items-center sm:justify-between dark:border-rose-800 dark:bg-rose-900/20 dark:text-rose-200">
          <span>You've used all {fmt(voice.cap)} fair-use minutes this cycle and your wallet is empty. Top up to keep calling ($0.015/min).</span>
          <button type="button" onClick={(e) => { e.stopPropagation(); topUp(); }} className="shrink-0 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">
            Top up wallet
          </button>
        </div>
      )}
      {!overCapNoFunds && voice.percent >= 80 && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          {voice.used >= voice.cap
            ? `You're past your ${fmt(voice.cap)} fair-use minutes. Extra minutes are billed from your wallet at $0.015/min.`
            : `You've used ${Math.round(voice.percent)}% of your ${fmt(voice.cap)} fair-use minutes this cycle.`}
        </div>
      )}
      <div className={`grid gap-3 ${compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'}`}>
        <Tile label="Voice (Fair Use)" footer="Unlimited US/Canada (fair use)">
          <p className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
            {fmt(voice.used)} <span className="text-sm font-medium text-gray-500 dark:text-gray-400">/ {fmt(voice.cap)} min</span>
          </p>
          <Bar percent={voice.percent} tone={voiceTone} />
          {voice.overageMinutes > 0 && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{fmt(voice.overageMinutes)} overage min billed at $0.015/min</p>
          )}
        </Tile>
        <Tile label="Today's Calls" footer={`Resets 00:00 UTC · ${calls.active}/${calls.maxConcurrent} line${calls.maxConcurrent === 1 ? '' : 's'} in use`}>
          <p className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
            {fmt(calls.today)} <span className="text-sm font-medium text-gray-500 dark:text-gray-400">/ {fmt(calls.dailyCap)}</span>
          </p>
          <Bar percent={(calls.today / Math.max(1, calls.dailyCap)) * 100} tone={callTone} />
        </Tile>
        <Tile label="SMS Credits" footer={sms.included > 0 ? 'Resets each billing cycle, then $0.02/segment from wallet' : 'Texts are billed from your wallet'}>
          {sms.included > 0 ? (
            <>
              <p className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
                {fmt(sms.remaining)} <span className="text-sm font-medium text-gray-500 dark:text-gray-400">/ {fmt(sms.included)} segments remaining</span>
              </p>
              <Bar percent={(sms.remaining / Math.max(1, sms.included)) * 100} tone={sms.remaining === 0 ? 'amber' : 'green'} />
            </>
          ) : (
            <p className="mt-1 text-xl font-semibold text-gray-900 dark:text-white">
              0 included <span className="text-sm font-medium text-gray-500 dark:text-gray-400">($0.02/seg)</span>
            </p>
          )}
        </Tile>
        <Tile label="Prepaid Wallet" footer="For SMS, extra numbers & overages">
          <div className="mt-1 flex items-center justify-between gap-2">
            <p className={`text-xl font-semibold ${walletEmpty ? 'text-rose-600 dark:text-rose-400' : 'text-gray-900 dark:text-white'}`}>{usd(wallet?.balanceUsd)}</p>
            {!usage?.viewer?.teamMember && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); topUp(); }}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Top Up
              </button>
            )}
          </div>
        </Tile>
      </div>
      {planKey === 'basic' && !compact && (
        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">1 user max — upgrade to Super to add team seats.</p>
      )}
    </div>
  );
}
