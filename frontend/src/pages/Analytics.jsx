import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api';
import { useSubscription } from '../context/SubscriptionContext';
import { useMobileSidebar } from '../context/MobileSidebarContext';
import '../styles/dashboard.css';

const EMPTY = {
  calls: { made: 0, received: 0, rings: 0, total: 0 },
  sms: { sent: 0, received: 0, total: 0 },
};

function MixBar({ label, value, total, color }) {
  const pct = total > 0 ? Math.round((Number(value || 0) / total) * 100) : 0;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="oto-muted">{label}</span>
        <span className="oto-title font-semibold">
          {Number(value || 0).toLocaleString()} · {pct}%
        </span>
      </div>
      <div className="oto-bar">
        <i style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

function Metric({ label, value, hint, delay }) {
  return (
    <div className={`oto-panel oto-in ${delay} p-4`}>
      <p className="oto-muted text-xs font-medium">{label}</p>
      <p className="oto-title mt-2 text-[28px] font-semibold tracking-tight tabular-nums">{value}</p>
      {hint ? <p className="oto-muted mt-1 text-xs">{hint}</p> : null}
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
  const smsTotal = Number(stats.sms.total || 0);
  const connected = Math.max(0, callTotal - Number(stats.calls.rings || 0));
  const connectRate = callTotal > 0 ? Math.round((connected / callTotal) * 100) : 0;

  return (
    <div className="oto-dash h-full overflow-auto px-4 py-4 pb-24 lg:px-8 lg:py-7 lg:pb-8">
      <div className="oto-dash-ambient" aria-hidden>
        <span />
        <span />
        <span />
      </div>
      <div className="oto-dash-shell mx-auto max-w-6xl">
        <div className="oto-in mb-6 flex items-center gap-3 lg:hidden">
          <button
            type="button"
            onClick={toggleSidebar}
            className="oto-panel flex h-10 w-10 items-center justify-center"
            aria-label="Open menu"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <div className="min-w-0 flex-1">
            <p className="oto-kicker">Insights</p>
            <h1 className="oto-title truncate text-xl font-semibold">Analytics</h1>
          </div>
        </div>

        <div className="oto-in mb-7 hidden items-end justify-between lg:flex">
          <div>
            <p className="oto-kicker">Insights</p>
            <h1 className="oto-title mt-2 text-[34px] font-semibold leading-none">Analytics</h1>
            <p className="oto-muted mt-2 text-sm">Call, SMS, and remaining plan usage for this account.</p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="oto-chip"
          >
            Back to dashboard
          </button>
        </div>

        {loading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="oto-panel h-28 animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Total calls" value={callTotal.toLocaleString()} hint={`${connectRate}% connected`} delay="oto-in-1" />
              <Metric label="Calls made" value={Number(stats.calls.made || 0).toLocaleString()} hint="Outbound" delay="oto-in-2" />
              <Metric label="Calls received" value={Number(stats.calls.received || 0).toLocaleString()} hint="Inbound" delay="oto-in-3" />
              <Metric label="Unanswered" value={Number(stats.calls.rings || 0).toLocaleString()} hint="Rings and failed attempts" delay="oto-in-4" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="SMS total" value={smsTotal.toLocaleString()} delay="oto-in-3" />
              <Metric label="SMS sent" value={Number(stats.sms.sent || 0).toLocaleString()} delay="oto-in-4" />
              <Metric label="SMS received" value={Number(stats.sms.received || 0).toLocaleString()} delay="oto-in-5" />
              <Metric
                label="Credits remaining"
                value={unlimitedMinutes ? '∞' : Math.round(Number(usage?.creditsRemaining || 0)).toLocaleString()}
                hint={unlimitedSms ? 'Unlimited SMS' : `${Number(usage?.smsRemaining || 0).toLocaleString()} SMS left`}
                delay="oto-in-6"
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="oto-panel oto-in oto-in-5 p-5">
                <p className="oto-kicker">Calls</p>
                <h2 className="oto-title mt-1 mb-4 text-lg font-semibold">Call mix</h2>
                <div className="space-y-3">
                  <MixBar label="Outbound" value={stats.calls.made} total={callTotal} color="#6366f1" />
                  <MixBar label="Inbound" value={stats.calls.received} total={callTotal} color="#8b5cf6" />
                  <MixBar label="Unanswered" value={stats.calls.rings} total={Math.max(callTotal, stats.calls.rings)} color="#f59e0b" />
                </div>
              </section>
              <section className="oto-panel oto-in oto-in-6 p-5">
                <p className="oto-kicker">Messages</p>
                <h2 className="oto-title mt-1 mb-4 text-lg font-semibold">Message mix</h2>
                <div className="space-y-3">
                  <MixBar label="Sent" value={stats.sms.sent} total={smsTotal} color="#10b981" />
                  <MixBar label="Received" value={stats.sms.received} total={smsTotal} color="#14b8a6" />
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
