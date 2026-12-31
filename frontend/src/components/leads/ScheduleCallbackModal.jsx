import { useEffect, useState } from 'react';
import API from '../../api';
import { TIMEZONES, browserTz, fmtPhone, inputCls, btnPrimary, btnGhost, tzLabel, wallNowIn, Chip, localTone } from './leadUtils';

/**
 * Schedule a callback for a lead (contactId) or any US/CA number (e.g. from call history).
 * The time is entered in the lead's local timezone (derived from the area code; editable).
 */
export default function ScheduleCallbackModal({ open, onClose, onSaved, contactId = null, phoneNumber = '', name = '', callId = null, assignees = null }) {
  const [tz, setTz] = useState('America/New_York');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [note, setNote] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [team, setTeam] = useState(assignees || []);
  const [local, setLocal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setNote('');
    let alive = true;
    (async () => {
      const [lt, as] = await Promise.all([
        API.get('/api/leads/local-time', { params: { phone: phoneNumber } }),
        assignees ? Promise.resolve(null) : API.get('/api/leads/assignees'),
      ]);
      if (!alive) return;
      const zone = lt?.data?.timezone || browserTz();
      setLocal(lt?.data?.success ? lt.data : null);
      setTz(zone);
      // Default: tomorrow 10:00 in the lead's time zone
      const t = wallNowIn(zone, 24 * 60);
      setDate(t.date);
      setTime('10:00');
      if (as?.data?.success) {
        setTeam(as.data.assignees || []);
        setAssignedTo(as.data.me || '');
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, phoneNumber, assignees]);

  if (!open) return null;

  const quick = (mins) => {
    const t = wallNowIn(tz, mins);
    setDate(t.date);
    setTime(t.time);
  };
  const hour = Number(String(time).split(':')[0]);
  const outside = Number.isFinite(hour) && (hour < 8 || hour >= 21);
  const zoneOptions = TIMEZONES.some(([z]) => z === tz) ? TIMEZONES : [[tz, tzLabel(tz)], ...TIMEZONES];

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const res = await API.post('/api/leads/callbacks', {
      contactId: contactId || undefined,
      phoneNumber: contactId ? undefined : phoneNumber,
      name: name || undefined,
      date,
      time,
      timezone: tz,
      note,
      callId: callId || undefined,
      assignedTo: assignedTo || undefined,
    });
    setBusy(false);
    if (res?.data?.success) {
      onSaved?.(res.data.callback);
      onClose?.();
    } else setError(res?.data?.error || res?.error || 'Could not schedule the callback.');
  };

  const lt = localTone(local);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="cb-title" onClick={() => !busy && onClose?.()}>
      <form onSubmit={save} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="cb-title" className="text-lg font-semibold text-gray-900 dark:text-white">Schedule callback</h3>
            <p className="mt-0.5 text-sm text-gray-500 dark:text-slate-400">{name ? `${name} · ` : ''}{fmtPhone(phoneNumber)}</p>
          </div>
          <Chip tone={lt.tone}>{lt.text}</Chip>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {[['In 1 hour', 60], ['In 3 hours', 180], ['Tomorrow', 24 * 60]].map(([l, m]) => (
            <button key={l} type="button" onClick={() => (m === 24 * 60 ? (quick(m), setTime('10:00')) : quick(m))} className="rounded-full border border-gray-200 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800">
              {l}
            </button>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="text-xs font-medium text-gray-600 dark:text-slate-300">
            Date
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} mt-1`} />
          </label>
          <label className="text-xs font-medium text-gray-600 dark:text-slate-300">
            Time (lead's local)
            <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} className={`${inputCls} mt-1`} />
          </label>
        </div>
        <label className="mt-3 block text-xs font-medium text-gray-600 dark:text-slate-300">
          Lead's time zone
          <select value={tz} onChange={(e) => setTz(e.target.value)} className={`${inputCls} mt-1`}>
            {zoneOptions.map(([z, l]) => (
              <option key={z} value={z}>{l} ({z})</option>
            ))}
          </select>
        </label>
        {outside && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">That's outside 8am–9pm for the lead. Consider a time inside their calling hours.</p>}
        {team.length > 1 && (
          <label className="mt-3 block text-xs font-medium text-gray-600 dark:text-slate-300">
            Remind
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} className={`${inputCls} mt-1`}>
              {team.map((a) => (
                <option key={a.id} value={a.id}>{a.name}{a.role === 'owner' ? ' (owner)' : ''}</option>
              ))}
            </select>
          </label>
        )}
        <label className="mt-3 block text-xs font-medium text-gray-600 dark:text-slate-300">
          Note
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} placeholder="What to follow up on" className={`${inputCls} mt-1 resize-none`} />
        </label>
        {error && <p className="mt-3 text-sm text-rose-600 dark:text-rose-400">{error}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} disabled={busy} className={btnGhost}>Cancel</button>
          <button type="submit" disabled={busy || !date || !time} className={btnPrimary}>{busy ? 'Saving…' : 'Schedule'}</button>
        </div>
      </form>
    </div>
  );
}
