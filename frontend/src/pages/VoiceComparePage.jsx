import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Check } from 'lucide-react';
import { VoiceHeader, VoiceFooter } from '../components/home-voice/VoiceChrome';
import { BrowserMockup } from '../components/dialer-landing/Mockups';
import { RouteSeo, faqLd, breadcrumbLd, SITE } from '../components/dialer-landing/Seo';
import { Faq, Heading, Section, reveal, VIEWPORT } from './DialerLanding';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import { COMPARISONS, COMPARE_CATEGORIES, comparisonCategory } from './compareCatalog';

export function otoVoiceSoftwareLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'OTO Voice',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web browser',
    url: SITE + '/',
    description:
      'OTO Voice is a 24/7 AI voice receptionist and outbound calling platform that answers calls, qualifies leads, books appointments and syncs CRMs through signed webhooks.',
    offers: [
      { '@type': 'Offer', name: 'Pay as you go (Standard voices)', price: '0.09', priceCurrency: 'USD', description: 'Per minute, Standard voices, prepaid wallet' },
      { '@type': 'Offer', name: 'Pay as you go (Cartesia voices)', price: '0.12', priceCurrency: 'USD', description: 'Per minute, Cartesia voices, prepaid wallet' },
      { '@type': 'Offer', name: 'Starter', price: '25', priceCurrency: 'USD', description: 'Per month: 200 Standard voice minutes, 1 US number' },
      { '@type': 'Offer', name: 'Pro', price: '99.99', priceCurrency: 'USD', description: 'Per month: 900 minutes, Cartesia voices included, 1 dedicated US number' },
      { '@type': 'Offer', name: 'Elite', price: '299', priceCurrency: 'USD', description: 'Per month: 3,000 minutes, Cartesia voices included, 1 dedicated US number' },
    ],
  };
}

export default function VoiceComparePage({ data }) {
  const cols = data.columns || ['OTO Voice', data.competitor];
  const voiceOthers = COMPARISONS.filter((c) => c.slug !== data.slug && comparisonCategory(c) === 'voice');
  const dialerOthers = COMPARISONS.filter((c) => comparisonCategory(c) !== 'voice').slice(0, 6);
  useEffect(() => {
    trackPageView(data.path, data.title);
  }, [data.path, data.title]);
  const label = (c) => (c.roundup ? c.name : 'OTO Voice vs ' + c.name);
  return (
    <div className="dl-root min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title={data.title}
        description={data.description}
        canonical={'https://otodial.com' + data.path}
        keywords={data.keywords}
        image="https://otodial.com/assets/otovoice/testlab.webp"
        jsonLd={[
          breadcrumbLd([{ name: 'OTODIAL', path: '/' }, { name: 'Comparisons', path: '/compare' }, { name: data.crumb, path: data.path }]),
          otoVoiceSoftwareLd(),
          faqLd(data.faq),
        ]}
      />
      <VoiceHeader />
      <main className="min-w-0">
        <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-10 pt-10 sm:px-6 md:pt-16">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(60%_60%_at_50%_0%,rgba(20,184,166,0.14),transparent_70%)]" />
          <div className="relative mx-auto w-full max-w-5xl min-w-0">
            <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
              <ol className="flex flex-wrap items-center gap-1.5">
                <li><Link to="/" className="hover:text-teal-700 dark:hover:text-teal-300">OTODIAL</Link></li>
                <li aria-hidden>/</li>
                <li><Link to="/compare" className="hover:text-teal-700 dark:hover:text-teal-300">Comparisons</Link></li>
                <li aria-hidden>/</li>
                <li aria-current="page" className="text-slate-700 dark:text-slate-200">{data.crumb}</li>
              </ol>
            </nav>
            <motion.h1 initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="mt-6 text-4xl font-bold leading-[1.1] tracking-tight md:text-5xl">
              {data.h1}
            </motion.h1>
            <motion.p initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.1 }} className="mt-5 max-w-3xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
              {data.intro}
            </motion.p>
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.2 }} className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link to="/signup?product=otovoice" onClick={() => trackCtaClick('otovoice_compare_get_started', data.path)} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-semibold text-white hover:bg-teal-500">
                Get started <ArrowRight className="h-5 w-5" aria-hidden />
              </Link>
              <Link to="/#pricing" className="inline-flex items-center justify-center rounded-2xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5">
                See OTO Voice plans
              </Link>
            </motion.div>
            <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.3 }} className="mt-12 min-w-0">
              <BrowserMockup priority src="/assets/otovoice/testlab.webp" url="otodial.com/otovoice/test-lab" alt="OTO Voice Test Lab with a live voice call, transcript and latency panel" width={1440} height={900} />
            </motion.div>
          </div>
        </section>

        {data.whoFor ? (
          <Section>
            <Heading eyebrow="Who it's for" title={`Is OTO Voice or ${data.name} the better fit?`} sub="An honest look at which product suits which kind of team." />
            <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-2">
              <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-teal-500/30 bg-teal-500/5 p-6 sm:p-8">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Choose OTO Voice if you are…</h3>
                <ul className="mt-4 space-y-3">{data.whoFor.oto.map((t) => <li key={t} className="flex gap-2.5 text-sm leading-relaxed text-slate-700 dark:text-slate-200 md:text-base"><Check className="mt-0.5 h-5 w-5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{t}</li>)}</ul>
              </motion.div>
              <motion.div custom={1} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-white/10 dark:bg-[#111114]">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">{data.competitor} may suit you if you are…</h3>
                <ul className="mt-4 space-y-3">{data.whoFor.them.map((t) => <li key={t} className="flex gap-2.5 text-sm leading-relaxed text-slate-700 dark:text-slate-200 md:text-base"><Check className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" aria-hidden />{t}</li>)}</ul>
              </motion.div>
            </div>
          </Section>
        ) : null}

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <Heading eyebrow="Side by side" title={data.tableTitle} sub="Competitor details are from their official pages, as of Jan 2027, in USD before taxes and fees." />
          <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="mt-10 min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#111114]">
            <div className="w-full overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-white/5">
                    <th scope="col" className="px-5 py-4 font-semibold text-slate-600 dark:text-slate-300">Feature</th>
                    {cols.map((c, i) => (
                      <th key={c} scope="col" className={i === 0 ? 'px-5 py-4 font-semibold text-teal-700 dark:text-teal-300' : 'px-5 py-4 font-semibold text-slate-600 dark:text-slate-300'}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                  {data.rows.map((r) => (
                    <tr key={r[0]}>
                      <th scope="row" className="px-5 py-4 font-medium text-slate-800 dark:text-slate-100">{r[0]}</th>
                      {r.slice(1).map((v, i) => <td key={i} className="px-5 py-4 text-slate-700 dark:text-slate-200">{v}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </motion.div>
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">{data.tableNote}</p>
          {data.sources ? (
            <ul className="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
              {data.sources.map((s) => <li key={s.url}>Source: <a href={s.url} rel="nofollow noopener" target="_blank" className="underline hover:text-teal-700 dark:hover:text-teal-300">{s.label}</a></li>)}
            </ul>
          ) : data.source ? (
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Source: <a href={data.source.url} rel="nofollow noopener" target="_blank" className="underline hover:text-teal-700 dark:hover:text-teal-300">{data.source.label}</a></p>
          ) : null}
        </Section>

        {(data.sections || []).map((s, i) => (
          <Section key={s.title} className={i % 2 ? 'bg-[#F8FAFC] dark:bg-[#0b0b0e]' : ''}>
            <div className="mx-auto max-w-3xl min-w-0">
              <Heading eyebrow="Details" title={s.title} center={false} />
              <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">{s.text}</p>
            </div>
          </Section>
        ))}

        <Faq items={data.faq} />

        <Section>
          <Heading eyebrow="Other comparisons" title="Compare OTO Voice with more AI voice agents" />
          <div className="mt-8 flex min-w-0 flex-wrap justify-center gap-2">
            {voiceOthers.map((o) => (
              <Link key={o.path} to={o.path} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:border-teal-500/50 hover:text-teal-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200 dark:hover:text-teal-300">{label(o)}</Link>
            ))}
          </div>
          <p className="mt-10 text-center text-sm font-semibold text-slate-500 dark:text-slate-400">OTO DIAL business phone comparisons</p>
          <div className="mt-3 flex min-w-0 flex-wrap justify-center gap-2">
            {dialerOthers.map((o) => (
              <Link key={o.path} to={o.path} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:border-teal-500/50 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200">OTO DIAL vs {o.name}</Link>
            ))}
            <Link to="/compare" className="rounded-full bg-teal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-500">All comparisons</Link>
          </div>
        </Section>

        <Section className="!py-16">
          <div className="min-w-0 rounded-3xl bg-gradient-to-br from-teal-600 to-emerald-600 px-6 py-12 text-center sm:px-12">
            <h2 className="text-3xl font-bold tracking-tight text-white md:text-4xl">{data.ctaTitle}</h2>
            <p className="mx-auto mt-3 max-w-xl text-base text-teal-50">Pay as you go from $0.09/min, or plans from $25/mo. Test your agent in the browser Test Lab.</p>
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <Link to="/signup?product=otovoice" onClick={() => trackCtaClick('otovoice_compare_bottom_cta', data.path)} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-7 py-3.5 text-base font-semibold text-teal-700 hover:bg-teal-50">Create your account <ArrowRight className="h-5 w-5" aria-hidden /></Link>
              <Link to="/compare" className="inline-flex items-center justify-center rounded-2xl border border-white/60 px-7 py-3.5 text-base font-semibold text-white hover:bg-white/10">See all comparisons</Link>
            </div>
          </div>
        </Section>
      </main>
      <VoiceFooter />
    </div>
  );
}
