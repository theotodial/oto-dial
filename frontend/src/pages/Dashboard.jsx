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

function formatCredit(value, unlimited) {
  if (unlimited) return '∞';
  return Number(value || 0).toLocaleString();
}

function Dashboard() {
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const { subscription, usage, hydrated: subscriptionHydrated, refreshSubscription } = useSubscription();
  const { toggleSidebar, isOpen: sidebarOpen } = useMobileSidebar();

  const [balance, setBalance] = useState(0);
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
      const [walletRes, numbersRes, addonsRes] = await Promise.all([
        API.get('/api/wallet'),
        API.get('/api/numbers'),
        API.get('/api/subscription/addons').catch(() => ({ error: true })),
      ]);

      if (walletRes.error) {
        console.warn('Failed to load wallet:', walletRes.error);
        setBalance(0);
      } else {
        setBalance(walletRes.data?.balance ?? 0);
      }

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
  const creditValue = formatCredit(packageDetails.remainingCredits, packageDetails.unlimitedMinutesDisplay);
  const smsValue = formatCredit(packageDetails.remainingSMS, packageDetails.unlimitedSmsDisplay);

  return (
    <div className="h-full overflow-auto px-4 py-4 pb-24 lg:px-8 lg:py-6 lg:pb-8">
      <div className="mx-auto max-w-6xl">
        <div className="dash-rise mb-5 flex items-center gap-2 lg:hidden">
          <button
            type="button"
            onClick={toggleSidebar}
            className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-700 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-gray-200"
            aria-expanded={sidebarOpen}
            aria-label="Open menu"
          >
            <MenuIcon />
          </button>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-500">Overview</p>
            <h1 className="truncate text-xl font-semibold text-gray-900 dark:text-white">Dashboard</h1>
          </div>
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-sm font-semibold text-white"
            aria-label="View profile"
          >
            {user?.email?.charAt(0).toUpperCase() || 'U'}
          </button>
        </div>

        <div className="dash-rise mb-6 hidden items-end justify-between lg:flex">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-indigo-500">Overview</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight text-gray-900 dark:text-white">
              Welcome back, {displayName}
            </h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Credits, numbers, call media, and account activity in one place.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white px-3 py-2 shadow-sm transition-colors hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 font-semibold text-white">
              {user?.email?.charAt(0).toUpperCase() || 'U'}
            </div>
            <div className="text-left">
              <p className="text-sm font-semibold text-gray-900 dark:text-white">{displayName}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400">View profile</p>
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

        <div className="dash-rise dash-rise-1 mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
          <button
            type="button"
            onClick={() => navigate('/subscription-details')}
            className="dash-card rounded-[24px] border border-gray-200/80 bg-white p-4 text-left shadow-sm dark:border-slate-700 dark:bg-slate-800"
          >
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-400">Plan</p>
            <p className="mt-2 truncate text-lg font-semibold text-gray-900 dark:text-white">{packageDetails.planName}</p>
          </button>
          <div className="dash-card rounded-[24px] border border-gray-200/80 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-400">
              {isSmsCampaignPlan ? 'SMS left' : 'Credits left'}
            </p>
            <p className="mt-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
              {isSmsCampaignPlan ? smsValue : creditValue}
            </p>
          </div>
          <div className="dash-card rounded-[24px] border border-gray-200/80 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-400">Numbers</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
              {(numbers || []).length}
            </p>
          </div>
          <div className="dash-card rounded-[24px] border border-gray-200/80 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-400">Wallet</p>
            <p className="mt-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
              ${Number(balance || 0).toFixed(2)}
            </p>
          </div>
        </div>

        <div className={`mb-4 grid gap-4 ${voiceEnabled ? 'lg:grid-cols-[1.35fr_0.85fr]' : ''}`}>
          <button
            type="button"
            onClick={() => navigate('/subscription-details')}
            className="dash-card dash-sheen dash-rise dash-rise-2 rounded-[28px] bg-gradient-to-br from-indigo-600 via-indigo-500 to-violet-600 p-5 text-left text-white shadow-lg sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-white/70">Current plan</p>
                <p className="mt-1 text-2xl font-semibold tracking-tight">{packageDetails.planName}</p>
              </div>
              <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-medium">Details</span>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3">
              {!isSmsCampaignPlan && (
                <div className="rounded-2xl bg-white/10 p-3">
                  <p className="text-xs text-white/70">Telecom credits</p>
                  <p className="mt-1 text-3xl font-semibold">{creditValue}</p>
                  {!packageDetails.unlimitedMinutesDisplay && Number(packageDetails.reservedCredits || 0) > 0 && (
                    <p className="mt-1 text-[11px] text-white/70">
                      {Number(packageDetails.reservedCredits).toLocaleString()} reserved ·{' '}
                      {Number(packageDetails.availableCredits).toLocaleString()} available
                    </p>
                  )}
                </div>
              )}
              <div className="rounded-2xl bg-white/10 p-3">
                <p className="text-xs text-white/70">SMS remaining</p>
                <p className="mt-1 text-3xl font-semibold">{smsValue}</p>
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
                className="mt-4 inline-flex w-full items-center justify-center rounded-2xl bg-white/15 px-4 py-3 text-sm font-semibold hover:bg-white/25"
              >
                Choose Your Plan
              </span>
            )}
          </button>

          {voiceEnabled && <CallMediaMenuCard />}
        </div>

        <div className="mb-4">
          <AnalyticsDashboardCard />
        </div>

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

        {packageDetails.planName !== 'No Plan' && !isSmsCampaignPlan && addonPlans.length > 0 && (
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

        <section className="dash-card dash-rise dash-rise-5 mb-4 overflow-hidden rounded-[28px] border border-gray-200/80 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4 dark:border-slate-700">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-500">Numbers</p>
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">My Phone Numbers</h2>
            </div>
            {(numbers || []).length === 0 && (
              <button
                type="button"
                onClick={handleBuyNumber}
                disabled={actionLoading}
                className="rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {actionLoading ? 'Processing...' : 'Get a number'}
              </button>
            )}
          </div>

          {extrasLoading && (numbers || []).length === 0 ? (
            <div className="space-y-4 p-6" aria-hidden>
              <div className="h-4 w-2/3 animate-pulse rounded bg-gray-200 dark:bg-slate-600" />
              <div className="h-12 animate-pulse rounded-xl bg-gray-100 dark:bg-slate-700" />
            </div>
          ) : (numbers || []).length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-gray-500 dark:text-gray-400">No numbers purchased yet</p>
              <button
                type="button"
                onClick={handleBuyNumber}
                disabled={actionLoading}
                className="mt-4 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                Choose OTODIAL Free Number
              </button>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-slate-700">
              {(numbers || []).map((n) => (
                <div key={n._id || n.id} className="px-5 py-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex items-center gap-3">
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                        <PhoneIcon />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-lg font-semibold text-gray-900 dark:text-white">{n.number || n.phoneNumber}</span>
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
                            className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-slate-700"
                            title="Copy to clipboard"
                          >
                            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                            </svg>
                          </button>
                        </div>
                        <span className="mt-1 inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                          <span className="mr-1.5 h-1.5 w-1.5 rounded-full bg-emerald-500" />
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
                            <div key={label} className="rounded-xl bg-gray-50 px-3 py-2 dark:bg-slate-900/50">
                              <p className="text-[11px] text-gray-400">{label}</p>
                              <p className="text-sm font-medium text-gray-900 dark:text-white">{value}</p>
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

        <section className="dash-card dash-rise dash-rise-6 rounded-[28px] border border-gray-200/80 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-indigo-500">Billing</p>
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Manage your subscription</h2>
            </div>
            <button
              type="button"
              onClick={() => navigate('/billing')}
              className="hidden rounded-full bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/10 dark:text-indigo-300 sm:inline-flex"
            >
              Open billing
            </button>
          </div>
          <div className="mb-4 flex items-center justify-between text-sm text-gray-700 dark:text-gray-300">
            <span>Current plan</span>
            <span className="font-semibold">{packageDetails.planName || 'No Plan'}</span>
          </div>
          {packageDetails.planName !== 'No Plan' && !isSmsCampaignPlan && addonPlans.length > 0 && (
            <button
              type="button"
              onClick={() => setAddonsDrawerOpen(true)}
              className="mb-3 flex w-full items-center justify-between gap-3 rounded-2xl border border-dashed border-gray-300 bg-gray-50 px-4 py-3 text-left hover:border-indigo-300 dark:border-slate-600 dark:bg-slate-900/40"
            >
              <div>
                <p className="text-sm font-semibold text-gray-900 dark:text-white">Need more telecom credits?</p>
                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  Top up anytime. Add-ons stay active for 30 days.
                </p>
              </div>
              <span className="flex-shrink-0 text-xs font-medium text-indigo-600 dark:text-indigo-300">Shop add-ons</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/billing')}
            className="inline-flex w-full items-center justify-center rounded-2xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white hover:bg-indigo-500"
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
