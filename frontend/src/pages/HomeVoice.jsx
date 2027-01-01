import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowRight, Check, Mic, PhoneCall, CalendarCheck, Webhook, Gauge, MessageSquareOff, PhoneForwarded,
  Voicemail, LayoutTemplate, Megaphone, Plug, Globe, Code2, Sparkles, Phone,
} from 'lucide-react';
import { BrowserMockup } from '../components/dialer-landing/Mockups';
import { VoiceHeader, VoiceFooter, USE_CASE_PAGES } from '../components/home-voice/VoiceChrome';
import { RouteSeo, faqLd, breadcrumbLd } from '../components/dialer-landing/Seo';
import { otoVoiceSoftwareLd } from './VoiceComparePage';
import { Section, Heading, Faq, reveal, VIEWPORT } from './DialerLanding';
import { COMPARISONS, comparisonCategory } from './compareCatalog';
import { cn } from '../lib/utils';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import { trackDemoStarted, rememberAttribution } from '../lib/analytics';
import '../components/dialer-landing/dialer-landing.css';

const A = '/assets/otovoice/';

import { HOME_FAQ_EXTRA, appendExtras } from './faqContent';

const HOME_FAQ_BASE = [
  { q: 'What is OTO Voice?', a: 'OTO Voice is a 24/7 AI voice receptionist and outbound calling platform. It answers inbound calls, qualifies leads, books appointments, runs outbound campaigns and sends call results to your CRM through signed webhooks.' },
  { q: 'How much does OTO Voice cost?', a: 'Pay as you go is $0.09/min for Standard voices and $0.12/min for Cartesia voices, from a prepaid wallet. The first top-up is $15. Monthly plans are Starter $25 (200 Standard voice minutes, 1 US number), Pro $99.99 (900 minutes, Cartesia voices included) and Elite $299 (3,000 minutes, Cartesia voices included).' },
  { q: 'Can I try an agent before going live?', a: 'Yes. After you create an account, the Test Lab lets you talk to your agent by voice or text chat in your browser and shows a per-turn latency breakdown.' },
  { q: 'Can callers interrupt the AI agent?', a: 'Yes. Barge-in is supported, so a caller can interrupt the agent mid-sentence and the agent stops and listens.' },
  { q: 'Does OTO Voice connect to my CRM?', a: 'Yes. OTO Voice sends signed webhooks (HMAC SHA-256) for call events, and includes a HubSpot connector. Developers can also start outbound calls through the API.' },
  { q: 'Can the agent transfer calls to a person?', a: 'Yes. Agents can warm transfer a caller to a person on your team, and outbound calls can drop a voicemail when nobody answers.' },
  { q: 'How is OTO Voice different from OTO DIAL?', a: 'OTO Voice is the AI agent that answers and makes calls for you. OTO DIAL is a US business phone for human teams, with unlimited US/Canada calling, free call recordings and free post-call transcripts. They are billed separately.' },
  { q: 'Do I need a US company to sign up?', a: 'No. You can create an OTODIAL account from anywhere with an internet connection, no VPN needed.' },
];
export const HOME_FAQ = appendExtras(HOME_FAQ_BASE, HOME_FAQ_EXTRA);

const BENTO = [
  { icon: PhoneCall, title: 'Answers every call, 24/7', text: 'An AI receptionist picks up inbound calls, greets callers in your business name and handles common questions from your knowledge base.' },
  { icon: CalendarCheck, title: 'Qualifies leads and books appointments', text: 'Agents follow your flow to qualify callers and book on Google Calendar where your template is set up for it.' },
  { icon: Mic, title: 'Barge-in', text: 'Callers can interrupt the agent naturally. The agent stops talking and listens.' },
  { icon: Gauge, title: 'Per-turn latency', text: 'See how long each turn took, broken down in the Test Lab and call views.' },
  { icon: Webhook, title: 'Signed CRM webhooks', text: 'Call events are sent to your systems with an HMAC SHA-256 signature so you can verify them.' },
  { icon: Code2, title: 'API call triggers', text: 'Start an outbound AI call from your own app or workflow with the OTO Voice API.' },
  { icon: Megaphone, title: 'Outbound campaigns', text: 'Upload leads, schedule campaigns and set calling windows.' },
  { icon: LayoutTemplate, title: 'Ready-made templates', text: 'Start from templates such as dental front desk, receptionist and lead qualifier, real estate follow-up and outbound qualifier.' },
  { icon: PhoneForwarded, title: 'Warm transfer', text: 'Hand a caller to a person on your team when a human is needed.' },
  { icon: Voicemail, title: 'Voicemail drop', text: 'Leave a voicemail on outbound calls when nobody answers.' },
  { icon: Plug, title: 'HubSpot connector', text: 'Connect HubSpot from Connectors & AI.' },
  { icon: Globe, title: 'Website voice widget', text: 'Add a call button to your website so visitors can talk to your agent.' },
];

const INDUSTRIES = [
  {
    id: 'hvac', label: 'Home services / HVAC', page: '/ai-receptionist-for-hvac',
    title: 'Catch the calls you miss on the job',
    text: 'When you are on a job, the agent answers, finds out what is wrong, marks urgent issues and books a visit or takes a callback number.',
    lines: [
      ['Caller', 'Hi, my furnace stopped working and it is freezing in here.'],
      ['Agent', 'Sorry to hear that. Is anyone in the home without heat right now?'],
      ['Caller', 'Yes, and I have a baby at home.'],
      ['Agent', 'I will mark this as urgent. Can I get your address and the best number to reach you?'],
    ],
    outcome: 'Signed webhook: call.completed with caller details, urgency and summary',
    shot: 'campaigns', url: 'otodial.com/otovoice/campaigns', alt: 'OTO Voice campaigns page for outbound follow-up calls',
  },
  {
    id: 'clinics', label: 'Clinics / Dental', page: '/ai-receptionist-for-clinics',
    title: 'A front desk that picks up after hours',
    text: 'Start from the OtoDental template: a dental front desk that answers questions, offers appointment times and logs the call.',
    lines: [
      ['Caller', 'Do you have anything for a cleaning next week?'],
      ['Agent', 'Let me check. Are you a new patient or have you visited us before?'],
      ['Caller', 'I came in last year.'],
      ['Agent', 'Thanks. I can offer Tuesday morning or Thursday afternoon. Which works better?'],
    ],
    outcome: 'Appointment request captured; call logged with transcript',
    shot: 'agents', url: 'otodial.com/otovoice/agents', alt: 'OTO Voice agents builder',
  },
  {
    id: 'realestate', label: 'Real Estate', page: '/ai-receptionist-for-real-estate',
    title: 'Follow up with every buyer and seller lead',
    text: 'The real estate follow-up template re-engages older leads, checks buy or sell intent, captures preferences and warm transfers hot leads.',
    lines: [
      ['Agent', 'Hi, this is the assistant for your agent. Are you still thinking about buying or selling?'],
      ['Caller', 'Yes, we want to buy in the spring.'],
      ['Agent', 'Great. How many bedrooms are you looking for, and which areas?'],
      ['Caller', 'Three bedrooms, near the north side.'],
    ],
    outcome: 'Qualified lead; warm transfer to an agent when the lead is ready',
    shot: 'calls', url: 'otodial.com/otovoice/calls', alt: 'OTO Voice call logs with recordings, transcripts and QA',
  },
  {
    id: 'sales', label: 'Outbound Sales', page: null,
    title: 'Outbound qualification at scale',
    text: 'Outbound templates open with permission, ask one discovery question at a time, qualify, book a meeting and honor opt-outs.',
    lines: [
      ['Agent', 'Hi, this is an AI assistant calling for the team. Do you have a minute?'],
      ['Caller', 'Sure, go ahead.'],
      ['Agent', 'Are you the person who handles customer calls for your business?'],
      ['Caller', 'Yes, that is me.'],
    ],
    outcome: 'Meeting booked or opt-out recorded; result sent by signed webhook',
    shot: 'developers', url: 'otodial.com/otovoice/developers', alt: 'OTO Voice developers page with API keys and webhooks',
  },
];

const PLANS = [
  { name: 'Pay as you go', price: 'From $0.09', unit: '/min', note: 'Standard voices $0.09/min · Cartesia voices $0.12/min', items: ['First wallet top-up $15', 'Reloads: $10, $25, $50 or $100', 'Pay only for the minutes you use'] },
  { name: 'Starter', price: '$25', unit: '/mo', note: 'For getting started', items: ['200 Standard voice minutes / month', '1 US number', 'Cartesia calls from wallet at $0.11/min', 'Overage $0.08/min Standard'] },
  { name: 'Pro', price: '$99.99', unit: '/mo', note: 'For growing teams', items: ['900 minutes / month', 'Cartesia voices included', '1 dedicated US number', 'Overage $0.08 Standard / $0.11 Cartesia'], featured: true },
  { name: 'Elite', price: '$299', unit: '/mo', note: 'For high call volume', items: ['3,000 minutes / month', 'Cartesia voices included', '1 dedicated US number', 'Overage $0.07 Standard / $0.10 Cartesia'] },
];

const COMPARE_ROWS = [
  ['Pricing model', 'Per minute or monthly plans with included minutes', 'Varies: per minute, per call, per unique customer or custom contract'],
  ['Entry price', 'Pay as you go from $0.09/min; Starter $25/mo', 'See each comparison page'],
  ['Browser testing', 'Test Lab: voice or text chat, with latency panel', 'Varies by vendor'],
  ['Inbound + outbound', 'Both: receptionist and outbound campaigns', 'Varies by vendor'],
  ['Signed webhooks & API triggers', 'Yes', 'Varies by vendor'],
  ['Separate human phone line', 'OTO DIAL, billed separately', 'Varies by vendor'],
];

function Hero() {
  return (
    <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-16 pt-12 sm:px-6 md:pb-24 md:pt-20">
      <div aria-hidden className="dl-hero-bg" />
      <div className="relative mx-auto grid w-full max-w-7xl min-w-0 items-center gap-12 lg:grid-cols-[1.05fr_1fr]">
        <div className="min-w-0">
          <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="inline-flex items-center gap-2 rounded-full border border-teal-600/20 bg-teal-500/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-teal-700 dark:border-teal-400/20 dark:text-teal-300">
            <Sparkles className="h-3.5 w-3.5" aria-hidden /> OTO Voice · AI Voice Demo
          </motion.div>
          <motion.h1 initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.05 }} className="dl-display mt-6 text-[2.5rem] text-slate-900 dark:text-white sm:text-5xl lg:text-6xl">
            24/7 AI voice receptionist &amp; outbound calling platform
          </motion.h1>
          <motion.p initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.12 }} className="mt-6 max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
            Answers calls, qualifies leads, books appointments and syncs CRMs. Build an agent from a template, talk to it in the browser Test Lab, then put it on a phone number or your website.
          </motion.p>
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.2 }} className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Link
              to="/signup?product=otovoice"
              onClick={() => { rememberAttribution('otovoice'); trackDemoStarted('homepage_hero', { cta: 'talk_to_ai_agent' }); trackCtaClick('otovoice_hero_demo', '/'); }}
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-bold text-white shadow-lg shadow-teal-600/20 transition-colors hover:bg-teal-500"
            >
              <Mic className="h-5 w-5" aria-hidden /> Talk to an AI Agent
            </Link>
            <Link to="/signup?product=otovoice" onClick={() => { rememberAttribution('otovoice'); trackCtaClick('otovoice_hero_start_free', '/'); }} className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-6 py-3.5 text-base font-bold text-slate-900 hover:bg-slate-50 dark:border-white/15 dark:bg-white/5 dark:text-white dark:hover:bg-white/10">
              Get started <ArrowRight className="h-5 w-5" aria-hidden />
            </Link>
            <a href="#pricing" onClick={() => trackCtaClick('otovoice_hero_see_plans', '/')} className="inline-flex items-center justify-center rounded-2xl px-4 py-3.5 text-base font-bold text-slate-700 hover:text-teal-700 dark:text-slate-200 dark:hover:text-teal-300">
              See Plans
            </a>
          </motion.div>
          <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">Create a free account to talk to an agent live in the Test Lab.</p>
          <ul className="mt-6 flex min-w-0 flex-wrap gap-2 text-sm text-slate-600 dark:text-slate-300">
            {['Barge-in', 'Per-turn latency', 'Signed webhooks', 'Warm transfer'].map((t) => (
              <li key={t} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white/70 px-3 py-1.5 backdrop-blur dark:border-white/10 dark:bg-white/5"><Check className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden />{t}</li>
            ))}
          </ul>
        </div>
        <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay: 0.2 }} className="relative min-w-0">
          <div className="dl-glow min-w-0">
            <BrowserMockup priority src={A + 'testlab.webp'} url="otodial.com/otovoice/test-lab" alt="OTO Voice Test Lab: live voice call with transcript, barge-in control and latency panel" width={1440} height={900} />
          </div>
          <p className="mt-3 text-center text-xs text-slate-500 dark:text-slate-400">Real screenshot of the OTO Voice Test Lab during a live voice test call.</p>
        </motion.div>
      </div>
    </section>
  );
}

function Bento() {
  return (
    <Section id="features" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="Capabilities" title="Everything an AI receptionist and outbound caller needs" sub="Every feature below is part of the OTO Voice app today." />
      <div className="mt-12 grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {BENTO.map((b, i) => (
          <motion.div key={b.title} custom={i % 4} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('min-w-0 rounded-3xl border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114]', i === 0 && 'sm:col-span-2')}>
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-500/10 text-teal-700 dark:text-teal-300"><b.icon className="h-5 w-5" aria-hidden /></span>
            <h3 className="mt-4 text-lg font-bold text-slate-900 dark:text-white">{b.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{b.text}</p>
          </motion.div>
        ))}
      </div>
    </Section>
  );
}

function Industries() {
  const [active, setActive] = useState(0);
  const it = INDUSTRIES[active];
  return (
    <Section id="industries">
      <Heading eyebrow="Industries" title="Built around the calls your business gets" sub="Pick an industry to see how an agent handles the conversation." />
      <div className="mt-10 flex min-w-0 flex-wrap justify-center gap-2" role="tablist" aria-label="Industries">
        {INDUSTRIES.map((x, i) => (
          <button key={x.id} type="button" role="tab" aria-selected={i === active} onClick={() => setActive(i)} className={cn('rounded-full px-4 py-2 text-sm font-semibold transition-colors', i === active ? 'bg-teal-600 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:border-teal-500/50 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200')}>
            {x.label}
          </button>
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={it.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3 }} className="mt-10 grid min-w-0 items-center gap-8 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="text-2xl font-bold text-slate-900 dark:text-white md:text-3xl">{it.title}</h3>
            <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">{it.text}</p>
            <div className="mt-6 min-w-0 rounded-3xl border border-slate-200 bg-[#F8FAFC] p-5 dark:border-white/10 dark:bg-[#0b0b0e]">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">Example conversation</p>
              <ul className="mt-4 space-y-3">
                {it.lines.map(([who, line], i) => (
                  <li key={i} className={cn('flex min-w-0', who === 'Agent' ? 'justify-start' : 'justify-end')}>
                    <span className={cn('max-w-[88%] rounded-2xl px-4 py-2 text-sm leading-relaxed', who === 'Agent' ? 'bg-teal-600 text-white' : 'bg-white text-slate-800 shadow-sm dark:bg-white/10 dark:text-slate-100')}>
                      <span className="mr-2 text-[11px] font-bold uppercase opacity-70">{who}</span>{line}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300"><Webhook className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{it.outcome}</p>
            </div>
            {it.page ? (
              <Link to={it.page} onClick={() => trackCtaClick('otovoice_industry_' + it.id, '/')} className="mt-6 inline-flex items-center gap-1.5 text-sm font-bold text-teal-700 hover:text-teal-600 dark:text-teal-300">
                Learn more about {it.label} <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            ) : null}
          </div>
          <div className="min-w-0">
            <BrowserMockup src={A + it.shot + '.webp'} url={it.url} alt={it.alt} width={1800} height={1125} />
          </div>
        </motion.div>
      </AnimatePresence>
      <div className="mt-10 flex min-w-0 flex-wrap justify-center gap-3">
        {USE_CASE_PAGES.map((p) => (
          <Link key={p.to} to={p.to} className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:border-teal-500/50 hover:text-teal-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200">{p.label}</Link>
        ))}
      </div>
    </Section>
  );
}

function Showcase() {
  const shots = [
    ['overview', 'otodial.com/otovoice', 'OTO Voice overview dashboard'],
    ['agents', 'otodial.com/otovoice/agents', 'OTO Voice agents builder'],
    ['testlab-chat', 'otodial.com/otovoice/test-lab', 'OTO Voice Test Lab text chat'],
    ['connectors', 'otodial.com/otovoice/connectors', 'OTO Voice connectors and AI providers'],
  ];
  return (
    <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="Inside the app" title="Real screens from OTO Voice" sub="Captured from a working OTO Voice account." />
      <div className="mt-12 grid min-w-0 gap-6 md:grid-cols-2">
        {shots.map(([f, url, alt], i) => (
          <motion.div key={f} custom={i % 2} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
            <BrowserMockup src={A + f + '.webp'} url={url} alt={alt} width={f.startsWith('testlab') ? 1440 : 1800} height={f.startsWith('testlab') ? 900 : 1125} />
            <p className="mt-3 text-center text-sm text-slate-600 dark:text-slate-300">{alt}</p>
          </motion.div>
        ))}
      </div>
    </Section>
  );
}

function Pricing() {
  return (
    <Section id="pricing">
      <Heading eyebrow="Pricing" title="Transparent OTO Voice pricing" sub="Pay as you go, or pick a monthly plan. OTO Voice and OTO DIAL are billed separately." />
      <div className="mt-12 grid min-w-0 gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {PLANS.map((p, i) => (
          <motion.div key={p.name} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('flex min-w-0 flex-col rounded-3xl border p-6', p.featured ? 'border-teal-500/50 bg-teal-500/5 shadow-xl shadow-teal-600/10' : 'border-slate-200 bg-white dark:border-white/10 dark:bg-[#111114]')}>
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">{p.name}</h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{p.note}</p>
            <p className="mt-5 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white">{p.price}<span className="text-base font-semibold text-slate-500">{p.unit}</span></p>
            <ul className="mt-5 flex-1 space-y-2.5">
              {p.items.map((t) => <li key={t} className="flex gap-2 text-sm text-slate-700 dark:text-slate-200"><Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{t}</li>)}
            </ul>
            <Link to="/signup?product=otovoice" onClick={() => { rememberAttribution('otovoice'); trackCtaClick('otovoice_pricing_' + p.name.toLowerCase().replace(/\s+/g, '_'), '/'); }} className={cn('mt-6 inline-flex items-center justify-center rounded-2xl px-5 py-3 text-sm font-bold', p.featured ? 'bg-teal-600 text-white hover:bg-teal-500' : 'border border-slate-300 text-slate-900 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5')}>
              Get started
            </Link>
          </motion.div>
        ))}
      </div>
      <div className="mt-8 min-w-0">
        <BrowserMockup src={A + 'billing.webp'} url="otodial.com/otovoice/billing" alt="OTO Voice billing and plans page" width={1800} height={1125} className="mx-auto max-w-4xl" />
      </div>
    </Section>
  );
}

function CompareTable() {
  const voice = COMPARISONS.filter((c) => comparisonCategory(c) === 'voice');
  return (
    <Section id="compare" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="Compare" title="How OTO Voice compares with other AI voice agents" sub="A quick overview. Open a comparison for vendor-by-vendor details, as of Jan 2027." />
      <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="mt-10 min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#111114]">
        <table className="w-full table-fixed text-left text-xs sm:text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-white/5">
              <th scope="col" className="w-[30%] px-3 py-3 font-semibold text-slate-600 dark:text-slate-300 sm:px-5">Feature</th>
              <th scope="col" className="px-3 py-3 font-semibold text-teal-700 dark:text-teal-300 sm:px-5">OTO Voice</th>
              <th scope="col" className="px-3 py-3 font-semibold text-slate-600 dark:text-slate-300 sm:px-5">Other AI voice platforms</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-white/5">
            {COMPARE_ROWS.map((r) => (
              <tr key={r[0]}>
                <th scope="row" className="break-words px-3 py-3 font-medium text-slate-800 dark:text-slate-100 sm:px-5">{r[0]}</th>
                <td className="break-words px-3 py-3 text-slate-800 dark:text-slate-100 sm:px-5">{r[1]}</td>
                <td className="break-words px-3 py-3 text-slate-600 dark:text-slate-300 sm:px-5">{r[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </motion.div>
      <div className="mt-8 flex min-w-0 flex-wrap justify-center gap-2">
        {voice.map((c) => (
          <Link key={c.path} to={c.path} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:border-teal-500/50 hover:text-teal-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200">{c.roundup ? c.name : 'OTO Voice vs ' + c.name}</Link>
        ))}
        <Link to="/compare" className="rounded-full bg-teal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-500">All comparisons</Link>
      </div>
    </Section>
  );
}

function DialerBand() {
  return (
    <Section id="otodial">
      <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="grid min-w-0 items-center gap-8 rounded-[32px] border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#111114] sm:p-10 lg:grid-cols-[1.2fr_1fr]">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-teal-700 dark:text-teal-300">OTO DIAL</p>
          <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white md:text-4xl">Need a human team phone line too?</h2>
          <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">OTO DIAL is a US business phone for people: global signup with no VPN, free call recordings and free post-call transcripts, concurrent lines, and an Android app.</p>
          <ul className="mt-5 grid min-w-0 gap-2 sm:grid-cols-2">
            {['Unlimited US/Canada calling', 'Basic $19.99/mo · Super $29.99/mo', 'Free recordings & post-call transcripts', 'Android APK download'].map((t) => (
              <li key={t} className="flex gap-2 text-sm text-slate-700 dark:text-slate-200"><Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{t}</li>
            ))}
          </ul>
          <Link to="/dialer" onClick={() => trackCtaClick('otodial_home_band', '/')} className="mt-7 inline-flex items-center gap-2 rounded-2xl bg-slate-900 px-6 py-3.5 text-base font-bold text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100">
            <Phone className="h-5 w-5" aria-hidden /> Explore OTO DIAL <ArrowRight className="h-5 w-5" aria-hidden />
          </Link>
        </div>
        <div className="min-w-0">
          <BrowserMockup src="/assets/dialer/web-recents-light.webp" srcDark="/assets/dialer/web-recents-dark.webp" url="otodial.com/recents" alt="OTO DIAL web dialer at otodial.com/recents" />
        </div>
      </motion.div>
    </Section>
  );
}

function StickyCtaBar() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const fn = () => {
      const nearBottom = window.innerHeight + window.scrollY > document.body.scrollHeight - 520;
      setShow(window.scrollY > 520 && !nearBottom);
    };
    fn();
    window.addEventListener('scroll', fn, { passive: true });
    return () => window.removeEventListener('scroll', fn);
  }, []);
  return (
    <div className={cn('fixed inset-x-0 bottom-0 z-40 w-full border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur transition-transform dark:border-white/10 dark:bg-[#09090B]/95 md:hidden', show ? 'translate-y-0' : 'translate-y-full')} aria-hidden={!show}>
      <div className="flex min-w-0 gap-2">
        <Link to="/signup?product=otovoice" tabIndex={show ? 0 : -1} onClick={() => { rememberAttribution('otovoice'); trackDemoStarted('homepage_sticky'); trackCtaClick('otovoice_sticky_demo', '/'); }} className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-3 py-3 text-sm font-bold text-white">
          <Mic className="h-4 w-4 shrink-0" aria-hidden /> <span className="truncate">Talk to an AI Agent</span>
        </Link>
        <a href="#pricing" tabIndex={show ? 0 : -1} className="inline-flex shrink-0 items-center justify-center rounded-xl border border-slate-300 px-4 py-3 text-sm font-bold text-slate-800 dark:border-white/15 dark:text-white">Plans</a>
      </div>
    </div>
  );
}

export default function HomeVoice() {
  useEffect(() => {
    rememberAttribution();
    trackPageView('/', 'OTO Voice — 24/7 AI voice receptionist & outbound calling platform');
  }, []);
  return (
    <div className="dl-root min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title="OTO Voice — 24/7 AI Voice Receptionist & Outbound Calling Platform | OTODIAL"
        description="OTO Voice is a 24/7 AI voice receptionist and outbound calling platform that answers calls, qualifies leads, books appointments and syncs CRMs. Pay as you go from $0.09/min, plans from $25/mo."
        canonical="https://otodial.com/"
        keywords={['AI voice receptionist', 'AI receptionist', 'AI outbound calling', 'AI phone agent', '24/7 answering service']}
        image="https://otodial.com/assets/otovoice/testlab.webp"
        jsonLd={[
          { '@context': 'https://schema.org', '@type': 'Organization', name: 'OTODIAL', url: 'https://otodial.com/', logo: 'https://otodial.com/logo.svg' },
          otoVoiceSoftwareLd(),
          faqLd(HOME_FAQ),
          breadcrumbLd([{ name: 'OTODIAL', path: '/' }]),
        ]}
      />
      <VoiceHeader />
      <main className="min-w-0">
        <Hero />
        <Bento />
        <Industries />
        <Showcase />
        <Pricing />
        <CompareTable />
        <DialerBand />
        <Faq items={HOME_FAQ} />
        <Section className="!py-16">
          <div className="min-w-0 rounded-3xl bg-gradient-to-br from-teal-600 to-emerald-600 px-6 py-12 text-center sm:px-12">
            <h2 className="text-3xl font-bold tracking-tight text-white md:text-4xl">Put an AI receptionist on your calls</h2>
            <p className="mx-auto mt-3 max-w-xl text-base text-teal-50">Start from a template, test it in your browser, then go live.</p>
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <Link to="/signup?product=otovoice" onClick={() => { rememberAttribution('otovoice'); trackCtaClick('otovoice_bottom_start_free', '/'); }} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-7 py-3.5 text-base font-semibold text-teal-700 hover:bg-teal-50">Get started <ArrowRight className="h-5 w-5" aria-hidden /></Link>
              <a href="#pricing" className="inline-flex items-center justify-center rounded-2xl border border-white/60 px-7 py-3.5 text-base font-semibold text-white hover:bg-white/10">See Plans</a>
            </div>
          </div>
        </Section>
      </main>
      <VoiceFooter />
      <StickyCtaBar />
    </div>
  );
}
