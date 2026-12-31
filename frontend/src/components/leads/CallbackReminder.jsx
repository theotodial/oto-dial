import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../../api';
import { fmtPhone, fmtRelative, toE164, confirmLocalHours } from './leadUtils';

const SEEN_KEY = 'otodial_cb_dismissed';
const readDismissed = () => {
  try {
    return JSON.parse(sessionStorage.getItem(SEEN_KEY) || '{}');
  } catch {
    return {};
  }
};

/** In-app reminder when a scheduled callback is due (polls once a minute; stops for accounts without a dialer plan). */
export default function CallbackReminder() {
  const navigate = useNavigate();
  const [due, setDue] = useState([]);
  const [dismissed, setDismissed] = useState(readDismissed);
  const notified = useRef(new Set());
  const stopped = useRef(false);

  useEffect(() => {
    let timer = null;
    let alive = true;
    const tick = async () => {
      if (stopped.current || document.hidden === undefined) return;
      const res = await API.get('/api/leads/callbacks/due');
      if (!alive) return;
      if (res?.status === 402 || res?.status === 403 || res?.status === 401) {
        stopped.current = true;
        return;
      }
      const list = res?.data?.success ? res.data.due || [] : [];
      setDue(list);
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
          for (const cb of list) {
            if (notified.current.has(cb._id)) continue;
            notified.current.add(cb._id);
            // eslint-disable-next-line no-new
            new Notification('Callback due', { body: `${cb.name || fmtPhone(cb.phoneNumber)}${cb.note ? ` · ${cb.note.slice(0, 80)}` : ''}`, tag: `cb-${cb._id}` });
          }
        }
      } catch {
        /* notifications unavailable */
      }
    };
    const first = setTimeout(tick, 4000);
    timer = setInterval(tick, 60000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  const visible = due.filter((cb) => dismissed[cb._id] !== cb.scheduledAt).slice(0, 2);
  if (!visible.length) return null;

  const dismiss = (cb) => {
    const next = { ...dismissed, [cb._id]: cb.scheduledAt };
    setDismissed(next);
    try {
      sessionStorage.setItem(SEEN_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const snooze = async (cb) => {
    dismiss(cb);
    await API.patch(`/api/leads/callbacks/${cb._id}`, { snoozeMinutes: 10 });
  };
  const call = (cb) => {
    if (!confirmLocalHours(cb.local, cb.name)) return;
    dismiss(cb);
    navigate('/recents', { state: { dial: toE164(cb.e164 || cb.phoneNumber), tab: 'dialer' } });
  };

  return (
    <div className="pointer-events-none fixed left-16 right-3 top-3 z-[54] flex flex-col gap-2 sm:left-auto sm:w-[22rem] lg:bottom-24 lg:right-5 lg:top-auto" aria-live="polite">
      {visible.map((cb) => (
        <div key={cb._id} className="pointer-events-auto rounded-2xl border border-indigo-200 bg-white p-4 shadow-xl dark:border-indigo-500/30 dark:bg-slate-800">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" /></svg>
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-300">Callback due {fmtRelative(cb.scheduledAt)}</p>
              <p className="truncate font-semibold text-gray-900 dark:text-white">{cb.name || fmtPhone(cb.phoneNumber)}</p>
              {cb.note && <p className="line-clamp-2 text-sm text-gray-600 dark:text-slate-300">{cb.note}</p>}
              {cb.local?.withinCallingHours === false && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">It's {cb.local.localTime} for the lead (outside 8am–9pm).</p>}
            </div>
            <button type="button" onClick={() => dismiss(cb)} aria-label="Dismiss" className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => call(cb)} className="flex-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">Call now</button>
            <button type="button" onClick={() => { dismiss(cb); navigate(cb.contactId ? `/leads?lead=${cb.contactId}` : '/leads?tab=callbacks'); }} className="flex-1 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">Open</button>
            <button type="button" onClick={() => snooze(cb)} className="rounded-lg px-2 py-1.5 text-xs font-semibold text-gray-500 hover:bg-gray-100 dark:text-slate-400 dark:hover:bg-slate-700">+10m</button>
          </div>
        </div>
      ))}
    </div>
  );
}
