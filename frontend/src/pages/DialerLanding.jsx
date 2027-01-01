import { useEffect, useId, useRef, useState } from 'react';
import { canonicalPath } from '../lib/canonicalPath';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence, useScroll, useTransform, useReducedMotion } from 'framer-motion';
import {
  ArrowRight, Check, Globe, PhoneCall, Mic, FileText, Layers, Smartphone, Download,
  Users, MessageSquare, ClipboardList, ChevronDown, Sparkles, PhoneIncoming, PhoneOutgoing,
  Pause, Grid3x3, Play, Search, Zap,
} from 'lucide-react';
import { BrowserMockup, PhoneMockup, PhoneCarousel } from '../components/dialer-landing/Mockups';
import LeadsSection from '../components/dialer-landing/LeadsSection';
import { DialerHeader, DialerFooter } from '../components/dialer-landing/DialerChrome';
import { COMPARISONS } from './compareCatalog';
import { RouteSeo, softwareApplicationLd, faqLd, breadcrumbLd } from '../components/dialer-landing/Seo';
import { PLANS, DIALER_FAQ } from './dialerLandingContent';
import { cn } from '../lib/utils';
import { trackCtaClick, trackPageView } from '../utils/analytics';
import '../components/dialer-landing/dialer-landing.css';

const A = '/assets/dialer/';
export const VIEWPORT = { once: true, amount: 0.2 };

export const reveal = {
  hidden: { opacity: 0, y: 28 },
  show: (i = 0) => ({ opacity: 1, y: 0, transition: { duration: 0.7, delay: i * 0.09, ease: [0.22, 1, 0.36, 1] } }),
};

export function Section({ id, className, children }) {
  return (
    <section id={id} className={cn('relative w-full min-w-0 overflow-x-clip px-4 py-20 sm:px-6 md:py-28', className)}>
      <div className="mx-auto w-full max-w-7xl min-w-0">{children}</div>
    </section>
  );
}

export function Heading({ eyebrow, title, sub, center = true }) {
  return (
    <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('min-w-0', center && 'mx-auto max-w-3xl text-center')}>
      {eyebrow ? (
        <p className="inline-flex items-center gap-2 rounded-full border border-teal-600/20 bg-teal-500/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-teal-700 dark:border-teal-400/20 dark:text-teal-300">{eyebrow}</p>
      ) : null}
      <h2 className="mt-5 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white md:text-5xl">{title}</h2>
      {sub ? <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">{sub}</p> : null}
    </motion.div>
  );
}

const FEED = [
  { id: 1, kind: 'out', title: 'Sarah Mitchell', meta: 'Outgoing · 03:04', tag: 'Recorded' },
  { id: 2, kind: 'transcript', title: 'Transcript ready', meta: '“Tuesday afternoon could work for me.”', tag: 'Post-call' },
  { id: 3, kind: 'in', title: 'Daniel Carter', meta: 'Incoming · 01:36', tag: 'Recorded' },
  { id: 4, kind: 'sms', title: 'Priya Shah', meta: '“Perfect, see you then.”', tag: 'SMS' },
];
const FEED_ICON = { out: PhoneOutgoing, in: PhoneIncoming, transcript: FileText, sms: MessageSquare };

function LiveFeed({ className }) {
  const reduce = useReducedMotion();
  const [start, setStart] = useState(0);
  useEffect(() => {
    if (reduce) return undefined;
    const t = setInterval(() => setStart((s) => (s + 1) % FEED.length), 2600);
    return () => clearInterval(t);
  }, [reduce]);
  const items = [0, 1, 2].map((k) => FEED[(start + k) % FEED.length]);
  return (
    <div className={cn('pointer-events-none z-20 w-[280px] max-w-full', className)} aria-hidden>
      <div className="dl-glass rounded-2xl p-3">
        <div className="mb-2 flex items-center gap-2 px-1 text-[11px] font-bold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400">
          <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-teal-500" /></span>
          Live activity
        </div>
        <ul className="space-y-1.5">
          <AnimatePresence initial={false} mode="popLayout">
            {items.map((it) => {
              const I = FEED_ICON[it.kind];
              return (
                <motion.li key={it.id} layout initial={{ opacity: 0, y: 14, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -14, scale: 0.97 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }} className="flex items-center gap-2.5 rounded-xl bg-white/70 px-2.5 py-2 dark:bg-white/5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-500/10 text-teal-600 dark:text-teal-300"><I className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{it.title}</span>
                    <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{it.meta}</span>
                  </span>
                  <span className="shrink-0 rounded-md bg-slate-900/5 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-300">{it.tag}</span>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      </div>
    </div>
  );
}

function TranscriptChip({ className }) {
  return (
    <motion.div initial={{ opacity: 0, y: 16, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: 0.9, duration: 0.7, ease: [0.22, 1, 0.36, 1] }} className={cn('pointer-events-none z-20 w-[250px] max-w-full', className)} aria-hidden>
      <div className="dl-glass rounded-2xl p-3.5">
        <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-teal-700 dark:text-teal-300">
          <Sparkles className="h-3.5 w-3.5" /> Free post-call transcript
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
          <span className="font-semibold">Sarah:</span> “That sounds interesting. Tuesday afternoon could work for me.”
        </p>
        <div className="mt-2.5 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400"><Play className="h-3 w-3" /> Recording · 03:04</div>
      </div>
    </motion.div>
  );
}

function HeroShowcase() {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end start'] });
  const yBrowser = useTransform(scrollYProgress, [0, 1], [40, -40]);
  const yPhone = useTransform(scrollYProgress, [0, 1], [90, -80]);
  const yFeed = useTransform(scrollYProgress, [0, 1], [20, -70]);
  return (
    <div ref={ref} className="relative mx-auto mt-14 w-full min-w-0 max-w-6xl px-1 pb-6 lg:mt-20 lg:pb-20">
      <div className="dl-glow min-w-0">
        <motion.div initial={{ opacity: 0, y: 60 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1, delay: 0.35, ease: [0.22, 1, 0.36, 1] }} style={reduce ? undefined : { y: yBrowser }} className="min-w-0 lg:pr-[15%]">
          <div className="rounded-[20px] bg-gradient-to-b from-white/80 to-white/20 p-1.5 shadow-[0_40px_120px_-40px_rgba(13,148,136,0.45)] ring-1 ring-slate-900/5 dark:from-white/10 dark:to-white/[0.02] dark:ring-white/10">
            <BrowserMockup priority src={A + 'web-recents-light.webp'} srcDark={A + 'web-recents-dark.webp'} url="otodial.com/recents" alt="OTO DIAL web dialer at otodial.com/recents showing call activity, a contact conversation and the dial pad" />
          </div>
        </motion.div>
      </div>
      <motion.div initial={{ opacity: 0, y: 80 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 1, delay: 0.6, ease: [0.22, 1, 0.36, 1] }} style={reduce ? undefined : { y: yPhone }} className="mx-auto mt-8 min-w-0 max-w-[320px] lg:absolute lg:bottom-0 lg:right-0 lg:mt-0 lg:w-[26%]">
        <PhoneMockup priority src={A + 'app-dialer-light.webp'} srcDark={A + 'app-dialer-dark.webp'} alt="OTO DIAL Android app v1.5.1 dialer with a US caller ID" />
      </motion.div>
      <motion.div style={reduce ? undefined : { y: yFeed }} className="absolute -left-6 bottom-24 hidden lg:block">
        <LiveFeed />
      </motion.div>
      <TranscriptChip className="absolute right-0 top-8 hidden xl:block" />
      <div className="mt-6 flex justify-center lg:hidden"><LiveFeed /></div>
    </div>
  );
}

const MARQUEE = [
  [Globe, 'Global signup · no VPN'],
  [PhoneCall, 'US numbers included'],
  [Zap, 'Unlimited US/Canada calling'],
  [Mic, 'Free call recordings'],
  [FileText, 'Free post-call transcripts'],
  [Layers, 'Concurrent lines on Super'],
  [MessageSquare, 'SMS on Super'],
  [Smartphone, 'Android app'],
  [Users, 'Team seats $12/mo'],
  [ClipboardList, 'Lead import & callbacks'],
];

function Marquee() {
  const row = [...MARQUEE, ...MARQUEE];
  return (
    <div className="relative w-full min-w-0 overflow-x-clip border-y border-slate-200/70 bg-white/60 py-5 dark:border-white/10 dark:bg-white/[0.02]">
      <div className="dl-marquee">
        <div className="dl-marquee-track">
          {row.map(([I, label], i) => (
            <span key={i} className="inline-flex shrink-0 items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm dark:border-white/10 dark:bg-[#111114] dark:text-slate-200">
              <I className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden /> {label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <section className="relative w-full min-w-0 overflow-x-clip px-4 pb-6 pt-14 sm:px-6 md:pt-24">
      <div className="dl-hero-bg" aria-hidden />
      <div className="relative mx-auto w-full max-w-7xl min-w-0 text-center">
        <motion.div custom={0} variants={reveal} initial="hidden" animate="show" className="dl-glass inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-semibold text-teal-800 dark:text-teal-200">
          <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-75" /><span className="relative inline-flex h-2 w-2 rounded-full bg-teal-500" /></span>
          Global signup · No VPN needed
        </motion.div>
        <motion.h1 custom={1} variants={reveal} initial="hidden" animate="show" className="dl-display mx-auto mt-7 max-w-5xl text-[44px] text-slate-950 dark:text-white sm:text-6xl md:text-7xl lg:text-[88px]">
          Your US business phone system, <span className="dl-grad-text">in the browser.</span>
        </motion.h1>
        <motion.p custom={2} variants={reveal} initial="hidden" animate="show" className="mx-auto mt-7 max-w-2xl text-lg leading-relaxed text-slate-600 dark:text-slate-300 md:text-xl">
          Get a US number, call US &amp; Canada with unlimited calling, and keep free call recordings and free post-call transcripts. From $19.99/mo.
        </motion.p>
        <motion.div custom={3} variants={reveal} initial="hidden" animate="show" className="mt-9 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
          <Link to="/signup?product=otodial" onClick={() => trackCtaClick('hero_get_started', '/dialer')} className="dl-btn-primary inline-flex items-center justify-center gap-2 rounded-2xl px-7 py-4 text-base font-bold text-white">
            Get started <ArrowRight className="h-5 w-5" aria-hidden />
          </Link>
          <a href="#download" className="dl-glass inline-flex items-center justify-center gap-2 rounded-2xl px-7 py-4 text-base font-bold text-slate-800 transition-transform hover:-translate-y-0.5 dark:text-white">
            <Smartphone className="h-5 w-5" aria-hidden /> Get the Android app
          </a>
        </motion.div>
        <motion.ul custom={4} variants={reveal} initial="hidden" animate="show" className="mx-auto mt-8 flex max-w-3xl flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm font-medium text-slate-600 dark:text-slate-300">
          {['US numbers included', 'Unlimited US/Canada calling', 'Free call recordings', 'Free post-call transcripts', 'Concurrent lines on Super'].map((t) => (
            <li key={t} className="inline-flex items-center gap-1.5"><Check className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden /> {t}</li>
          ))}
        </motion.ul>
        <HeroShowcase />
      </div>
    </section>
  );
}

function BentoTile({ className, icon: I, title, body, children, i = 0 }) {
  return (
    <motion.div custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('dl-card flex min-w-0 flex-col p-6 sm:p-7', className)}>
      {I ? (
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500/15 to-indigo-500/10 text-teal-700 ring-1 ring-teal-600/10 dark:text-teal-300"><I className="h-5 w-5" aria-hidden /></span>
      ) : null}
      <h3 className="mt-5 text-xl font-bold text-slate-900 dark:text-white">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300 md:text-[15px]">{body}</p>
      {children}
    </motion.div>
  );
}

function Bento() {
  return (
    <Section id="features">
      <Heading eyebrow="Features" title="Everything a small team needs to call the US" sub="One US business line for calls, recordings and transcripts — in the browser and on Android. SMS is available on the Super plan." />
      <div className="mt-14 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-6 md:gap-5">
        <BentoTile i={0} className="md:col-span-4" icon={PhoneCall} title="Browser calling with your US number" body="Place and receive calls from Chrome, Edge or Safari. Pick your caller ID, dial from the keypad, and keep every conversation in one activity feed.">
          <div className="relative mt-6 min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-white/10 md:-mb-16">
            <BrowserMockup src={A + 'web-recents-light.webp'} srcDark={A + 'web-recents-dark.webp'} url="otodial.com/recents" alt="OTO DIAL browser calling at otodial.com/recents" className="!rounded-2xl !border-0 !shadow-none" />
          </div>
        </BentoTile>
        <BentoTile i={1} className="md:col-span-2" icon={Globe} title="Global signup, no VPN" body="Create your account and call US & Canadian numbers from anywhere with internet.">
          <div className="mt-6 flex flex-wrap gap-2">
            {['Karachi', 'Istanbul', 'London', 'Dubai', 'Toronto', 'Lagos'].map((c) => (
              <span key={c} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">{c} → US</span>
            ))}
          </div>
          <div className="relative mt-8 flex items-center justify-center pb-2">
            <span className="dl-ring-pulse flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-teal-500 to-emerald-500 text-white shadow-lg shadow-teal-500/30"><Globe className="h-7 w-7" aria-hidden /></span>
          </div>
        </BentoTile>
        <BentoTile i={2} className="md:col-span-2" icon={Mic} title="Free call recordings" body="Record calls on demand or turn on auto-record. Play, download, or auto-download every new recording.">
          <div className="mt-6 flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-white/5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-600 text-white"><Play className="h-4 w-4" aria-hidden /></span>
            <span className="min-w-0 overflow-hidden text-teal-600 dark:text-teal-300"><span className="dl-wave">{[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((k) => <span key={k} style={{ animationDelay: (k % 5) * 0.12 + 's' }} />)}</span></span>
            <span className="ml-auto text-xs font-semibold tabular-nums text-slate-500 dark:text-slate-400">03:04</span>
          </div>
        </BentoTile>
        <BentoTile i={3} className="md:col-span-2" icon={FileText} title="Free post-call transcripts" body="After a call ends, the recording becomes a searchable, timestamped transcript.">
          <div className="mt-6 space-y-2">
            {[['00:00', 'Hi Sarah, this is Alex from Northwind Studio.'], ['00:30', 'Sure, go ahead. What is this about?'], ['01:32', 'Tuesday afternoon could work for me.']].map(([t, s], k) => (
              <motion.div key={t} initial={{ opacity: 0, x: -8 }} whileInView={{ opacity: 1, x: 0 }} viewport={VIEWPORT} transition={{ delay: 0.2 + k * 0.25 }} className="flex gap-3 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-white/5">
                <span className="shrink-0 font-mono text-slate-400">{t}</span><span className="text-slate-700 dark:text-slate-200">{s}</span>
              </motion.div>
            ))}
          </div>
        </BentoTile>
        <BentoTile i={4} className="md:col-span-2" icon={Layers} title="Concurrent lines" body="Super gives 2 users and 2 concurrent lines, with hold and call waiting on the web.">
          <div className="mt-6 grid grid-cols-2 gap-2">
            {[['Line 1', 'Sarah M.', true], ['Line 2', 'On hold', false]].map(([l, n, live]) => (
              <div key={l} className={cn('rounded-2xl border p-3', live ? 'border-teal-500/30 bg-teal-500/10' : 'border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-white/5')}>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">{l}</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">{live ? <PhoneCall className="h-3.5 w-3.5 text-teal-600" /> : <Pause className="h-3.5 w-3.5 text-slate-400" />}{n}</p>
              </div>
            ))}
          </div>
        </BentoTile>
        <BentoTile i={5} className="md:col-span-3" icon={Smartphone} title="US numbers" body="Every plan includes a US number. Extra numbers are $3.99/mo, so each brand, city or team can have its own line.">
          <div className="mt-6 flex flex-wrap gap-2">
            {['(415) 555-0100', '(212) 555-0100', '(312) 555-0100'].map((n, k) => (
              <span key={n} className={cn('rounded-xl px-3 py-2 font-mono text-sm font-semibold', k === 0 ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'border border-dashed border-slate-300 text-slate-500 dark:border-white/15 dark:text-slate-400')}>{n}</span>
            ))}
          </div>
        </BentoTile>
        <BentoTile i={6} className="md:col-span-3" icon={Users} title="Team seats" body="Add teammates to Super for $12/mo per seat, each with a concurrent line. Super also includes 250 SMS segments per month.">
          <div className="mt-6 flex flex-wrap items-center gap-y-2">
            <span className="flex -space-x-2">
              {[['AT', 'from-purple-500 to-fuchsia-500'], ['CM', 'from-sky-500 to-blue-600'], ['DK', 'from-orange-500 to-pink-500'], ['GL', 'from-rose-500 to-red-500'], ['+', 'from-teal-500 to-emerald-500']].map(([t, g]) => (
                <span key={t} className={cn('flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br text-xs font-bold text-white ring-2 ring-white dark:ring-[#111114]', g)}>{t}</span>
              ))}
            </span>
            <span className="ml-4 text-sm font-semibold text-slate-600 dark:text-slate-300">2 users included on Super</span>
          </div>
        </BentoTile>
        <BentoTile i={7} className="md:col-span-6" icon={ClipboardList} title="Leads & callbacks" body="Import leads from CSV, Excel or Google Sheets, split them across your team, and schedule callbacks in each lead's local time. Included on Basic and Super.">
          <div className="mt-5 flex flex-wrap gap-2">
            {['CSV, Excel & Google Sheets', 'Split evenly across the team', 'Overdue, Due today, Upcoming', 'Callback reminders', 'Local-time warnings'].map((t) => (
              <span key={t} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">{t}</span>
            ))}
          </div>
          <a href="#leads" className="mt-5 inline-flex items-center gap-1.5 text-sm font-bold text-teal-700 dark:text-teal-300">See how it works <ArrowRight className="h-4 w-4" aria-hidden /></a>
        </BentoTile>
      </div>
    </Section>
  );
}

const DEMO_LINES = [
  { t: '00:00', who: 'Alex', text: 'Hi Sarah, this is Alex from Northwind Studio. Do you have a quick minute?' },
  { t: '00:30', who: 'Sarah', text: 'Sure, go ahead. What is this about?' },
  { t: '01:01', who: 'Alex', text: 'We help design teams book more client calls. Would a short demo next week be useful?' },
  { t: '01:32', who: 'Sarah', text: 'That sounds interesting. Tuesday afternoon could work for me.' },
  { t: '02:02', who: 'Alex', text: 'Great, I will send a calendar invite for Tuesday at 2 PM. Thanks, Sarah!' },
  { t: '02:33', who: 'Sarah', text: 'Perfect, talk to you then.' },
];

function LiveDemo() {
  const reduce = useReducedMotion();
  const [step, setStep] = useState(reduce ? DEMO_LINES.length + 1 : 0);
  useEffect(() => {
    if (reduce) return undefined;
    const t = setInterval(() => setStep((s) => (s + 1) % (DEMO_LINES.length + 3)), 1500);
    return () => clearInterval(t);
  }, [reduce]);
  const talking = Math.min(step, DEMO_LINES.length);
  const ended = step > DEMO_LINES.length;
  const active = talking > 0 ? DEMO_LINES[talking - 1].who : 'Alex';
  const secs = Math.min(talking * 31, 184);
  const timer = String(Math.floor(secs / 60)).padStart(2, '0') + ':' + String(secs % 60).padStart(2, '0');
  return (
    <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/3 h-[420px] w-[720px] max-w-full -translate-x-1/2 rounded-full bg-teal-400/10 blur-3xl" />
      <Heading eyebrow="After every call" title="Talk. Hang up. Read the transcript." sub="Recordings and post-call transcripts are free on both plans. Here is how a call turns into a transcript you can search." />
      <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="mt-14 grid min-w-0 gap-5 lg:grid-cols-5">
        <div className="dl-card relative min-w-0 overflow-hidden !bg-[#0b0b14] p-6 text-white sm:p-8 lg:col-span-2">
          <div aria-hidden className="absolute inset-0 bg-[radial-gradient(60%_50%_at_50%_0%,rgba(99,102,241,0.35),transparent_70%),radial-gradient(60%_50%_at_50%_100%,rgba(20,184,166,0.25),transparent_70%)]" />
          <div className="relative flex flex-col items-center text-center">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white/80">
              <span className={cn('h-2 w-2 rounded-full', ended ? 'bg-slate-400' : 'bg-emerald-400')} /> {ended ? 'Call ended' : 'On call · recording'}
            </span>
            <div className="mt-8 flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-cyan-400 text-3xl font-extrabold shadow-[0_0_60px_rgba(56,189,248,0.45)]">SM</div>
            <p className="mt-5 text-2xl font-bold">Sarah Mitchell</p>
            <p className="mt-1 text-sm text-white/60">+1 (415) 555-0142 · Outbound</p>
            <p className="mt-4 rounded-full bg-white/10 px-3 py-1 font-mono text-sm tabular-nums">{ended ? '03:04' : timer}</p>
            <div className={cn('mt-6 text-teal-300 transition-opacity', ended && 'opacity-30')}>
              <span className="dl-wave !h-10">{Array.from({ length: 28 }).map((_, k) => <span key={k} style={{ animationDelay: (k % 7) * 0.09 + 's', width: 4 }} />)}</span>
            </div>
            <div className="mt-8 grid w-full max-w-[260px] grid-cols-3 gap-3 text-[11px] text-white/70">
              {[[Mic, 'Mute'], [Grid3x3, 'Keypad'], [Pause, 'Hold']].map(([I, l]) => (
                <div key={l} className="flex flex-col items-center gap-1.5"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10"><I className="h-4 w-4" /></span>{l}</div>
              ))}
            </div>
          </div>
        </div>
        <div className="dl-card min-w-0 p-5 sm:p-7 lg:col-span-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-500/10 text-teal-700 dark:text-teal-300"><FileText className="h-4 w-4" /></span>
              <div>
                <p className="text-sm font-bold text-slate-900 dark:text-white">Post-call transcript</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">otodial.com/transcripts</p>
              </div>
            </div>
            <span className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold', ended ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300')}>
              {ended ? <><Check className="h-3.5 w-3.5" /> Ready</> : 'Transcribing after the call…'}
            </span>
          </div>
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-400 dark:border-white/10 dark:bg-white/5">
            <Search className="h-4 w-4" /> Number, contact, or transcript text…
          </div>
          <ol className="mt-4 min-h-[340px] space-y-2.5">
            <AnimatePresence initial={false}>
              {DEMO_LINES.slice(0, talking).map((l) => (
                <motion.li key={l.t} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }} className={cn('flex min-w-0 gap-3 rounded-2xl px-3.5 py-2.5', l.who === 'Alex' ? 'bg-teal-500/[0.08]' : 'bg-slate-50 dark:bg-white/5')}>
                  <span className="shrink-0 pt-0.5 font-mono text-[11px] text-slate-400">{l.t}</span>
                  <span className="min-w-0 text-sm leading-relaxed text-slate-700 dark:text-slate-200"><span className={cn('font-bold', l.who === 'Alex' ? 'text-teal-700 dark:text-teal-300' : 'text-slate-900 dark:text-white')}>{l.who}: </span>{l.text}</span>
                </motion.li>
              ))}
            </AnimatePresence>
            {!ended ? (
              <li className="flex items-center gap-2 px-3.5 text-xs text-slate-400"><span className="flex gap-1">{[0, 1, 2].map((k) => <span key={k} className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-500" style={{ animationDelay: k * 0.15 + 's' }} />)}</span> {active} is speaking</li>
            ) : null}
          </ol>
        </div>
      </motion.div>
    </Section>
  );
}

const SHOWCASE = [
  { key: 'calling', icon: PhoneCall, title: 'Browser calling with your US number', body: 'Place and receive calls from Chrome, Edge or Safari. Pick your caller ID, dial from the keypad, and keep every conversation in one activity feed.', url: 'otodial.com/recents', img: 'web-recents', points: ['No downloads or desk phones', 'US caller ID on every call', 'Call history, contacts and notes together'] },
  { key: 'recordings', icon: Mic, title: 'Free call recordings', body: 'Record calls on demand or turn on auto-record. Play recordings in the browser, download them, or auto-download every new recording to your device.', url: 'otodial.com/recordings', img: 'web-recordings', points: ['Included on Basic and Super', 'Auto-record and disclosure beep settings', 'Auto-download to your computer'] },
  { key: 'transcripts', icon: FileText, title: 'Free post-call transcripts', body: 'After a call ends, OTO DIAL turns the recording into a searchable transcript, so you can review what was said without replaying the audio.', url: 'otodial.com/transcripts', img: 'web-transcripts', points: ['Search by number, contact or text', 'Linked to the call recording', 'Included free on both plans'] },
  { key: 'sms', icon: MessageSquare, title: 'Shared inbox for calls and texts', body: 'Super includes 250 SMS segments per month, inbound and outbound. Keep texts and call history for each contact in one thread.', url: 'otodial.com/recents', img: 'web-inbox', points: ['One thread per contact', 'Inbound and outbound texts', 'Available on Super'] },
];

function Showcase() {
  const [active, setActive] = useState(0);
  const cur = SHOWCASE[active];
  useEffect(() => {
    const t = setInterval(() => setActive((a) => (a + 1) % SHOWCASE.length), 6000);
    return () => clearInterval(t);
  }, [active]);
  return (
    <Section>
      <Heading eyebrow="Product tour" title="Real screens from the OTO DIAL web app" sub="Captured from a demo account. Switch between calling, recordings, transcripts and the inbox." />
      <div className="mt-12 grid min-w-0 gap-6 lg:grid-cols-12">
        <div className="flex min-w-0 gap-2 overflow-x-auto pb-1 lg:col-span-4 lg:flex-col lg:overflow-visible" role="tablist" aria-label="Product tour">
          {SHOWCASE.map((s, i) => {
            const I = s.icon;
            const on = i === active;
            return (
              <button key={s.key} type="button" role="tab" aria-selected={on} onClick={() => setActive(i)} className={cn('relative min-w-[230px] shrink-0 rounded-2xl border p-4 text-left transition-colors lg:min-w-0', on ? 'border-teal-500/40 bg-white shadow-lg shadow-teal-600/5 dark:bg-[#111114]' : 'border-slate-200 bg-white/50 hover:bg-white dark:border-white/10 dark:bg-white/[0.02] dark:hover:bg-white/5')}>
                <span className="flex items-center gap-3">
                  <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', on ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-white/5 dark:text-slate-300')}><I className="h-4 w-4" aria-hidden /></span>
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{s.title}</span>
                </span>
                <AnimatePresence initial={false}>
                  {on ? (
                    <motion.span initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="block overflow-hidden">
                      <span className="mt-3 block text-sm leading-relaxed text-slate-600 dark:text-slate-300">{s.body}</span>
                      <span className="mt-3 block space-y-1.5">
                        {s.points.map((p) => <span key={p} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200"><Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />{p}</span>)}
                      </span>
                    </motion.span>
                  ) : null}
                </AnimatePresence>
                {on ? <motion.span layoutId="tour-bar" className="absolute inset-y-3 left-0 hidden w-1 rounded-full bg-teal-500 lg:block" /> : null}
              </button>
            );
          })}
        </div>
        <div className="dl-glow min-w-0 lg:col-span-8">
          <AnimatePresence mode="wait">
            <motion.div key={cur.key} initial={{ opacity: 0, y: 16, scale: 0.985 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -10, scale: 0.99 }} transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }} className="min-w-0">
              <BrowserMockup src={A + cur.img + '-light.webp'} srcDark={A + cur.img + '-dark.webp'} url={cur.url} alt={cur.title + ' in the OTO DIAL web app (' + cur.url + ')'} />
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </Section>
  );
}

function AndroidSection() {
  return (
    <Section className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <div className="grid min-w-0 items-center gap-12 lg:grid-cols-2">
        <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="relative order-2 min-w-0 lg:order-1">
          <div aria-hidden className="absolute inset-x-10 inset-y-10 rounded-full bg-gradient-to-br from-indigo-500/25 to-teal-400/25 blur-3xl" />
          <PhoneCarousel desktopClassName="md:grid-cols-3 md:items-end" className="relative">
            <PhoneMockup src={A + 'app-activity-light.webp'} srcDark={A + 'app-activity-dark.webp'} alt="OTO DIAL Android app activity screen" className="md:translate-y-4" />
            <PhoneMockup src={A + 'app-incall-dark.webp'} alt="OTO DIAL Android app in-call screen" className="md:-translate-y-4" />
            <PhoneMockup src={A + 'app-inbox-light.webp'} srcDark={A + 'app-inbox-dark.webp'} alt="OTO DIAL Android app inbox" className="md:translate-y-4" />
          </PhoneCarousel>
        </motion.div>
        <motion.div variants={reveal} custom={1} initial="hidden" whileInView="show" viewport={VIEWPORT} className="order-1 min-w-0 lg:order-2">
          <p className="inline-flex rounded-full border border-teal-600/20 bg-teal-500/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-teal-700 dark:text-teal-300">Web + Android</p>
          <h2 className="mt-5 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white md:text-5xl">The same line on desktop and mobile</h2>
          <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">
            Sign in to the Android app with your OTO DIAL account to see the same US number, call history and inbox you use in the browser.
          </p>
          <ul className="mt-7 space-y-3">
            {['Same account and US number', 'Call history and contacts in sync', 'Record calls from the app', 'Calls ring even when the app is closed', 'Direct APK download, no store needed'].map((p) => (
              <li key={p} className="flex items-start gap-3 text-[15px] text-slate-700 dark:text-slate-200"><span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-500/15"><Check className="h-3.5 w-3.5 text-teal-700 dark:text-teal-300" aria-hidden /></span>{p}</li>
            ))}
          </ul>
        </motion.div>
      </div>
    </Section>
  );
}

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
      <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="relative min-w-0 overflow-hidden rounded-[32px] border border-slate-200 bg-white p-6 dark:border-white/10 dark:bg-[#0e0e12] sm:p-10 lg:p-14">
        <div aria-hidden className="pointer-events-none absolute -right-20 -top-24 h-80 w-80 rounded-full bg-indigo-500/15 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-24 -left-10 h-80 w-80 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="relative grid min-w-0 items-center gap-10 lg:grid-cols-2">
          <div className="min-w-0">
            <p className="inline-flex rounded-full border border-teal-600/20 bg-teal-500/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-teal-700 dark:text-teal-300">Mobile app</p>
            <h2 className="mt-5 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white md:text-5xl">Take your US line with you on Android</h2>
            <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">The OTO DIAL Android app uses the same account, numbers, call history and inbox as the web dialer.</p>
            <div className="mt-8 flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap">
              <a href={href} download onClick={() => trackCtaClick('download_apk', '/dialer', { version: rel?.version || 'latest' })} className="dl-btn-primary inline-flex min-w-0 items-center justify-center gap-2 rounded-2xl px-6 py-3.5 text-base font-bold text-white">
                <Download className="h-5 w-5" aria-hidden /> Download Latest APK
              </a>
              {['Google Play', 'App Store'].map((s) => (
                <button key={s} type="button" disabled aria-disabled="true" className="inline-flex cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-5 py-3 text-sm font-semibold text-slate-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-400">
                  <Smartphone className="h-5 w-5" aria-hidden />
                  <span className="flex flex-col items-start leading-tight"><span>{s}</span><span className="text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">Coming soon</span></span>
                </button>
              ))}
            </div>
            <dl className="mt-6 grid min-w-0 grid-cols-3 gap-3 text-sm">
              {[['Version', rel?.version ? 'v' + rel.version : 'Latest'], ['Updated', rel?.date || '—'], ['Size', sizeMb || '—']].map(([k, v]) => (
                <div key={k} className="dl-glass min-w-0 rounded-xl p-3">
                  <dt className="text-xs text-slate-500 dark:text-slate-400">{k}</dt>
                  <dd className="mt-0.5 font-bold text-slate-900 dark:text-white">{v}</dd>
                </div>
              ))}
            </dl>
            {rel?.sha256 ? <p className="mt-3 break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">SHA-256: {rel.sha256}</p> : null}
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Android may ask you to allow installs from your browser. Only download the APK from otodial.com.</p>
          </div>
          <PhoneCarousel>
            <PhoneMockup src={A + 'app-dialing-dark.webp'} alt="OTO DIAL Android app ringing an outbound call" className="md:translate-y-4" />
            <PhoneMockup src={A + 'app-welcome-light.webp'} srcDark={A + 'app-welcome-dark.webp'} alt="OTO DIAL Android app welcome screen" className="md:-translate-y-4" />
          </PhoneCarousel>
        </div>
      </motion.div>
    </Section>
  );
}

export function Pricing() {
  return (
    <Section id="pricing" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="Pricing" title="Simple plans with unlimited US/Canada calling" sub="Extra US numbers are $3.99/mo. Recordings and post-call transcripts are free on both plans." />
      <div className="mx-auto mt-14 grid w-full max-w-4xl min-w-0 gap-6 md:grid-cols-2">
        {PLANS.map((p, i) => (
          <motion.div key={p.name} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className={cn('relative min-w-0 rounded-[28px] p-[1.5px]', p.popular ? 'bg-gradient-to-br from-teal-400 via-emerald-400 to-indigo-400 shadow-[0_30px_80px_-30px_rgba(13,148,136,0.6)]' : 'bg-slate-200 dark:bg-white/10')}>
            {p.popular ? <span className="absolute -top-3.5 right-6 z-10 rounded-full bg-gradient-to-r from-teal-600 to-emerald-500 px-3 py-1 text-xs font-bold text-white shadow-lg">Most popular</span> : null}
            <div className="flex h-full min-w-0 flex-col rounded-[27px] bg-white p-7 dark:bg-[#111114] sm:p-8">
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">{p.name}</h3>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{p.tagline}</p>
              <p className="mt-6 flex items-end gap-1"><span className="text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white">{'$' + p.price}</span><span className="pb-1.5 text-sm text-slate-500 dark:text-slate-400">/mo</span></p>
              <ul className="mt-6 flex-1 space-y-3">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2.5 text-[15px] text-slate-700 dark:text-slate-200"><Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden /> {f}</li>
                ))}
              </ul>
              <Link to="/signup?product=otodial" onClick={() => trackCtaClick('pricing_' + p.name.toLowerCase(), '/dialer')} className={cn('mt-8 inline-flex items-center justify-center gap-2 rounded-2xl px-6 py-3.5 text-base font-bold', p.popular ? 'dl-btn-primary text-white' : 'border border-slate-300 text-slate-800 transition-colors hover:bg-slate-50 dark:border-white/15 dark:text-white dark:hover:bg-white/5')}>
                Get {p.name} <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>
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
      <div className="mx-auto mt-12 grid w-full max-w-5xl min-w-0 gap-6 md:grid-cols-2">
        {cards.map((c, i) => (
          <motion.div key={c.to} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="min-w-0">
            <Link to={canonicalPath(c.to)} className="dl-card group flex h-full min-w-0 flex-col p-7">
              <span className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">OTO DIAL vs</span>
              <span className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">{c.name}</span>
              <span className="mt-3 flex-1 text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">{c.line}</span>
              <span className="mt-6 inline-flex items-center gap-1.5 text-sm font-bold text-teal-700 dark:text-teal-300">{c.cta} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" aria-hidden /></span>
            </Link>
          </motion.div>
        ))}
      </div>
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        {COMPARISONS.filter((c) => c.slug !== 'openphone' && c.slug !== 'ringcentral').map((c) => (
          <Link key={c.path} to={canonicalPath(c.path)} className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:border-teal-500/50 hover:text-teal-700 dark:border-white/10 dark:bg-[#111114] dark:text-slate-200 dark:hover:text-teal-300">vs {c.name}</Link>
        ))}
      </div>
      <div className="mt-6 text-center">
        <Link to="/compare/" className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-700 hover:text-teal-700 dark:text-slate-200 dark:hover:text-teal-300">See all comparisons <ArrowRight className="h-4 w-4" aria-hidden /></Link>
      </div>
    </Section>
  );
}

export function Faq({ items }) {
  const [open, setOpen] = useState(0);
  const uid = useId();
  return (
    <Section id="faq" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading eyebrow="FAQ" title="Questions, answered" />
      <div className="mx-auto mt-12 w-full max-w-3xl min-w-0 space-y-3">
        {items.map((it, i) => {
          const on = open === i;
          const btnId = `${uid}-faq-btn-${i}`;
          const panelId = `${uid}-faq-panel-${i}`;
          return (
            <div key={it.q} className={cn('min-w-0 rounded-2xl border bg-white transition-colors dark:bg-[#111114]', on ? 'border-teal-500/40 shadow-lg shadow-teal-600/5' : 'border-slate-200 dark:border-white/10')}>
              <h3 className="m-0 text-base font-bold">
                <button type="button" id={btnId} onClick={() => setOpen(on ? -1 : i)} aria-expanded={on} aria-controls={panelId} className="flex w-full min-w-0 items-center justify-between gap-4 rounded-2xl px-5 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/60 sm:px-6">
                  <span className="text-base font-bold text-slate-900 dark:text-white">{it.q}</span>
                  <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors', on ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-500 dark:bg-white/5')}><ChevronDown className={cn('h-4 w-4 transition-transform duration-300', on && 'rotate-180')} aria-hidden /></span>
                </button>
              </h3>
              {/* Answers stay in the DOM (collapsed with CSS) so the prerendered HTML contains every answer. */}
              <div id={panelId} role="region" aria-labelledby={btnId} className={cn('grid transition-[grid-template-rows] duration-300 ease-out', on ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
                <div className="min-h-0 overflow-hidden">
                  <p className="px-5 pb-5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-300 sm:px-6">{it.a}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

export function CtaBand({ title = 'Start calling the US today', secondary }) {
  return (
    <Section className="!py-16">
      <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="relative min-w-0 overflow-hidden rounded-[32px] bg-[#070b0d] px-6 py-16 text-center sm:px-12">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(50%_70%_at_20%_0%,rgba(20,184,166,0.45),transparent_70%),radial-gradient(50%_70%_at_85%_100%,rgba(99,102,241,0.40),transparent_70%)]" />
        <div aria-hidden className="absolute inset-0 opacity-40 [background-image:linear-gradient(to_right,rgba(255,255,255,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.06)_1px,transparent_1px)] [background-size:44px_44px]" />
        <h2 className="relative text-4xl font-extrabold tracking-tight text-white md:text-5xl">{title}</h2>
        <p className="relative mx-auto mt-4 max-w-xl text-base text-slate-300 md:text-lg">Unlimited US/Canada calling, a US number, free recordings and free post-call transcripts.</p>
        <div className="relative mt-9 flex flex-col justify-center gap-3 sm:flex-row">
          <Link to="/signup?product=otodial" onClick={() => trackCtaClick('footer_cta_get_started', '/dialer')} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-white px-7 py-3.5 text-base font-bold text-slate-900 shadow-lg transition-transform hover:-translate-y-0.5">
            Create your account <ArrowRight className="h-5 w-5" aria-hidden />
          </Link>
          {secondary ? <Link to={canonicalPath(secondary.to)} className="inline-flex items-center justify-center rounded-2xl border border-white/30 px-7 py-3.5 text-base font-bold text-white hover:bg-white/10">{secondary.label}</Link> : null}
        </div>
      </motion.div>
    </Section>
  );
}

export default function DialerLanding() {
  useEffect(() => {
    trackPageView('/dialer', 'OTO DIAL — US business phone system in the browser');
  }, []);
  return (
    <div className="dl-root min-h-screen w-full min-w-0 overflow-x-clip bg-white text-slate-900 dark:bg-[#09090B] dark:text-white">
      <RouteSeo
        title="OTO DIAL — US Business Phone System in the Browser | Free Recordings & Transcripts"
        description="OTO DIAL is a browser-based US business phone system with a US number, unlimited US/Canada calling, lead import, a callback scheduler, free recordings and transcripts. From $19.99/mo."
        canonical="https://otodial.com/dialer"
        keywords={['US business phone system', 'browser calling', 'US virtual number', 'free call recording', 'free call transcripts', 'no VPN US number', 'lead management', 'callback scheduler', 'lead import dialer']}
        jsonLd={[
          breadcrumbLd([{ name: 'OTODIAL', path: '/' }, { name: 'OTO DIAL', path: '/dialer' }]),
          softwareApplicationLd(),
          faqLd(DIALER_FAQ),
        ]}
      />
      <DialerHeader />
      <main className="min-w-0">
        <Hero />
        <Marquee />
        <Bento />
        <LeadsSection />
        <LiveDemo />
        <Showcase />
        <AndroidSection />
        <ApkBlock />
        <Pricing />
        <CompareTeaser />
        <Faq items={DIALER_FAQ} />
        <CtaBand />
      </main>
      <DialerFooter />
    </div>
  );
}
