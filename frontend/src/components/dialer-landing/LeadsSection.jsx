import { motion, useReducedMotion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { ArrowRight, Upload, Users, BellRing, Check, Clock, PhoneCall, FileSpreadsheet } from 'lucide-react';
import { BrowserMockup, PhoneMockup } from './Mockups';
import { cn } from '../../lib/utils';
import { trackCtaClick } from '../../utils/analytics';

const A = '/assets/dialer/';
const VIEWPORT = { once: true, amount: 0.2 };
const reveal = {
  hidden: { opacity: 0, y: 28 },
  show: (i = 0) => ({ opacity: 1, y: 0, transition: { duration: 0.7, delay: i * 0.09, ease: [0.22, 1, 0.36, 1] } }),
};

function Section({ id, className, children }) {
  return (
    <section id={id} className={cn('relative w-full min-w-0 overflow-x-clip px-4 py-20 sm:px-6 md:py-28', className)}>
      <div className="mx-auto w-full max-w-7xl min-w-0">{children}</div>
    </section>
  );
}

function Heading({ eyebrow, title, sub }) {
  return (
    <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="mx-auto max-w-3xl text-center">
      <p className="inline-flex items-center gap-2 rounded-full border border-teal-600/20 bg-teal-500/10 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-teal-700 dark:border-teal-400/20 dark:text-teal-300">{eyebrow}</p>
      <h2 className="mt-5 text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white md:text-5xl">{title}</h2>
      <p className="mt-5 text-base leading-relaxed text-slate-600 dark:text-slate-300 md:text-lg">{sub}</p>
    </motion.div>
  );
}

const STEPS = [
  {
    n: '01',
    icon: Upload,
    title: 'Import',
    body: 'Upload a CSV or Excel (.xlsx) file, or paste a Google Sheets link. Columns are matched to lead fields automatically, and you can save a mapping to reuse next time. Duplicates are matched by phone number, and only US and Canada numbers are imported.',
    points: ['CSV, Excel or Google Sheets', 'Automatic column mapping', 'Duplicate and number checks'],
    img: 'import_mapping',
    alt: 'Importing leads into OTO DIAL with automatic column mapping at otodial.com/leads',
  },
  {
    n: '02',
    icon: Users,
    title: 'Assign',
    body: 'Give the list to one person, or split it evenly across your team in one click. Each teammate gets a "My leads" view with only their own leads.',
    points: ['Assign to one person', 'Split evenly across the team', '"My leads" view for each teammate'],
    img: 'import_assign',
    alt: 'Splitting imported leads evenly across a team in OTO DIAL at otodial.com/leads',
  },
  {
    n: '03',
    icon: BellRing,
    title: 'Call back on time',
    body: 'Schedule a callback in the lead’s own local time, worked out from the area code. Callbacks are sorted into Overdue, Due today and Upcoming, and an in-app reminder lets you call now or snooze.',
    points: ['Lead’s local time zone', 'Overdue, Due today, Upcoming', 'Reminders with Call now or Snooze'],
    img: 'callbacks',
    alt: 'OTO DIAL callbacks list with overdue and upcoming callbacks at otodial.com/leads',
  },
];

const EXTRAS = [
  [Clock, 'Local-time warnings', 'Before you call outside 8am–9pm in the lead’s local time, OTO DIAL warns you.'],
  [PhoneCall, 'One-click calling', 'Press Call on any lead to open it in the normal OTO DIAL dialer with your US caller ID.'],
  [FileSpreadsheet, 'Included on both plans', 'Leads and callbacks are part of Basic and Super, with unlimited US/Canada calling.'],
];

/** "Leads & callbacks" section for the /dialer landing page. Real screenshots of otodial.com/leads from a throwaway test account. */
export default function LeadsSection() {
  const reduce = useReducedMotion();
  return (
    <Section id="leads" className="bg-[#F8FAFC] dark:bg-[#0b0b0e]">
      <Heading
        eyebrow="Leads & callbacks"
        title="Import your leads. Never miss a callback."
        sub="Bring your lead lists into OTO DIAL from CSV, Excel or Google Sheets, split them across your team, and schedule callbacks in each lead’s local time. Included on Basic and Super."
      />

      {/* Hero visual: browser + phone */}
      <div className="relative mx-auto mt-14 w-full min-w-0 max-w-6xl lg:pb-16">
        <motion.div
          initial={reduce ? false : { opacity: 0, y: 40 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={VIEWPORT}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          className="dl-glow min-w-0 lg:pr-[22%]"
        >
          <BrowserMockup
            src={A + 'web-leads-leads_list-light.webp'}
            srcDark={A + 'web-leads-leads_list-dark.webp'}
            url="otodial.com/leads"
            alt="OTO DIAL Leads page at otodial.com/leads with imported leads, assigned teammates, local times and a callback reminder"
            width={2880}
            height={1800}
          />
        </motion.div>
        <motion.div
          initial={reduce ? false : { opacity: 0, y: 60 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={VIEWPORT}
          transition={{ duration: 0.9, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="mx-auto mt-8 w-full max-w-[260px] lg:absolute lg:bottom-0 lg:right-0 lg:mt-0 lg:w-[23%] lg:max-w-[270px]"
        >
          <PhoneMockup
            src={A + 'app-leads-callbacks-light.webp'}
            srcDark={A + 'app-leads-callbacks-dark.webp'}
            alt="OTO DIAL callbacks on a phone: overdue, due today and upcoming callbacks in each lead’s local time"
          />
        </motion.div>
      </div>

      {/* 3 steps */}
      <ol className="relative mt-16 grid min-w-0 gap-6 md:grid-cols-3">
        <span aria-hidden className="absolute left-[16%] right-[16%] top-7 hidden h-px bg-gradient-to-r from-teal-500/0 via-teal-500/40 to-teal-500/0 md:block" />
        {STEPS.map((s, i) => {
          const I = s.icon;
          return (
            <motion.li key={s.n} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="dl-card relative flex min-w-0 flex-col p-6">
              <div className="flex items-center gap-3">
                <span className="relative z-10 flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-500 to-emerald-500 text-white shadow-lg shadow-teal-500/25">
                  <I className="h-6 w-6" aria-hidden />
                </span>
                <span className="text-sm font-extrabold tracking-[0.2em] text-teal-700 dark:text-teal-300">STEP {s.n}</span>
              </div>
              <h3 className="mt-5 text-2xl font-bold text-slate-900 dark:text-white">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300 md:text-[15px]">{s.body}</p>
              <ul className="mt-4 space-y-2">
                {s.points.map((p) => (
                  <li key={p} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden /> {p}
                  </li>
                ))}
              </ul>
              <div className="relative mt-auto flex min-w-0 justify-center px-4 pt-7">
                <div aria-hidden className="absolute inset-x-6 bottom-0 top-10 rounded-full bg-gradient-to-br from-teal-400/20 to-indigo-500/20 blur-2xl" />
                <PhoneMockup
                  src={A + 'app-leads-' + s.img + '-light.webp'}
                  srcDark={A + 'app-leads-' + s.img + '-dark.webp'}
                  alt={s.alt.replace(' at otodial.com/leads', ' on a phone')}
                  className="relative !max-w-[250px]"
                />
              </div>
</motion.li>
          );
        })}
      </ol>

      <div className="mt-10 grid min-w-0 gap-4 md:grid-cols-3">
        {EXTRAS.map(([I, t, b], i) => (
          <motion.div key={t} custom={i} variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="flex min-w-0 items-start gap-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-[#111114]">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-500/10 text-teal-700 dark:text-teal-300"><I className="h-5 w-5" aria-hidden /></span>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">{t}</h3>
              <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{b}</p>
            </div>
          </motion.div>
        ))}
      </div>

      <motion.div variants={reveal} initial="hidden" whileInView="show" viewport={VIEWPORT} className="mt-10 flex justify-center">
        <Link to="/signup?product=otodial" onClick={() => trackCtaClick('leads_get_started', '/dialer')} className="dl-btn-primary inline-flex items-center gap-2 rounded-2xl px-6 py-3.5 text-base font-bold text-white">
          Start managing leads <ArrowRight className="h-5 w-5" aria-hidden />
        </Link>
      </motion.div>
    </Section>
  );
}
