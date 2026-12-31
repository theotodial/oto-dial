import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import API from '../api';
import ImportLeadsModal from '../components/leads/ImportLeadsModal';
import ScheduleCallbackModal from '../components/leads/ScheduleCallbackModal';
import LeadDrawer from '../components/leads/LeadDrawer';
import { Chip, localTone, fmtPhone, fmtRelative, fmtWhen, toE164, confirmLocalHours, inputCls, btnPrimary, btnGhost, browserTz } from '../components/leads/leadUtils';

const PhoneIcon = ({ className = 'h-4 w-4' }) => (
  <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>
);
const ClockIcon = ({ className = 'h-4 w-4' }) => (
  <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
);

function Card({ children, className = '' }) {
  return <div className={`rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800/60 ${className}`}>{children}</div>;
}

function EmptyState({ title, body, action }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
        <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
      </div>
      <h3 className="mt-4 text-base font-semibold text-gray-900 dark:text-white">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-gray-500 dark:text-slate-400">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

function CallbackRow({ cb, tone, onCall, onOpen, onDone, onSnooze, onDelete }) {
  const lt = localTone(cb.local);
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-semibold text-gray-900 dark:text-white">{cb.name || fmtPhone(cb.phoneNumber)}</span>
          {cb.name && <span className="text-sm text-gray-500 dark:text-slate-400">{fmtPhone(cb.phoneNumber)}</span>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
          <Chip tone={tone}><ClockIcon className="h-3 w-3" />{fmtRelative(cb.scheduledAt)} · {fmtWhen(cb.scheduledAt)}</Chip>
          <Chip tone={lt.tone}>Lead: {lt.text}</Chip>
          {cb.assignedToName && <span className="text-gray-500 dark:text-slate-400">{cb.assignedToName}</span>}
        </div>
        {cb.note && <p className="mt-1.5 line-clamp-2 text-sm text-gray-600 dark:text-slate-300">{cb.note}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => onCall(cb)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"><PhoneIcon className="h-3.5 w-3.5" />Call</button>
        {cb.contactId && <button type="button" onClick={() => onOpen(cb.contactId)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">Open lead</button>}
        <button type="button" onClick={() => onDone(cb)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">Done</button>
        <button type="button" onClick={() => onSnooze(cb)} className="rounded-lg px-2 py-1.5 text-xs font-semibold text-gray-500 hover:bg-gray-100 dark:text-slate-400 dark:hover:bg-slate-700" title="Remind me again in 15 minutes">+15m</button>
        <button type="button" onClick={() => onDelete(cb)} aria-label="Delete callback" className="rounded-lg p-1.5 text-gray-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10">
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
        </button>
      </div>
    </li>
  );
}

export default function Leads() {
  const navigate = useNavigate();
  const location = useLocation();
  const initialTab = new URLSearchParams(location.search).get('tab') === 'callbacks' ? 'callbacks' : 'leads';
  const [tab, setTab] = useState(initialTab);
  const [leads, setLeads] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [assignees, setAssignees] = useState([]);
  const [me, setMe] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState([]);
  const [importOpen, setImportOpen] = useState(false);
  const [drawerId, setDrawerId] = useState(null);
  const [drawerKey, setDrawerKey] = useState(0);
  const [schedule, setSchedule] = useState(null);
  const [cbScope, setCbScope] = useState('mine');
  const [cbs, setCbs] = useState({ overdue: [], today: [], upcoming: [], counts: { overdue: 0, today: 0, upcoming: 0 } });
  const [cbLoading, setCbLoading] = useState(true);
  const [notice, setNotice] = useState('');

  const loadLeads = useCallback(async () => {
    setLoading(true);
    const res = await API.get('/api/leads', { params: { q: q || undefined, assigned: filter, page, limit: 50 } });
    setLoading(false);
    if (res?.data?.success) {
      setLeads(res.data.leads);
      setPagination(res.data.pagination);
      setAssignees(res.data.assignees || []);
      setMe(res.data.me || '');
      setError('');
    } else setError(res?.data?.error || res?.error || 'Could not load leads.');
  }, [q, filter, page]);

  const loadCallbacks = useCallback(async () => {
    setCbLoading(true);
    const res = await API.get('/api/leads/callbacks', { params: { scope: cbScope, tz: browserTz() } });
    setCbLoading(false);
    if (res?.data?.success) setCbs(res.data);
  }, [cbScope]);

  useEffect(() => {
    const t = setTimeout(loadLeads, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [loadLeads, q]);
  useEffect(() => {
    loadCallbacks();
    const t = setInterval(loadCallbacks, 60000);
    return () => clearInterval(t);
  }, [loadCallbacks]);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('lead');
    if (id) setDrawerId(id);
    const t = new URLSearchParams(location.search).get('tab');
    if (t === 'callbacks' || t === 'leads') setTab(t);
  }, [location.search]);

  const callLead = (lead) => {
    const local = lead.local;
    if (!confirmLocalHours(local, lead.name)) return;
    navigate('/recents', { state: { dial: toE164(lead.e164 || lead.phoneNumber), tab: 'dialer' } });
  };

  const cbAction = async (cb, body, msg) => {
    const res = await API.patch(`/api/leads/callbacks/${cb._id}`, body);
    if (res?.data?.success) {
      setNotice(msg);
      setTimeout(() => setNotice(''), 2500);
    }
    loadCallbacks();
    loadLeads();
  };
  const cbDelete = async (cb) => {
    // eslint-disable-next-line no-alert
    if (!window.confirm('Delete this callback?')) return;
    await API.delete(`/api/leads/callbacks/${cb._id}`);
    loadCallbacks();
    loadLeads();
  };

  const bulkAssign = async (userId) => {
    if (!selected.length) return;
    const res = await API.patch('/api/leads/assign', { ids: selected, userId: userId || null });
    if (res?.data?.success) {
      setNotice(`${res.data.matched} lead${res.data.matched === 1 ? '' : 's'} ${userId ? 'assigned' : 'unassigned'}`);
      setTimeout(() => setNotice(''), 2500);
      setSelected([]);
      loadLeads();
    } else setError(res?.data?.error || res?.error || 'Could not assign.');
  };

  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allOnPage = leads.length > 0 && leads.every((l) => selected.includes(l._id));
  const dueCount = cbs.counts.overdue + cbs.counts.today;
  const showTeam = assignees.length > 1;

  const filterOptions = useMemo(() => {
    const o = [['all', 'All leads'], ['me', 'My leads'], ['unassigned', 'Unassigned']];
    if (showTeam) for (const a of assignees) if (a.id !== me) o.push([a.id, a.name]);
    return o;
  }, [assignees, me, showTeam]);

  return (
    <div className="min-h-full bg-gray-50 px-4 pb-24 pt-16 dark:bg-slate-900 sm:px-6 lg:px-8 lg:pb-8 lg:pt-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">OTO DIAL</p>
            <h1 className="mt-1 text-2xl font-bold text-gray-900 dark:text-white">Leads & callbacks</h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-slate-400">Import your lead lists, split them across your team and never miss a follow-up.</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => setImportOpen(true)} className={btnPrimary}>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1M16 8l-4-4m0 0L8 8m4-4v12" /></svg>
              Import leads
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-gray-200/60 p-1 dark:bg-slate-800 sm:inline-flex">
          {[['leads', `Leads${pagination.total ? ` · ${pagination.total.toLocaleString()}` : ''}`], ['callbacks', 'Callbacks']].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold sm:flex-none ${tab === k ? 'bg-white text-gray-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-gray-600 dark:text-slate-400'}`}>
              {l}
              {k === 'callbacks' && dueCount > 0 && <span className="rounded-full bg-rose-500 px-1.5 text-[11px] font-bold text-white">{dueCount}</span>}
            </button>
          ))}
        </div>

        {notice && <div className="rounded-xl bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300">{notice}</div>}
        {error && <div className="rounded-xl bg-rose-50 px-4 py-2.5 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{error}</div>}

        {tab === 'leads' && (
          <Card>
            <div className="flex flex-col gap-3 border-b border-gray-100 p-4 sm:flex-row sm:items-center dark:border-slate-700">
              <div className="relative flex-1">
                <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
                <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Search name, phone, product, city…" className={`${inputCls} pl-9`} />
              </div>
              <select value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }} className={`${inputCls} sm:w-48`} aria-label="Filter leads">
                {filterOptions.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
            {selected.length > 0 && showTeam && (
              <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 bg-indigo-50/60 px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-indigo-500/10">
                <span className="font-semibold text-indigo-800 dark:text-indigo-200">{selected.length} selected</span>
                <select defaultValue="" onChange={(e) => { if (e.target.value !== '') bulkAssign(e.target.value === '__none' ? null : e.target.value); e.target.value = ''; }} className="rounded-lg border border-indigo-200 bg-white px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-white" aria-label="Assign selected">
                  <option value="">Assign to…</option>
                  {assignees.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                  <option value="__none">Unassign</option>
                </select>
                <button type="button" onClick={() => setSelected([])} className="text-xs font-semibold text-indigo-700 hover:underline dark:text-indigo-300">Clear</button>
              </div>
            )}
            {loading && leads.length === 0 ? (
              <div className="flex justify-center py-14"><div className="h-7 w-7 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" /></div>
            ) : leads.length === 0 ? (
              <EmptyState
                title={q || filter !== 'all' ? 'No leads match' : 'No leads yet'}
                body={q || filter !== 'all' ? 'Try another search or filter.' : 'Import a CSV, Excel file or Google Sheet. Map your columns once, save the mapping, and reuse it next time.'}
                action={!q && filter === 'all' ? <button type="button" onClick={() => setImportOpen(true)} className={btnPrimary}>Import leads</button> : null}
              />
            ) : (
              <>
                <div className="hidden grid-cols-[2rem_1.6fr_1.2fr_1fr_1fr_1.1fr_auto] items-center gap-3 border-b border-gray-100 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500 lg:grid dark:border-slate-700 dark:text-slate-400">
                  <input type="checkbox" checked={allOnPage} onChange={() => setSelected(allOnPage ? [] : leads.map((l) => l._id))} aria-label="Select all" className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
                  <span>Lead</span><span>Product</span><span>Location</span><span>Assigned</span><span>Local time</span><span className="w-[9.5rem] text-right">Actions</span>
                </div>
                <ul className="divide-y divide-gray-100 dark:divide-slate-700/70">
                  {leads.map((l) => {
                    const lt = localTone(l.local);
                    return (
                      <li key={l._id} className="grid grid-cols-[2rem_1fr] gap-x-3 gap-y-2 px-4 py-3 hover:bg-gray-50/70 lg:grid-cols-[2rem_1.6fr_1.2fr_1fr_1fr_1.1fr_auto] lg:items-center dark:hover:bg-slate-700/30">
                        <input type="checkbox" checked={selected.includes(l._id)} onChange={() => toggle(l._id)} aria-label={`Select ${l.name}`} className="mt-1 h-4 w-4 rounded border-gray-300 text-indigo-600 lg:mt-0" />
                        <button type="button" onClick={() => setDrawerId(l._id)} className="min-w-0 text-left">
                          <div className="truncate font-semibold text-gray-900 hover:text-indigo-600 dark:text-white dark:hover:text-indigo-300">{l.name}</div>
                          <div className="text-sm text-gray-500 dark:text-slate-400">{fmtPhone(l.phoneNumber)}</div>
                          {l.nextCallbackAt && <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-300"><ClockIcon className="h-3 w-3" />Callback {fmtRelative(l.nextCallbackAt)}</div>}
                        </button>
                        <div className="col-start-2 flex flex-wrap items-center gap-2 text-sm lg:contents">
                          <span className="truncate text-gray-700 dark:text-slate-300">{l.productInterest || <span className="text-gray-400">—</span>}</span>
                          <span className="truncate text-gray-600 dark:text-slate-400">{[l.city, l.state].filter(Boolean).join(', ') || <span className="text-gray-400 lg:inline">—</span>}</span>
                          <span className="truncate text-gray-600 dark:text-slate-400">{l.assignedToName || <span className="text-gray-400">Unassigned</span>}</span>
                          <span><Chip tone={lt.tone}>{lt.text}</Chip></span>
                        </div>
                        <div className="col-start-2 flex items-center gap-1.5 lg:col-start-auto lg:w-[9.5rem] lg:justify-end">
                          <button type="button" onClick={() => callLead(l)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"><PhoneIcon className="h-3.5 w-3.5" />Call</button>
                          <button type="button" onClick={() => setSchedule({ contactId: l._id, phoneNumber: l.phoneNumber, name: l.name })} className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700" title="Schedule callback"><ClockIcon className="h-3.5 w-3.5" />Callback</button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {pagination.pages > 1 && (
                  <div className="flex items-center justify-between border-t border-gray-100 px-4 py-3 text-sm dark:border-slate-700">
                    <span className="text-gray-500 dark:text-slate-400">Page {pagination.page} of {pagination.pages}</span>
                    <div className="flex gap-2">
                      <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className={`${btnGhost} px-3 py-1.5`}>Previous</button>
                      <button type="button" disabled={page >= pagination.pages} onClick={() => setPage((p) => p + 1)} className={`${btnGhost} px-3 py-1.5`}>Next</button>
                    </div>
                  </div>
                )}
              </>
            )}
          </Card>
        )}

        {tab === 'callbacks' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-xl bg-gray-200/60 p-1 dark:bg-slate-800">
                {[['mine', 'Mine'], ['all', 'Whole team']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setCbScope(k)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${cbScope === k ? 'bg-white text-gray-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-gray-600 dark:text-slate-400'}`}>{l}</button>
                ))}
              </div>
              <p className="text-xs text-gray-500 dark:text-slate-400">Calling hours: 8am–9pm in each lead's local time.</p>
            </div>
            {[
              ['overdue', 'Overdue', 'red'],
              ['today', 'Due today', 'amber'],
              ['upcoming', 'Upcoming', 'indigo'],
            ].map(([k, title, tone]) => (
              <Card key={k}>
                <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3 dark:border-slate-700">
                  <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{title}</h2>
                  <Chip tone={cbs[k].length ? tone : 'gray'}>{cbs[k].length}</Chip>
                </div>
                {cbLoading && !cbs[k].length ? (
                  <p className="px-4 py-5 text-sm text-gray-500">Loading…</p>
                ) : cbs[k].length === 0 ? (
                  <p className="px-4 py-5 text-sm text-gray-500 dark:text-slate-400">{k === 'overdue' ? 'Nothing overdue. Nice.' : k === 'today' ? 'No callbacks due today.' : 'Schedule a callback from a lead or from your call history.'}</p>
                ) : (
                  <ul className="divide-y divide-gray-100 dark:divide-slate-700/70">
                    {cbs[k].map((cb) => (
                      <CallbackRow
                        key={cb._id}
                        cb={cb}
                        tone={tone}
                        onCall={(c) => callLead({ name: c.name, phoneNumber: c.phoneNumber, e164: c.e164, local: c.local })}
                        onOpen={(id) => setDrawerId(id)}
                        onDone={(c) => cbAction(c, { status: 'done' }, 'Callback marked done')}
                        onSnooze={(c) => cbAction(c, { snoozeMinutes: 15 }, 'Snoozed for 15 minutes')}
                        onDelete={cbDelete}
                      />
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>
        )}
      </div>

      <ImportLeadsModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          setPage(1);
          loadLeads();
        }}
      />
      <ScheduleCallbackModal
        open={Boolean(schedule)}
        onClose={() => setSchedule(null)}
        onSaved={() => {
          setNotice('Callback scheduled');
          setTimeout(() => setNotice(''), 2500);
          loadCallbacks();
          loadLeads();
          setDrawerKey((k) => k + 1);
        }}
        contactId={schedule?.contactId}
        phoneNumber={schedule?.phoneNumber || ''}
        name={schedule?.name || ''}
      />
      {drawerId && (
        <LeadDrawer
          leadId={drawerId}
          refreshKey={drawerKey}
          onClose={() => {
            setDrawerId(null);
            if (new URLSearchParams(location.search).get('lead')) navigate('/leads', { replace: true });
          }}
          onCall={callLead}
          onSchedule={(l) => setSchedule({ contactId: l._id, phoneNumber: l.phoneNumber, name: l.name })}
          onChanged={() => {
            loadLeads();
            loadCallbacks();
          }}
        />
      )}
    </div>
  );
}
