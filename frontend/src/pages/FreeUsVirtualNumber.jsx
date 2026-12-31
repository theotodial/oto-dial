import { useEffect } from 'react';
import PrefetchLink from '../components/PrefetchLink';
import FreeUSNumberSection from '../components/homepage/FreeUSNumberSection';
import WhyOtodialSection from '../components/homepage/WhyOtodialSection';
import NewHowItWorks from '../components/homepage/NewHowItWorks';
import NewPricingSection from '../components/homepage/NewPricingSection';
import FaqSection from '../components/homepage/FaqSection';
import MarketingFooter from '../components/site/MarketingFooter';
import { applySeoSettingsToDocument } from '../utils/seo';

const PAGE_SEO = {
  meta: {
    title: 'Free US Virtual Number | Included with Every Calling Plan',
    description:
      'Claim your free US virtual phone number. No setup friction, no documentation, and no VPN required. Try the ultimate browser dialer for freelancers now.',
    canonicalUrl: 'https://otodial.com/free-us-virtual-number',
    ogTitle: 'Free US Virtual Number | Included with Every Calling Plan',
    ogDescription:
      'Claim your free US virtual phone number. No setup friction, no documentation, and no VPN required. Try the ultimate browser dialer for freelancers now.',
    twitterTitle: 'Free US Virtual Number | Included with Every Calling Plan',
    twitterDescription:
      'Claim your free US virtual phone number. No setup friction, no documentation, and no VPN required. Try the ultimate browser dialer for freelancers now.',
    ogImage: '',
    robots: 'index, follow',
    ogType: 'website',
    ogSiteName: 'OTODIAL',
  },
  keywords: [
    'free us virtual number with package',
    'calling app with free us number included',
    'web dialer with free us phone line',
    'best calling software with free virtual number',
    'cloud phone subscription with free us number',
    'sales dialer with included us virtual number',
    'outbound calling app with a free US virtual number',
    'browser dialer with free phone number',
    'virtual sales phone with free us line',
    'business calling app with free phone number',
    'free us virtual line with dialer subscription',
    'appointment setter tool with free us number',
    'remote sales app with free phone number included',
    'pay as you go dialer with free us number',
    'cold calling tool with free virtual line',
    'free us business number with cloud phone plan',
    'budget web dialer with free us virtual number',
    'cloud talk app with free us phone number',
    'solo agent calling plan with free virtual line',
    'virtual assistant calling app with free us number',
    'free us virtual number for non residents',
    'get free us number from philippines with package',
    'us virtual number free for international freelancers',
    'free us phone number for remote workers online',
    'buy calling credits get free us number',
    'us business phone line free with web dialer',
    'free us virtual line for virtual assistant',
    'scaling software for foreigners with free us number',
    'how to get a free us number for overseas sales',
    'free us number without ssn or llc included',
    'virtual phone system for overseas reps with free number',
    'free us outbound line for international agents',
    'best cheap us number package for freelancers',
    'get free us line for b2b outreach',
    'free us mobile number for non-us citizens package',
    'international outbound calling app with free us line',
    'cloud number us free with registration plan',
    'free us virtual line for high ticket closers',
    'remote agency phone system with free numbers',
    'free us business line for global freelancers',
    'google voice free alternative with package',
    'apps like textnow with business number included',
    'openphone alternative with free number included',
    'cheap skype number alternative with free line',
    'zoom phone alternative with free us virtual number',
    'free phone number app for pc without download',
    'textnow business alternative with free us number',
    'affordable virtual phone with free line included',
    'business phone system with free virtual line',
    'ringcentral alternative with free number included',
    'dialcentral alternative with free number included',
    'cloud phone platforms that include a free number',
    'non-llc virtual number apps with free options',
    'best browser phone apps that give a free us number',
    'web based phone with included free phone line',
    'alternative calling apps with free virtual numbers',
    'Google Voice alternative',
    'TextNow alternative',
    'free US virtual number',
  ],
  schema: {
    customJsonLd: {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Is a free US virtual number included with every OTODIAL plan?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. Every OTODIAL calling package includes a fully functional US virtual phone number for outbound calling and SMS — bundled at no extra line-item cost.',
          },
        },
        {
          '@type': 'Question',
          name: 'Can non-US residents get a free US virtual number?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. OTODIAL provides a free US virtual number for non-residents, international freelancers, and remote workers worldwide — no SSN, LLC, or US citizenship required. Activate from the Philippines, Europe, LATAM, or anywhere with a browser.',
          },
        },
        {
          '@type': 'Question',
          name: 'Is OTODIAL a Google Voice or TextNow alternative with a free US number?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. OTODIAL is a professional Google Voice alternative and TextNow business alternative that bundles a free US virtual number with every plan — built for outbound sales, not consumer messaging bans.',
          },
        },
        {
          '@type': 'Question',
          name: 'How is OTODIAL different from free apps like TextNow?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Unlike free consumer apps that ban business users, OTODIAL provides a professional, high-deliverability business line bundled directly into a web-dialer suite built for cold callers, freelancers, and sales teams.',
          },
        },
        {
          '@type': 'Question',
          name: 'Do I need documentation, SSN, or a VPN to get a US virtual number?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'No. OTODIAL requires no documentation, no SSN, no LLC, no VPN, and no SIM card. Buy calling credits or pick a plan and your free US number activates online in minutes.',
          },
        },
        {
          '@type': 'Question',
          name: 'What is the best cheap US number package for freelancers abroad?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'OTODIAL bundles a free US business line for global freelancers with every calling plan — a budget web dialer with free US virtual number, transparent telecom credits, and browser-based dialing from any country.',
          },
        },
      ],
    },
    additionalJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'Free US Virtual Number | Included with Every Calling Plan',
        description:
          'Claim your free US virtual phone number. No setup friction, no documentation, and no VPN required. Browser dialer for freelancers, remote workers, and sales teams worldwide.',
        url: 'https://otodial.com/free-us-virtual-number',
        isPartOf: { '@type': 'WebSite', name: 'OTODIAL', url: 'https://otodial.com/' },
        about: {
          '@type': 'Thing',
          name: 'Free US Virtual Phone Number',
          description: 'US virtual number bundled with cloud calling and browser dialer subscription',
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'OTODIAL', item: 'https://otodial.com/' },
          {
            '@type': 'ListItem',
            position: 2,
            name: 'Free US Virtual Number',
            item: 'https://otodial.com/free-us-virtual-number',
          },
        ],
      },
      {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'OTODIAL',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web Browser',
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
          description: 'Free US virtual number included with every calling plan',
        },
        description:
          'Browser-based cloud calling platform with free US virtual number, outbound dialer, SMS, and telecom credit billing for freelancers and sales teams.',
        url: 'https://otodial.com/free-us-virtual-number',
      },
    ],
  },
};

const BUNDLED_USE_CASES = [
  {
    title: 'Sales & outbound teams',
    body: 'Sales dialer, cold calling tool, outbound calling app, and appointment setter workflows — all with an included US virtual number.',
    accent: 'indigo',
  },
  {
    title: 'Browser & cloud dialer',
    body: 'Web dialer with free US phone line, browser dialer, cloud talk app, and cloud phone subscription in one tab.',
    accent: 'purple',
  },
  {
    title: 'Freelancers & solo agents',
    body: 'Solo agent calling plan, virtual assistant calling app, budget web dialer, and business calling app with free phone number.',
    accent: 'emerald',
  },
  {
    title: 'Pay-as-you-go economics',
    body: 'Buy calling credits, get a free US number. Pay-as-you-go dialer with transparent telecom credit billing.',
    accent: 'amber',
  },
  {
    title: 'Remote & virtual sales',
    body: 'Remote sales app, virtual sales phone, and outbound calling app with a free US virtual number on the same US identity.',
    accent: 'sky',
  },
  {
    title: 'Bundled with every plan',
    body: 'Free US virtual number with package, free US business number with cloud phone plan, free US virtual line with dialer subscription.',
    accent: 'rose',
  },
];

const ACCENT_STYLES = {
  indigo: 'bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-200/60 dark:border-indigo-500/30',
  purple: 'bg-purple-50 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-200/60 dark:border-purple-500/30',
  emerald: 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200/60 dark:border-emerald-500/30',
  amber: 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-200/60 dark:border-amber-500/30',
  sky: 'bg-sky-50 dark:bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-200/60 dark:border-sky-500/30',
  rose: 'bg-rose-50 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-200/60 dark:border-rose-500/30',
};

const INTERNATIONAL_HIGHLIGHTS = [
  {
    h3: 'Free US virtual number for non-residents',
    text: 'Whether you operate from Manila, Lagos, Warsaw, or São Paulo — OTODIAL gives international freelancers and remote workers a credible US caller ID without paying separate line-rental fees.',
  },
  {
    h3: 'Get a free US number from the Philippines with your package',
    text: 'Filipino VAs, appointment setters, and BPO teams use OTODIAL to get a free US number from the Philippines with package pricing — one subscription, one browser dialer, zero VPN.',
  },
  {
    h3: 'Free US number without SSN or LLC included',
    text: 'No US Social Security Number. No LLC formation. No storefront visit. OTODIAL is a non-LLC virtual number option with a free US line bundled into your registration plan.',
  },
  {
    h3: 'International outbound calling app with free US line',
    text: 'Run overseas sales, B2B outreach, and high-ticket closing from abroad. OTODIAL is an international outbound calling app with a free US line for agents who dial US prospects daily.',
  },
];

const COMPETITOR_ALTERNATIVES = [
  { name: 'Google Voice', keyword: 'Google Voice free alternative with package', note: 'Browser dialer + bundled US number + telecom credits for outbound volume.' },
  { name: 'TextNow', keyword: 'TextNow business alternative with free US number', note: 'Professional line without consumer app bans or ad-supported limits.' },
  { name: 'OpenPhone', keyword: 'OpenPhone alternative with free number included', note: 'Affordable virtual phone with free line included on every OTODIAL tier.' },
  { name: 'Skype Number', keyword: 'Cheap Skype number alternative with free line', note: 'US business phone line free with web dialer — no legacy Skype credits.' },
  { name: 'Zoom Phone', keyword: 'Zoom Phone alternative with free US virtual number', note: 'Cloud phone for remote teams without per-seat number surcharges.' },
  { name: 'RingCentral', keyword: 'RingCentral alternative with free number included', note: 'Business phone system with free virtual line for lean agencies — no enterprise contract.' },
  { name: 'DialCentral', keyword: 'DialCentral alternative with free number included', note: 'Cloud phone alternative that bundles a US line instead of charging per-seat number fees.' },
  { name: 'Browser apps', keyword: 'Best browser phone apps that give a free US number', note: 'Free phone number app for PC without download — runs in Chrome, Safari, Edge.' },
  { name: 'TextNow-like apps', keyword: 'Apps like TextNow with business number included', note: 'Consumer UI replaced by telecom SaaS built for revenue teams.' },
  { name: 'Web-based phone', keyword: 'Web based phone with included free phone line', note: 'Keypad, hold, mute, SMS inbox, and credits in one browser session.' },
  { name: 'Cloud platforms', keyword: 'Cloud phone platforms that include a free number', note: 'Honest bundling — the US DID is part of the plan, not a hidden upsell.' },
  { name: 'Non-LLC apps', keyword: 'Non-LLC virtual number apps with free options', note: 'Activate as an individual freelancer with no corporate paperwork.' },
  { name: 'Virtual phone', keyword: 'Affordable virtual phone with free line included', note: 'Best cheap US number package for freelancers who need credibility fast.' },
  { name: 'Calling apps', keyword: 'Alternative calling apps with free virtual numbers', note: 'Compare OTODIAL against any calling app — we bundle the line by default.' },
  { name: 'Business phone', keyword: 'Business phone system with free virtual line', note: 'Remote agency phone system with free numbers for every active seat.' },
  { name: 'PC dialer', keyword: 'Free phone number app for PC without download', note: 'No installer, no plugin — open otodial.com and start dialing immediately.' },
];

const FREE_APP_COMPARISON = [
  { label: 'Built for business outbound', otodial: true, freeApps: false, detail: 'Telecom SaaS for cold callers, agencies, and freelancers — not consumer apps with surprise bans.' },
  { label: 'US virtual number bundled in plan', otodial: true, freeApps: false, detail: 'Every package includes a fully functional US line. Competitors often charge per-number fees.' },
  { label: 'Works for non-US residents', otodial: true, freeApps: 'varies', detail: 'Free US virtual number for non-residents — no SSN, LLC, or VPN required.' },
  { label: 'High-deliverability caller ID', otodial: true, freeApps: false, detail: 'Professional US identity for overseas sales, B2B outreach, and high-ticket closers.' },
  { label: 'Browser web-dialer suite', otodial: true, freeApps: 'partial', detail: 'Full keypad, hold, mute, telecom credits, and SMS — free phone number app for PC without download.' },
  { label: 'Transparent telecom billing', otodial: true, freeApps: false, detail: 'Buy calling credits, get free US number. Fair metering instead of ad-supported mystery limits.' },
];

/** All target keywords — rendered in visible Topics section for crawl coverage */
const ALL_TARGET_KEYWORDS = PAGE_SEO.keywords;

function ComparisonCell({ value }) {
  if (value === true) {
    return (
      <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
        </svg>
      </span>
    );
  }
  if (value === false) {
    return (
      <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-rose-100 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400">
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-semibold">
      Varies
    </span>
  );
}

function SeoHeroPreview() {
  return (
    <div className="relative">
      <div aria-hidden className="absolute -inset-6 bg-gradient-to-tr from-indigo-500/12 via-purple-500/8 to-emerald-400/8 dark:from-indigo-500/22 dark:via-purple-500/12 dark:to-emerald-500/14 rounded-[2rem] blur-2xl" />
      <div className="relative rounded-[1.65rem] border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-8 ring-1 ring-black/5 dark:ring-white/5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-7">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 text-xs font-semibold border border-emerald-200/60 dark:border-emerald-600/40">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Line active
          </span>
          <span className="text-[11px] uppercase tracking-wide font-semibold text-gray-400 dark:text-gray-500">Bundled · every plan</span>
        </div>
        <div className="rounded-xl border border-dashed border-indigo-200 dark:border-indigo-500/30 bg-gradient-to-br from-indigo-50/80 to-white dark:from-indigo-500/10 dark:to-slate-900/40 p-6 text-center mb-7">
          <div className="text-[11px] uppercase tracking-[0.22em] font-semibold text-indigo-600 dark:text-indigo-400 mb-2">Your free US virtual number</div>
          <div className="text-3xl md:text-[2.125rem] font-bold text-gray-900 dark:text-white tabular-nums">+1 (415) 555&#8209;0188</div>
          <div className="mt-2 text-xs text-gray-500 dark:text-gray-400">Voice + SMS · works worldwide</div>
        </div>
        <div className="grid grid-cols-3 gap-2 mb-6">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'].map((k) => (
            <div key={k} className="py-2 rounded-lg bg-gray-100 dark:bg-slate-800 text-gray-800 dark:text-gray-200 text-sm font-semibold border border-gray-100 dark:border-slate-700 text-center">{k}</div>
          ))}
        </div>
        <button type="button" className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-indigo-600 text-white text-sm font-semibold shadow-lg shadow-indigo-500/20 hover:bg-indigo-700 transition-all">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.95.68l1.5 4.5a1 1 0 01-.5 1.2L8 11a11 11 0 005 5l1.6-2.2a1 1 0 011.2-.5l4.5 1.5a1 1 0 01.7.95V19a2 2 0 01-2 2h-1C9.7 21 3 14.3 3 6V5z" />
          </svg>
          Start outbound call
        </button>
      </div>
      <div className="absolute -bottom-6 -left-4 hidden lg:flex items-center gap-3 rounded-xl bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 shadow-xl px-4 py-3 max-w-[260px]">
        <div className="w-9 h-9 rounded-lg bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center flex-shrink-0">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 010 18M12 3a14.5 14.5 0 000 18M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-gray-900 dark:text-white">Dialing from abroad</div>
          <div className="text-xs text-gray-500 dark:text-gray-400 truncate">Manila · no VPN · live now</div>
        </div>
      </div>
    </div>
  );
}

function FreeUsVirtualNumber() {
  useEffect(() => {
    applySeoSettingsToDocument(PAGE_SEO, { sections: [] });
  }, []);

  return (
    <div className="w-full bg-white dark:bg-slate-900">
      <nav aria-label="Breadcrumb" className="max-w-7xl mx-auto px-4 pt-24 md:pt-28">
        <ol className="flex flex-wrap items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
          <li>
            <PrefetchLink to="/" className="hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors">
              OTODIAL
            </PrefetchLink>
          </li>
          <li aria-hidden className="text-gray-300 dark:text-gray-600">/</li>
          <li className="font-medium text-gray-900 dark:text-white">Free US Virtual Number</li>
        </ol>
      </nav>

      <main>
      <article itemScope itemType="https://schema.org/WebPage">
      <meta itemProp="name" content="Free US Virtual Number | Included with Every Calling Plan" />
      <meta itemProp="url" content="https://otodial.com/free-us-virtual-number" />
      {/* Hero */}
      <section className="relative pt-6 md:pt-8 pb-20 md:pb-24 px-4 overflow-hidden bg-gradient-to-b from-indigo-50/80 via-white to-white dark:from-slate-900 dark:via-slate-900 dark:to-slate-900">
        <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden>
          <div className="absolute -top-40 -right-40 w-[28rem] h-[28rem] bg-purple-300/35 dark:bg-purple-600/15 rounded-full blur-3xl" />
          <div className="absolute top-60 -left-40 w-[28rem] h-[28rem] bg-indigo-300/35 dark:bg-indigo-600/18 rounded-full blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-72 h-72 bg-emerald-300/25 dark:bg-emerald-500/8 rounded-full blur-3xl" />
        </div>
        <div className="max-w-7xl mx-auto relative z-10">
          <div className="grid lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] gap-12 lg:gap-16 items-center">
            <div className="space-y-7 text-center lg:text-left">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-white/80 dark:bg-slate-800/80 border border-indigo-200/80 dark:border-indigo-500/25 rounded-full shadow-sm">
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-indigo-600 text-white text-[10px] font-bold">US</span>
                <span className="text-[11px] sm:text-xs font-semibold text-indigo-950 dark:text-indigo-100 tracking-wide uppercase">Included with every calling plan</span>
              </div>
              <h1 className="text-4xl md:text-5xl xl:text-[3.15rem] font-bold text-gray-900 dark:text-white leading-[1.08] tracking-tight">
                Cloud Calling App with{' '}
                <span className="bg-gradient-to-r from-indigo-600 to-violet-600 dark:from-indigo-400 dark:to-violet-400 bg-clip-text text-transparent">
                  Free US Virtual Number Included
                </span>
              </h1>
              <p className="text-lg md:text-xl text-gray-600 dark:text-gray-300 leading-relaxed max-w-2xl mx-auto lg:mx-0">
                Don&apos;t pay extra for your line. Every OTODIAL package includes a fully functional US virtual phone
                number for outbound calling and SMS with zero setup friction — no documentation, no VPN, and no SIM card
                required.
              </p>
              <div className="flex flex-wrap gap-3 justify-center lg:justify-start">
                {['No Setup Friction', 'No Documentation', 'No VPN Required'].map((pill) => (
                  <span key={pill} className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/55 dark:border-emerald-500/40 bg-emerald-50/95 dark:bg-emerald-950/40 px-4 py-2.5 text-sm font-bold text-emerald-900 dark:text-emerald-100 shadow-sm">
                    <svg className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                    </svg>
                    {pill}
                  </span>
                ))}
              </div>
              <div className="flex flex-col sm:flex-row gap-3 justify-center lg:justify-start pt-1">
                <PrefetchLink to="/signup" className="inline-flex items-center justify-center px-7 py-3.5 bg-indigo-600 text-white font-semibold rounded-xl shadow-lg shadow-indigo-500/20 hover:bg-indigo-700 hover:-translate-y-0.5 transition-all duration-200">
                  Claim your free US number
                  <svg className="w-5 h-5 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg>
                </PrefetchLink>
                <PrefetchLink to="/" className="inline-flex items-center justify-center px-7 py-3.5 bg-white dark:bg-slate-800 text-gray-900 dark:text-white font-semibold rounded-xl border border-gray-200 dark:border-slate-700 hover:border-indigo-500 transition-all duration-200">
                  Explore OTODIAL homepage
                </PrefetchLink>
              </div>
            </div>
            <div className="relative lg:translate-y-1"><SeoHeroPreview /></div>
          </div>
        </div>
      </section>

      {/* Bundled plans — condensed section 1 */}
      <section className="py-20 md:py-24 px-4 bg-white dark:bg-slate-900 border-b border-gray-100 dark:border-slate-800/80">
        <div className="max-w-7xl mx-auto">
          <div className="grid lg:grid-cols-2 gap-12 xl:gap-16 items-start">
            <div>
              <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-[0.2em] mb-3">Bundled with every plan</p>
              <h2 className="text-3xl md:text-4xl font-bold text-gray-900 dark:text-white tracking-tight mb-5">
                Best calling software with a free virtual number — included, not upsold
              </h2>
              <p className="text-base md:text-lg text-gray-600 dark:text-gray-400 leading-relaxed mb-5">
                OTODIAL is the calling app with a free US number included on every tier. Whether you need a web dialer
                with a free US phone line, a cloud phone subscription with a free US number, or the best calling software
                with a free virtual number for your team — the US line ships inside your package. No separate carrier
                invoice. No per-DID surprise fees.
              </p>
              <p className="text-base md:text-lg text-gray-600 dark:text-gray-400 leading-relaxed mb-8">
                Need a sales dialer with included US virtual number, browser dialer with free phone number, or
                appointment setter tool with free US number? OTODIAL is a pay-as-you-go dialer with free US number
                economics — every tier bundles the line. From cold calling tools with a free virtual line to virtual
                assistant calling apps with a free US number, voice, SMS, and dialer controls live in one browser
                workspace. Compare plans on the{' '}
                <PrefetchLink to="/" className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline">OTODIAL homepage</PrefetchLink>{' '}
                or{' '}
                <PrefetchLink to="/billing" className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline">view pricing</PrefetchLink>.
              </p>
              <PrefetchLink to="/signup" className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-indigo-600 text-white font-semibold shadow-lg shadow-indigo-500/20 hover:bg-indigo-700 hover:-translate-y-0.5 transition-all">
                Get your bundled US line
              </PrefetchLink>
            </div>
            <ul className="grid sm:grid-cols-2 gap-4">
              {BUNDLED_USE_CASES.map((item) => (
                <li key={item.title} className={`p-5 rounded-2xl border ${ACCENT_STYLES[item.accent]} hover:shadow-lg hover:-translate-y-0.5 transition-all duration-300`}>
                  <h3 className="text-sm font-bold text-gray-900 dark:text-white mb-2">{item.title}</h3>
                  <p className="text-xs md:text-sm text-gray-600 dark:text-gray-400 leading-relaxed">{item.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* International & remote workers — section 2 */}
      <section className="py-20 md:py-28 px-4 bg-gradient-to-b from-gray-50/80 via-white to-white dark:from-slate-900 dark:via-slate-900 dark:to-slate-900 relative overflow-hidden">
        <div aria-hidden className="absolute inset-0 pointer-events-none">
          <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[40rem] h-[40rem] bg-emerald-300/15 dark:bg-emerald-600/8 rounded-full blur-3xl" />
        </div>
        <div className="max-w-7xl mx-auto relative">
          <div className="text-center max-w-3xl mx-auto mb-14">
            <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-[0.2em] mb-3">Works worldwide · US line included</p>
            <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-gray-900 dark:text-white tracking-tight mb-4">
              Free US virtual number for non-residents &amp; remote workers
            </h2>
            <p className="text-base md:text-lg text-gray-600 dark:text-gray-400 leading-relaxed">
              You do not need to live in the United States to get a US business presence. OTODIAL gives international
              freelancers, virtual assistants, overseas sales agents, and remote agencies a{' '}
              <strong className="font-semibold text-gray-800 dark:text-gray-200">free US phone number for remote workers online</strong>{' '}
              — bundled with your calling plan, not rented separately.
            </p>
          </div>

          <div className="grid lg:grid-cols-2 gap-10 xl:gap-14 items-start mb-14">
            <div className="space-y-8">
              {INTERNATIONAL_HIGHLIGHTS.map((block) => (
                <div key={block.h3}>
                  <h3 className="text-lg md:text-xl font-bold text-gray-900 dark:text-white mb-2 tracking-tight">{block.h3}</h3>
                  <p className="text-sm md:text-base text-gray-600 dark:text-gray-400 leading-relaxed">{block.text}</p>
                </div>
              ))}
            </div>

            <div className="relative lg:sticky lg:top-28">
              <div aria-hidden className="absolute -inset-4 bg-gradient-to-tr from-emerald-500/10 via-indigo-500/10 to-purple-500/10 rounded-[2rem] blur-2xl" />
              <div className="relative rounded-2xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-8">
                <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-6">How to get a free US number for overseas sales</h3>
                <ol className="space-y-5">
                  {[
                    { step: '1', text: 'Create your OTODIAL account from anywhere — Philippines, India, Europe, LATAM, Africa.' },
                    { step: '2', text: 'Pick a plan or buy calling credits — your free US number activates with your cloud number US free registration plan.' },
                    { step: '3', text: 'Open the browser dialer. Your US business phone line free with web dialer is ready for outbound and inbound SMS.' },
                    { step: '4', text: 'Scale your remote agency phone system with free numbers for every rep — no SSN, no LLC, no VPN.' },
                  ].map((s) => (
                    <li key={s.step} className="flex gap-4">
                      <span className="flex-shrink-0 w-8 h-8 rounded-full bg-indigo-600 text-white text-sm font-bold flex items-center justify-center">{s.step}</span>
                      <p className="text-sm md:text-base text-gray-600 dark:text-gray-400 leading-relaxed pt-0.5">{s.text}</p>
                    </li>
                  ))}
                </ol>
                <div className="mt-8 pt-6 border-t border-gray-100 dark:border-slate-800">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-3">Built for global operators</p>
                  <ul className="flex flex-wrap gap-2">
                    {[
                      'US virtual number free for international freelancers',
                      'Free US virtual line for virtual assistant',
                      'Scaling software for foreigners with free US number',
                      'Free US outbound line for international agents',
                      'Get free US line for B2B outreach',
                      'Free US mobile number for non-US citizens package',
                      'Free US virtual line for high ticket closers',
                      'Free US business line for global freelancers',
                      'Virtual phone system for overseas reps with free number',
                      'Best cheap US number package for freelancers',
                    ].map((tag) => (
                      <li key={tag} className="text-[11px] md:text-xs font-medium text-gray-600 dark:text-gray-400 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-full px-3 py-1.5">{tag}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <PrefetchLink to="/signup" className="inline-flex items-center justify-center px-7 py-3.5 bg-emerald-600 text-white font-semibold rounded-xl shadow-lg shadow-emerald-500/20 hover:bg-emerald-700 hover:-translate-y-0.5 transition-all">
              Activate from abroad — no VPN
            </PrefetchLink>
            <PrefetchLink to="/" className="inline-flex items-center justify-center px-7 py-3.5 bg-white dark:bg-slate-800 text-gray-900 dark:text-white font-semibold rounded-xl border border-gray-200 dark:border-slate-700 hover:border-emerald-500 transition-all">
              Full platform on homepage
            </PrefetchLink>
          </div>
        </div>
      </section>

      {/* Why better than free apps */}
      <section className="py-20 md:py-24 px-4 bg-white dark:bg-slate-900 border-b border-gray-100 dark:border-slate-800/80">
        <div className="max-w-7xl mx-auto">
          <div className="text-center max-w-3xl mx-auto mb-14">
            <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-[0.2em] mb-3">Professional vs. consumer free apps</p>
            <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold text-gray-900 dark:text-white tracking-tight mb-4">
              Why we are better than 100% free apps
            </h2>
            <p className="text-base md:text-lg text-gray-600 dark:text-gray-400 leading-relaxed">
              Unlike free consumer apps like TextNow or standard WhatsApp that ban business users, OTODIAL gives you a
              professional, high-deliverability business line bundled directly into a web-dialer suite — built for cold
              callers, freelancers, remote sales teams, and agencies.
            </p>
          </div>
          <div className="overflow-hidden rounded-2xl border border-gray-200 dark:border-slate-700 shadow-xl">
            <div className="grid grid-cols-[1.4fr_0.6fr_0.6fr] bg-gray-50 dark:bg-slate-800/60 border-b border-gray-200 dark:border-slate-700 text-xs md:text-sm font-semibold uppercase tracking-wide">
              <div className="px-4 md:px-6 py-4 text-gray-500 dark:text-gray-400">Capability</div>
              <div className="px-4 md:px-6 py-4 text-center text-indigo-700 dark:text-indigo-300">OTODIAL</div>
              <div className="px-4 md:px-6 py-4 text-center text-gray-500 dark:text-gray-400">Free apps</div>
            </div>
            <ul>
              {FREE_APP_COMPARISON.map((row, i) => (
                <li key={row.label} className={`grid grid-cols-[1.4fr_0.6fr_0.6fr] items-center border-b border-gray-100 dark:border-slate-800 last:border-b-0 ${i % 2 === 0 ? 'bg-white dark:bg-slate-900' : 'bg-gray-50/50 dark:bg-slate-950/30'}`}>
                  <div className="px-4 md:px-6 py-5">
                    <p className="font-semibold text-gray-900 dark:text-white text-sm md:text-base mb-1">{row.label}</p>
                    <p className="text-xs md:text-sm text-gray-500 dark:text-gray-400 leading-relaxed">{row.detail}</p>
                  </div>
                  <div className="px-4 md:px-6 py-5 flex justify-center"><ComparisonCell value={row.otodial} /></div>
                  <div className="px-4 md:px-6 py-5 flex justify-center"><ComparisonCell value={row.freeApps} /></div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Competitor alternatives — section 3 */}
      <section className="py-20 md:py-28 px-4 bg-gradient-to-b from-indigo-50/50 via-white to-white dark:from-slate-900 dark:via-slate-900 dark:to-slate-900 relative overflow-hidden">
        <div aria-hidden className="absolute inset-0 pointer-events-none">
          <div className="absolute -bottom-32 right-0 w-[36rem] h-[36rem] bg-indigo-300/18 dark:bg-indigo-600/10 rounded-full blur-3xl" />
        </div>
        <div className="max-w-7xl mx-auto relative">
          <div className="text-center max-w-3xl mx-auto mb-14">
            <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-[0.2em] mb-3">Competitor alternatives</p>
            <h2 className="text-3xl md:text-4xl font-bold text-gray-900 dark:text-white tracking-tight mb-4">
              Google Voice, TextNow &amp; OpenPhone alternatives — free US number included
            </h2>
            <p className="text-base md:text-lg text-gray-600 dark:text-gray-400 leading-relaxed">
              Searching for a Google Voice free alternative with package pricing? Comparing apps like TextNow with a
              business number included? OTODIAL intercepts every competitor search with one advantage competitors rarely
              match: a <strong className="font-semibold text-gray-800 dark:text-gray-200">free US virtual number bundled into every plan</strong>.
              Look for alternative calling apps with free virtual numbers — then compare honestly below.
            </p>
          </div>

          <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {COMPETITOR_ALTERNATIVES.map((alt) => (
              <li key={alt.keyword} className="group p-6 rounded-2xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-indigo-400/70 dark:hover:border-indigo-500/50 hover:shadow-xl hover:-translate-y-0.5 transition-all duration-300">
                <div className="flex items-center gap-2 mb-3">
                  <span className="text-xs font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">vs {alt.name}</span>
                </div>
                <h3 className="text-sm font-bold text-gray-900 dark:text-white mb-2 leading-snug">{alt.keyword}</h3>
                <p className="text-xs md:text-sm text-gray-600 dark:text-gray-400 leading-relaxed mb-4">{alt.note}</p>
                <PrefetchLink to="/signup" className="inline-flex items-center text-xs font-semibold text-indigo-600 dark:text-indigo-400 group-hover:text-indigo-500 transition-colors">
                  Try OTODIAL free
                  <svg className="w-3.5 h-3.5 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                </PrefetchLink>
              </li>
            ))}
          </ul>

          <p className="text-center text-sm text-gray-500 dark:text-gray-400 mt-10 max-w-2xl mx-auto">
            Every alternative above shares the same OTODIAL advantage: cloud phone platforms that include a free number,
            honest telecom credit billing, and a browser dialer built for outbound revenue — not consumer messaging limits.{' '}
            <PrefetchLink to="/" className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline">See the full OTODIAL platform</PrefetchLink>.
          </p>
        </div>
      </section>

      <FreeUSNumberSection />
      <WhyOtodialSection />
      <NewHowItWorks />
      <NewPricingSection />

      {/* Topics covered — full keyword index for search crawlers */}
      <section className="py-16 md:py-20 px-4 bg-gray-50/80 dark:bg-slate-950/40 border-y border-gray-100 dark:border-slate-800">
        <div className="max-w-7xl mx-auto">
          <div className="text-center max-w-3xl mx-auto mb-10">
            <h2 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-white tracking-tight mb-3">
              Free US virtual number — topics &amp; search terms
            </h2>
            <p className="text-sm md:text-base text-gray-600 dark:text-gray-400 leading-relaxed">
              OTODIAL covers every high-intent search for bundled US lines, international remote work, and competitor
              alternatives. Start on this page or visit the{' '}
              <PrefetchLink to="/" className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline">
                OTODIAL homepage
              </PrefetchLink>.
            </p>
          </div>
          <ul className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
            {ALL_TARGET_KEYWORDS.map((kw) => (
              <li
                key={kw}
                className="text-xs text-gray-600 dark:text-gray-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg px-3 py-2 capitalize"
              >
                {kw}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <FaqSection />

      {/* Final CTA */}
      <section className="relative py-20 md:py-28 px-4 overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-indigo-700 via-indigo-800 to-violet-900" aria-hidden />
        <div className="absolute inset-0 opacity-30" aria-hidden>
          <div className="absolute top-0 left-1/4 w-96 h-96 bg-purple-400 rounded-full blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-indigo-400 rounded-full blur-3xl" />
        </div>
        <div className="max-w-4xl mx-auto text-center relative z-10">
          <h2 className="text-3xl md:text-5xl font-bold text-white mb-5 tracking-tight leading-tight">
            Claim your free US virtual number today
          </h2>
          <p className="text-base md:text-xl text-indigo-100/96 mb-9 leading-relaxed max-w-2xl mx-auto">
            Whether you are a non-resident freelancer, an overseas sales agent, or switching from Google Voice or TextNow —
            every OTODIAL package ships with a US line, browser dialer, and fair telecom credits.{' '}
            <PrefetchLink to="/" className="underline font-semibold text-white hover:text-indigo-100">Explore the homepage</PrefetchLink>{' '}
            or start now.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <PrefetchLink to="/signup" className="inline-flex items-center justify-center px-8 py-4 bg-white text-indigo-800 font-semibold rounded-xl hover:bg-indigo-50 transition-all duration-200 shadow-xl">
              Start Calling Now
              <svg className="w-5 h-5 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg>
            </PrefetchLink>
            <PrefetchLink to="/billing" className="inline-flex items-center justify-center px-8 py-4 bg-transparent text-white font-semibold rounded-xl border-2 border-white/80 hover:bg-white hover:text-indigo-800 transition-all duration-200">
              View Pricing
            </PrefetchLink>
          </div>
        </div>
      </section>

      </article>
      </main>

      <MarketingFooter />
    </div>
  );
}

export default FreeUsVirtualNumber;
