import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { RouteSeo, softwareApplicationLd, faqLd, breadcrumbLd, SITE } from '../components/dialer-landing/Seo';
import { Faq, Pricing, CtaBand } from './DialerLanding';
import { trackCtaClick, trackPageView } from '../utils/analytics';

const FAQ = [
  { q: 'Is the US number free with OTO DIAL?', a: 'Every paid OTO DIAL plan includes 1 US number. The number is bundled with the plan; it is not a free standalone phone line. Calling requires a paid plan: Basic $19.99/mo or Super $29.99/mo.' },
  { q: 'Can I get a US number from outside the US?', a: 'Yes. You can sign up from anywhere with an internet connection, with no VPN needed.' },
  { q: 'Does the included US number support inbound calls?', a: 'Yes. Your US number receives inbound calls in the browser and the Android app, and it shows as your caller ID on outbound calls.' },
  { q: 'Can I get more than one US number?', a: 'Yes. Extra US numbers are $3.99/mo each.' },
  { q: 'Does OTO DIAL include SMS?', a: 'SMS is included on Super, with 250 SMS segments per month. Basic does not include SMS.' },
];

export default function FreeUsVirtualNumber() {
  useEffect(() => {
    trackPageView('/free-us-virtual-number', 'US virtual number included with every OTO DIAL plan');
  }, []);
  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title="US Virtual Number Included With Every OTO DIAL Plan"
        description="Every paid OTO DIAL plan includes 1 US virtual number, unlimited US/Canada calling, free recordings and free post-call transcripts. Sign up from anywhere, no VPN needed. From $19.99/mo."
        canonical={SITE + '/free-us-virtual-number'}
        keywords={['US virtual number', 'US number included', 'US business phone number', 'virtual US number for business', 'no VPN US number']}
        jsonLd={[
          breadcrumbLd([{ name: 'OTO DIAL', path: '/dialer' }, { name: 'US number included', path: '/free-us-virtual-number' }]),
          softwareApplicationLd(),
          faqLd(FAQ),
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
                  <li aria-current="page" className="text-slate-700 dark:text-slate-200">US number included</li>
                </ol>
              </nav>
              <p className="mt-6 text-sm font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-300">Included with every paid plan</p>
              <h1 className="mt-3 text-4xl font-bold leading-[1.1] tracking-tight md:text-5xl">A US virtual number included with every OTO DIAL plan</h1>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
                OTO DIAL includes 1 US number on Basic and Super, so you do not buy the line separately. Use it in the browser or on Android, call US and Canadian numbers, and receive callbacks on the same number. Calling requires a paid plan.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to="/signup?product=otodial" onClick={() => trackCtaClick('free_number_get_started', '/free-us-virtual-number')} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-semibold text-white hover:bg-teal-500">
                  Get started <ArrowRight className="h-5 w-5" aria-hidden />
                </Link>
                <Link to="/dialer/#pricing" className="inline-flex items-center justify-center rounded-2xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5">
                  See pricing
                </Link>
              </div>
              <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
                {['1 US number included', 'Unlimited US/Canada calling', 'No VPN needed'].map((t) => (
                  <li key={t} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-teal-600" aria-hidden />{t}</li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <img src="/assets/dialer/web-recents-light.webp" alt="OTO DIAL web dialer with a US number at otodial.com/recents" width="1440" height="900" className="block w-full max-w-full rounded-2xl border border-slate-200 shadow-xl dark:hidden" />
              <img src="/assets/dialer/web-recents-dark.webp" alt="OTO DIAL web dialer with a US number at otodial.com/recents" width="1440" height="900" className="hidden w-full max-w-full rounded-2xl border border-white/10 shadow-xl dark:block" />
            </div>
          </div>
        </section>

        <section className="w-full min-w-0 px-4 py-8 sm:px-6">
          <div className="mx-auto w-full max-w-4xl min-w-0">
            <h2 className="text-2xl font-bold tracking-tight md:text-3xl">What the included US number covers</h2>
            <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
              The US number is part of the OTO DIAL plan. It is used for outbound caller ID and inbound calls. Extra US numbers are $3.99/mo each. SMS is on Super only.
            </p>
            <ul className="mt-4 space-y-2">
              {['1 US number on Basic and Super', 'Unlimited calling to US and Canadian numbers', 'Free call recordings and free post-call transcripts', 'Browser calling plus an Android APK'].map((b) => (
                <li key={b} className="flex items-start gap-2 text-slate-700 dark:text-slate-200"><Check className="mt-1 h-4 w-4 shrink-0 text-teal-600" aria-hidden /><span>{b}</span></li>
              ))}
            </ul>
          </div>
        </section>

        <Pricing />
        <section className="w-full min-w-0 px-4 py-12 sm:px-6">
          <div className="mx-auto w-full max-w-4xl min-w-0">
            <Faq items={FAQ} />
          </div>
        </section>
        <section className="w-full min-w-0 px-4 pb-12 sm:px-6">
          <div className="mx-auto w-full max-w-5xl min-w-0">
            <h2 className="text-xl font-bold tracking-tight">Related pages</h2>
            <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <li><Link to="/virtual-us-number/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">Virtual US number for business</Link></li>
              <li><Link to="/us-number-without-vpn/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">Google Voice alternative outside the US</Link></li>
              <li><Link to="/us-phone-number-for-freelancers/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">US phone number for freelancers</Link></li>
              <li><Link to="/compare/google-voice/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">Google Voice alternative</Link></li>
              <li><Link to="/solutions/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">All solutions and alternatives</Link></li>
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
