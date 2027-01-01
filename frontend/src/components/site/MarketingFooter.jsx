import { Link, useLocation } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import PrefetchLink from '../PrefetchLink';
import ThemeToggle from '../dialer-landing/ThemeToggle';
import { cn } from '../../lib/utils';
import { canonicalPath } from '../../lib/canonicalPath';
import { trackCtaClick } from '../../utils/analytics';
import { authHref, productForPath } from '../../utils/authProduct';
import logo from '../../assets/otodial-logo.png';
import { COMPARISONS, comparisonLabel } from '../../pages/compareCatalog';
import { SEO_LANDING_PAGES } from '../../pages/seoLandingPages';

const TOP_VOICE = ['retell-ai', 'vapi', 'bland-ai', 'synthflow', 'smith-ai', 'ruby-receptionists'];
const TOP_DIALER = ['openphone', 'ringcentral', 'google-voice', 'dialpad', 'aircall', 'nextiva'];

const bySlug = (slug) => COMPARISONS.find((c) => c.slug === slug);
const compareLinks = (slugs) => slugs.map(bySlug).filter(Boolean).map((c) => ({ to: c.path, label: comparisonLabel(c) }));

const COLUMNS = [
  {
    title: 'OTO Voice',
    links: [
      { to: '/', label: 'OTO Voice overview' },
      { to: '/#features', label: 'Features', anchor: true },
      { to: '/#pricing', label: 'Pricing', anchor: true },
      { to: '/ai-receptionist-for-clinics', label: 'AI receptionist for clinics' },
      { to: '/ai-receptionist-for-hvac', label: 'AI receptionist for HVAC' },
      { to: '/ai-receptionist-for-real-estate', label: 'AI receptionist for real estate' },
    ],
  },
  {
    title: 'OTO DIAL',
    links: [
      { to: '/dialer', label: 'OTO DIAL overview' },
      { to: '/dialer/#features', label: 'Features', anchor: true },
      { to: '/dialer/#pricing', label: 'Pricing', anchor: true },
      { to: '/dialer/#download', label: 'Download Android app', anchor: true },
      { to: '/free-us-virtual-number', label: 'Free US virtual number' },
    ],
  },
  {
    title: 'Solutions',
    links: [...SEO_LANDING_PAGES.map((p) => ({ to: p.path, label: p.navLabel })), { to: '/dialer-for-insurance-agents', label: 'Dialer for insurance agents' }],
  },
  {
    title: 'Compare',
    groups: [
      { label: 'OTO Voice vs', links: compareLinks(TOP_VOICE) },
      { label: 'OTO DIAL vs', links: compareLinks(TOP_DIALER) },
    ],
    links: [{ to: '/compare', label: 'All comparisons', strong: true }],
  },
  {
    title: 'Company',
    links: [
      { to: '/about', label: 'About' },
      { to: '/solutions', label: 'All solutions & alternatives' },
      { to: '/contact', label: 'Contact' },
      { to: '/blog', label: 'Blog' },
      { to: '/affiliate', label: 'Affiliate program' },
      { to: '/login', label: 'Sign in', auth: 'login' },
      { to: '/signup', label: 'Create account', auth: 'signup' },
    ],
  },
];

const linkCls = 'text-sm leading-5 text-slate-600 transition-colors hover:text-teal-700 dark:text-slate-400 dark:hover:text-teal-300';

function FooterLink({ link }) {
  const cls = cn(linkCls, link.strong && 'font-semibold text-slate-900 dark:text-white');
  if (link.anchor) return <a href={canonicalPath(link.to)} className={cls}>{link.label}</a>;
  return <PrefetchLink to={canonicalPath(link.to)} className={cls}>{link.label}</PrefetchLink>;
}

function Column({ col }) {
  return (
    <nav className="min-w-0" aria-label={col.title}>
      <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-900 dark:text-white">{col.title}</h3>
      {col.groups ? (
        <div className="mt-4 space-y-4">
          {col.groups.map((g) => (
            <div key={g.label}>
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">{g.label}</p>
              <ul className="mt-1.5 space-y-2">
                {g.links.map((l) => <li key={l.to}><FooterLink link={{ ...l, label: l.label.replace(/^OTO (Voice|DIAL) vs /, '') }} /></li>)}
              </ul>
            </div>
          ))}
          <ul>
            {col.links.map((l) => <li key={l.to}><FooterLink link={l} /> <ArrowRight className="ml-0.5 inline h-3.5 w-3.5 text-slate-500" aria-hidden /></li>)}
          </ul>
        </div>
      ) : (
        <ul className="mt-4 space-y-2.5">
          {col.links.map((l) => <li key={l.label + l.to}><FooterLink link={l} /></li>)}
        </ul>
      )}
    </nav>
  );
}

/** Shared footer for the public marketing pages (OTO Voice home, /dialer, /compare, landing and use-case pages). */
export default function MarketingFooter({ mobilePad = false, product: fixedProduct = '' }) {
  const location = useLocation();
  const product = fixedProduct || (productForPath(location.pathname) === 'otodial' ? 'otodial' : 'otovoice');
  const columns = COLUMNS.map((col) => ({
    ...col,
    links: col.links?.map((link) => (link.auth ? { ...link, to: authHref(link.auth, product) } : link)),
  }));
  return (
    <footer className={cn('w-full border-t border-slate-200 bg-[#F8FAFC] dark:border-white/10 dark:bg-[#0b0b0e]', mobilePad && 'pb-20 md:pb-0')}>
      <div className="mx-auto grid w-full max-w-7xl min-w-0 gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,3.7fr)] lg:gap-14 lg:py-16">
        <div className="min-w-0">
          <Link to="/" className="inline-flex items-center gap-2.5" aria-label="OTODIAL home">
            <img src={logo} alt="" className="h-9 w-9 rounded-lg object-contain" />
            <span className="text-lg font-bold tracking-tight text-black dark:text-white">OTODIAL</span>
          </Link>
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            OTO Voice answers and makes calls with AI. OTO DIAL is a US business phone for your team, in the browser and on Android.
          </p>
          <div className="mt-5 flex items-center gap-2">
            <PrefetchLink
              to={authHref('signup', product)}
              onClick={() => trackCtaClick('footer_start_free', location.pathname)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-teal-500"
            >
              Get started <ArrowRight className="h-4 w-4" aria-hidden />
            </PrefetchLink>
            <ThemeToggle />
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-9 sm:grid-cols-3 lg:grid-cols-5 lg:gap-x-6">
          {columns.map((c) => <Column key={c.title} col={c} />)}
        </div>
      </div>
      <div className="border-t border-slate-200 dark:border-white/10">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-5 text-xs text-slate-500 dark:text-slate-400 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>© 2027 OTODIAL. All rights reserved.</span>
          <span className="sm:text-right">Competitor names are trademarks of their respective owners.</span>
          <div className="flex items-center gap-5">
            <a href="https://x.com/otodial" target="_blank" rel="noopener noreferrer" className="hover:text-slate-900 dark:hover:text-white">X</a>
            <PrefetchLink to="/privacy/" className="hover:text-slate-900 dark:hover:text-white">Privacy</PrefetchLink>
            <PrefetchLink to="/terms/" className="hover:text-slate-900 dark:hover:text-white">Terms</PrefetchLink>
          </div>
        </div>
      </div>
    </footer>
  );
}
