import { useEffect } from 'react';
import { canonicalPath } from '../lib/canonicalPath';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { RouteSeo, softwareApplicationLd, faqLd, breadcrumbLd, SITE } from '../components/dialer-landing/Seo';
import { Faq, Pricing, CtaBand } from './DialerLanding';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import { SEO_LANDING_PAGES, getSeoLandingPage } from './seoLandingPages';

/** High-intent SEO landing page (e.g. /us-number-pakistan). Prerendered by scripts/prerender-public.mjs. */
export default function SeoLandingPage() {
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, '') || '/';
  const data = getSeoLandingPage(path);

  useEffect(() => {
    if (data) trackPageView(data.path, data.title);
  }, [data]);

  if (!data) return <Navigate to="/dialer/" replace />;
  const others = SEO_LANDING_PAGES.filter((p) => p.path !== data.path);

  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title={data.title}
        description={data.description}
        canonical={SITE + data.path}
        keywords={data.keywords}
        jsonLd={[
          breadcrumbLd([{ name: 'OTO DIAL', path: '/dialer' }, { name: data.eyebrow, path: data.path }]),
          softwareApplicationLd(),
          faqLd(data.faq),
        ]}
      />
      <DialerHeader />
      <main className="min-w-0">
        <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-12 pt-10 sm:px-6 md:pt-16">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(60%_60%_at_50%_0%,rgba(20,184,166,0.14),transparent_70%)]" />
          <div className="relative mx-auto grid w-full max-w-6xl min-w-0 items-center gap-10 lg:grid-cols-2">
            <div className="min-w-0">
              <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
                <ol className="flex flex-wrap items-center gap-1.5">
                  <li><Link to="/dialer/" className="hover:text-teal-700 dark:hover:text-teal-300">OTO DIAL</Link></li>
                  <li aria-hidden>/</li>
                  <li aria-current="page" className="text-slate-700 dark:text-slate-200">{data.eyebrow}</li>
                </ol>
              </nav>
              <p className="mt-6 text-sm font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-300">{data.eyebrow}</p>
              <h1 className="mt-3 text-4xl font-bold leading-[1.1] tracking-tight md:text-5xl">{data.h1}</h1>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">{data.intro}</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to="/signup?product=otodial" onClick={() => trackCtaClick('seo_landing_get_started', data.path)} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-semibold text-white hover:bg-teal-500">
                  Get your US number <ArrowRight className="h-5 w-5" aria-hidden />
                </Link>
                <Link to="/dialer/#pricing" className="inline-flex items-center justify-center rounded-2xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5">
                  See pricing
                </Link>
              </div>
              <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
                {['No VPN needed', 'Unlimited US/Canada calling', 'Free recordings & transcripts'].map((t) => (
                  <li key={t} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-teal-600" aria-hidden />{t}</li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <img
                src="/assets/dialer/web-recents-light.webp"
                alt="OTO DIAL web dialer with a US number at otodial.com/recents"
                width="1440"
                height="900"
                className="block w-full max-w-full rounded-2xl border border-slate-200 shadow-xl dark:hidden"
                loading="eager"
              />
              <img
                src="/assets/dialer/web-recents-dark.webp"
                alt="OTO DIAL web dialer with a US number at otodial.com/recents"
                width="1440"
                height="900"
                className="hidden w-full max-w-full rounded-2xl border border-white/10 shadow-xl dark:block"
                loading="eager"
              />
            </div>
          </div>
        </section>

        {data.sections.map((s) => (
          <section key={s.h2} className="w-full min-w-0 px-4 py-8 sm:px-6">
            <div className="mx-auto w-full max-w-4xl min-w-0">
              <h2 className="text-2xl font-bold tracking-tight md:text-3xl">{s.h2}</h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">{s.body}</p>
              {s.bullets ? (
                <ul className="mt-4 space-y-2">
                  {s.bullets.map((b) => (
                    <li key={b} className="flex items-start gap-2 text-slate-700 dark:text-slate-200"><Check className="mt-1 h-4 w-4 shrink-0 text-teal-600" aria-hidden /><span>{b}</span></li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>
        ))}

        <Pricing />

        <section className="w-full min-w-0 px-4 py-12 sm:px-6">
          <div className="mx-auto w-full max-w-4xl min-w-0">
            <Faq items={data.faq} />
          </div>
        </section>

        <section className="w-full min-w-0 px-4 pb-12 sm:px-6">
          <div className="mx-auto w-full max-w-5xl min-w-0">
            <h2 className="text-xl font-bold tracking-tight">More ways to use OTO DIAL</h2>
            <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {others.map((p) => (
                <li key={p.path}><Link to={canonicalPath(p.path)} className="text-sm text-teal-700 hover:underline dark:text-teal-300">{p.h1}</Link></li>
              ))}
              <li><Link to="/compare/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">Compare OTO DIAL with other providers</Link></li>
              <li><Link to="/dialer/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">OTO DIAL overview</Link></li>
            </ul>
          </div>
        </section>

        <CtaBand />
      </main>
      <DialerFooter />
    </div>
  );
}
