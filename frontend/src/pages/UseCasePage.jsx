import { useEffect } from 'react';
import { Link, useLocation, Navigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Check } from 'lucide-react';
import { VoiceHeader, VoiceFooter, USE_CASE_PAGES } from '../components/home-voice/VoiceChrome';
import { BrowserMockup } from '../components/dialer-landing/Mockups';
import { RouteSeo, faqLd, breadcrumbLd } from '../components/dialer-landing/Seo';
import { otoVoiceSoftwareLd } from './VoiceComparePage';
import { Section, Heading, Faq, reveal, VIEWPORT } from './DialerLanding';
import { getUseCase } from './useCasePages';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import { rememberAttribution, trackDemoStarted } from '../lib/analytics';
import '../components/dialer-landing/dialer-landing.css';

export default function UseCasePage() {
  const { pathname } = useLocation();
  const d = getUseCase(pathname);
  useEffect(() => {
    if (d) { rememberAttribution('otovoice'); trackPageView(d.path, d.title); }
  }, [d]);
  if (!d) return <Navigate to="/" replace />;
  const faq = d.faq.map((f) => (Array.isArray(f) ? { q: f[0], a: f[1] } : f));
  return (
    <div className="dl-root min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title={d.title}
        description={d.description}
        canonical={'https://otodial.com' + d.path}
        keywords={d.keywords}
        image={'https://otodial.com/assets/otovoice/' + d.shot + '.webp'}
        jsonLd={[
          breadcrumbLd([{ name: 'OTODIAL', path: '/' }, { name: d.navLabel, path: d.path }]),
          otoVoiceSoftwareLd(),
          faqLd(faq),
        ]}
      />
      <VoiceHeader />
      <main className="min-w-0">
        <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-12 pt-10 sm:px-6 md:pt-16">
          <div aria-hidden className="dl-hero-bg" />
          <div className="relative mx-auto grid w-full max-w-7xl min-w-0 items-center gap-10 lg:grid-cols-2">
            <div className="min-w-0">
              <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
                <ol className="flex flex-wrap items-center gap-1.5">
                  <li><Link to="/" className="hover:text-teal-700 dark:hover:text-teal-300">OTODIAL</Link></li>
                  <li aria-hidden>/</li>
                  <li aria-current="page" className="text-slate-700 dark:text-slate-200">{d.navLabel}</li>
                </ol>
              </nav>
              <motion.h1 initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="dl-display mt-6 text-4xl text-slate-900 dark:text-white md:text-5xl">{d.h1}</motion.h1>
              <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">{d.intro}</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to="/signup?product=otovoice" onClick={() => { rememberAttribution('otovoice'); trackDemoStarted('use_case_' + d.navLabel); trackCtaClick('otovoice_usecase_start', d.path); }} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-bold text-white hover:bg-teal-500">
                  Get started <ArrowRight className="h-5 w-5" aria-hidden />
                </Link>
                <Link to="/#pricing" className="inline-flex items-center justify-center rounded-2xl border border-slate-300 px-6 py-3.5 text-base font-bold text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5">See Plans</Link>
              </div>
            </div>
            <div className="min-w-0">
              <BrowserMockup priority src={'/assets/otovoice/' + d.shot + '.webp'} url={d.url} alt={d.alt} width={1800} height={1125} />
            </div>
          </div>
        </section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <Heading eyebrow="Common problems" title="Where an AI receptionist helps" />
          <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-3">
            {d.pains.map(([t, p], i) => (
              <motion.article key={t} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">{t}</h3>
                <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{p}</p>
              </motion.article>
            ))}
          </div>
        </Section>

        <Section>
          <div className="grid min-w-0 items-start gap-10 lg:grid-cols-2">
            <div className="min-w-0">
              <Heading eyebrow="Features" title="What OTO Voice does for you" center={false} />
              <ul className="mt-6 space-y-3">
                {d.features.map((f) => <li key={f} className="flex gap-2.5 text-base leading-relaxed text-slate-700 dark:text-slate-200"><Check className="mt-1 h-5 w-5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{f}</li>)}
              </ul>
              <p className="mt-6 rounded-2xl border border-amber-300/50 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-100">{d.note}</p>
            </div>
            <div className="min-w-0 rounded-3xl border border-slate-200 bg-[#F8FAFC] p-5 dark:border-white/10 dark:bg-[#0b0b0e]">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">Example conversation</p>
              <ul className="mt-4 space-y-3">
                {d.example.map(([who, line], i) => (
                  <li key={i} className={who === 'Agent' ? 'flex justify-start' : 'flex justify-end'}>
                    <span className={who === 'Agent' ? 'max-w-[88%] rounded-2xl bg-teal-600 px-4 py-2 text-sm leading-relaxed text-white' : 'max-w-[88%] rounded-2xl bg-white px-4 py-2 text-sm leading-relaxed text-slate-800 shadow-sm dark:bg-white/10 dark:text-slate-100'}>
                      <span className="mr-2 text-[11px] font-bold uppercase opacity-70">{who}</span>{line}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <Heading eyebrow="Pricing" title="Simple OTO Voice pricing" sub="Pay as you go from $0.09/min (Standard voices) or $0.12/min (Cartesia voices). Starter $25/mo, Pro $99.99/mo, Elite $299/mo." />
          <div className="mt-8 flex justify-center">
            <Link to="/#pricing" className="inline-flex items-center gap-1.5 text-sm font-bold text-teal-700 dark:text-teal-300">See all plan details <ArrowRight className="h-4 w-4" aria-hidden /></Link>
          </div>
        </Section>

        <Faq items={faq} />

        <Section>
          <Heading eyebrow="More use cases" title="OTO Voice for other businesses" />
          <div className="mt-8 flex min-w-0 flex-wrap justify-center gap-3">
            {USE_CASE_PAGES.filter((p) => p.to !== d.path).map((p) => (
              <Link key={p.to} to={p.to} className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:border-teal-500/50 hover:text-teal-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200">{p.label}</Link>
            ))}
            <Link to="/" className="rounded-full bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-500">OTO Voice home</Link>
          </div>
        </Section>
      </main>
      <VoiceFooter />
    </div>
  );
}
