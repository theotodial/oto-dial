import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api';
import { useSubscription } from '../context/SubscriptionContext';

const EMPTY = {
  calls: { made: 0, received: 0, rings: 0, total: 0 },
  sms: { sent: 0, received: 0, total: 0 },
};

function StatTile({ label, value, tone = 'indigo' }) {
  const tones = {
    indigo: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300',
    emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300',
    violet: 'bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300',
  };
  return (
    <div className={`rounded-2xl px-3 py-3 ${tones[tone]}`}>
      <p className="text-[11px] font-medium opacity-80">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight">{Number(value || 0).toLocaleString()}</p>
    </div>
  );
}

function MixBar({ label, value, total, color }) {
  const pct = total > 0 ? Math.round((Number(value || 0) / total) * 100) : 0;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="text-gray-500 dark:text-gray-400">{label}</span>
        <span className="font-semibold text-gray-900 dark:text-white">
          {Number(value || 0).toLocaleString()} · {pct}%
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
        <div className={`h-full rounded-full ${color} transition-all duration-500`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function AnalyticsDashboardCard() {
  const navigate = useNavigate();
  const { usage, subscription } = useSubscription();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState(EMPTY);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await API.get('/api/usage/statistics').catch(() => ({ error: true }));
      if (cancelled) return;
      if (!res.error && res.data) {
        setStats({
          calls: { ...EMPTY.calls, ...(res.data.calls || {}) },
          sms: { ...EMPTY.sms, ...(res.data.sms || {}) },
        });
      } else {
        setStats(EMPTY);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const unlimitedMinutes = Boolean(subscription?.unlimitedMinutesDisplay || subscription?.isUnlimited);
  const unlimitedSms = Boolean(subscription?.unlimitedSmsDisplay || subscription?.isUnlimited);
  const callTotal = Number(stats.calls.total || 0);
  const smsTotal = Number(stats.sms.total || 0);

  const summary = useMemo(
    () => [
      { label: 'Total calls', value: stats.calls.total, tone: 'indigo' },
      { label: 'Calls made', value: stats.calls.made, tone: 'violet' },
      { label: 'SMS total', value: stats.sms.total, tone: 'emerald' },
      { label: 'Unanswered', value: stats.calls.rings, tone: 'amber' },
    ],
    [stats]
  );

  return (
    <section className="dash-card dash-rise dash-rise-4 rounded-[28px] border border-gray-200/80 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-start gap-3 text-left"
          aria-expanded={open}
          aria-controls="dashboard-analytics-details"
        >
          <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 19V5m0 14h16M8 16v-5m4 5V8m4 8v-3" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-500 dark:text-indigo-300">Analytics</p>
            <h2 className="mt-0.5 text-lg font-semibold text-gray-900 dark:text-white">Account activity</h2>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {loading ? 'Loading call and SMS totals…' : `${callTotal.toLocaleString()} calls · ${smsTotal.toLocaleString()} messages`}
            </p>
          </div>
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="mt-1 rounded-full p-1.5 text-gray-400 transition-transform duration-300 hover:bg-gray-50 dark:hover:bg-slate-700"
          aria-label={open ? 'Collapse analytics' : 'Expand analytics'}
        >
          <svg className={`h-5 w-5 transition-transform duration-300 ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {summary.map((item) => (
          <StatTile key={item.label} {...item} />
        ))}
      </div>

      <div id="dashboard-analytics-details" className={`dash-expand mt-1 ${open ? 'is-open' : ''}`} aria-hidden={!open} inert={!open ? true : undefined}>
        <div>
          <div className="mt-4 space-y-4 border-t border-gray-100 pt-4 dark:border-slate-700">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl bg-gray-50 p-4 dark:bg-slate-900/50">
                <p className="mb-3 text-sm font-semibold text-gray-900 dark:text-white">Call mix</p>
                <div className="space-y-3">
                  <MixBar label="Outbound" value={stats.calls.made} total={callTotal} color="bg-indigo-500" />
                  <MixBar label="Inbound" value={stats.calls.received} total={callTotal} color="bg-violet-500" />
                  <MixBar label="Unanswered" value={stats.calls.rings} total={Math.max(callTotal, stats.calls.rings)} color="bg-amber-500" />
                </div>
              </div>
              <div className="rounded-2xl bg-gray-50 p-4 dark:bg-slate-900/50">
                <p className="mb-3 text-sm font-semibold text-gray-900 dark:text-white">Message mix</p>
                <div className="space-y-3">
                  <MixBar label="Sent" value={stats.sms.sent} total={smsTotal} color="bg-emerald-500" />
                  <MixBar label="Received" value={stats.sms.received} total={smsTotal} color="bg-teal-500" />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <StatTile label="Calls received" value={stats.calls.received} tone="violet" />
              <StatTile label="SMS sent" value={stats.sms.sent} tone="emerald" />
              <StatTile label="SMS received" value={stats.sms.received} tone="indigo" />
              <div className="rounded-2xl bg-slate-50 px-3 py-3 dark:bg-slate-900/60">
                <p className="text-[11px] font-medium text-gray-500 dark:text-gray-400">Credits left</p>
                <p className="mt-1 text-xl font-semibold tracking-tight text-gray-900 dark:text-white">
                  {unlimitedMinutes ? '∞' : Math.round(Number(usage?.creditsRemaining || 0)).toLocaleString()}
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-gray-500 dark:text-gray-400">
                SMS remaining:{' '}
                <span className="font-semibold text-gray-800 dark:text-gray-200">
                  {unlimitedSms ? '∞' : Number(usage?.smsRemaining || 0).toLocaleString()}
                </span>
              </p>
              <button
                type="button"
                onClick={() => navigate('/analytics')}
                className="inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-500"
              >
                Open full analytics
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
