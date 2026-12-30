import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../../api';

const pct = (r) => (r == null ? '—' : `${(Number(r) * 100).toFixed(1)}%`);
const when = (d) => (d ? new Date(d).toLocaleString() : '—');

/** Admin: OTO DIAL fair-use guardrails — short-duration-call (SDC) flags, pause/unpause, review. */
export default function AdminDialerGuardrails() {
  const navigate = useNavigate();
  const [data, setData] = useState({ users: [], rules: null });
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const res = await API.get('/api/admin/dialer-guardrails');
    if (res?.data?.success) setData({ users: res.data.users || [], rules: res.data.rules });
    else setMsg(res?.error || 'Failed to load guardrails');
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (userId, path, body = {}) => {
    setBusy(`${userId}:${path}`);
    const res = await API.post(`/api/admin/dialer-guardrails/users/${userId}/${path}`, body);
    setMsg(res?.data?.success ? 'Saved.' : res?.error || 'Action failed');
    setBusy('');
    load();
  };

  const sweep = async () => {
    setBusy('sweep');
    const res = await API.post('/api/admin/dialer-guardrails/sdc-sweep', {});
    setMsg(res?.data?.success ? `Sweep done: ${res.data.scanned ?? 0} checked, ${res.data.flagged ?? 0} flagged.` : res?.error || 'Sweep failed');
    setBusy('');
    load();
  };

  const r = data.rules;
  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Dialer guardrails</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {r ? `Short-duration calls: flag when > ${r.ratioThreshold * 100}% of ≥ ${r.minConnected} connected outbound calls in ${r.windowDays} days last ≤ ${r.shortSeconds}s.` : 'Loading rules…'}
          </p>
        </div>
        <button type="button" onClick={sweep} disabled={busy === 'sweep'} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
          {busy === 'sweep' ? 'Running…' : 'Run SDC sweep now'}
        </button>
      </div>
      {msg && <div className="rounded-lg bg-slate-100 px-4 py-2 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">{msg}</div>}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-900">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500 dark:bg-slate-800 dark:text-gray-400">
            <tr>
              <th className="px-4 py-3">User</th>
              <th className="px-4 py-3">SDC ratio</th>
              <th className="px-4 py-3">Short / connected</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Paused</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {loading && <tr><td className="px-4 py-6 text-gray-500" colSpan={6}>Loading…</td></tr>}
            {!loading && data.users.length === 0 && <tr><td className="px-4 py-6 text-gray-500" colSpan={6}>No flagged or paused accounts.</td></tr>}
            {data.users.map((u) => {
              const id = String(u.userId);
              const sdc = u.sdc || {};
              const paused = Boolean(u.paused);
              return (
                <tr key={id}>
                  <td className="px-4 py-3">
                    <button type="button" className="text-indigo-600 hover:underline" onClick={() => navigate(`/adminbobby/users/${id}`)}>{u.email || u.name || id}</button>
                  </td>
                  <td className="px-4 py-3 font-semibold">{pct(sdc.ratio)}</td>
                  <td className="px-4 py-3">{sdc.short ?? 0} / {sdc.connected ?? 0}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${sdc.status === 'flagged' ? 'bg-rose-100 text-rose-700' : 'bg-gray-100 text-gray-600'}`}>{sdc.status || 'ok'}</span>
                    {u.reviewedAt && <span className="ml-2 text-xs text-gray-500">reviewed {when(u.reviewedAt)}</span>}
                  </td>
                  <td className="px-4 py-3">{paused ? <span title={u.pausedReason || ''}>since {when(u.pausedAt)}</span> : 'No'}</td>
                  <td className="space-x-2 whitespace-nowrap px-4 py-3">
                    {paused ? (
                      <button type="button" disabled={Boolean(busy)} onClick={() => act(id, 'pause', { paused: false })} className="rounded-md border px-2.5 py-1 text-xs font-semibold">Unpause</button>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          const reason = window.prompt('Reason for pausing outbound calls?', 'High short-duration call ratio');
                          if (reason) act(id, 'pause', { paused: true, reason });
                        }}
                        className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white"
                      >
                        Pause outbound
                      </button>
                    )}
                    {sdc.status === 'flagged' && (
                      <button type="button" disabled={Boolean(busy)} onClick={() => act(id, 'review')} className="rounded-md border px-2.5 py-1 text-xs font-semibold">Mark reviewed</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
