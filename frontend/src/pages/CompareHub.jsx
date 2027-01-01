import { useEffect, useMemo, useState } from 'react';
import { canonicalPath } from '../lib/canonicalPath';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Check } from 'lucide-react';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { RouteSeo, softwareApplicationLd, faqLd, breadcrumbLd } from '../components/dialer-landing/Seo';
import { Faq, Heading, Section, reveal, VIEWPORT } from './DialerLanding';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import { COMPARISONS, COMPARE_CATEGORIES, comparisonCategory, comparisonLabel } from './compareCatalog';

import { HUB_FAQ_EXTRA, appendExtras } from './faqContent';

const HUB_FAQ_BASE = [
  { q: 'Which OTO DIAL alternative pages are available?', a: 'OTO DIAL has a comparison page for each provider listed on this page, including OpenPhone (Quo), RingCentral, Google Voice and the other providers in the comparison list.' },
  { q: 'How much does OTO DIAL cost?', a: 'Basic is $19.99/mo for 1 user, 1 line and 1 US number. Super is $29.99/mo for 2 users and 2 concurrent lines with 250 SMS segments/mo. Extra seats are $12/mo and extra US numbers are $3.99/mo.' },
  { q: 'Can I use OTO DIAL outside the US without a VPN?', a: 'Yes. OTO DIAL works in the browser and on Android from anywhere with internet, with no VPN needed.' },
  { q: 'Are call recordings and transcripts included?', a: 'Yes. Call recordings and post-call transcripts are free on Basic and Super.' },
  { q: 'Where do the competitor prices come from?', a: 'Competitor prices and features come from each vendor\'s official pricing pages, as of Dec 2026. Where a price could not be verified, the comparison says "check vendor site".' },
];
const HUB_FAQ = appendExtras(HUB_FAQ_BASE, HUB_FAQ_EXTRA);

export default function CompareHub() {
  useEffect(() => {
    trackPageView('/compare', 'OTO DIAL Comparisons');
  }, []);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COMPARISONS.filter((c) => {
      if (category !== 'all' && comparisonCategory(c) !== category) return false;
      if (!q) return true;
      return (c.name + ' ' + (c.card || '') + ' ' + c.slug).toLowerCase().includes(q);
    });
  }, [query, category]);
  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title="OTO DIAL Comparisons — Alternatives to OpenPhone, RingCentral, Google Voice & More"
        description="Compare OTO DIAL with OpenPhone (Quo), RingCentral, Google Voice, Numero, Dialpad, Grasshopper, Nextiva, Aircall, Vonage, 8x8, Zoom Phone, JustCall and Ooma. Pricing, features and seat math, as of Dec 2026."
        canonical="https://otodial.com/compare"
        keywords={['OTO DIAL comparisons', 'business phone system alternatives', 'OpenPhone alternative', 'RingCentral alternative', 'Google Voice alternative', 'Dialpad alternative', 'no VPN US number']}
        jsonLd={[
          breadcrumbLd([{ name: 'OTO DIAL', path: '/dialer' }, { name: 'Comparisons', path: '/compare' }]),
          softwareApplicationLd(),
          faqLd(HUB_FAQ),
          {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            itemListElement: COMPARISONS.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: comparisonLabel(c), url: 'https://otodial.com' + c.path })),
          },
        ]}
      />
      <DialerHeader />
      <main className="min-w-0">
        <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-12 pt-10 sm:px-6 md:pt-16">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[460px] bg-[radial-gradient(60%_60%_at_50%_0%,rgba(20,184,166,0.16),transparent_70%)]" />
          <div className="relative mx-auto w-full max-w-5xl min-w-0 text-center">
            <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
              <ol className="flex flex-wrap items-center justify-center gap-1.5">
                <li><Link to="/dialer/" className="hover:text-teal-700 dark:hover:text-teal-300">OTO DIAL</Link></li>
                <li aria-hidden>/</li>
                <li aria-current="page" className="text-slate-700 dark:text-slate-200">Comparisons</li>
              </ol>
            </nav>
            <motion.h1 initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="mt-6 text-4xl font-bold leading-[1.08] tracking-tight md:text-6xl">
              Compare OTO DIAL with other business phone providers
            </motion.h1>
            <motion.p initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.1 }} className="mx-auto mt-5 max-w-3xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
              Detailed, side-by-side comparisons of pricing, seat math, US numbers, recordings and transcripts. OTO DIAL gives you a US business number, unlimited US/Canada calling, free call recordings and free post-call transcripts, and you can sign up from anywhere without a VPN.
            </motion.p>
            <div className="mt-8 flex flex-wrap justify-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              {['Basic $19.99/mo · 1 user', 'Super $29.99/mo · 2 users, 2 lines', 'Free recordings & transcripts'].map((t) => (
                <span key={t} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white/70 px-3 py-1.5 backdrop-blur dark:border-white/10 dark:bg-white/5"><Check className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden />{t}</span>
              ))}
            </div>
          </div>
        </section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <Heading eyebrow="All comparisons" title="Pick a provider to compare" sub="Competitor facts come from official pricing pages, as of Dec 2026." />
          <div className="mx-auto mt-8 flex w-full max-w-3xl min-w-0 flex-col gap-3">
            <label className="sr-only" htmlFor="compare-search">Search comparisons</label>
            <input id="compare-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search providers" className="w-full min-w-0 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-teal-500 dark:border-white/10 dark:bg-[#111114] dark:text-white" />
            <div className="flex min-w-0 flex-wrap justify-center gap-2">
              <button type="button" onClick={() => setCategory('all')} className={category === 'all' ? 'rounded-full bg-teal-600 px-3 py-1.5 text-sm font-semibold text-white' : 'rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200'}>All</button>
              {COMPARE_CATEGORIES.map((cat) => (
                <button key={cat.id} type="button" onClick={() => setCategory(cat.id)} className={category === cat.id ? 'rounded-full bg-teal-600 px-3 py-1.5 text-sm font-semibold text-white' : 'rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200'}>{cat.label}</button>
              ))}
            </div>
          </div>
          <div className="mt-10 grid min-w-0 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((c, i) => (
              <motion.div key={c.path} custom={i % 3} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
                <Link to={canonicalPath(c.path)} onClick={() => trackCtaClick('compare_hub_' + c.slug, '/compare')} className="group flex h-full min-w-0 flex-col rounded-3xl border border-slate-200 bg-white p-6 transition-all hover:-translate-y-1 hover:border-teal-500/50 hover:shadow-xl dark:border-white/10 dark:bg-[#111114]">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{c.product === 'voice' ? (c.roundup ? 'Roundup' : 'OTO Voice vs') : 'OTO DIAL vs'}</span>
                  <span className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{c.name}</span>
                  <span className="mt-3 flex-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{c.card}</span>
                  <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-teal-700 dark:text-teal-300">{c.name} alternative <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
                </Link>
              </motion.div>
            ))}
          </div>
        </Section>

        <Section>
          <Heading eyebrow="How to compare" title="What to look at when choosing a US business phone" />
          <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-3">
            {[
              ['Pricing model', 'Some providers charge per user or per license, and some require a minimum number of licenses. OTO DIAL charges per plan: Basic for 1 user and Super for 2 users and 2 concurrent lines.'],
              ['What is included', 'Check whether call recording, transcripts and SMS are included or reserved for higher tiers. OTO DIAL includes free recordings and free post-call transcripts on both plans.'],
              ['Where you can use it', 'If you or your team are outside the US, check whether you can sign up and call without a VPN. OTO DIAL works from anywhere with internet.'],
            ].map(([t, p], i) => (
              <motion.article key={t} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">{t}</h3>
                <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{p}</p>
              </motion.article>
            ))}
          </div>
        </Section>

        <Faq items={HUB_FAQ} />

        <Section className="!py-16">
          <div className="min-w-0 rounded-3xl bg-gradient-to-br from-teal-600 to-emerald-600 px-6 py-12 text-center sm:px-12">
            <h2 className="text-3xl font-bold tracking-tight text-white md:text-4xl">Try the US business phone built for calling</h2>
            <p className="mx-auto mt-3 max-w-xl text-base text-teal-50">Unlimited US/Canada calling, a US number, free recordings and free post-call transcripts.</p>
            <div className="mt-8 flex justify-center">
              <Link to="/signup?product=otodial" onClick={() => trackCtaClick('compare_hub_cta', '/compare')} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-7 py-3.5 text-base font-semibold text-teal-700 hover:bg-teal-50">Create your account <ArrowRight className="h-5 w-5" aria-hidden /></Link>
            </div>
          </div>
        </Section>
      </main>
      <DialerFooter />
    </div>
  );
}
