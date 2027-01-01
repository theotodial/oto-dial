import { motion, useReducedMotion } from 'framer-motion';
import { Phone, Mic } from 'lucide-react';

const VIEWPORT = { once: true, amount: 0.2 };

function VoiceClipart({ active }) {
  const reduce = useReducedMotion();
  const bar = active ? '#14B8A6' : '#CBD5E1';
  const bars = [
    { x: 12, h: 12, y: 22 },
    { x: 20, h: 24, y: 16 },
    { x: 68, h: 24, y: 16 },
    { x: 76, h: 12, y: 22 },
  ];
  return (
    <svg viewBox="0 0 88 56" className="h-12 w-[4.5rem]" aria-hidden="true">
      <rect x="34" y="8" width="20" height="28" rx="10" fill={active ? '#0F766E' : '#64748B'} />
      <path d="M28 30c0 9 7 16 16 16s16-7 16-16" fill="none" stroke={active ? '#0F766E' : '#94A3B8'} strokeWidth="3" strokeLinecap="round" />
      <path d="M44 46v6" stroke={active ? '#0F766E' : '#94A3B8'} strokeWidth="3" strokeLinecap="round" />
      {bars.map((b, i) => (
        <motion.rect
          key={b.x}
          x={b.x}
          y={b.y}
          width="3"
          height={b.h}
          rx="1.5"
          fill={bar}
          animate={reduce || !active ? { scaleY: 1 } : { scaleY: [0.55, 1, 0.7, 1] }}
          transition={reduce || !active ? { duration: 0 } : { duration: 1.4, repeat: Infinity, delay: i * 0.12, ease: 'easeInOut' }}
          style={{ originY: 0.5 }}
        />
      ))}
    </svg>
  );
}

function DialClipart({ active }) {
  const reduce = useReducedMotion();
  return (
    <svg viewBox="0 0 88 56" className="h-12 w-[4.5rem]" aria-hidden="true">
      <motion.path
        d="M18 34c8-16 44-16 52 0"
        fill="none"
        stroke={active ? '#4F46E5' : '#94A3B8'}
        strokeWidth="3"
        strokeLinecap="round"
        animate={reduce || !active ? { opacity: 1 } : { opacity: [0.45, 1, 0.45] }}
        transition={reduce || !active ? { duration: 0 } : { duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
      />
      <rect x="14" y="30" width="16" height="14" rx="4" fill={active ? '#4F46E5' : '#64748B'} />
      <rect x="58" y="30" width="16" height="14" rx="4" fill={active ? '#4F46E5' : '#64748B'} />
      <motion.circle
        cx="44"
        cy="18"
        r="4"
        fill={active ? '#818CF8' : '#CBD5E1'}
        animate={reduce || !active ? { scale: 1 } : { scale: [1, 1.25, 1] }}
        transition={reduce || !active ? { duration: 0 } : { duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
        style={{ originX: '44px', originY: '18px' }}
      />
      <path d="M36 18h-6M58 18h-6" stroke={active ? '#A5B4FC' : '#E2E8F0'} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

const CARDS = [
  {
    id: 'otovoice',
    title: 'OTO Voice',
    role: 'AI Voice Receptionist & Outbound Agents',
    line: 'AI agents, transfers, follow-ups & CRM webhooks',
    Icon: Mic,
    Clipart: VoiceClipart,
  },
  {
    id: 'otodial',
    title: 'OTO DIAL',
    role: 'Cloud Team Phone System & Browser/Android Dialer',
    line: 'US numbers, no VPN, free transcripts & APK',
    Icon: Phone,
    Clipart: DialClipart,
  },
];

export default function ProductSelector({ value, onChange }) {
  const reduce = useReducedMotion();

  return (
    <motion.div
      className="mb-5 grid w-full min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"
      initial={reduce ? false : { opacity: 0, y: 12 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={VIEWPORT}
      transition={{ duration: reduce ? 0 : 0.35 }}
      role="radiogroup"
      aria-label="Choose a product"
    >
      {CARDS.map((card) => {
        const active = value === card.id;
        const Icon = card.Icon;
        const Clipart = card.Clipart;
        return (
          <motion.button
            key={card.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(card.id)}
            whileHover={reduce ? undefined : { y: -2 }}
            whileTap={reduce ? undefined : { scale: 0.99 }}
            className={`min-w-0 rounded-2xl border px-3.5 py-3 text-left transition-shadow ${
              active
                ? 'border-teal-600 bg-white shadow-[0_0_0_3px_rgba(13,148,136,0.18)] dark:border-teal-400 dark:bg-[#111114] dark:shadow-[0_0_0_3px_rgba(45,212,191,0.16)]'
                : 'border-[#E2E8F0] bg-[#F8FAFC] dark:border-[#27272A] dark:bg-[#111114]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <Clipart active={active} />
              <span className={`inline-flex h-8 w-8 items-center justify-center rounded-full ${active ? 'bg-teal-600 text-white' : 'bg-white text-slate-500 dark:bg-[#09090B] dark:text-zinc-300'}`}>
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <div className="mt-2 text-sm font-bold text-[#0F172A] dark:text-[#FAFAFA]">{card.title}</div>
            <div className="mt-0.5 text-xs font-medium text-slate-600 dark:text-zinc-300">{card.role}</div>
            <p className="mt-1 text-xs leading-snug text-slate-500 dark:text-zinc-400">{card.line}</p>
          </motion.button>
        );
      })}
    </motion.div>
  );
}
