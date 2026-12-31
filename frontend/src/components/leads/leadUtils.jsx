export const fmtPhone = (raw) => {
  const d = String(raw || '').replace(/\D/g, '');
  const n = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  if (n.length === 10) return `+1 (${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`;
  return raw || '';
};

export const toE164 = (raw) => {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return raw || '';
};

export const TIMEZONES = [
  ['America/New_York', 'Eastern'],
  ['America/Chicago', 'Central'],
  ['America/Denver', 'Mountain'],
  ['America/Phoenix', 'Arizona'],
  ['America/Los_Angeles', 'Pacific'],
  ['America/Anchorage', 'Alaska'],
  ['Pacific/Honolulu', 'Hawaii'],
  ['America/Regina', 'Saskatchewan'],
  ['America/Halifax', 'Atlantic'],
  ['America/St_Johns', 'Newfoundland'],
];

export const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  } catch {
    return 'America/New_York';
  }
};

export const tzLabel = (tz) => {
  const hit = TIMEZONES.find(([z]) => z === tz);
  if (hit) return hit[1];
  return tz ? tz.split('/').pop().replace(/_/g, ' ') : 'Unknown';
};

/** YYYY-MM-DD + HH:mm "now + minutes" in a zone, for default form values. */
export function wallNowIn(tz, addMinutes = 0) {
  const d = new Date(Date.now() + addMinutes * 60000);
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(d)
        .filter((x) => x.type !== 'literal')
        .map((x) => [x.type, x.value])
    );
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch {
    return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
  }
}

export const fmtWhen = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

export const fmtRelative = (iso) => {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  const label = m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  if (label === 'now') return 'now';
  return diff < 0 ? `${label} ago` : `in ${label}`;
};

/** Local-time chip text + tone for a lead. */
export function localTone(local) {
  if (!local || local.withinCallingHours == null) return { tone: 'gray', text: 'Local time unknown' };
  return local.withinCallingHours
    ? { tone: 'green', text: local.localTime }
    : { tone: 'amber', text: `${local.localTime} · outside 8am–9pm` };
}

export const CHIP = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  gray: 'bg-gray-100 text-gray-600 ring-gray-500/10 dark:bg-slate-700/60 dark:text-slate-300 dark:ring-slate-500/30',
  red: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30',
  indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30',
};

export function Chip({ tone = 'gray', children, className = '' }) {
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${CHIP[tone]} ${className}`}>{children}</span>;
}

/** Ask before dialing outside the lead's 8am-9pm local window. Returns true to proceed. */
export function confirmLocalHours(local, name) {
  if (!local || local.withinCallingHours !== false) return true;
  // eslint-disable-next-line no-alert
  return window.confirm(`It's ${local.localTime} for ${name || 'this lead'}. Calling hours are 8am–9pm in the lead's local time. Call anyway?`);
}

export const inputCls =
  'w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-600 dark:bg-slate-700 dark:text-white';
export const btnPrimary =
  'inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50';
export const btnGhost =
  'inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-slate-600 dark:text-gray-200 dark:hover:bg-slate-700';
