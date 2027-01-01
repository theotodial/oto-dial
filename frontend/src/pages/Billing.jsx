import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import API from '../api';
import { trackSubscription } from '../utils/analytics';
import { trackBeginCheckout } from '../utils/analyticsClient';
import { trackCheckoutStarted } from '../lib/analytics';
import DialerUsageCard from '../components/billing/DialerUsageCard';
import useDialerUsage from '../components/billing/useDialerUsage';
import ProductLockCard, { ProductBadges } from '../components/ProductLockCard';

/**
 * OTO DIAL billing: Basic + Super with transparent fair-use terms, the two add-ons
 * ($3.99/mo extra US number, $12/mo extra team user + line on Super), prepaid wallet
 * top-ups, current plan/usage and manage billing. Old add-ons and "coming soon" plans are gone.
 */

const PLAN_COPY = {
  basic: {
    name: 'Basic',
    price: 19.99,
    tagline: 'For a solo caller who dials every day.',
    features: [
      '1 user · 1 active call at a time',
      '1 US local number included',
      'Unlimited US/Canada calling',
      '1 call per second',
      'SMS not included',
    ],
  },
  super: {
    name: 'Super',
    price: 29.99,
    tagline: 'For two callers sharing numbers and wallet.',
    features: [
      '1 US local number · 2 users / 2 concurrent lines',
      'Unlimited US/Canada calling',
      '1 call per second per user',
      '250 SMS segments/mo (inbound + outbound), then $0.02/segment',
      'Add team seats: $12/mo each',
    ],
  },
};

const TOPUPS = [10, 25, 50, 100];
const usd = (n) => `$${Number(n || 0).toFixed(2)}`;

const Check = () => (
  <svg className="mt-0.5 h-4 w-4 flex-shrink-0 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
  </svg>
);

function Section({ id, kicker, title, children, action }) {
  return (
    <section id={id} className="scroll-mt-20 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          {kicker && <p className="text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">{kicker}</p>}
          <h2 className="mt-1 text-lg font-semibold text-gray-900 sm:text-xl dark:text-white">{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const isSubActive = (s) => Boolean(s && (s.active || s.isActive || s.status === 'active'));

function resolvePlanKey(plan) {
  const k = String(plan?.planKey || plan?.type || plan?.name || '').toLowerCase();
  if (k.startsWith('super')) return 'super';
  if (k.startsWith('basic')) return 'basic';
  return null;
}

export default function Billing() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAuthenticated } = useAuth();
  const { subscription, refreshSubscription } = useSubscription();
  const { usage, loading: usageLoading, refresh: refreshUsage } = useDialerUsage({ pollMs: isAuthenticated ? 30000 : 0 });
  const [plans, setPlans] = useState([]);
  const [extras, setExtras] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [ledger, setLedger] = useState([]);
  const [productAccess, setProductAccess] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const mounted = useRef(true);

  useEffect(() => () => { mounted.current = false; }, []);

  const loadWallet = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const res = await API.get('/api/dialer-plan/wallet');
      if (res?.data?.success && mounted.current) {
        setWallet(res.data.wallet);
        setLedger(res.data.ledger || []);
      }
    } catch {
      /* ignore */
    }
  }, [isAuthenticated]);

  useEffect(() => {
    (async () => {
      try {
        const res = await API.get('/api/subscription/plans');
        if (res?.data?.success && mounted.current) {
          setPlans((res.data.plans || []).filter((p) => resolvePlanKey(p)));
          setExtras(res.data.extras || null);
        }
      } catch {
        /* plans fall back to static copy */
      }
    })();
    loadWallet();
  }, [loadWallet]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    API.get('/api/product-access').then((res) => {
      if (!res.error && mounted.current) setProductAccess(res.data);
    });
    return undefined;
  }, [isAuthenticated]);

  // Return from a plan checkout: poll until the subscription is active.
  const successParam = searchParams.get('success');
  useEffect(() => {
    if (!successParam) return undefined;
    let cancelled = false;
    let attempts = 0;
    let t = null;
    setSuccess('Checking payment status. Your plan unlocks only after Stripe confirms payment.');
    const poll = async () => {
      if (cancelled) return;
      attempts += 1;
      const sub = await refreshSubscription?.();
      if (cancelled) return;
      if (isSubActive(sub)) {
        setSuccess('Your plan is active. Welcome aboard!');
        refreshUsage();
        if (user?.id && sub?._id) {
          trackSubscription(user.id, sub._id, {
            transactionId: String(sub._id),
            value: Number(sub?.price || sub?.plan?.price || 0),
            currency: 'usd',
            planId: sub?.planId || sub?.plan?._id,
            planName: sub?.planName || sub?.plan?.name,
          }).catch(() => {});
        }
        return;
      }
      if (attempts < 15) t = setTimeout(poll, 2000);
      else setError('Stripe has not confirmed a paid subscription yet. If you were charged, refresh in a few seconds or contact support.');
    };
    t = setTimeout(poll, 1500);
    return () => {
      cancelled = true;
      if (t) clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [successParam]);

  // Return from a wallet top-up checkout: confirm the session (idempotent on the server).
  const topupParam = searchParams.get('wallet_topup');
  const sessionId = searchParams.get('session_id');
  useEffect(() => {
    if (topupParam === 'cancel') {
      setError('Top-up cancelled. Your card was not charged.');
      return;
    }
    if (topupParam !== 'success' || !sessionId || !isAuthenticated) return;
    let cancelled = false;
    (async () => {
      setSuccess('Payment received. Adding funds to your wallet...');
      for (let i = 0; i < 6 && !cancelled; i += 1) {
        try {
          const res = await API.post('/api/dialer-plan/wallet/topup-confirm', { sessionId });
          if (res?.data?.success) {
            setSuccess(`Added ${usd(res.data.amountUsd)} to your wallet.`);
            loadWallet();
            refreshUsage();
            const next = new URLSearchParams(searchParams);
            next.delete('wallet_topup');
            next.delete('session_id');
            setSearchParams(next, { replace: true });
            return;
          }
        } catch {
          /* retry */
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!cancelled) setSuccess('Payment received. Your wallet will update within a few minutes.');
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topupParam, sessionId, isAuthenticated]);

  useEffect(() => {
    if (location.hash === '#wallet') {
      setTimeout(() => document.getElementById('wallet')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    }
  }, [location.hash]);

  const requireLogin = () => {
    navigate('/login?product=otodial', { state: { from: { pathname: '/billing', search: location.search || '' } } });
  };

  // Never offer a second checkout to someone who already has a plan (fair-use or legacy).
  const hasActivePlan = Boolean(usage?.fairUse) || isSubActive(subscription);
  const currentKey = usage?.fairUse ? usage.planKey : hasActivePlan ? resolvePlanKey({ name: subscription?.planName }) : null;
  const isMember = Boolean(usage?.viewer?.teamMember);

  const choosePlan = async (key) => {
    if (!isAuthenticated) return requireLogin();
    const plan = plans.find((p) => resolvePlanKey(p) === key);
    if (!plan?._id) {
      setError('Plans are loading. Please try again in a moment.');
      return;
    }
    setBusy(`plan:${key}`);
    setError('');
    setSuccess('');
    try {
      trackBeginCheckout({ planId: plan._id, planName: plan.name, value: Number(plan.price || 0), currency: 'usd' });
      try { trackCheckoutStarted('otodial', { kind: 'plan', planId: plan._id, planName: plan.name, value: Number(plan.price || 0) }); } catch (_) { /* analytics never blocks checkout */ }
      const res = await API.post('/api/stripe/checkout', { planId: plan._id });
      if (res?.data?.url) {
        window.location.href = res.data.url;
        return;
      }
      setError(res?.error || 'Unable to start checkout.');
    } catch (err) {
      setError(err?.response?.data?.error || 'Failed to start checkout. Please try again.');
    }
    setBusy('');
  };

  const topUp = async (amountUsd) => {
    if (!isAuthenticated) return requireLogin();
    setBusy(`topup:${amountUsd}`);
    setError('');
    try {
      const res = await API.post('/api/dialer-plan/wallet/topup-session', { amountUsd });
      if (res?.data?.url) {
        window.location.href = res.data.url;
        return;
      }
      setError(res?.error || res?.data?.error || 'Could not start checkout.');
    } catch (err) {
      setError(err?.response?.data?.error || 'Could not start checkout. Please try again.');
    }
    setBusy('');
  };

  const manageBilling = async () => {
    setBusy('portal');
    setError('');
    try {
      const res = await API.post('/api/dialer-plan/portal-session', {});
      if (res?.data?.url) {
        window.location.href = res.data.url;
        return;
      }
      setError(res?.data?.error || res?.error || 'Billing portal is unavailable. Open Subscription details instead.');
    } catch (err) {
      setError(err?.response?.data?.error || 'Billing portal is unavailable right now.');
    }
    setBusy('');
  };

  const seatAvailable = extras?.extraSeat?.available !== false;
  const renews = usage?.periodEnd ? new Date(usage.periodEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null;

  return (
    <div className="h-full overflow-auto bg-gray-50 dark:bg-slate-950">
      <div className="mx-auto max-w-6xl space-y-6 px-4 pb-12 pt-6 sm:px-6 lg:px-8">
        <header className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 shadow-sm hover:bg-gray-50 lg:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-gray-300"
            aria-label="Go back"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          </button>
          <div>
            <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl dark:text-white">Billing</h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">OTO DIAL (Team Phone System) is billed separately from OTO Voice.</p>
            <div className="mt-3">
              <ProductBadges dialerActive={hasActivePlan} voiceActive={Boolean(productAccess?.otovoice?.active)} />
            </div>
          </div>
        </header>
        {!hasActivePlan && isAuthenticated && (
          <ProductLockCard product="otodial" />
        )}

        {success && <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200">{success}</div>}
        {error && <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-900/20 dark:text-rose-200">{error}</div>}

        {usage?.fairUse && (
          <Section
            kicker="Current plan"
            title={`${usage.planName} · ${usd(usage.price)}/mo`}
            action={
              !isMember && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => navigate('/subscription-details')} className="rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-gray-200 dark:hover:bg-slate-800">
                    Subscription details
                  </button>
                  <button type="button" onClick={manageBilling} disabled={busy === 'portal'} className="rounded-lg bg-gray-900 px-3 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-60 dark:bg-white dark:text-gray-900">
                    {busy === 'portal' ? 'Opening…' : 'Manage billing'}
                  </button>
                </div>
              )
            }
          >
            <p className="-mt-2 mb-4 text-sm text-gray-500 dark:text-gray-400">
              {usage.limits?.maxUsers} user{usage.limits?.maxUsers === 1 ? '' : 's'} · {usage.limits?.maxConcurrentCalls} active call{usage.limits?.maxConcurrentCalls === 1 ? '' : 's'}
              {usage.limits?.extraUserSeats > 0 ? ` (incl. ${usage.limits.extraUserSeats} extra seat${usage.limits.extraUserSeats === 1 ? '' : 's'})` : ''}
              {renews ? ` · current period ends ${renews}` : ''}
            </p>
            <DialerUsageCard usage={usage} onTopUp={() => document.getElementById('wallet')?.scrollIntoView({ behavior: 'smooth' })} />
          </Section>
        )}

        <section aria-labelledby="plans-title">
          <div className="mb-3">
            <h2 id="plans-title" className="text-lg font-semibold text-gray-900 sm:text-xl dark:text-white">Plans</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400">Billed monthly. Cancel anytime.</p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {['basic', 'super'].map((key) => {
              const p = PLAN_COPY[key];
              const isCurrent = currentKey === key;
              const featured = key === 'super';
              return (
                <div
                  key={key}
                  className={`relative flex flex-col rounded-2xl border bg-white p-6 shadow-sm dark:bg-slate-900 ${featured ? 'border-emerald-500 ring-1 ring-emerald-500/40' : 'border-gray-200 dark:border-slate-800'}`}
                >
                  {featured && <span className="absolute -top-3 left-6 rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white">Most popular</span>}
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-xl font-semibold text-gray-900 dark:text-white">{p.name}</h3>
                    {isCurrent && <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">Current plan</span>}
                  </div>
                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">{p.tagline}</p>
                  <p className="mt-4">
                    <span className="text-4xl font-bold tracking-tight text-gray-900 dark:text-white">{usd(p.price)}</span>
                    <span className="text-sm text-gray-500 dark:text-gray-400">/mo</span>
                  </p>
                  <ul className="mt-5 flex-1 space-y-2.5">
                    {p.features.map((f) => (
                      <li key={f} className="flex gap-2 text-sm text-gray-700 dark:text-gray-300"><Check />{f}</li>
                    ))}
                  </ul>
                  <div className="mt-6">
                    {isCurrent ? (
                      <div className="w-full rounded-xl border border-gray-200 py-3 text-center text-sm font-semibold text-gray-500 dark:border-slate-700 dark:text-gray-400">Your current plan</div>
                    ) : hasActivePlan ? (
                      <button
                        type="button"
                        onClick={() => navigate(`/support?subject=plan_change_${key}`)}
                        className={`w-full rounded-xl py-3 text-sm font-semibold ${featured ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'border border-gray-300 text-gray-800 hover:bg-gray-50 dark:border-slate-600 dark:text-gray-100 dark:hover:bg-slate-800'}`}
                      >
                        {key === 'super' ? 'Upgrade to Super ($29.99/mo)' : 'Switch to Basic'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => choosePlan(key)}
                        disabled={Boolean(busy) || (isAuthenticated && usageLoading)}
                        className={`w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-60 ${featured ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-gray-900 text-white hover:bg-gray-800 dark:bg-white dark:text-gray-900'}`}
                      >
                        {busy === `plan:${key}` ? 'Redirecting…' : `Choose ${p.name}`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <Section kicker="Add-ons" title="Grow when you need to">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="flex flex-col rounded-2xl border border-gray-200 p-5 dark:border-slate-700">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-semibold text-gray-900 dark:text-white">Extra US local number</h3>
                <p className="text-sm font-semibold text-gray-900 dark:text-white">$3.99<span className="font-normal text-gray-500">/mo each</span></p>
              </div>
              <p className="mt-2 flex-1 text-sm text-gray-600 dark:text-gray-400">
                Every plan includes 1 US local number. Additional numbers are billed monthly from your prepaid wallet.
              </p>
              <button
                type="button"
                onClick={() => (isAuthenticated ? navigate('/buy-number') : requireLogin())}
                disabled={isMember}
                className="mt-4 w-full rounded-xl border border-gray-300 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 dark:border-slate-600 dark:text-gray-100 dark:hover:bg-slate-800"
              >
                Add a number
              </button>
            </div>
            <div className="flex flex-col rounded-2xl border border-gray-200 p-5 dark:border-slate-700">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-semibold text-gray-900 dark:text-white">Extra Team User + Concurrent Line</h3>
                <p className="text-sm font-semibold text-gray-900 dark:text-white">$12<span className="font-normal text-gray-500">/mo</span></p>
              </div>
              <p className="mt-2 flex-1 text-sm text-gray-600 dark:text-gray-400">
                Extra Team User + Concurrent Line: $12/mo (+1 user, +1 concurrent line). Super only, billed with your Super subscription.
              </p>
              {currentKey === 'super' ? (
                <button
                  type="button"
                  onClick={() => navigate('/team')}
                  disabled={isMember || !seatAvailable}
                  className="mt-4 w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  + Add Extra Seat ($12/mo)
                </button>
              ) : (
                <p className="mt-4 rounded-xl bg-gray-50 px-3 py-2.5 text-center text-sm text-gray-600 dark:bg-slate-800 dark:text-gray-300">
                  {currentKey === 'basic' ? '1 user max — upgrade to Super to add team seats' : 'Available on the Super plan'}
                </p>
              )}
            </div>
          </div>
        </Section>

        <Section id="wallet" kicker="OTO DIAL Wallet" title={wallet ? `OTO DIAL Wallet: ${usd(wallet.balanceUsd)}` : 'OTO DIAL Wallet'}>
          <p className="-mt-2 mb-4 text-sm text-gray-600 dark:text-gray-400">
            Your wallet pays for Super SMS beyond the 250 included segments ($0.02/segment, inbound and outbound), extra numbers ($3.99/mo) and minutes beyond fair use. Basic does not include SMS. The wallet is never charged automatically from your card.
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {TOPUPS.map((amt) => (
              <button
                key={amt}
                type="button"
                onClick={() => topUp(amt)}
                disabled={Boolean(busy) || isMember}
                className="rounded-xl border border-gray-200 bg-white py-4 text-center shadow-sm transition hover:border-emerald-500 hover:shadow disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800"
              >
                <span className="block text-lg font-semibold text-gray-900 dark:text-white">{busy === `topup:${amt}` ? '…' : `$${amt}`}</span>
                <span className="text-xs text-gray-500 dark:text-gray-400">Top up</span>
              </button>
            ))}
          </div>
          {isMember && <p className="mt-3 text-xs text-gray-500">Only the account owner can add funds.</p>}
          {ledger.length > 0 && (
            <div className="mt-5">
              <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">Recent activity</h3>
              <ul className="divide-y divide-gray-100 rounded-xl border border-gray-100 dark:divide-slate-800 dark:border-slate-800">
                {ledger.slice(0, 8).map((row) => (
                  <li key={row.id || row._id || row.idempotencyKey} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="truncate text-gray-800 dark:text-gray-200">{row.description || row.type}</p>
                      <p className="text-xs text-gray-500">{row.createdAt ? new Date(row.createdAt).toLocaleString() : ''}</p>
                    </div>
                    <span className={`font-semibold ${Number(row.amountUsd ?? row.amountMills) >= 0 ? 'text-emerald-600' : 'text-gray-900 dark:text-white'}`}>
                      {Number(row.amountUsd ?? row.amountMills / 1000) >= 0 ? '+' : '−'}{usd(Math.abs(Number(row.amountUsd ?? row.amountMills / 1000)))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Section>

        <Section kicker="Plan details" title="Good to know">
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            {[
              ['Calling', 'Unlimited calling to US and Canada numbers on both Basic and Super. Dialing is paced at 1 call per second per user.'],
              ['SMS', 'Billed per segment as reported by the carrier: 160 characters (GSM-7) or 70 with emoji/Unicode; longer messages split into 153/67-character segments. Super includes 250 segments each cycle.'],
              ['Short-call protection', 'If more than 15% of an account’s connected outbound calls in 7 days last 6 seconds or less (min. 50 calls), we review the account and may pause outbound calling to protect our numbers.'],
              ['Concurrent calls', 'Basic: 1 active call. Super: 2 active calls (+1 per extra seat), shared by the account’s users.'],
            ].map(([q, a]) => (
              <div key={q} className="rounded-xl bg-gray-50 p-4 dark:bg-slate-800/60">
                <dt className="font-semibold text-gray-900 dark:text-white">{q}</dt>
                <dd className="mt-1 text-gray-600 dark:text-gray-400">{a}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
    </div>
  );
}
