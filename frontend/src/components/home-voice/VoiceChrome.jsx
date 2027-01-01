import { useEffect, useState } from 'react';
import MarketingFooter from '../site/MarketingFooter';
import { Link } from 'react-router-dom';
import { Menu, X, ArrowRight } from 'lucide-react';
import PrefetchLink from '../PrefetchLink';
import ThemeToggle from '../dialer-landing/ThemeToggle';
import { cn } from '../../lib/utils';
import { trackCtaClick } from '../../utils/analytics';
import logo from '../../assets/otodial-logo.png';
import { COMPARISONS, comparisonCategory } from '../../pages/compareCatalog';
import { SEO_LANDING_PAGES } from '../../pages/seoLandingPages';

export const USE_CASE_PAGES = [
  { to: '/ai-receptionist-for-clinics', label: 'AI receptionist for clinics & dental' },
  { to: '/ai-receptionist-for-hvac', label: 'AI receptionist for HVAC & home services' },
  { to: '/ai-receptionist-for-real-estate', label: 'AI receptionist for real estate' },
];

const NAV = [
  { href: '/#features', label: 'Features' },
  { href: '/#industries', label: 'Industries' },
  { href: '/#pricing', label: 'Pricing' },
  { href: '/#compare', label: 'Compare' },
  { href: '/#faq', label: 'FAQ' },
  { href: '/dialer', label: 'OTO DIAL' },
];

export function VoiceHeader() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const fn = () => setScrolled(window.scrollY > 8);
    fn();
    window.addEventListener('scroll', fn, { passive: true });
    return () => window.removeEventListener('scroll', fn);
  }, []);
  return (
    <header
      className={cn(
        'sticky top-0 z-50 w-full border-b transition-colors',
        scrolled
          ? 'border-slate-200/80 bg-white/85 backdrop-blur-xl dark:border-white/10 dark:bg-[#09090B]/85'
          : 'border-transparent bg-white dark:bg-[#09090B]'
      )}
    >
      <div className="mx-auto flex h-16 w-full max-w-7xl min-w-0 items-center justify-between gap-3 px-4 sm:px-6">
        <Link to="/" className="flex min-w-0 items-center gap-2.5" aria-label="OTODIAL home">
          <img src={logo} alt="" className="h-8 w-8 shrink-0 rounded-lg object-contain" />
          <span className="truncate text-lg font-bold tracking-tight text-slate-900 dark:text-white">OTODIAL</span>
        </Link>
        <nav className="hidden items-center gap-7 md:flex" aria-label="OTO Voice">
          {NAV.map((n) => (
            n.href.startsWith('/#') ? (
              <a key={n.href} href={n.href} className="text-sm font-medium text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">{n.label}</a>
            ) : (
              <Link key={n.href} to={n.href} className="text-sm font-medium text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">{n.label}</Link>
            )
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          <PrefetchLink to="/login?product=otovoice" className="hidden rounded-xl px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5 sm:inline-flex">
            Sign in
          </PrefetchLink>
          <PrefetchLink
            to="/signup?product=otovoice"
            onClick={() => trackCtaClick('otovoice_header_start_free', '/')}
            className="hidden items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-teal-500 sm:inline-flex"
          >
            Get started <ArrowRight className="h-4 w-4" aria-hidden />
          </PrefetchLink>
          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-700 dark:border-white/10 dark:text-slate-200 md:hidden"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>
      {open ? (
        <div className="border-t border-slate-200 bg-white px-4 py-3 dark:border-white/10 dark:bg-[#09090B] md:hidden">
          <nav className="flex flex-col gap-1" aria-label="OTO Voice mobile">
            {NAV.map((n) => (
              <a key={n.href} href={n.href} onClick={() => setOpen(false)} className="rounded-lg px-3 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/5">
                {n.label}
              </a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <PrefetchLink to="/login?product=otovoice" className="rounded-xl border border-slate-200 px-3 py-2.5 text-center text-sm font-semibold text-slate-700 dark:border-white/10 dark:text-slate-200">Sign in</PrefetchLink>
              <PrefetchLink to="/signup?product=otovoice" onClick={() => trackCtaClick('otovoice_mobile_menu_start_free', '/')} className="rounded-xl bg-teal-600 px-3 py-2.5 text-center text-sm font-semibold text-white">Get started</PrefetchLink>
            </div>
          </nav>
        </div>
      ) : null}
    </header>
  );
}

export function VoiceFooter() {
  return <MarketingFooter mobilePad product="otovoice" />;
}

function LegacyVoiceFooter() {
  const voice = COMPARISONS.filter((c) => comparisonCategory(c) === 'voice');
  const dialer = COMPARISONS.filter((c) => comparisonCategory(c) !== 'voice');
  const cols = [
    {
      title: 'OTO Voice',
      links: [
        { to: '/', label: 'OTO Voice home' },
        { to: '/#features', label: 'Features', anchor: true },
        { to: '/#pricing', label: 'Pricing', anchor: true },
        ...USE_CASE_PAGES,
      ],
    },
    {
      title: 'OTO DIAL',
      links: [
        { to: '/dialer', label: 'OTO DIAL overview' },
        { to: '/dialer#pricing', label: 'OTO DIAL pricing', anchor: true },
        { to: '/dialer#download', label: 'Download Android APK', anchor: true },
        ...SEO_LANDING_PAGES.map((p) => ({ to: p.path, label: p.navLabel })),
      ],
    },
    {
      title: 'AI voice comparisons',
      links: [
        { to: '/compare', label: 'All comparisons' },
        ...voice.map((c) => ({ to: c.path, label: c.roundup ? c.name : 'OTO Voice vs ' + c.name })),
      ],
    },
    {
      title: 'Phone comparisons',
      links: dialer.map((c) => ({ to: c.path, label: 'OTO DIAL vs ' + c.name })),
    },
    {
      title: 'Company',
      links: [
        { to: '/contact', label: 'Contact' },
        { to: '/blog', label: 'Blog' },
        { to: '/affiliate', label: 'Affiliate' },
        { to: '/login?product=otovoice', label: 'Sign in' },
        { to: '/signup?product=otovoice', label: 'Create account' },
        { to: '/privacy', label: 'Privacy Policy' },
        { to: '/terms', label: 'Terms of Service' },
      ],
    },
  ];
  const linkCls = 'text-sm text-slate-600 hover:text-teal-700 dark:text-slate-400 dark:hover:text-teal-300';
  return (
    <footer className="w-full border-t border-slate-200 bg-[#F8FAFC] pb-20 dark:border-white/10 dark:bg-[#0b0b0e] md:pb-0">
      <div className="mx-auto grid w-full max-w-7xl min-w-0 gap-10 px-4 py-14 sm:px-6 md:grid-cols-3 lg:grid-cols-6">
        <div className="min-w-0 md:col-span-1">
          <div className="flex items-center gap-2.5">
            <img src={logo} alt="" className="h-8 w-8 rounded-lg object-contain" />
            <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">OTODIAL</span>
          </div>
          <p className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            OTO Voice: 24/7 AI voice receptionist and outbound calling. OTO DIAL: a US business phone for human teams.
          </p>
          <div className="mt-4"><ThemeToggle /></div>
        </div>
        {cols.map((c) => (
          <div key={c.title} className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{c.title}</h3>
            <ul className="mt-4 space-y-2.5">
              {c.links.map((l) => (
                <li key={l.label + l.to}>
                  {l.anchor ? <a href={l.to} className={linkCls}>{l.label}</a> : <PrefetchLink to={l.to} className={linkCls}>{l.label}</PrefetchLink>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-slate-200 dark:border-white/10">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-center justify-between gap-3 px-4 py-6 text-sm text-slate-500 dark:text-slate-400 sm:flex-row sm:px-6">
          <span>© 2027 OTODIAL. All rights reserved.</span>
          <span>Competitor names are trademarks of their respective owners.</span>
        </div>
      </div>
    </footer>
  );
}
