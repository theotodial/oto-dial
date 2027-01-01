import { useEffect } from 'react';
import { canonicalPath } from '../lib/canonicalPath';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Check, PhoneCall, Smartphone, Mic, MapPin, Bot, Users, ClipboardList } from 'lucide-react';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { BrowserMockup, PhoneMockup } from '../components/dialer-landing/Mockups';
import { RouteSeo, softwareApplicationLd, faqLd, breadcrumbLd, SITE } from '../components/dialer-landing/Seo';
import { Faq, Pricing, CtaBand, Section, Heading, reveal, VIEWPORT } from './DialerLanding';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import '../components/dialer-landing/dialer-landing.css';

const PATH = '/dialer-for-insurance-agents';
const TITLE = 'Dialer for Insurance Agents — Life, Health & Final Expense | OTO DIAL';
const DESCRIPTION = 'An insurance dialer for life, health and final expense agents: unlimited US/Canada calling from $19.99/mo, browser and Android, local US numbers, free call recordings and post-call transcripts, plus OTO Voice AI follow-ups.';
const KEYWORDS = ['insurance dialer', 'dialer for insurance agents', 'final expense dialer', 'life insurance dialer', 'cheap insurance dialer', 'health insurance dialer', 'insurance agent phone system'];

const FEATURES = [
  { icon: PhoneCall, title: 'Unlimited calling from $19.99/mo', text: 'Basic is $19.99/mo for 1 agent and Super is $29.99/mo for 2 agents. Both plans include unlimited US/Canada calling, so a full day of prospecting and follow-up calls does not change your bill.' },
  { icon: Smartphone, title: 'Browser plus Android', text: 'Call from Chrome, Edge or Safari on your laptop, or from the OTO DIAL Android app between appointments. Your contacts, call history and recordings stay in one account.' },
  { icon: Mic, title: 'Free recordings and transcripts', text: 'Call recordings and post-call transcripts are free on both plans. Review what was said on a sales call, check disclosures with your compliance team, and coach new agents from real conversations.' },
  { icon: MapPin, title: 'Local US numbers', text: 'Every plan includes a US number. Search by area code to pick a local number for the market you work, and add extra US numbers for $3.99/mo for another state, brand or team.' },
  { icon: Users, title: 'Team seats for $12/mo', text: 'Super includes 2 agents and 2 concurrent lines. Each extra seat is $12/mo and adds 1 agent and 1 concurrent line, so a growing agency can add producers without per-seat dialer pricing.' },
  { icon: ClipboardList, title: 'Lead lists and scheduled callbacks', text: 'Import insurance leads from CSV, Excel or a Google Sheets link, split them across your agents, and schedule callbacks in each lead’s local time. Overdue, Due today and Upcoming lists plus in-app reminders help make sure no follow-up is missed. Included on Basic and Super.' },
  { icon: Bot, title: 'OTO Voice AI follow-ups', text: 'OTO Voice, a separate OTODIAL product, runs outbound AI campaigns with a scheduler and calling windows, can drop a voicemail when nobody answers, and can book appointments on templates set up for it.' },
];

const AUDIENCES = [
  ['Life insurance agents', 'Call prospects, follow up on quotes and reach existing policyholders from a US number, with every call recorded and transcribed for your records.'],
  ['Final expense agents', 'Final expense work means a lot of calls. Unlimited US/Canada calling from $19.99/mo keeps the cost of a busy calling day predictable.'],
  ['Health insurance agents', 'Use local US numbers and free post-call transcripts to keep track of enrollment conversations and callbacks during busy seasons.'],
  ['Agencies and team leads', 'Put producers on one Super plan with $12/mo extra seats, and review recorded calls and transcripts to coach the team.'],
];

const TEAM_MATH = [
  { agents: '1 agent', plan: 'Basic', price: '$19.99/mo', note: '1 user, 1 line, 1 US number' },
  { agents: '2 agents', plan: 'Super', price: '$29.99/mo', note: '2 users, 2 concurrent lines, SMS on Super' },
  { agents: '5 agents', plan: 'Super + 3 extra seats', price: '$65.99/mo', note: '$29.99 + 3 × $12 = $65.99, about $13.20 per agent' },
  { agents: '10 agents', plan: 'Super + 8 extra seats', price: '$125.99/mo', note: '$29.99 + 8 × $12 = $125.99, about $12.60 per agent' },
];

const FAQ = [
  { q: 'What is the best dialer for insurance agents?', a: 'The right insurance dialer depends on your team, but most agents want unlimited calling, a local US number, recordings and a low monthly price. OTO DIAL gives life, health and final expense agents unlimited US/Canada calling from $19.99/mo, in the browser and on Android, with free call recordings and post-call transcripts.' },
  { q: 'Is there a cheap insurance dialer for independent agents?', a: 'Yes. OTO DIAL Basic is $19.99/mo for 1 agent with unlimited US/Canada calling, a US number, free recordings and free post-call transcripts. Many insurance dialers are priced per seat at $150–$250+ per month, so a plan-based price can save a solo agent a lot.' },
  { q: 'Can I use OTO DIAL as a final expense dialer?', a: 'Yes. Final expense agents can call US leads from the browser or the Android app with unlimited US/Canada calling, show their OTO DIAL US number as caller ID, and review recordings and transcripts after each call.' },
  { q: 'Does the life insurance dialer include call recording?', a: 'Yes. Call recordings and post-call transcripts are free on both Basic and Super, so you can review sales calls and keep records for compliance review.' },
  { q: 'How much does OTO DIAL cost for a 5-agent insurance agency?', a: 'Super is $29.99/mo for 2 agents, and each extra seat is $12/mo. A 5-agent agency uses Super plus 3 extra seats: $29.99 + 3 × $12 = $65.99/mo.' },
  { q: 'Can I get a local US number for my market?', a: 'Yes. Every plan includes a US number, and you can search by area code when choosing it. Extra US numbers are $3.99/mo.' },
  { q: 'Is there an Android app for insurance agents on the go?', a: 'Yes. The OTO DIAL Android app is available as an APK download from otodial.com/dialer, and the same account works in the browser. Google Play and App Store versions are coming soon.' },
  { q: 'Can AI follow up with insurance leads and book appointments?', a: 'Yes, with OTO Voice, a separate OTODIAL product. OTO Voice runs outbound AI campaigns with a scheduler and calling windows, can leave a voicemail when nobody answers, and can book appointments on templates set up for it. Pay as you go is $0.09/min, and plans start at $25/mo.' },
  { q: 'Can I import insurance leads and schedule callbacks?', a: 'Yes. On Basic and Super, the Leads page imports leads from CSV, Excel (.xlsx) or a Google Sheets link, matches columns automatically and skips duplicates by phone number. You can split leads evenly across your agents and schedule callbacks in each lead’s local time, with reminders when a callback is due.' },
  { q: 'Does OTO DIAL include SMS?', a: 'SMS is available on the Super plan, which includes 250 SMS segments per month. Basic does not include SMS. Both plans include unlimited US/Canada calling.' },
  { q: 'Do I need to follow calling rules when dialing insurance leads?', a: 'Yes. You are responsible for following the telemarketing, consent and Do Not Call rules that apply to your calls, including TCPA requirements. Only call people who have agreed to be contacted where consent is required.' },
];

export default function InsuranceDialerPage() {
  useEffect(() => {
    trackPageView(PATH, TITLE);
  }, []);

  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title={TITLE}
        description={DESCRIPTION}
        canonical={SITE + PATH}
        keywords={KEYWORDS}
        jsonLd={[
          breadcrumbLd([{ name: 'OTO DIAL', path: '/dialer' }, { name: 'Dialer for insurance agents', path: PATH }]),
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
                  <li aria-current="page" className="text-slate-700 dark:text-slate-200">Dialer for insurance agents</li>
                </ol>
              </nav>
              <p className="mt-6 text-sm font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-300">For life, health and final expense agents</p>
              <motion.h1 initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="mt-3 text-4xl font-bold leading-[1.1] tracking-tight md:text-5xl">
                A dialer for insurance agents, with unlimited calling from $19.99/mo
              </motion.h1>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
                OTO DIAL is an insurance dialer for life, health and final expense agents and agencies. Call US leads and clients from your browser or the Android app with a local US number, keep free recordings and post-call transcripts of every conversation, and let OTO Voice AI agents handle follow-ups and appointment setting.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to="/signup?product=otodial" onClick={() => trackCtaClick('insurance_get_started', PATH)} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-semibold text-white hover:bg-teal-500">
                  Start calling today <ArrowRight className="h-5 w-5" aria-hidden />
                </Link>
                <Link to="/dialer/#pricing" className="inline-flex items-center justify-center rounded-2xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5">
                  See pricing
                </Link>
              </div>
              <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
                {['Unlimited US/Canada calling', 'Browser + Android', 'Free recordings & transcripts'].map((t) => (
                  <li key={t} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-teal-600" aria-hidden />{t}</li>
                ))}
              </ul>
            </div>
            <div className="relative min-w-0">
              <BrowserMockup priority src="/assets/dialer/web-recents-light.webp" srcDark="/assets/dialer/web-recents-dark.webp" url="otodial.com/recents" alt="OTO DIAL insurance dialer in the browser at otodial.com/recents" />
              <div className="absolute -bottom-8 right-2 hidden w-[22%] sm:block">
                <PhoneMockup src="/assets/dialer/app-dialer-light.webp" srcDark="/assets/dialer/app-dialer-dark.webp" alt="OTO DIAL Android dialer app" />
              </div>
            </div>
          </div>
        </section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <Heading eyebrow="Why OTO DIAL" title="What insurance agents get with OTO DIAL" sub="A US business phone and dialer built for calling, without per-seat dialer pricing." />
          <div className="mt-12 grid min-w-0 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f, i) => (
              <motion.article key={f.title} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-500/10 text-teal-700 dark:text-teal-300"><f.icon className="h-5 w-5" aria-hidden /></span>
                <h3 className="mt-4 text-lg font-bold text-slate-900 dark:text-white">{f.title}</h3>
                <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{f.text}</p>
              </motion.article>
            ))}
          </div>
        </Section>

        <Section>
          <Heading eyebrow="Who it is for" title="Built for life, health and final expense teams" />
          <div className="mt-12 grid min-w-0 gap-6 md:grid-cols-2 lg:grid-cols-4">
            {AUDIENCES.map(([t, p], i) => (
              <motion.article key={t} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">{t}</h3>
                <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{p}</p>
              </motion.article>
            ))}
          </div>
        </Section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <Heading eyebrow="Recordings and transcripts" title="Review every sales call" sub="Free call recordings and post-call transcripts on Basic and Super make it easy to check what was said, review disclosures with your compliance team and coach agents." />
          <div className="mt-12 grid min-w-0 items-center gap-8 md:grid-cols-2">
            <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
              <BrowserMockup src="/assets/dialer/web-recordings-light.webp" srcDark="/assets/dialer/web-recordings-dark.webp" url="otodial.com/recordings" alt="OTO DIAL call recordings at otodial.com/recordings" />
            </motion.div>
            <motion.div custom={1} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
              <BrowserMockup src="/assets/dialer/web-transcripts-light.webp" srcDark="/assets/dialer/web-transcripts-dark.webp" url="otodial.com/transcripts" alt="OTO DIAL post-call transcripts at otodial.com/transcripts" />
            </motion.div>
          </div>
        </Section>

        <Section>
          <Heading eyebrow="Team cost" title="What an insurance agency pays each month" sub="OTO DIAL is priced by plan, not per seat. Many insurance dialers are priced per seat at $150–$250+ per agent each month." />
          <div className="mt-12 grid min-w-0 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {TEAM_MATH.map((m, i) => (
              <motion.div key={m.agents} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]">
                <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">{m.agents}</p>
                <div className="mt-4 rounded-2xl bg-teal-500/10 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-teal-700 dark:text-teal-300">{m.plan}</p>
                  <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{m.price}</p>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{m.note}</p>
                </div>
              </motion.div>
            ))}
          </div>
          <p className="mx-auto mt-6 max-w-3xl text-center text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            Example: a 5-agent team on a per-seat dialer at $150–$250+ per agent would pay $750–$1,250+ per month. On OTO DIAL the same 5 agents cost $65.99/mo on Super with 3 extra seats. Extra US numbers are $3.99/mo. Prices are in USD before taxes.
          </p>
        </Section>

        <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
          <div className="grid min-w-0 items-center gap-10 lg:grid-cols-2">
            <div className="min-w-0">
              <Heading eyebrow="OTO Voice" title="Let AI agents follow up and book appointments" center={false} sub="OTO Voice is the AI voice agent product from OTODIAL, billed separately from OTO DIAL." />
              <ul className="mt-6 space-y-3">
                {[
                  'Outbound AI campaigns with a scheduler and calling windows, for following up with leads who asked to be contacted.',
                  'Voicemail drop on outbound calls when nobody answers.',
                  'Appointment booking on templates set up for it, and warm transfer to a licensed agent when a person is needed.',
                  'Call logs with recordings, transcripts and QA review, plus signed webhooks to send call results to your CRM.',
                ].map((t) => (
                  <li key={t} className="flex items-start gap-2.5 text-base leading-relaxed text-slate-700 dark:text-slate-200"><Check className="mt-1 h-5 w-5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{t}</li>
                ))}
              </ul>
              <p className="mt-5 text-sm text-slate-600 dark:text-slate-300">Pay as you go from $0.09/min. Plans: Starter $25/mo, Pro $99.99/mo, Elite $299/mo.</p>
              <Link to="/" onClick={() => trackCtaClick('insurance_otovoice', PATH)} className="mt-6 inline-flex items-center gap-1.5 text-sm font-bold text-teal-700 dark:text-teal-300">Explore OTO Voice <ArrowRight className="h-4 w-4" aria-hidden /></Link>
            </div>
            <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
              <BrowserMockup src="/assets/otovoice/campaigns.webp" url="otodial.com/otovoice/campaigns" alt="OTO Voice outbound campaigns page" width={1800} height={1125} />
            </motion.div>
          </div>
        </Section>

        <Pricing />

        <Faq items={FAQ} />

        <section className="w-full min-w-0 px-4 pb-12 sm:px-6">
          <div className="mx-auto w-full max-w-5xl min-w-0">
            <h2 className="text-xl font-bold tracking-tight">More ways to use OTO DIAL</h2>
            <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <li><Link to="/cold-calling-dialer/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">Cold calling dialer</Link></li>
              <li><Link to="/virtual-us-number/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">Virtual US number for business</Link></li>
              <li><Link to={canonicalPath('/compare')} className="text-sm text-teal-700 hover:underline dark:text-teal-300">Compare OTO DIAL with other providers</Link></li>
              <li><Link to="/dialer/" className="text-sm text-teal-700 hover:underline dark:text-teal-300">OTO DIAL overview</Link></li>
            </ul>
          </div>
        </section>

        <CtaBand title="Start calling your insurance leads today" />
      </main>
      <DialerFooter />
    </div>
  );
}
