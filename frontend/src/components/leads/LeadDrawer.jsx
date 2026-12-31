import { useCallback, useEffect, useState } from 'react';
import API from '../../api';
import { Chip, localTone, fmtPhone, fmtWhen, fmtRelative, inputCls, btnPrimary, btnGhost, TIMEZONES, tzLabel } from './leadUtils';

const fmtDur = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '0:00');

/** Side panel (bottom sheet on mobile) with a lead's details, last notes, last calls and callbacks. */
export default function LeadDrawer({ leadId, onClose, onCall, onSchedule, onChanged, refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    if (!leadId) return;
    const res = await API.get(`/api/leads/${leadId}`);
    if (res?.data?.success) {
      setData(res.data);
      const l = res.data.lead;
      setForm({ notes: l.notes, productInterest: l.productInterest, city: l.city, state: l.state, email: l.email, assignedTo: l.assignedTo || '', timezone: '' });
      setError('');
    } else setError(res?.data?.error || res?.error || 'Could not load the lead.');
  }, [leadId]);

  useEffect(() => {
    setData(null);
    setSaved(false);
    load();
  }, [load, refreshKey]);

  if (!leadId) return null;
  const lead = data?.lead;

  const save = async () => {
    setSaving(true);
    setSaved(false);
    const body = { notes: form.notes, productInterest: form.productInterest, city: form.city, state: form.state, email: form.email, assignedTo: form.assignedTo || null };
    if (form.timezone) body.timezone = form.timezone;
    const res = await API.patch(`/api/leads/${leadId}`, body);
    setSaving(false);
    if (res?.data?.success) {
      setSaved(true);
      setData((d) => ({ ...d, lead: res.data.lead }));
      onChanged?.(res.data.lead);
    } else setError(res?.data?.error || res?.error || 'Could not save.');
  };

  const markDone = async (cb) => {
    await API.patch(`/api/leads/callbacks/${cb._id}`, { status: 'done' });
    load();
    onChanged?.();
  };

  const lt = localTone(lead?.local);
  const custom = Object.entries(lead?.customFields || {});
  return (
    <div className="fixed inset-0 z-[55] flex justify-end bg-black/40" onClick={onClose} role="dialog" aria-modal="true" aria-label="Lead details">
      <div onClick={(e) => e.stopPropagation()} className="mt-auto flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:mt-0 sm:h-full sm:max-h-none sm:max-w-md sm:rounded-none dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-5 py-4 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="truncate text-lg font-semibold text-gray-900 dark:text-white">{lead?.name || 'Lead'}</h3>
            <p className="text-sm text-gray-500 dark:text-slate-400">{lead ? fmtPhone(lead.phoneNumber) : ''}</p>
            {lead && <Chip tone={lt.tone} className="mt-2">{lt.text}</Chip>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        {!lead && !error && <div className="p-6 text-sm text-gray-500">Loading…</div>}
        {error && !lead && <div className="p-6 text-sm text-rose-600">{error}</div>}
        {lead && (
          <div className="flex-1 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => onCall?.(lead)} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>
                Call
              </button>
              <button type="button" onClick={() => onSchedule?.(lead)} className={btnGhost}>Schedule callback</button>
            </div>

            <section className="mt-5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">Last calls</h4>
              {data.lastCalls.length === 0 ? (
                <p className="mt-2 text-sm text-gray-500 dark:text-slate-400">No calls yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 dark:divide-slate-800 dark:border-slate-700">
                  {data.lastCalls.map((c) => (
                    <li key={c._id} className="flex items-center justify-between px-3 py-2 text-sm">
                      <span className="text-gray-800 dark:text-slate-200">{c.direction === 'inbound' ? 'Incoming' : 'Outgoing'} · <span className="capitalize text-gray-500 dark:text-slate-400">{String(c.status || '').replace(/_/g, ' ')}</span></span>
                      <span className="text-xs text-gray-500 dark:text-slate-400">{fmtDur(c.durationSeconds)} · {fmtWhen(c.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="mt-5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">Callbacks</h4>
              {data.callbacks.length === 0 ? (
                <p className="mt-2 text-sm text-gray-500 dark:text-slate-400">None scheduled.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {data.callbacks.map((cb) => (
                    <li key={cb._id} className="rounded-xl border border-gray-200 px-3 py-2 dark:border-slate-700">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-gray-900 dark:text-white">{cb.scheduledLocal || fmtWhen(cb.scheduledAt)}</span>
                        {cb.status === 'pending' ? (
                          <button type="button" onClick={() => markDone(cb)} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-300">Mark done</button>
                        ) : (
                          <Chip tone="gray">{cb.status}</Chip>
                        )}
                      </div>
                      {cb.status === 'pending' && <p className="text-xs text-gray-500 dark:text-slate-400">{fmtRelative(cb.scheduledAt)}</p>}
                      {cb.note && <p className="mt-1 whitespace-pre-wrap text-sm text-gray-700 dark:text-slate-300">{cb.note}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="mt-5 space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">Details</h4>
              <label className="block text-xs font-medium text-gray-600 dark:text-slate-300">
                Notes
                <textarea rows={4} value={form.notes || ''} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className={`${inputCls} mt-1 resize-y`} />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="col-span-2 block text-xs font-medium text-gray-600 dark:text-slate-300">
                  Product interest
                  <input value={form.productInterest || ''} onChange={(e) => setForm((f) => ({ ...f, productInterest: e.target.value }))} className={`${inputCls} mt-1`} />
                </label>
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-300">
                  City
                  <input value={form.city || ''} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} className={`${inputCls} mt-1`} />
                </label>
                <label className="block text-xs font-medium text-gray-600 dark:text-slate-300">
                  State
                  <input value={form.state || ''} onChange={(e) => setForm((f) => ({ ...f, state: e.target.value }))} className={`${inputCls} mt-1`} />
                </label>
                <label className="col-span-2 block text-xs font-medium text-gray-600 dark:text-slate-300">
                  Email
                  <input type="email" value={form.email || ''} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} className={`${inputCls} mt-1`} />
                </label>
                {data.assignees.length > 1 && (
                  <label className="block text-xs font-medium text-gray-600 dark:text-slate-300">
                    Assigned to
                    <select value={form.assignedTo || ''} onChange={(e) => setForm((f) => ({ ...f, assignedTo: e.target.value }))} className={`${inputCls} mt-1`}>
                      <option value="">Unassigned</option>
                      {data.assignees.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className={`block text-xs font-medium text-gray-600 dark:text-slate-300 ${data.assignees.length > 1 ? '' : 'col-span-2'}`}>
                  Time zone
                  <select value={form.timezone || ''} onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))} className={`${inputCls} mt-1`}>
                    <option value="">{lead.local?.timezone ? `${tzLabel(lead.local.timezone)} (auto)` : 'Auto'}</option>
                    {TIMEZONES.map(([z, l]) => (
                      <option key={z} value={z}>{l}</option>
                    ))}
                  </select>
                </label>
              </div>
              {custom.length > 0 && (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-gray-50 p-3 text-sm dark:bg-slate-800/60">
                  {custom.map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="truncate text-xs text-gray-500 dark:text-slate-400">{k}</dt>
                      <dd className="truncate text-gray-900 dark:text-white">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {error && <p className="text-sm text-rose-600">{error}</p>}
              <div className="flex items-center gap-3 pb-2">
                <button type="button" onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Saving…' : 'Save'}</button>
                {saved && <span className="text-sm text-emerald-600 dark:text-emerald-400">Saved</span>}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
