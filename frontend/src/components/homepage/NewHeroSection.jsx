import PrefetchLink from '../PrefetchLink';
import HeroDialerPreview from './HeroDialerPreview';

const TRUST_PILLS = [
  'Free US Virtual Number Included',
  'Works Worldwide',
  'Browser-Based Calling',
];

const TRUST_BADGES = [
  { label: 'Browser Based', icon: 'globe' },
  { label: 'US Virtual Number', icon: 'flag' },
  { label: 'Cloud Dialer', icon: 'cloud' },
  { label: 'Unlimited US/Canada (fair use)', icon: 'spark' },
  { label: 'No Hardware', icon: 'shield' },
  { label: 'Instant Setup', icon: 'bolt' },
];

function BadgeIcon({ name }) {
  switch (name) {
    case 'globe':
      return (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 010 18M12 3a14.5 14.5 0 000 18M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
      );
    case 'flag':
      return (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v18M5 5h12l-2 4 2 4H5" />
        </svg>
      );
    case 'cloud':
      return (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M3 15a4 4 0 014-4 5 5 0 019.584-1.5A4.5 4.5 0 0118 18H7a4 4 0 01-4-3z"
          />
        </svg>
      );
    case 'spark':
      return (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 3v3M12 18v3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M3 12h3M18 12h3M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"
          />
        </svg>
      );
    case 'shield':
      return (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 3l8 3v6c0 4.5-3.4 8.4-8 9-4.6-.6-8-4.5-8-9V6l8-3z"
          />
        </svg>
      );
    case 'bolt':
    default:
      return (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 3L4 14h7l-1 7 9-11h-7l1-7z" />
        </svg>
      );
  }
}

function NewHeroSection() {
  return (
    <section className="relative pt-28 md:pt-32 pb-20 md:pb-24 px-4 overflow-hidden bg-gradient-to-b from-indigo-50/80 via-white to-white dark:from-slate-900 dark:via-slate-900 dark:to-slate-900">
      <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden>
        <div className="absolute -top-40 -right-40 w-[28rem] h-[28rem] bg-purple-300/35 dark:bg-purple-600/15 rounded-full blur-3xl" />
        <div className="absolute top-60 -left-40 w-[28rem] h-[28rem] bg-indigo-300/35 dark:bg-indigo-600/18 rounded-full blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-72 h-72 bg-emerald-300/25 dark:bg-emerald-500/8 rounded-full blur-3xl" />
      </div>

      <div className="max-w-7xl mx-auto relative z-10">
        <div className="grid lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.18fr)] gap-12 lg:gap-12 items-center">
          <div className="space-y-7 text-center lg:text-left">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-white/80 dark:bg-slate-800/80 border border-indigo-200/80 dark:border-indigo-500/25 rounded-full shadow-sm">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
                US
              </span>
              <span className="text-[11px] sm:text-xs font-semibold text-indigo-950 dark:text-indigo-100 tracking-wide uppercase">
                Virtual US numbers · US outbound calling
              </span>
            </div>

            <h1 className="text-4xl md:text-5xl xl:text-[3.35rem] font-bold text-gray-900 dark:text-white leading-[1.06] tracking-tight">
              Free US Virtual Number for{' '}
              <span className="bg-gradient-to-r from-indigo-600 to-violet-600 dark:from-indigo-400 dark:to-violet-400 bg-clip-text text-transparent">
                Calling &amp; SMS
              </span>
            </h1>

            <div className="flex flex-wrap gap-3 justify-center lg:justify-start">
              <span className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/55 dark:border-emerald-500/40 bg-emerald-50/95 dark:bg-emerald-950/40 px-4 py-2.5 text-sm font-bold text-emerald-900 dark:text-emerald-100 shadow-sm">
                <svg className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>
                No VPN Required
              </span>
              <span className="inline-flex items-center gap-2 rounded-xl border border-indigo-400/55 dark:border-indigo-400/35 bg-indigo-50/95 dark:bg-indigo-950/40 px-4 py-2.5 text-sm font-bold text-indigo-950 dark:text-indigo-100 shadow-sm">
                <svg className="w-4 h-4 text-indigo-600 dark:text-indigo-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>
                No LLC Needed
              </span>
            </div>

            <p className="text-lg md:text-xl text-gray-600 dark:text-gray-300 leading-relaxed max-w-2xl mx-auto lg:mx-0">
              OTODIAL is a browser-based outbound calling SaaS with unlimited US/Canada calling (fair use)—built for freelancers, remote
              teams, and sales callers. Make web based calling with no SIM card required: a cloud dialer inside your
              browser, a VoIP dialer that feels like desk hardware, and a{' '}
              <PrefetchLink
                to="/free-us-virtual-number"
                className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Free US Virtual Number
              </PrefetchLink>{' '}
              on every paid plan.
            </p>

            <ul className="flex flex-wrap gap-2 justify-center lg:justify-start">
              {TRUST_PILLS.map((pill) => (
                <li
                  key={pill}
                  className="inline-flex items-center gap-1.5 text-xs md:text-sm font-medium text-gray-700 dark:text-gray-200 bg-white/80 dark:bg-slate-800/80 border border-gray-200 dark:border-slate-700 rounded-full px-3 py-1.5 backdrop-blur-sm"
                >
                  <svg className="w-3.5 h-3.5 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                  </svg>
                  {pill}
                </li>
              ))}
            </ul>

            <div className="flex flex-col sm:flex-row gap-3 justify-center lg:justify-start pt-1">
              <PrefetchLink
                to="/signup"
                className="inline-flex items-center justify-center px-7 py-3.5 bg-indigo-600 text-white font-semibold rounded-xl shadow-lg shadow-indigo-500/20 hover:bg-indigo-700 hover:shadow-indigo-500/35 hover:-translate-y-0.5 transition-all duration-200"
              >
                Start Calling Now
                <svg className="w-5 h-5 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                </svg>
              </PrefetchLink>
              <PrefetchLink
                to="/billing"
                className="inline-flex items-center justify-center px-7 py-3.5 bg-white dark:bg-slate-800 text-gray-900 dark:text-white font-semibold rounded-xl border border-gray-200 dark:border-slate-700 hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-300 transition-all duration-200"
              >
                View Pricing
              </PrefetchLink>
              <PrefetchLink
                to="/free-us-virtual-number"
                className="inline-flex items-center justify-center px-7 py-3.5 bg-white dark:bg-slate-800 text-gray-900 dark:text-white font-semibold rounded-xl border border-indigo-200 dark:border-indigo-500/40 hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-300 transition-all duration-200"
              >
                Free US Virtual Number Plan
              </PrefetchLink>
            </div>

            <div className="pt-6 border-t border-gray-200/80 dark:border-slate-800">
              <div className="text-[11px] uppercase tracking-[0.2em] font-semibold text-gray-500 dark:text-gray-500 mb-3">
                Trust signals · telecom SaaS
              </div>
              <ul className="flex flex-wrap gap-x-5 gap-y-2 justify-center lg:justify-start">
                {TRUST_BADGES.map((b) => (
                  <li
                    key={b.label}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-400"
                  >
                    <span className="text-indigo-500 dark:text-indigo-400">
                      <BadgeIcon name={b.icon} />
                    </span>
                    {b.label}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="relative lg:translate-y-1">
            <HeroDialerPreview />
          </div>
        </div>
      </div>
    </section>
  );
}

export default NewHeroSection;
