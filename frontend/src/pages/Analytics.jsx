import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api';
import { useSubscription } from '../context/SubscriptionContext';
import { useMobileSidebar } from '../context/MobileSidebarContext';

const EMPTY = {
  calls: { made: 0, received: 0, rings: 0, total: 0 },
  sms: { sent: 0, received: 0, total: 0 },
};

function Metric({ label, value, hint }) {
  return (
    <div className="dash-card rounded-[24px] border border-gray-200/80 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <p className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</p>
      <p className="mt-2 text-3xl font-semibold tracking-tight text-gray-900 dark:text-white">{value}</p>
      {hint ? <p className="mt-1 text-xs text-gray-400">{hint}</p> : null}
    </div>
  );
}

export default function Analytics() {
  const navigate = useNavigate();
  const { toggleSidebar } = useMobileSidebar();
  const { usage, subscription } = useSubscription();
  const [stats, setStats] = useState(EMPTY);
  const [loading, setLoading] = useState(true);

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
  const connected = Math.max(0, callTotal - Number(stats.calls.rings || 0));
  const connectRate = callTotal > 0 ? Math.round((connected / callTotal) * 100) : 0;

  return (
    <div className="h-full overflow-auto px-4 py-4 pb-24 lg:px-8 lg:py-6 lg:pb-8">
      <div className="mx-auto max-w-6xl">
        <div className="mb-5 flex items-center gap-3 lg:hidden">
          <button
            type="button"
            onClick={toggleSidebar}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-700 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-gray-200"
            aria-label="Open menu"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <h1 className="flex-1 text-center text-xl font-semibold text-gray-900 dark:text-white">Analytics</h1>
        </div>

        <div className="mb-6 hidden items-end justify-between lg:flex">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-indigo-500">Insights</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight text-gray-900 dark:text-white">Analytics</h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">Call, SMS, and remaining plan usage for this account.</p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-800 dark:text-gray-200"
          >
            Back to dashboard
          </button>
        </div>

        {loading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-28 animate-pulse rounded-[24px] bg-white dark:bg-slate-800" />
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Total calls" value={callTotal.toLocaleString()} hint={`${connectRate}% connected`} />
              <Metric label="Calls made" value={Number(stats.calls.made || 0).toLocaleString()} hint="Outbound" />
              <Metric label="Calls received" value={Number(stats.calls.received || 0).toLocaleString()} hint="Inbound" />
              <Metric label="Unanswered" value={Number(stats.calls.rings || 0).toLocaleString()} hint="Rings and failed attempts" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="SMS total" value={Number(stats.sms.total || 0).toLocaleString()} />
              <Metric label="SMS sent" value={Number(stats.sms.sent || 0).toLocaleString()} />
              <Metric label="SMS received" value={Number(stats.sms.received || 0).toLocaleString()} />
              <Metric
                label="Credits remaining"
                value={unlimitedMinutes ? '∞' : Math.round(Number(usage?.creditsRemaining || 0)).toLocaleString()}
                hint={unlimitedSms ? 'Unlimited SMS' : `${Number(usage?.smsRemaining || 0).toLocaleString()} SMS left`}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
