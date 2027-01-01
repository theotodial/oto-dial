import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { VoiceHeader, VoiceFooter } from '../components/home-voice/VoiceChrome';
import { RouteSeo, breadcrumbLd, SITE } from '../components/dialer-landing/Seo';
import { otoVoiceSoftwareLd } from './VoiceComparePage';
import { softwareApplicationLd } from '../components/dialer-landing/Seo';
import { trackPageView } from '../utils/analytics';

export default function About() {
  useEffect(() => {
    trackPageView('/about', 'About OTODIAL');
  }, []);
  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title="About OTODIAL — OTO Voice and OTO DIAL"
        description="OTODIAL builds two separately billed products: OTO Voice, a 24/7 AI voice receptionist and outbound calling platform, and OTO DIAL, a US business phone for human teams."
        canonical={SITE + '/about'}
        jsonLd={[
          breadcrumbLd([{ name: 'OTODIAL', path: '/' }, { name: 'About', path: '/about' }]),
          otoVoiceSoftwareLd(),
          softwareApplicationLd(),
        ]}
      />
      <VoiceHeader />
      <main className="mx-auto w-full max-w-4xl min-w-0 px-4 py-12 sm:px-6 md:py-16">
        <nav aria-label="Breadcrumb" className="text-sm text-slate-500 dark:text-slate-400">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li><Link to="/" className="hover:text-teal-700 dark:hover:text-teal-300">OTODIAL</Link></li>
            <li aria-hidden>/</li>
            <li aria-current="page">About</li>
          </ol>
        </nav>
        <h1 className="mt-6 text-4xl font-bold tracking-tight md:text-5xl">About OTODIAL</h1>
        <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
          OTODIAL builds two separately billed products. OTO Voice is a 24/7 AI voice receptionist and outbound calling platform. OTO DIAL is a US business phone for people, in the browser and on Android.
        </p>

        <section className="mt-10 rounded-3xl border border-slate-200 p-6 dark:border-white/10 sm:p-8">
          <h2 className="text-2xl font-bold">OTO Voice</h2>
          <p className="mt-3 text-slate-600 dark:text-slate-300">
            OTO Voice answers inbound calls, qualifies leads, books appointments, runs outbound campaigns and sends call results through signed webhooks. Pay as you go starts at $0.09/min for Standard voices. Monthly plans are Starter $25, Pro $99.99 and Elite $299.
          </p>
          <Link to="/" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-teal-700 hover:underline dark:text-teal-300">OTO Voice overview <ArrowRight className="h-4 w-4" aria-hidden /></Link>
        </section>

        <section className="mt-6 rounded-3xl border border-slate-200 p-6 dark:border-white/10 sm:p-8">
          <h2 className="text-2xl font-bold">OTO DIAL</h2>
          <p className="mt-3 text-slate-600 dark:text-slate-300">
            OTO DIAL is a US business phone for remote workers, freelancers, BPOs and teams that call US clients. Every paid plan includes 1 US number and unlimited US/Canada calling, with free call recordings and free post-call transcripts. Basic is $19.99/mo and Super is $29.99/mo. You can sign up from anywhere, with no VPN needed.
          </p>
          <Link to="/dialer/" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-teal-700 hover:underline dark:text-teal-300">OTO DIAL overview <ArrowRight className="h-4 w-4" aria-hidden /></Link>
        </section>

        <section className="mt-6 rounded-3xl border border-slate-200 p-6 dark:border-white/10 sm:p-8">
          <h2 className="text-2xl font-bold">Company</h2>
          <p className="mt-3 text-slate-600 dark:text-slate-300">
            OTODIAL is based in Stavanger, Norway. For product questions, billing or partnerships, use the contact form or email info@otodial.com.
          </p>
          <div className="mt-4 flex flex-wrap gap-4 text-sm font-semibold">
            <Link to="/contact/" className="text-teal-700 hover:underline dark:text-teal-300">Contact</Link>
            <Link to="/solutions/" className="text-teal-700 hover:underline dark:text-teal-300">Solutions and alternatives</Link>
            <Link to="/privacy/" className="text-teal-700 hover:underline dark:text-teal-300">Privacy</Link>
            <Link to="/terms/" className="text-teal-700 hover:underline dark:text-teal-300">Terms</Link>
          </div>
        </section>
      </main>
      <VoiceFooter />
    </div>
  );
}
