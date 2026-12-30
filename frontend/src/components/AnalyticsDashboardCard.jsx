import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api';
import { useSubscription } from '../context/SubscriptionContext';
import useDialerUsage from './billing/useDialerUsage';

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

export default function AnalyticsDashboardCard() {
  const navigate = useNavigate();
  const { usage, subscription } = useSubscription();
  const { usage: dialerUsage } = useDialerUsage({ pollMs: 0 });
  const fairUse = Boolean(dialerUsage?.fairUse);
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
      { label: 'Calls', value: stats.calls.total },
      { label: 'Outbound', value: stats.calls.made },
      { label: 'Messages', value: stats.sms.total },
      { label: 'Missed', value: stats.calls.rings },
    ],
    [stats]
  );

  return (
    <section className="oto-panel oto-in oto-in-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-start gap-3 text-left"
          aria-expanded={open}
          aria-controls="dashboard-analytics-details"
        >
          <span className="oto-icon">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 19V5m0 14h16M8 16v-5m4 5V8m4 8v-3" />
            </svg>
          </span>
          <span className="min-w-0">
            <span className="oto-kicker block">Analytics</span>
            <span className="oto-title mt-1 block text-xl font-semibold">Account activity</span>
            <span className="oto-muted mt-1 block text-sm">
              {loading ? 'Loading call and SMS totals…' : `${callTotal.toLocaleString()} calls · ${smsTotal.toLocaleString()} messages`}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="oto-chip"
          aria-label={open ? 'Collapse analytics' : 'Expand analytics'}
        >
          {open ? 'Hide details' : 'Show details'}
        </button>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {summary.map((item) => (
          <div key={item.label} className="oto-metric">
            <p className="oto-muted text-xs font-medium">{item.label}</p>
            <strong>{Number(item.value || 0).toLocaleString()}</strong>
          </div>
        ))}
      </div>

      <div id="dashboard-analytics-details" className={`oto-expand mt-1 ${open ? 'is-open' : ''}`} aria-hidden={!open} inert={!open ? true : undefined}>
        <div>
          <div className="mt-5 space-y-4 border-t border-black/5 pt-5 dark:border-white/10">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-[18px] bg-[var(--oto-card-2)] p-4">
                <p className="oto-title mb-3 text-sm font-semibold">Call mix</p>
                <div className="space-y-3">
                  <MixBar label="Outbound" value={stats.calls.made} total={callTotal} color="#6366f1" />
                  <MixBar label="Inbound" value={stats.calls.received} total={callTotal} color="#8b5cf6" />
                  <MixBar label="Unanswered" value={stats.calls.rings} total={Math.max(callTotal, stats.calls.rings)} color="#f59e0b" />
                </div>
              </div>
              <div className="rounded-[18px] bg-[var(--oto-card-2)] p-4">
                <p className="oto-title mb-3 text-sm font-semibold">Message mix</p>
                <div className="space-y-3">
                  <MixBar label="Sent" value={stats.sms.sent} total={smsTotal} color="#10b981" />
                  <MixBar label="Received" value={stats.sms.received} total={smsTotal} color="#14b8a6" />
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {fairUse ? (
              <p className="oto-muted text-sm">
                Fair-use minutes left{' '}
                <span className="oto-title font-semibold">{Number(dialerUsage.voice?.remaining || 0).toLocaleString('en-US')}</span>
                {' · '}
                {Number(dialerUsage.sms?.included || 0) > 0 ? (
                  <>
                    SMS segments left <span className="oto-title font-semibold">{Number(dialerUsage.sms?.remaining || 0).toLocaleString('en-US')}</span>
                  </>
                ) : (
                  <>SMS from wallet ($0.02/seg)</>
                )}
              </p>
              ) : (
              <p className="oto-muted text-sm">
                Credits left{' '}
                <span className="oto-title font-semibold">
                  {unlimitedMinutes ? '∞' : Math.round(Number(usage?.creditsRemaining || 0)).toLocaleString()}
                </span>
                {' · '}
                SMS left{' '}
                <span className="oto-title font-semibold">
                  {unlimitedSms ? '∞' : Number(usage?.smsRemaining || 0).toLocaleString()}
                </span>
              </p>
              )}
              <button
                type="button"
                onClick={() => navigate('/analytics')}
                className="oto-btn px-4 py-2.5 text-sm"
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
