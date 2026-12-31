import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useMobileSidebar } from '../context/MobileSidebarContext';
import API from '../api';
import { getLocationFromAreaCode } from '../utils/areaCodeMapping';
import { ADDONS_TEMPORARILY_UNAVAILABLE } from '../utils/catalogAvailability';
import CatalogUnavailableNotice from '../components/CatalogUnavailableNotice';
import CallMediaMenuCard from '../components/CallMediaMenuCard';
import AnalyticsDashboardCard from '../components/AnalyticsDashboardCard';
import DialerUsageCard from '../components/billing/DialerUsageCard';
import useDialerUsage from '../components/billing/useDialerUsage';
import ProductLockCard, { ProductBadges } from '../components/ProductLockCard';
import '../styles/dashboard.css';

function CopyNotification({ show, onClose }) {
  useEffect(() => {
    if (show) {
      const timer = setTimeout(() => {
        onClose();
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [show, onClose]);

  if (!show) return null;

  return (
    <div className="fixed top-20 left-1/2 z-50 -translate-x-1/2">
      <div className="flex items-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3 text-white shadow-lg">
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
        </svg>
        <span className="font-medium">Copied to clipboard!</span>
      </div>
    </div>
  );
}

const PhoneIcon = () => (
  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
  </svg>
);

const MenuIcon = () => (
  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);

function useCountUp(value, active) {
  const numeric = Number(value);
  const safe = Number.isFinite(numeric) ? Math.max(0, numeric) : 0;
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (!active) {
      setShown(safe);
      return undefined;
    }
    const start = performance.now();
    const duration = 900;
    let frame = 0;
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      const next = Math.round(safe * eased);
      setShown(next === 0 ? 0 : next);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [safe, active]);

  return shown;
}

function Dashboard() {
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const { subscription, usage, hydrated: subscriptionHydrated, refreshSubscription } = useSubscription();
  const { toggleSidebar, isOpen: sidebarOpen } = useMobileSidebar();

  const [numbers, setNumbers] = useState([]);
  const [packageDetails, setPackageDetails] = useState({
    remainingCredits: 0,
    reservedCredits: 0,
    availableCredits: 0,
    remainingSMS: 0,
    planName: 'No Plan',
    unlimitedMinutesDisplay: false,
    unlimitedSmsDisplay: false,
  });
  const [extrasLoading, setExtrasLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [copyNotification, setCopyNotification] = useState(false);
  const [addonPlans, setAddonPlans] = useState([]);
  const [buyingAddonId, setBuyingAddonId] = useState(null);
  const [activationIssue, setActivationIssue] = useState(null);
  const [addonsDrawerOpen, setAddonsDrawerOpen] = useState(false);
  const [productAccess, setProductAccess] = useState(null);
  // Old credit/SMS add-ons are retired from the UI (Basic/Super use fair use + prepaid wallet).
  const showLegacyAddons = false;
  const { usage: dialerUsage } = useDialerUsage();
  const fairUse = Boolean(dialerUsage?.fairUse);
  const isMountedRef = useRef(true);
  const isSmsCampaignPlan = subscription?.smsCampaignPlan === true;
  const voiceEnabled = user?.features?.voiceEnabled !== false;

  useEffect(() => {
    if (!subscriptionHydrated) return;

    const hasRow =
      subscription &&
      (subscription.id != null ||
        subscription._id != null ||
        subscription.hasSubscription === true);

    if (!hasRow) {
      setPackageDetails({
        remainingCredits: 0,
        reservedCredits: 0,
        availableCredits: 0,
        remainingSMS: 0,
        planName: 'No Plan',
        unlimitedMinutesDisplay: false,
        unlimitedSmsDisplay: false,
      });
      return;
    }

    const legacyAll =
      Boolean(subscription.isUnlimited || subscription.displayUnlimited);
    const unlimitedMinutes =
      subscription.unlimitedMinutesDisplay ?? legacyAll;
    const unlimitedSms = subscription.unlimitedSmsDisplay ?? legacyAll;

    const remaining = Math.round(Number(usage?.creditsRemaining ?? 0));
    const reserved = Math.round(Number(usage?.reservedCredits ?? 0));
    setPackageDetails({
      remainingCredits: unlimitedMinutes ? '∞' : remaining,
      reservedCredits: unlimitedMinutes ? 0 : reserved,
      availableCredits: unlimitedMinutes ? '∞' : Math.max(0, remaining - reserved),
      remainingSMS: unlimitedSms ? '∞' : (usage?.smsRemaining ?? 0),
      planName: subscription.planName || 'No Plan',
      unlimitedMinutesDisplay: unlimitedMinutes,
      unlimitedSmsDisplay: unlimitedSms,
    });
  }, [subscription, usage, subscriptionHydrated]);

  const fetchData = async () => {
    if (!isMountedRef.current) return;
    setExtrasLoading(true);
    setError('');
    setSuccess('');
    try {
      const [numbersRes, addonsRes, accessRes] = await Promise.all([
        API.get('/api/numbers'),
        API.get('/api/subscription/addons').catch(() => ({ error: true })),
        API.get('/api/product-access').catch(() => ({ error: true })),
      ]);
      if (!accessRes.error) setProductAccess(accessRes.data);

      if (numbersRes.error) {
        console.warn('Failed to load numbers:', numbersRes.error);
        setNumbers([]);
      } else {
        setNumbers(numbersRes.data?.numbers || numbersRes.data || []);
      }

      if (!addonsRes.error && addonsRes.data?.success && addonsRes.data?.addons) {
        setAddonPlans(addonsRes.data.addons.map((addon) => ({
          _id: addon._id,
          name: addon.name,
          type: addon.type,
          price: addon.price.toFixed(2),
          quantity: addon.quantity,
          temporarilyUnavailable: Boolean(addon.temporarilyUnavailable ?? ADDONS_TEMPORARILY_UNAVAILABLE),
        })));
      } else {
        setAddonPlans([]);
      }

      setActivationIssue(null);
    } finally {
      if (isMountedRef.current) setExtrasLoading(false);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    const verified = new URLSearchParams(window.location.search).get('verified');

    const run = () => {
      (async () => {
        await fetchData();
        if (!isMountedRef.current) return;
        if (verified === '1') {
          setSuccess('Email verified successfully.');
          await refreshUser();
          await refreshSubscription();
        } else if (verified === '0') {
          setError(
            'Email verification failed or the link expired. Try resending verification from the banner on your account.'
          );
        }
        if (verified === '1' || verified === '0') {
          navigate('/dashboard', { replace: true });
        }
      })();
    };

    const idleId =
      typeof requestIdleCallback !== 'undefined'
        ? requestIdleCallback(run, { timeout: 600 })
        : null;
    const tmo = typeof requestIdleCallback === 'undefined' ? setTimeout(run, 0) : null;

    return () => {
      if (idleId !== null && typeof cancelIdleCallback !== 'undefined') {
        cancelIdleCallback(idleId);
      }
      if (tmo) clearTimeout(tmo);
      isMountedRef.current = false;
    };
  }, [navigate, refreshUser, refreshSubscription]);

  const handleChoosePlan = () => {
    navigate('/billing');
  };

  const handleBuyNumber = () => {
    navigate('/buy-number');
  };

  const handleBuyAddon = async (addon) => {
    if (!addon || !addon._id) return;
    if (addon.temporarilyUnavailable || ADDONS_TEMPORARILY_UNAVAILABLE) {
      setError('Add-ons are not available at the moment. Please contact support.');
      return;
    }
    if (packageDetails.planName === 'No Plan') {
      setError('You need an active subscription before purchasing add-ons.');
      return;
    }

    if (!isMountedRef.current) return;

    setBuyingAddonId(addon._id);
    setError('');
    setSuccess('');

    try {
      const response = await API.post('/api/stripe/checkout/addon', {
        addonId: addon._id,
      });

      if (!isMountedRef.current) return;

      if (response.error) {
        setError(response.error);
        setBuyingAddonId(null);
      } else if (response.data?.url) {
        window.location.href = response.data.url;
      } else {
        setError('Unable to start add-on checkout.');
        setBuyingAddonId(null);
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      const errorMsg =
        err?.response?.data?.error ||
        err?.message ||
        'Failed to start add-on checkout. Please try again.';
      setError(errorMsg);
      setBuyingAddonId(null);
    }
  };

  const displayName = user?.email?.split('@')[0] || 'there';
  const animatedCredits = useCountUp(
    packageDetails.unlimitedMinutesDisplay ? 0 : packageDetails.remainingCredits,
    subscriptionHydrated && !packageDetails.unlimitedMinutesDisplay
  );
  const animatedSms = useCountUp(
    packageDetails.unlimitedSmsDisplay ? 0 : packageDetails.remainingSMS,
    subscriptionHydrated && !packageDetails.unlimitedSmsDisplay
  );
  const creditDisplay = packageDetails.unlimitedMinutesDisplay ? '∞' : animatedCredits.toLocaleString();
  const smsDisplay = packageDetails.unlimitedSmsDisplay ? '∞' : animatedSms.toLocaleString();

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
            className="oto-panel flex h-10 w-10 flex-shrink-0 items-center justify-center"
            aria-expanded={sidebarOpen}
            aria-label="Open menu"
          >
            <MenuIcon />
          </button>
          <div className="min-w-0 flex-1">
            <p className="oto-kicker">Overview</p>
            <h1 className="oto-title truncate text-xl font-semibold">Dashboard</h1>
          </div>
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white"
            aria-label="View profile"
          >
            {user?.email?.charAt(0).toUpperCase() || 'U'}
          </button>
        </div>

        <div className="oto-in mb-7 hidden items-end justify-between lg:flex">
          <div>
            <p className="oto-kicker">Overview</p>
            <h1 className="oto-title mt-2 text-[34px] font-semibold leading-none">
              Welcome back, {displayName}
            </h1>
            <p className="oto-muted mt-2 text-sm">
              Your plan, number, call media, and activity in one calm workspace.
            </p>
            <div className="mt-3">
              <ProductBadges dialerActive={Boolean(productAccess?.otodial?.active)} voiceActive={Boolean(productAccess?.otovoice?.active)} />
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="oto-panel flex items-center gap-3 px-3 py-2"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-indigo-600 font-semibold text-white">
              {user?.email?.charAt(0).toUpperCase() || 'U'}
            </div>
            <div className="text-left">
              <p className="oto-title text-sm font-semibold">{displayName}</p>
              <p className="oto-muted text-xs">View profile</p>
            </div>
          </button>
        </div>

        {actionLoading && (
          <div className="mb-4 rounded-2xl bg-blue-50 px-4 py-3 text-sm text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">
            Processing...
          </div>
        )}
        {success && (
          <div className="mb-4 rounded-2xl bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-900/30 dark:text-green-300">
            {success}
          </div>
        )}
        {error && (
          <div className="mb-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300">
            {error}
          </div>
        )}

        <div className={`mb-4 grid gap-4 ${voiceEnabled ? (fairUse ? 'lg:grid-cols-[1.8fr_0.8fr]' : 'lg:grid-cols-[1.4fr_0.8fr]') : ''}`}>
          {fairUse ? (
            <div className="oto-panel oto-plan oto-in oto-in-2 p-5 sm:p-6">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <p className="oto-kicker">Current plan</p>
                  <p className="oto-title mt-2 text-2xl font-semibold">
                    {dialerUsage.planName}{' '}
                    <span className="oto-muted text-base font-medium">${Number(dialerUsage.price || 0).toFixed(2)}/mo</span>
                  </p>
                  <p className="oto-muted mt-1 text-xs">
                    {dialerUsage.limits?.maxUsers} user{dialerUsage.limits?.maxUsers === 1 ? '' : 's'} · {dialerUsage.limits?.maxConcurrentCalls} active call{dialerUsage.limits?.maxConcurrentCalls === 1 ? '' : 's'} · 1 call/sec per user
                  </p>
                </div>
                <button type="button" onClick={() => navigate('/billing')} className="oto-chip">
                  Billing
                </button>
              </div>
              <DialerUsageCard usage={dialerUsage} compact />
            </div>
          ) : (
          <button
            type="button"
            onClick={() => navigate('/subscription-details')}
            className="oto-panel oto-plan oto-in oto-in-2 p-5 text-left sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="oto-kicker">Current plan</p>
                <p className="oto-title mt-2 text-2xl font-semibold">{packageDetails.planName}</p>
              </div>
              <span className="oto-chip">View details</span>
            </div>
            <div className={`mt-6 grid gap-3 ${isSmsCampaignPlan ? 'grid-cols-1' : 'grid-cols-2'}`}>
              {!isSmsCampaignPlan && (
                <div className="oto-metric">
                  <p className="oto-muted text-xs font-medium">Telecom credits</p>
                  <strong>{creditDisplay}</strong>
                  {!packageDetails.unlimitedMinutesDisplay && Number(packageDetails.reservedCredits || 0) > 0 && (
                    <p className="oto-muted mt-2 text-[11px]">
                      {Number(packageDetails.reservedCredits).toLocaleString()} reserved ·{' '}
                      {Number(packageDetails.availableCredits).toLocaleString()} available
                    </p>
                  )}
                </div>
              )}
              <div className="oto-metric">
                <p className="oto-muted text-xs font-medium">SMS remaining</p>
                <strong>{smsDisplay}</strong>
              </div>
            </div>
            {packageDetails.planName === 'No Plan' && (
              <span
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  handleChoosePlan();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleChoosePlan();
                  }
                }}
                className="oto-btn mt-4 w-full px-4 py-3 text-sm"
              >
                Choose Your Plan
              </span>
            )}
          </button>
          )}

          {voiceEnabled && <CallMediaMenuCard />}
        </div>

        <div className="mb-4">
          <AnalyticsDashboardCard />
        </div>

        {productAccess && !productAccess.otodial?.active && (
          <div className="mb-4">
            <ProductLockCard product="otodial" />
          </div>
        )}

        {activationIssue && (
          <div className="mb-4 rounded-[24px] border border-amber-200 bg-amber-50 p-5 dark:border-amber-700 dark:bg-amber-900/20">
            <p className="font-semibold text-amber-900 dark:text-amber-100">
              Payment completed but subscription not active? Contact support.
            </p>
            <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">
              We detected a recent paid invoice{activationIssue?.recentPaidInvoice?.invoiceId ? ` (${activationIssue.recentPaidInvoice.invoiceId})` : ''} but your plan is not active yet.
            </p>
            <button
              onClick={() => navigate('/support?subject=subscription_not_activated')}
              className="mt-3 rounded-xl bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
            >
              Report Subscription Issue
            </button>
          </div>
        )}

        {showLegacyAddons && packageDetails.planName !== 'No Plan' && !isSmsCampaignPlan && addonPlans.length > 0 && (
          <div className="mb-4">
            {addonsDrawerOpen && (
              <div className="fixed inset-0 z-[60] flex justify-end" role="dialog" aria-modal="true" aria-labelledby="addons-drawer-title">
                <button
                  type="button"
                  className="absolute inset-0 bg-black/50 backdrop-blur-[1px]"
                  aria-label="Close add-ons"
                  onClick={() => setAddonsDrawerOpen(false)}
                />
                <div className="relative flex h-full max-h-[100dvh] w-full max-w-md flex-col border-l border-gray-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:max-h-screen">
                  <div className="flex items-center justify-between border-b border-gray-200 px-4 py-4 dark:border-slate-700">
                    <h2 id="addons-drawer-title" className="pr-2 text-lg font-semibold text-gray-900 dark:text-white">
                      Add-ons
                    </h2>
                    <button
                      type="button"
                      onClick={() => setAddonsDrawerOpen(false)}
                      className="rounded-lg p-2 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-slate-800"
                      aria-label="Close"
                    >
                      <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                  <div className="flex-1 space-y-3 overflow-y-auto p-4">
                    <p className="mb-2 text-sm text-gray-600 dark:text-gray-400">
                      Each add-on is active for 30 days from purchase.
                    </p>
                    {ADDONS_TEMPORARILY_UNAVAILABLE && <CatalogUnavailableNotice />}
                    {addonPlans.map((addon) => (
                      <button
                        key={addon._id}
                        type="button"
                        onClick={() => handleBuyAddon(addon)}
                        disabled={
                          buyingAddonId === addon._id ||
                          addon.temporarilyUnavailable ||
                          ADDONS_TEMPORARILY_UNAVAILABLE
                        }
                        className="flex w-full items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-left text-sm font-medium text-emerald-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-100"
                      >
                        <span>
                          <span className="block font-semibold">
                            {addon.type === 'minutes'
                              ? `${addon.quantity.toLocaleString()} legacy minutes`
                              : addon.type === 'credits'
                              ? `${addon.quantity.toLocaleString()} telecom credits`
                              : `${addon.quantity.toLocaleString()} extra SMS`}
                          </span>
                          <span className="text-xs opacity-80">
                            {addon.temporarilyUnavailable || ADDONS_TEMPORARILY_UNAVAILABLE
                              ? 'Not available at the moment'
                              : '30 days after purchase'}
                          </span>
                        </span>
                        <span className="ml-3 whitespace-nowrap font-bold">
                          {buyingAddonId === addon._id ? '…' : `$${addon.price}`}
                        </span>
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setAddonsDrawerOpen(false);
                        navigate('/billing');
                      }}
                      className="mt-2 w-full rounded-xl bg-gray-100 px-4 py-3 text-sm font-medium text-gray-800 dark:bg-slate-800 dark:text-gray-200"
                    >
                      View all plans in Billing
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <section className="oto-panel oto-in oto-in-5 mb-4 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4">
            <div>
              <p className="oto-kicker">Numbers</p>
              <h2 className="oto-title mt-1 text-xl font-semibold">My Phone Numbers</h2>
            </div>
            {(numbers || []).length === 0 && (
              <button
                type="button"
                onClick={handleBuyNumber}
                disabled={actionLoading}
                className="oto-btn px-3 py-2 text-xs disabled:opacity-50"
              >
                {actionLoading ? 'Processing...' : 'Get a number'}
              </button>
            )}
          </div>

          {extrasLoading && (numbers || []).length === 0 ? (
            <div className="space-y-4 px-5 pb-6" aria-hidden>
              <div className="h-4 w-2/3 animate-pulse rounded bg-black/5 dark:bg-white/10" />
              <div className="h-12 animate-pulse rounded-xl bg-black/5 dark:bg-white/10" />
            </div>
          ) : (numbers || []).length === 0 ? (
            <div className="px-5 pb-8 text-center">
              <p className="oto-muted text-sm">No numbers purchased yet</p>
              <button
                type="button"
                onClick={handleBuyNumber}
                disabled={actionLoading}
                className="oto-btn mt-4 px-4 py-2.5 text-sm disabled:opacity-50"
              >
                Choose OTODIAL Free Number
              </button>
            </div>
          ) : (
            <div>
              {(numbers || []).map((n) => (
                <div key={n._id || n.id} className="oto-number px-5 py-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex items-center gap-3">
                      <div className="oto-icon h-12 w-12">
                        <PhoneIcon />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="oto-title text-lg font-semibold tracking-tight">{n.number || n.phoneNumber}</span>
                          <button
                            onClick={async () => {
                              const numberToCopy = n.number || n.phoneNumber;
                              try {
                                await navigator.clipboard.writeText(numberToCopy);
                                setCopyNotification(true);
                              } catch (err) {
                                console.error('Failed to copy:', err);
                                setError('Failed to copy to clipboard');
                              }
                            }}
                            className="rounded-lg p-1.5 text-[var(--oto-muted)] hover:bg-black/5 dark:hover:bg-white/10"
                            title="Copy to clipboard"
                          >
                            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                            </svg>
                          </button>
                        </div>
                        <span className="oto-live mt-1.5">
                          <i />
                          Active
                        </span>
                      </div>
                    </div>

                    {(() => {
                      const phoneNumber = n.number || n.phoneNumber;
                      const areaCodeLocation = getLocationFromAreaCode(phoneNumber);
                      const country = n.country ||
                        (n.regionInformation?.country_name || n.regionInformation?.country) ||
                        (areaCodeLocation ? 'United States' : 'United States');
                      const state = n.state ||
                        (n.regionInformation?.region_name || n.regionInformation?.state || n.regionInformation?.region) ||
                        (areaCodeLocation?.state || null);
                      const city = n.city ||
                        (n.regionInformation?.locality || n.regionInformation?.city) ||
                        (areaCodeLocation?.city || null);
                      const activatedDate = n.purchaseDate || n.createdAt || n.created_at;

                      return (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {[
                            ['Country', country],
                            ['State', state || 'Unknown'],
                            ['City', city || 'Unknown'],
                            ['Activated', activatedDate
                              ? new Date(activatedDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                              : 'Unknown'],
                          ].map(([label, value]) => (
                            <div key={label} className="oto-meta">
                              <p>{label}</p>
                              <strong>{value}</strong>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="oto-panel oto-in oto-in-6 p-5">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <p className="oto-kicker">Billing</p>
              <h2 className="oto-title mt-1 text-xl font-semibold">Manage your subscription</h2>
            </div>
            <button
              type="button"
              onClick={() => navigate('/billing')}
              className="oto-chip hidden sm:inline-flex"
            >
              Open billing
            </button>
          </div>
          <div className="mb-3 grid gap-3 sm:grid-cols-3">
            <div className="oto-metric">
              <p className="oto-muted text-xs font-medium">Current plan</p>
              <strong className="!mt-2 !text-[22px]">{packageDetails.planName || 'No Plan'}</strong>
            </div>
            <div className="oto-metric">
              <p className="oto-muted text-xs font-medium">OTO DIAL Wallet</p>
              <strong className="!mt-2 !text-[22px]">
                ${Number(productAccess?.otodial?.walletUsd ?? dialerUsage?.wallet?.balanceUsd ?? 0).toFixed(2)}
              </strong>
            </div>
            <div className="oto-metric">
              <p className="oto-muted text-xs font-medium">OTO Voice Wallet</p>
              <strong className="!mt-2 !text-[22px]">
                ${Number(productAccess?.otovoice?.walletUsd ?? productAccess?.otovoice?.balanceUsd ?? 0).toFixed(2)}
              </strong>
            </div>
          </div>
          {showLegacyAddons && packageDetails.planName !== 'No Plan' && !isSmsCampaignPlan && addonPlans.length > 0 && (
            <button
              type="button"
              onClick={() => setAddonsDrawerOpen(true)}
              className="oto-addon mb-3"
            >
              <div>
                <p className="oto-title text-sm font-semibold">Need more telecom credits?</p>
                <p className="oto-muted mt-0.5 text-xs">
                  Top up anytime. Add-ons stay active for 30 days.
                </p>
              </div>
              <span className="oto-soft flex-shrink-0 text-xs font-semibold">Shop add-ons</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/billing')}
            className="oto-btn w-full px-4 py-3 text-sm"
          >
            Open Billing
          </button>
        </section>
      </div>

      <CopyNotification show={copyNotification} onClose={() => setCopyNotification(false)} />
    </div>
  );
}

export default Dashboard;
