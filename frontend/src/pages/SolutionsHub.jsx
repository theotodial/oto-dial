import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { VoiceHeader, VoiceFooter } from '../components/home-voice/VoiceChrome';
import { RouteSeo, breadcrumbLd, faqLd, SITE } from '../components/dialer-landing/Seo';
import { canonicalPath } from '../lib/canonicalPath';
import { COMPARISONS, COMPARE_CATEGORIES, comparisonCategory } from './compareCatalog';
import { SEO_LANDING_PAGES } from './seoLandingPages';
import { USE_CASES } from './useCasePages';
import { trackPageView } from '../utils/analytics';

const FAQ = [
  { q: 'Where can I compare OTODIAL with other providers?', a: 'The alternatives section on this page links every comparison page, including OpenPhone (Quo), Retell AI, Google Voice, Smith.ai and the other providers OTODIAL publishes.' },
  { q: 'Which pages are for OTO Voice?', a: 'OTO Voice pages cover the AI receptionist, including use cases for clinics, HVAC and real estate, plus AI voice agent comparisons such as Retell AI, Vapi, Bland AI and Synthflow.' },
  { q: 'Which pages are for OTO DIAL?', a: 'OTO DIAL pages cover the US business phone, including freelancers, remote workers, calling US clients from abroad, traveling, country pages and dialer comparisons.' },
  { q: 'How do I create an account?', a: 'Use Get started or open otodial.com/signup. Choose OTO Voice or OTO DIAL. Calling on OTO DIAL requires a paid plan.' },
];

export default function SolutionsHub() {
  useEffect(() => {
    trackPageView('/solutions', 'OTODIAL solutions, use cases and alternatives');
  }, []);
  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title="OTODIAL Solutions, Use Cases and Alternatives"
        description="Browse every OTODIAL page: OTO Voice use cases, OTO DIAL landing pages, and alternatives to OpenPhone, Retell AI, Google Voice, Smith.ai and more."
        canonical={SITE + '/solutions'}
        jsonLd={[
          breadcrumbLd([{ name: 'OTODIAL', path: '/' }, { name: 'Solutions', path: '/solutions' }]),
          faqLd(FAQ),
        ]}
      />
      <VoiceHeader />
      <main className="mx-auto w-full max-w-6xl min-w-0 px-4 py-12 sm:px-6 md:py-16">
        <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li><Link to="/" className="hover:text-teal-700 dark:hover:text-teal-300">OTODIAL</Link></li>
            <li aria-hidden>/</li>
            <li aria-current="page">Solutions</li>
          </ol>
        </nav>
        <h1 className="mt-6 text-4xl font-bold tracking-tight md:text-5xl">Solutions, use cases and alternatives</h1>
        <p className="mt-5 max-w-3xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
          Every public OTODIAL page is linked here so you can find the right product, use case or comparison. OTO Voice is the AI receptionist. OTO DIAL is the US business phone for people.
        </p>

        <section className="mt-12">
          <h2 className="text-2xl font-bold">Products</h2>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            <li><Link to="/" className="block rounded-2xl border border-slate-200 p-4 hover:border-teal-500/50 dark:border-white/10">OTO Voice — 24/7 AI receptionist</Link></li>
            <li><Link to="/dialer/" className="block rounded-2xl border border-slate-200 p-4 hover:border-teal-500/50 dark:border-white/10">OTO DIAL — US business phone</Link></li>
            <li><Link to="/signup/" className="block rounded-2xl border border-slate-200 p-4 hover:border-teal-500/50 dark:border-white/10">Get started</Link></li>
            <li><Link to="/about/" className="block rounded-2xl border border-slate-200 p-4 hover:border-teal-500/50 dark:border-white/10">About OTODIAL</Link></li>
          </ul>
        </section>

        <section className="mt-12">
          <h2 className="text-2xl font-bold">OTO Voice use cases</h2>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {USE_CASES.map((p) => (
              <li key={p.path}><Link to={canonicalPath(p.path)} className="text-teal-700 hover:underline dark:text-teal-300">{p.h1}</Link></li>
            ))}
          </ul>
        </section>

        <section className="mt-12">
          <h2 className="text-2xl font-bold">OTO DIAL use cases and landing pages</h2>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {SEO_LANDING_PAGES.map((p) => (
              <li key={p.path}><Link to={canonicalPath(p.path)} className="text-teal-700 hover:underline dark:text-teal-300">{p.h1}</Link></li>
            ))}
            <li><Link to="/free-us-virtual-number/" className="text-teal-700 hover:underline dark:text-teal-300">US virtual number included with every OTO DIAL plan</Link></li>
            <li><Link to="/dialer-for-insurance-agents/" className="text-teal-700 hover:underline dark:text-teal-300">Dialer for insurance agents</Link></li>
            <li><Link to="/cold-calling-dialer/" className="text-teal-700 hover:underline dark:text-teal-300">Cold calling dialer</Link></li>
          </ul>
        </section>

        <section className="mt-12">
          <h2 className="text-2xl font-bold">Alternatives and comparisons</h2>
          <p className="mt-3 text-slate-600 dark:text-slate-300">
            <Link to="/compare/" className="font-semibold text-teal-700 hover:underline dark:text-teal-300">Open the comparison hub</Link>
          </p>
          {COMPARE_CATEGORIES.map((cat) => {
            const group = COMPARISONS.filter((c) => comparisonCategory(c) === cat.id);
            if (!group.length) return null;
            return (
              <div key={cat.id} className="mt-6">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-500">{cat.label}</h3>
                <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {group.map((c) => (
                    <li key={c.path}><Link to={canonicalPath(c.path)} className="text-sm text-teal-700 hover:underline dark:text-teal-300">{c.roundup ? c.name : `${c.name} alternative`}</Link></li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>

        <section className="mt-12">
          <h2 className="text-2xl font-bold">FAQ</h2>
          <dl className="mt-4 space-y-4">
            {FAQ.map((item) => (
              <div key={item.q} className="rounded-2xl border border-slate-200 p-5 dark:border-white/10">
                <dt className="font-semibold">{item.q}</dt>
                <dd className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{item.a}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <VoiceFooter />
    </div>
  );
}
