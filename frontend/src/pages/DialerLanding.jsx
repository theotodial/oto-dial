import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence, useScroll, useTransform, useReducedMotion } from 'framer-motion';
import {
  ArrowRight, Check, Globe, PhoneCall, Mic, FileText, Layers, Smartphone, Download,
  ShieldCheck, Users, MessageSquare, ChevronDown, Sparkles,
} from 'lucide-react';
import { BrowserMockup, PhoneMockup, PhoneCarousel } from '../components/dialer-landing/Mockups';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { RouteSeo, softwareApplicationLd, faqLd } from '../components/dialer-landing/Seo';
import { PLANS, DIALER_FAQ } from './dialerLandingContent';
import { cn } from '../lib/utils';
import { trackCtaClick, trackPageView } from '../utils/analytics';

const A = '/assets/dialer/';
export const VIEWPORT = { once: true, amount: 0.2 };

export const reveal = {
  hidden: { opacity: 0, y: 24 },
  show: (i = 0) => ({ opacity: 1, y: 0, transition: { duration: 0.6, delay: i * 0.09, ease: [0.22, 1, 0.36, 1] } }),
};

const FEED = [
  { id: 1, kind: 'call', title: 'Sarah Mitchell', meta: 'Outgoing call · 03:04', tag: 'Recorded' },
  { id: 2, kind: 'transcript', title: 'Transcript ready', meta: '“Tuesday afternoon could work for me.”', tag: 'Post-call' },
  { id: 3, kind: 'call', title: 'Daniel Carter', meta: 'Incoming call · 01:36', tag: 'Recorded' },
  { id: 4, kind: 'sms', title: 'Priya Shah', meta: '“Perfect, see you then.”', tag: 'SMS' },
];

function LiveFeed() {
  const reduce = useReducedMotion();
  const [start, setStart] = useState(0);
  useEffect(() => {
    if (reduce) return undefined;
    const t = setInterval(() => setStart((s) => (s + 1) % FEED.length), 2600);
    return () => clearInterval(t);
  }, [reduce]);
  const items = [0, 1, 2].map((k) => FEED[(start + k) % FEED.length]);
  const Icon = { call: PhoneCall, transcript: FileText, sms: MessageSquare };
  return (
    <div className="pointer-events-none absolute -left-3 bottom-6 z-20 hidden w-[270px] max-w-[80%] lg:block" aria-hidden>
      <div className="rounded-2xl border border-slate-200/80 bg-white/90 p-3 shadow-xl backdrop-blur-xl dark:border-white/10 dark:bg-[#111114]/90">
        <div className="mb-2 flex items-center gap-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-teal-500" /></span>
          Live activity
        </div>
        <ul className="space-y-1.5">
          <AnimatePresence initial={false} mode="popLayout">
            {items.map((it) => {
              const I = Icon[it.kind];
              return (
                <motion.li
                  key={it.id}
                  layout
                  initial={{ opacity: 0, y: 12, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -12, scale: 0.98 }}
                  transition={{ duration: 0.45, ease: 'easeOut' }}
                  className="flex items-center gap-2.5 rounded-xl bg-slate-50 px-2.5 py-2 dark:bg-white/5"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-500/10 text-teal-600 dark:text-teal-300"><I className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{it.title}</span>
                    <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{it.meta}</span>
                  </span>
                  <span className="shrink-0 rounded-md bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-white/10 dark:text-slate-300">{it.tag}</span>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      </div>
    </div>
  );
}

function HeroShowcase() {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end start'] });
  const yBrowser = useTransform(scrollYProgress, [0, 1], [30, -30]);
  const yPhone = useTransform(scrollYProgress, [0, 1], [70, -60]);
  return (
    <div ref={ref} className="relative mx-auto mt-12 w-full min-w-0 max-w-6xl overflow-x-clip px-1 pb-4 lg:mt-16 lg:pb-16">
      <motion.div custom={4} variants={reveal} initial="hidden" animate="show" style={reduce ? undefined : { y: yBrowser }} className="min-w-0 lg:pr-[14%]">
        <BrowserMockup
          priority
          src={A + 'web-recents-light.webp'}
          srcDark={A + 'web-recents-dark.webp'}
          url="otodial.com/recents"
          alt="OTO DIAL web dialer at otodial.com/recents showing call activity, a contact conversation and the dial pad"
        />
      </motion.div>
      <motion.div custom={5} variants={reveal} initial="hidden" animate="show" style={reduce ? undefined : { y: yPhone }} className="mt-8 min-w-0 lg:absolute lg:bottom-0 lg:right-0 lg:mt-0 lg:w-[26%]">
        <PhoneMockup priority src={A + 'app-dialer-light.webp'} srcDark={A + 'app-dialer-dark.webp'} alt="OTO DIAL Android app dialer with a US caller ID" />
      </motion.div>
      <LiveFeed />
    </div>
  );
}

export function Section({ id, className, children }) {
  return (
    <section id={id} className={cn('w-full min-w-0 overflow-x-clip px-4 py-16 sm:px-6 md:py-24', className)}>
      <div className="mx-auto w-full max-w-7xl min-w-0">{children}</div>
    </section>
  );
}

export function Heading({ eyebrow, title, sub, center = true }) {
  return (
    <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('min-w-0', center && 'mx-auto max-w-3xl text-center')}>
      {eyebrow ? <p className="text-sm font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">{eyebrow}</p> : null}
      <h2 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 dark:text-white md:text-4xl">{title}</h2>
      {sub ? <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">{sub}</p> : null}
    </motion.div>
  );
}

const SHOWCASE = [
  {
    key: 'calling', icon: PhoneCall, title: 'Browser calling with your US number',
    body: 'Place and receive calls from Chrome, Edge or Safari. Pick your caller ID, dial from the keypad, and keep every conversation in one activity feed.',
    url: 'otodial.com/recents', img: 'web-recents',
    points: ['No downloads or desk phones', 'US caller ID on every call', 'Call history, contacts and notes together'],
  },
  {
    key: 'recordings', icon: Mic, title: 'Free call recordings',
    body: 'Record calls on demand or turn on auto-record. Play recordings in the browser, download them, or auto-download every new recording to your device.',
    url: 'otodial.com/recordings', img: 'web-recordings',
    points: ['Included on Basic and Super', 'Auto-record and disclosure beep settings', 'Auto-download to your computer'],
  },
  {
    key: 'transcripts', icon: FileText, title: 'Free post-call transcripts',
    body: 'After a call ends, OTO DIAL turns the recording into a searchable transcript, so you can review what was said without replaying the audio.',
    url: 'otodial.com/transcripts', img: 'web-transcripts',
    points: ['Search by number, contact or text', 'Linked to the call recording', 'Included free on both plans'],
  },
  {
    key: 'sms', icon: MessageSquare, title: 'Shared inbox for calls and texts',
    body: 'Super includes 250 SMS segments per month, inbound and outbound. Keep texts and call history for each contact in one thread.',
    url: 'otodial.com/recents', img: 'web-inbox',
    points: ['One thread per contact', 'Inbound and outbound texts', 'Available on Super'],
  },
];

function Showcase() {
  const [active, setActive] = useState(0);
  const cur = SHOWCASE[active];
  return (
    <Section id="features" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="Product tour" title="Everything a small team needs to call the US" sub="Real screens from the OTO DIAL web app, captured from a demo account." />
      <div className="mt-10 grid min-w-0 gap-8 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] lg:items-center">
        <div className="flex min-w-0 flex-col gap-3" role="tablist" aria-label="Product tour">
          {SHOWCASE.map((s, i) => {
            const I = s.icon;
            const on = i === active;
            return (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setActive(i)}
                className={cn(
                  'min-w-0 rounded-2xl border p-4 text-left transition-all',
                  on
                    ? 'border-teal-500/60 bg-white shadow-md dark:border-teal-400/50 dark:bg-[#111114]'
                    : 'border-slate-200 bg-white/60 hover:bg-white dark:border-white/10 dark:bg-[#111114]/50 dark:hover:bg-[#111114]'
                )}
              >
                <span className="flex items-center gap-3">
                  <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', on ? 'bg-teal-600 text-white' : 'bg-teal-500/10 text-teal-600 dark:text-teal-300')}>
                    <I className="h-[18px] w-[18px]" aria-hidden />
                  </span>
                  <span className="text-base font-semibold text-slate-900 dark:text-white">{s.title}</span>
                </span>
                {on ? (
                  <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-3 block">
                    <span className="block text-sm leading-relaxed text-slate-600 dark:text-slate-300">{s.body}</span>
                    <span className="mt-3 flex flex-col gap-1.5">
                      {s.points.map((p) => (
                        <span key={p} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden /> {p}
                        </span>
                      ))}
                    </span>
                  </motion.span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div className="min-w-0">
          <AnimatePresence mode="wait">
            <motion.div key={cur.key} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }} transition={{ duration: 0.35 }}>
              <BrowserMockup src={A + cur.img + '-light.webp'} srcDark={A + cur.img + '-dark.webp'} url={cur.url} alt={cur.title + ' in the OTO DIAL web app (' + cur.url + ')'} />
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Section>
  );
}

const FEATURES = [
  { icon: Globe, title: 'Global signup, no VPN', body: 'Create your account and call US & Canadian numbers from anywhere with internet.' },
  { icon: PhoneCall, title: 'US numbers', body: 'Every plan includes a US number. Extra numbers are $3.99/mo.' },
  { icon: Mic, title: 'Free call recordings', body: 'Record calls and download them, at no extra cost.' },
  { icon: FileText, title: 'Free post-call transcripts', body: 'Searchable transcripts after your calls, included.' },
  { icon: Layers, title: 'Concurrent lines', body: 'Super gives 2 users and 2 concurrent lines, with hold and call waiting on the web.' },
  { icon: Users, title: 'Team seats', body: 'Add teammates to Super for $12/mo per seat, each with a concurrent line.' },
];

function ApkBlock() {
  const [rel, setRel] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      for (const u of ['/downloads/apk-release.json', '/apk-release.json']) {
        try {
          const r = await fetch(u, { cache: 'no-cache' });
          if (!r.ok) continue;
          const j = await r.json();
          if (j && j.version) { if (alive) setRel(j); return; }
        } catch { /* try next */ }
      }
    };
    load();
    return () => { alive = false; };
  }, []);
  const href = rel?.url || '/downloads/otodial-latest.apk';
  const sizeMb = rel?.size ? (rel.size / 1024 / 1024).toFixed(1) + ' MB' : null;
  return (
    <Section id="download">
      <div className="grid min-w-0 items-center gap-10 lg:grid-cols-2">
        <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
          <p className="text-sm font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">Mobile app</p>
          <h2 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 dark:text-white md:text-4xl">Take your US line with you on Android</h2>
          <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
            The OTO DIAL Android app uses the same account, numbers, call history and inbox as the web dialer.
          </p>
          <div className="mt-8 flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap">
            <a
              href={href}
              download
              onClick={() => trackCtaClick('download_apk', '/dialer', { version: rel?.version || 'latest' })}
              className="inline-flex min-w-0 items-center justify-center gap-2 rounded-2xl bg-teal-600 px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-teal-600/20 transition-colors hover:bg-teal-500"
            >
              <Download className="h-5 w-5" aria-hidden /> Download Latest APK
            </a>
            {['Google Play', 'App Store'].map((s) => (
              <button
                key={s}
                type="button"
                disabled
                aria-disabled="true"
                className="inline-flex cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-5 py-3.5 text-sm font-semibold text-slate-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-400"
              >
                <Smartphone className="h-5 w-5" aria-hidden />
                <span className="flex flex-col items-start leading-tight">
                  <span>{s}</span>
                  <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">Coming soon</span>
                </span>
              </button>
            ))}
          </div>
          <dl className="mt-6 grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#111114]">
              <dt className="text-xs text-slate-500 dark:text-slate-400">Version</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">{rel?.version ? 'v' + rel.version : 'Latest'}</dd>
            </div>
            <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#111114]">
              <dt className="text-xs text-slate-500 dark:text-slate-400">Updated</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">{rel?.date || '—'}</dd>
            </div>
            <div className="col-span-2 min-w-0 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#111114] sm:col-span-1">
              <dt className="text-xs text-slate-500 dark:text-slate-400">Size</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">{sizeMb || '—'}</dd>
            </div>
          </dl>
          {rel?.sha256 ? <p className="mt-3 break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">SHA-256: {rel.sha256}</p> : null}
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Android may ask you to allow installs from your browser. Only download the APK from otodial.com.</p>
        </motion.div>
        <motion.div variants={reveal} custom={1} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
          <PhoneCarousel>
          <PhoneMockup src={A + 'app-activity-light.webp'} srcDark={A + 'app-activity-dark.webp'} alt="OTO DIAL Android app activity screen with call history" />
          <PhoneMockup src={A + 'app-inbox-light.webp'} srcDark={A + 'app-inbox-dark.webp'} alt="OTO DIAL Android app inbox with message threads" className="md:-translate-y-4" />
          </PhoneCarousel>
        </motion.div>
      </div>
    </Section>
  );
}

export function Pricing() {
  return (
    <Section id="pricing" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="Pricing" title="Simple plans with unlimited US/Canada calling" sub="Extra US numbers are $3.99/mo. Recordings and post-call transcripts are free on both plans." />
      <div className="mx-auto mt-10 grid w-full max-w-4xl min-w-0 gap-6 md:grid-cols-2">
        {PLANS.map((p, i) => (
          <motion.div
            key={p.name}
            custom={i}
            variants={reveal}
            initial="hidden"
            whileInView="show"
            viewport={VIEWPORT}
            className={cn('relative min-w-0 rounded-3xl border bg-white p-6 sm:p-8 dark:bg-[#111114]', p.popular ? 'border-teal-500/60 shadow-xl shadow-teal-600/10' : 'border-slate-200 dark:border-white/10')}
          >
            {p.popular ? <span className="absolute -top-3 right-6 rounded-full bg-teal-600 px-3 py-1 text-xs font-semibold text-white">Most popular</span> : null}
            <h3 className="text-xl font-bold text-slate-900 dark:text-white">{p.name}</h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{p.tagline}</p>
            <p className="mt-5 flex items-baseline gap-1">
              <span className="text-4xl font-bold tracking-tight text-slate-900 dark:text-white">${p.price}</span>
              <span className="text-sm text-slate-500 dark:text-slate-400">/mo</span>
            </p>
            <ul className="mt-6 space-y-2.5">
              {p.features.map((f) => (
                <li key={f} className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden /> {f}
                </li>
              ))}
            </ul>
            <Link
              to="/signup"
              onClick={() => trackCtaClick('pricing_' + p.name.toLowerCase(), '/dialer')}
              className={cn('mt-8 inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold transition-colors', p.popular ? 'bg-teal-600 text-white hover:bg-teal-500' : 'border border-slate-300 text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5')}
            >
              Get {p.name} <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </motion.div>
        ))}
      </div>
    </Section>
  );
}

function CompareTeaser() {
  const cards = [
    { to: '/compare/openphone', name: 'OpenPhone (Quo)', line: 'Quo charges per user, per month. OTO DIAL Super covers 2 users for $29.99/mo.', cta: 'Compare with OpenPhone' },
    { to: '/compare/ringcentral', name: 'RingCentral', line: 'RingEX Core is $30 per user/mo billed monthly. See concurrent lines pricing side by side.', cta: 'Compare with RingCentral' },
  ];
  return (
    <Section id="compare">
      <Heading eyebrow="Comparisons" title="See how OTO DIAL compares" sub="Straightforward pricing for small teams that call US and Canadian numbers." />
      <div className="mx-auto mt-10 grid w-full max-w-4xl min-w-0 gap-6 md:grid-cols-2">
        {cards.map((c, i) => (
          <motion.div key={c.to} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
            <Link to={c.to} onClick={() => trackCtaClick('compare_' + c.name, '/dialer')} className="group flex h-full min-w-0 flex-col rounded-3xl border border-slate-200 bg-white p-6 transition-all hover:-translate-y-0.5 hover:border-teal-500/50 hover:shadow-lg dark:border-white/10 dark:bg-[#111114]">
              <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">OTO DIAL vs</span>
              <span className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{c.name}</span>
              <span className="mt-3 flex-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{c.line}</span>
              <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-teal-700 dark:text-teal-300">{c.cta} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
            </Link>
          </motion.div>
        ))}
      </div>
    </Section>
  );
}

export function Faq({ items }) {
  const [open, setOpen] = useState(0);
  return (
    <Section id="faq" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="FAQ" title="Questions, answered" />
      <div className="mx-auto mt-10 w-full max-w-3xl min-w-0 divide-y divide-slate-200 rounded-3xl border border-slate-200 bg-white dark:divide-white/10 dark:border-white/10 dark:bg-[#111114]">
        {items.map((it, i) => {
          const on = open === i;
          return (
            <div key={it.q} className="min-w-0">
              <button type="button" onClick={() => setOpen(on ? -1 : i)} aria-expanded={on} className="flex w-full min-w-0 items-center justify-between gap-4 px-5 py-4 text-left sm:px-6">
                <span className="text-base font-semibold text-slate-900 dark:text-white">{it.q}</span>
                <ChevronDown className={cn('h-5 w-5 shrink-0 text-slate-400 transition-transform', on && 'rotate-180')} aria-hidden />
              </button>
              <AnimatePresence initial={false}>
                {on ? (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25 }} className="overflow-hidden">
                    <p className="px-5 pb-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300 sm:px-6">{it.a}</p>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

export default function DialerLanding() {
  useEffect(() => {
    trackPageView('/dialer', 'OTO DIAL — US business phone system');
  }, []);
  const title = 'OTO DIAL — US Business Phone System, No VPN | Unlimited US/Canada Calling';
  const description = 'OTO DIAL is a browser-based US business phone system with US numbers, unlimited US/Canada calling, free call recordings and free post-call transcripts. Sign up from anywhere, no VPN needed.';
  return (
    <div className="min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title={title}
        description={description}
        canonical="https://otodial.com/dialer"
        keywords={['US business phone system', 'browser dialer', 'no VPN US number', 'OpenPhone alternative', 'RingCentral alternative', 'free call transcripts', 'Android dialer APK']}
        jsonLd={[softwareApplicationLd(), faqLd(DIALER_FAQ)]}
      />
      <DialerHeader />
      <main className="min-w-0">
        <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-8 pt-12 sm:px-6 md:pt-20">
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-[520px] bg-[radial-gradient(60%_60%_at_50%_0%,rgba(20,184,166,0.16),transparent_70%)] dark:bg-[radial-gradient(60%_60%_at_50%_0%,rgba(20,184,166,0.18),transparent_70%)]" />
          <div className="relative mx-auto w-full max-w-7xl min-w-0 text-center">
            <motion.div custom={0} variants={reveal} initial="hidden" animate="show" className="inline-flex items-center gap-2 rounded-full border border-teal-500/30 bg-teal-500/10 px-3.5 py-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <Sparkles className="h-3.5 w-3.5" aria-hidden /> Global signup · No VPN needed
            </motion.div>
            <motion.h1 custom={1} variants={reveal} initial="hidden" animate="show" className="mx-auto mt-6 max-w-4xl text-4xl font-bold leading-[1.08] tracking-tight text-slate-900 dark:text-white sm:text-5xl md:text-6xl">
              Your US business phone system, <span className="bg-gradient-to-r from-teal-600 to-emerald-500 bg-clip-text text-transparent dark:from-teal-300 dark:to-emerald-300">in the browser</span>
            </motion.h1>
            <motion.p custom={2} variants={reveal} initial="hidden" animate="show" className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
              Get a US number, call US &amp; Canada with unlimited calling, and keep free call recordings and free post-call transcripts. From $19.99/mo.
            </motion.p>
            <motion.div custom={3} variants={reveal} initial="hidden" animate="show" className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
              <Link to="/signup" onClick={() => trackCtaClick('hero_get_started', '/dialer')} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-teal-600 px-7 py-3.5 text-base font-semibold text-white shadow-lg shadow-teal-600/25 transition-colors hover:bg-teal-500">
                Get started <ArrowRight className="h-5 w-5" aria-hidden />
              </Link>
              <a href="#download" onClick={() => trackCtaClick('hero_download_app', '/dialer')} className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-7 py-3.5 text-base font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-white/15 dark:bg-[#111114] dark:text-white dark:hover:bg-white/5">
                <Smartphone className="h-5 w-5" aria-hidden /> Get the Android app
              </a>
            </motion.div>
            <motion.ul custom={3.5} variants={reveal} initial="hidden" animate="show" className="mx-auto mt-8 flex max-w-3xl flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
              {['US numbers included', 'Unlimited US/Canada calling', 'Free call recordings', 'Free post-call transcripts', 'Concurrent lines on Super'].map((t) => (
                <li key={t} className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden /> {t}</li>
              ))}
            </motion.ul>
          </div>
          <HeroShowcase />
        </section>

        <Section className="!py-12 md:!py-16">
          <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f, i) => {
              const I = f.icon;
              return (
                <motion.div key={f.title} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-[#111114]">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-300"><I className="h-5 w-5" aria-hidden /></span>
                  <h3 className="mt-4 text-base font-semibold text-slate-900 dark:text-white">{f.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{f.body}</p>
                </motion.div>
              );
            })}
          </div>
        </Section>

        <Showcase />

        <Section>
          <div className="grid min-w-0 items-center gap-10 lg:grid-cols-2">
            <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="order-2 min-w-0 lg:order-1">
              <PhoneCarousel>
              <PhoneMockup src={A + 'app-dialer-light.webp'} srcDark={A + 'app-dialer-dark.webp'} alt="OTO DIAL Android app dial pad" />
              <PhoneMockup src={A + 'app-activity-light.webp'} srcDark={A + 'app-activity-dark.webp'} alt="OTO DIAL Android app recent activity" className="md:mt-8" />
              </PhoneCarousel>
            </motion.div>
            <motion.div variants={reveal} custom={1} initial="hidden" whileInView="show" viewport={VIEWPORT} className="order-1 min-w-0 lg:order-2">
              <p className="text-sm font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">Web + Android</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 dark:text-white md:text-4xl">The same line on desktop and mobile</h2>
              <p className="mt-4 text-base leading-relaxed text-slate-600 dark:text-slate-300">
                Sign in to the Android app with your OTO DIAL account to see the same US number, call history and inbox you use in the browser.
              </p>
              <ul className="mt-6 space-y-2.5">
                {['Same account and US number', 'Call history and contacts in sync', 'Record calls from the app', 'Direct APK download, no store needed'].map((p) => (
                  <li key={p} className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden /> {p}</li>
                ))}
              </ul>
            </motion.div>
          </div>
        </Section>

        <ApkBlock />
        <Pricing />
        <CompareTeaser />
        <Faq items={DIALER_FAQ} />

        <Section className="!py-16">
          <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="relative min-w-0 overflow-hidden rounded-3xl bg-gradient-to-br from-teal-600 via-teal-600 to-emerald-600 px-6 py-12 text-center sm:px-12">
            <h2 className="text-3xl font-bold tracking-tight text-white md:text-4xl">Start calling the US today</h2>
            <p className="mx-auto mt-3 max-w-xl text-base text-teal-50">Unlimited US/Canada calling, a US number, free recordings and free post-call transcripts.</p>
            <Link to="/signup" onClick={() => trackCtaClick('footer_cta_get_started', '/dialer')} className="mt-8 inline-flex items-center gap-2 rounded-2xl bg-white px-7 py-3.5 text-base font-semibold text-teal-700 shadow-lg transition-colors hover:bg-teal-50">
              Create your account <ArrowRight className="h-5 w-5" aria-hidden />
            </Link>
          </motion.div>
        </Section>
      </main>
      <DialerFooter />
    </div>
  );
}
