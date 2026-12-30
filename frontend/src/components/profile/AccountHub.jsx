import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../../api';
import { useAuth } from '../../context/AuthContext';
import { useSubscription } from '../../context/SubscriptionContext';
import { useTheme } from '../../context/ThemeContext';
import UserAvatar, { isUserIdentityVerified } from '../UserAvatar';
import { formatPhonePretty } from '../../utils/phoneFormat';
import useDialerUsage from '../billing/useDialerUsage';

/**
 * "Me" hub — same content as the Android Me tab: identity, plan + credits, Otodial numbers,
 * Support (lodge a ticket), appearance (System / Light / Dark) and Sign out.
 * Lives at the top of /profile so it is one tap from the docked bar on mobile.
 */

const CARD =
  'rounded-2xl border border-oto-stroke dark:border-oto-night-stroke bg-white dark:bg-oto-night-card';
const LABEL = 'text-[11px] font-semibold uppercase tracking-wider text-oto-muted dark:text-oto-night-muted';

function Row({ icon, title, subtitle, onClick, tone }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-oto-card-alt dark:hover:bg-oto-night-card-alt active:bg-oto-card-alt transition-colors"
    >
      <span
        className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center ${
          tone === 'brand'
            ? 'bg-oto-brand-soft text-oto-brand dark:bg-oto-night-brand-soft dark:text-oto-night-brand'
            : 'bg-oto-card-alt text-oto-soft dark:bg-oto-night-card-alt dark:text-oto-night-soft'
        }`}
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          {icon}
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-oto-ink dark:text-oto-night-ink">{title}</span>
        {subtitle ? (
          <span className="block text-xs text-oto-muted dark:text-oto-night-muted truncate">{subtitle}</span>
        ) : null}
      </span>
      <svg className="w-4 h-4 text-oto-muted dark:text-oto-night-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
      </svg>
    </button>
  );
}

const ICONS = {
  support: <path strokeLinecap="round" strokeLinejoin="round" d="M18.36 5.64l-3.54 3.54m0 5.65l3.54 3.53M9.17 9.17L5.64 5.64m3.53 9.19l-3.53 3.53M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-5 0a4 4 0 11-8 0 4 4 0 018 0z" />,
  dashboard: <path strokeLinecap="round" strokeLinejoin="round" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />,
  billing: <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />,
  number: <path strokeLinecap="round" strokeLinejoin="round" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.95.68l1.5 4.5a1 1 0 01-.5 1.2l-2.26 1.13a11 11 0 005.52 5.52l1.13-2.26a1 1 0 011.2-.5l4.5 1.5a1 1 0 01.69.95V19a2 2 0 01-2 2h-1C9.72 21 3 14.28 3 6V5z" />,
  logout: <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />,
};

export default function AccountHub({ profilePicture }) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { subscription, usage } = useSubscription();
  const { themeMode, setThemeMode } = useTheme();
  const [numbers, setNumbers] = useState(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await API.get('/api/numbers');
        if (cancelled) return;
        const list = res?.data?.numbers || res?.data || [];
        setNumbers(Array.isArray(list) ? list : []);
      } catch {
        if (!cancelled) setNumbers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const copy = useCallback(async (num) => {
    try {
      await navigator.clipboard.writeText(num);
      setCopied(num);
      setTimeout(() => setCopied((c) => (c === num ? '' : c)), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }, []);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const name = user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || 'Your account';
  const verified = isUserIdentityVerified(user);
  const planName = subscription?.planName || 'No plan';
  // Basic/Super show fair-use minutes; other plans keep the telecom-credit meter.
  const { usage: dialerUsage } = useDialerUsage();
  const fairUseVoice = dialerUsage?.fairUse ? dialerUsage.voice : null;
  const remaining = fairUseVoice ? Number(fairUseVoice.used || 0) : Number(usage?.creditsRemaining ?? usage?.telecomCredits ?? 0) || 0;
  const total = fairUseVoice ? Number(fairUseVoice.cap || 0) : Number(usage?.creditsLimit ?? subscription?.limits?.creditsTotal ?? 0) || 0;
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100))) : 0;
  const meterLabel = fairUseVoice ? 'Voice' : 'Credits';
  const active = Boolean(subscription?.isActive ?? subscription?.active);

  return (
    <section aria-label="Account" className="mb-6 space-y-4">
      {/* Identity */}
      <div className={`${CARD} p-4 flex items-center gap-4`}>
        <UserAvatar user={user} profilePicture={profilePicture} size="md" variant="profile" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold text-oto-ink dark:text-oto-night-ink truncate">{name}</h2>
          <p className="text-sm text-oto-soft dark:text-oto-night-soft truncate">{user?.email}</p>
          <span
            className={`mt-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              verified
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
            }`}
          >
            {verified ? 'Identity verified' : 'Identity not verified'}
          </span>
        </div>
      </div>

      {/* Plan & credits */}
      <div className={`${CARD} p-4`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className={LABEL}>Plan</p>
            <p className="text-base font-bold text-oto-ink dark:text-oto-night-ink">{planName}</p>
          </div>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              active
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'bg-oto-card-alt text-oto-soft dark:bg-oto-night-card-alt dark:text-oto-night-soft'
            }`}
          >
            {active ? 'Active' : 'Inactive'}
          </span>
        </div>
        {fairUseVoice ? (
        <div className="mt-3 flex items-baseline justify-between">
          <p className="text-sm text-oto-soft dark:text-oto-night-soft">Voice</p>
          <p className="text-sm font-semibold text-oto-ink dark:text-oto-night-ink">Unlimited calling</p>
        </div>
        ) : (
        <>
        <div className="mt-3 flex items-baseline justify-between">
          <p className="text-sm text-oto-soft dark:text-oto-night-soft">{meterLabel}</p>
          <p className="text-sm font-semibold text-oto-ink dark:text-oto-night-ink">
            {remaining.toLocaleString()}
            {total > 0 ? <span className="text-oto-muted dark:text-oto-night-muted font-normal"> / {total.toLocaleString()}</span> : null}
          </p>
        </div>
        <div className="mt-1.5 h-2 rounded-full bg-oto-card-alt dark:bg-oto-night-card-alt overflow-hidden" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={fairUseVoice ? 'Unlimited calling' : 'Credits remaining'}>
          <div className="h-full rounded-full bg-oto-brand dark:bg-oto-night-brand transition-all" style={{ width: `${pct}%` }} />
        </div>
        </>
        )}
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => navigate('/billing')} className="flex-1 h-10 rounded-xl bg-oto-brand hover:bg-indigo-700 text-white text-sm font-semibold transition-colors">
            {active ? 'Manage plan' : 'Choose a plan'}
          </button>
          <button type="button" onClick={() => navigate('/subscription-details')} className="flex-1 h-10 rounded-xl border border-oto-stroke dark:border-oto-night-stroke text-oto-ink dark:text-oto-night-ink text-sm font-semibold hover:bg-oto-card-alt dark:hover:bg-oto-night-card-alt transition-colors">
            Usage details
          </button>
        </div>
        {dialerUsage?.fairUse ? (
          <button type="button" onClick={() => navigate('/team')} className="mt-2 w-full h-10 rounded-xl border border-oto-stroke dark:border-oto-night-stroke text-oto-ink dark:text-oto-night-ink text-sm font-semibold hover:bg-oto-card-alt dark:hover:bg-oto-night-card-alt transition-colors">
            Team & seats{dialerUsage?.team ? ` · ${dialerUsage.team.seatsUsed} / ${dialerUsage.team.maxUsers} used` : ''}
          </button>
        ) : null}
      </div>

      {/* Numbers */}
      <div className={`${CARD} overflow-hidden`}>
        <div className="px-4 pt-3 pb-1 flex items-center justify-between">
          <p className={LABEL}>Your numbers</p>
          <button type="button" onClick={() => navigate('/buy-number')} className="text-xs font-semibold text-oto-brand dark:text-oto-night-brand hover:underline">
            Get a number
          </button>
        </div>
        {numbers === null ? (
          <div className="px-4 py-4 text-sm text-oto-muted dark:text-oto-night-muted">Loading numbers…</div>
        ) : numbers.length === 0 ? (
          <div className="px-4 py-4 text-sm text-oto-muted dark:text-oto-night-muted">No numbers yet.</div>
        ) : (
          <ul className="divide-y divide-oto-stroke dark:divide-oto-night-stroke">
            {numbers.map((n) => {
              const num = n.phoneNumber || n.number || '';
              return (
                <li key={n._id || n.id || num} className="flex items-center gap-3 px-4 py-3">
                  <span className="w-9 h-9 shrink-0 rounded-xl flex items-center justify-center bg-oto-brand-soft text-oto-brand dark:bg-oto-night-brand-soft dark:text-oto-night-brand">
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">{ICONS.number}</svg>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-oto-ink dark:text-oto-night-ink">{formatPhonePretty(num) || num}</span>
                    <span className="block text-xs text-oto-muted dark:text-oto-night-muted capitalize">{n.status || 'active'}</span>
                  </span>
                  <button type="button" onClick={() => copy(num)} className="h-8 px-3 rounded-lg border border-oto-stroke dark:border-oto-night-stroke text-xs font-semibold text-oto-soft dark:text-oto-night-soft hover:bg-oto-card-alt dark:hover:bg-oto-night-card-alt">
                    {copied === num ? 'Copied' : 'Copy'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Help + shortcuts */}
      <div className={`${CARD} overflow-hidden divide-y divide-oto-stroke dark:divide-oto-night-stroke`}>
        <Row tone="brand" icon={ICONS.support} title="Support" subtitle="Lodge a ticket and track replies" onClick={() => navigate('/support')} />
        <Row icon={ICONS.dashboard} title="Dashboard" subtitle="Usage and account overview" onClick={() => navigate('/dashboard')} />
        <Row icon={ICONS.billing} title="Billing" subtitle="Plans, invoices and top-ups" onClick={() => navigate('/billing')} />
      </div>

      {/* Appearance */}
      <div className={`${CARD} p-4`}>
        <p className={`${LABEL} mb-2`}>Appearance</p>
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-1 rounded-xl bg-oto-card-alt dark:bg-oto-night-card-alt p-1">
          {[
            ['system', 'System'],
            ['light', 'Light'],
            ['dark', 'Dark'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={themeMode === id}
              onClick={() => setThemeMode(id)}
              className={`h-9 rounded-lg text-sm font-semibold transition-colors ${
                themeMode === id
                  ? 'bg-white dark:bg-oto-night-card text-oto-brand dark:text-oto-night-brand shadow-sm'
                  : 'text-oto-soft dark:text-oto-night-soft'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={handleLogout}
        className={`${CARD} w-full flex items-center justify-center gap-2 h-12 text-sm font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors`}
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">{ICONS.logout}</svg>
        Sign out
      </button>
    </section>
  );
}
