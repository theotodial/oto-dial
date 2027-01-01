import { useEffect, useState } from 'react';
import { canonicalPath } from '../lib/canonicalPath';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Check, Minus, ThumbsUp, ThumbsDown } from 'lucide-react';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { BrowserMockup } from '../components/dialer-landing/Mockups';
import { RouteSeo, softwareApplicationLd, faqLd, breadcrumbLd } from '../components/dialer-landing/Seo';
import { Faq, Heading, Section, reveal, VIEWPORT } from './DialerLanding';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import { cn } from '../lib/utils';
import { COMPARISONS, COMPARE_CATEGORIES, comparisonCategory, comparisonLabel } from './compareCatalog';

function Cell({ v }) {
  if (v === true) return <Check className="mx-auto h-5 w-5 text-teal-600 dark:text-teal-400" aria-label="Yes" />;
  if (v === false) return <Minus className="mx-auto h-5 w-5 text-slate-400" aria-label="No" />;
  return <span>{v}</span>;
}

export default function ComparePage({ data }) {
  const currentPath = data.path || ('/compare/' + (data.slug || ''));
  const others = COMPARISONS.filter((c) => c.path !== currentPath && c.slug !== data.slug);
  const [showAllOthers, setShowAllOthers] = useState(false);
  const currentCat = comparisonCategory(COMPARISONS.find((c) => c.path === currentPath || c.slug === data.slug) || data);
  const ranked = [...others].sort((a, b) => Number(comparisonCategory(b) === currentCat) - Number(comparisonCategory(a) === currentCat));
  const visibleOthers = showAllOthers ? ranked : ranked.slice(0, 12);
  useEffect(() => {
    trackPageView(data.path, data.title);
  }, [data.path, data.title]);
  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title={data.title}
        description={data.description}
        canonical={'https://otodial.com' + data.path}
        keywords={data.keywords}
        jsonLd={[
          breadcrumbLd([{ name: 'OTO DIAL', path: '/dialer' }, { name: 'Comparisons', path: '/compare' }, { name: data.crumb, path: data.path }]),
          softwareApplicationLd(),
          faqLd(data.faq),
        ]}
      />
      <DialerHeader />
      <main className="min-w-0">
        <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-10 pt-10 sm:px-6 md:pt-16">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(60%_60%_at_50%_0%,rgba(20,184,166,0.14),transparent_70%)]" />
          <div className="relative mx-auto w-full max-w-5xl min-w-0">
            <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
              <ol className="flex flex-wrap items-center gap-1.5">
                <li><Link to="/dialer/" className="hover:text-teal-700 dark:hover:text-teal-300">OTO DIAL</Link></li>
                <li aria-hidden>/</li>
                <li><Link to="/compare/" className="hover:text-teal-700 dark:hover:text-teal-300">Comparisons</Link></li>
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
              <Link to="/signup?product=otodial" onClick={() => trackCtaClick('compare_get_started', data.path)} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-semibold text-white hover:bg-teal-500">
                Try OTO DIAL <ArrowRight className="h-5 w-5" aria-hidden />
              </Link>
              <Link to="/dialer/" className="inline-flex items-center justify-center rounded-2xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5">
                See OTO DIAL features
              </Link>
            </motion.div>
            <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.3 }} className="mt-12 min-w-0">
              <BrowserMockup priority src="/assets/dialer/web-recents-light.webp" srcDark="/assets/dialer/web-recents-dark.webp" url="otodial.com/recents" alt="OTO DIAL web dialer at otodial.com/recents" />
            </motion.div>
          </div>
        </section>

        {data.whoFor ? (
          <Section>
            <Heading eyebrow="Who it's for" title={`Is OTO DIAL or ${data.name || data.competitor} the better fit?`} sub="An honest look at which product suits which kind of team." />
            <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-2">
              <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-teal-500/30 bg-teal-500/5 p-6 sm:p-8">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Choose OTO DIAL if you are…</h3>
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
          <Heading eyebrow="Side by side" title={data.tableTitle} sub="Competitor prices are from their official pricing pages, as of Dec 2026, in USD before taxes and fees." />
          <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="mt-10 min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#111114]">
            <div className="w-full overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-white/5">
                    <th scope="col" className="px-5 py-4 font-semibold text-slate-600 dark:text-slate-300">Feature</th>
                    <th scope="col" className="px-5 py-4 font-semibold text-teal-700 dark:text-teal-300">OTO DIAL</th>
                    <th scope="col" className="px-5 py-4 font-semibold text-slate-600 dark:text-slate-300">{data.competitor}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                  {data.rows.map((r) => (
                    <tr key={r[0]}>
                      <th scope="row" className="px-5 py-4 font-medium text-slate-800 dark:text-slate-100">{r[0]}</th>
                      <td className="px-5 py-4 text-slate-800 dark:text-slate-100">{r[1]}</td>
                      <td className="px-5 py-4 text-slate-600 dark:text-slate-300">{r[2]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </motion.div>
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">{data.tableNote}</p>
        </Section>

        <Section>
          <Heading eyebrow="Pricing & seat math" title={data.mathTitle} sub={data.mathSub} />
          <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-3">
            {data.math.map((m, i) => (
              <motion.div key={m.label} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">{m.label}</p>
                <div className="mt-4 space-y-3">
                  <div className="rounded-2xl bg-teal-500/10 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-teal-700 dark:text-teal-300">OTO DIAL</p>
                    <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{m.oto}</p>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{m.otoNote}</p>
                  </div>
                  <div className="rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{data.competitor}</p>
                    <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{m.them}</p>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{m.themNote}</p>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </Section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <div className="grid min-w-0 gap-6 md:grid-cols-2">
            {(data.sections || []).map((s, i) => (
              <motion.article key={s.title} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('min-w-0 rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-white/10 dark:bg-[#111114]', s.wide && 'md:col-span-2')}>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white md:text-2xl">{s.title}</h2>
                {s.paragraphs.map((p) => (
                  <p key={p} className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300 md:text-base">{p}</p>
                ))}
              </motion.article>
            ))}
          </div>
        </Section>

        {data.pros ? (
          <Section>
            <Heading eyebrow="Pros & cons" title={`OTO DIAL and ${data.name || data.competitor}: strengths and trade-offs`} sub="Every phone system involves trade-offs. Here is where each one is stronger." />
            <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-2">
              {[{ label: 'OTO DIAL', pros: data.pros.oto, cons: data.cons.oto, accent: true }, { label: data.competitor, pros: data.pros.them, cons: data.cons.them }].map((c, i) => (
                <motion.div key={c.label} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('min-w-0 rounded-3xl border bg-white p-6 sm:p-8 dark:bg-[#111114]', c.accent ? 'border-teal-500/30' : 'border-slate-200 dark:border-white/10')}>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">{c.label}</h3>
                  <p className="mt-4 flex items-center gap-2 text-sm font-semibold text-teal-700 dark:text-teal-300"><ThumbsUp className="h-4 w-4" aria-hidden /> Pros</p>
                  <ul className="mt-2 space-y-2">{c.pros.map((t) => <li key={t} className="flex gap-2.5 text-sm leading-relaxed text-slate-700 dark:text-slate-200"><Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{t}</li>)}</ul>
                  <p className="mt-5 flex items-center gap-2 text-sm font-semibold text-slate-500 dark:text-slate-400"><ThumbsDown className="h-4 w-4" aria-hidden /> Cons</p>
                  <ul className="mt-2 space-y-2">{c.cons.map((t) => <li key={t} className="flex gap-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300"><Minus className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />{t}</li>)}</ul>
                </motion.div>
              ))}
            </div>
          </Section>
        ) : null}

        {data.useCases ? (
          <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
            <Heading eyebrow="Use cases" title={`Where OTO DIAL fits compared with ${data.name || data.competitor}`} />
            <div className="mt-10 grid min-w-0 gap-6 md:grid-cols-3">
              {data.useCases.map((u, i) => (
                <motion.article key={u.title} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">{u.title}</h3>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{u.text}</p>
                </motion.article>
              ))}
            </div>
          </Section>
        ) : null}

        {data.migration ? (
          <Section>
            <Heading eyebrow="Switching" title={`How to move from ${data.name || data.competitor} to OTO DIAL`} sub="Most teams can be calling from a US number the same day." />
            <ol className="mx-auto mt-10 grid w-full max-w-5xl min-w-0 gap-4 md:grid-cols-4">
              {data.migration.map((step, i) => (
                <motion.li key={step} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-[#111114]">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-teal-600 text-sm font-bold text-white">{i + 1}</span>
                  <p className="mt-3 text-sm leading-relaxed text-slate-700 dark:text-slate-200">{step}</p>
                </motion.li>
              ))}
            </ol>
          </Section>
        ) : null}

        <Faq items={data.faq} />

        {data.source ? (
          <Section className="!py-8">
            <p className="mx-auto max-w-3xl text-center text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              Sources: {data.source.label} (<a href={data.source.url} target="_blank" rel="noopener noreferrer nofollow" className="underline hover:text-teal-700 dark:hover:text-teal-300">{data.source.url.replace(/^https:\/\//, '')}</a>), as of Dec 2026. Competitor names and trademarks belong to their owners. Prices exclude taxes and fees and can change; check the vendor site before you buy.
            </p>
          </Section>
        ) : null}

        {others.length ? (
          <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
            <Heading eyebrow="Other comparisons" title="Compare OTO DIAL with more providers" />
            <div className="mx-auto mt-8 w-full max-w-5xl min-w-0 space-y-6">
              {COMPARE_CATEGORIES.map((cat) => {
                const group = visibleOthers.filter((o) => comparisonCategory(o) === cat.id);
                if (!group.length) return null;
                return (
                  <div key={cat.id} className="min-w-0">
                    <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{cat.label}</h3>
                    <div className="mt-3 flex min-w-0 flex-wrap gap-2">
                      {group.map((o) => (
                        <Link key={o.path} to={canonicalPath(o.path)} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:border-teal-500/50 hover:text-teal-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200 dark:hover:text-teal-300">{comparisonLabel(o)}</Link>
                      ))}
                    </div>
                  </div>
                );
              })}
              {!showAllOthers && ranked.length > 12 ? (
                <div className="hidden">
                  {ranked.slice(12).map((o) => (
                    <Link key={o.path} to={canonicalPath(o.path)}>{comparisonLabel(o)}</Link>
                  ))}
                </div>
              ) : null}
              <div className="flex flex-wrap justify-center gap-3 pt-2">
                {ranked.length > 12 ? (
                  <button type="button" onClick={() => setShowAllOthers((v) => !v)} className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:border-teal-500/50 dark:border-white/15 dark:bg-[#111114] dark:text-slate-200">
                    {showAllOthers ? 'Show fewer' : 'Show all'}
                  </button>
                ) : null}
                <Link to="/compare/" className="rounded-full bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-500">All comparisons</Link>
              </div>
            </div>
          </Section>
        ) : null}

        <Section className="!py-16">
          <div className="min-w-0 rounded-3xl bg-gradient-to-br from-teal-600 to-emerald-600 px-6 py-12 text-center sm:px-12">
            <h2 className="text-3xl font-bold tracking-tight text-white md:text-4xl">{data.ctaTitle}</h2>
            <p className="mx-auto mt-3 max-w-xl text-base text-teal-50">Unlimited US/Canada calling, a US number, free recordings and free post-call transcripts.</p>
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <Link to="/signup?product=otodial" onClick={() => trackCtaClick('compare_bottom_cta', data.path)} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-7 py-3.5 text-base font-semibold text-teal-700 hover:bg-teal-50">Create your account <ArrowRight className="h-5 w-5" aria-hidden /></Link>
              <Link to="/compare/" className="inline-flex items-center justify-center rounded-2xl border border-white/60 px-7 py-3.5 text-base font-semibold text-white hover:bg-white/10">See all comparisons</Link>
            </div>
          </div>
        </Section>
      </main>
      <DialerFooter />
    </div>
  );
}
