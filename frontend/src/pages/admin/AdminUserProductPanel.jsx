import { useCallback, useEffect, useState } from 'react';
import API from '../../api';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'otodial', label: 'OTO DIAL' },
  { id: 'otovoice', label: 'OTO Voice' },
  { id: 'numbers', label: 'Numbers' },
  { id: 'audit', label: 'Audit Log' },
];

const QUICK = [15, 25, 50, 100];
const TRIALS = [7, 14, 30];

function pill(status) {
  const s = String(status || 'none').toLowerCase();
  const map = {
    active: 'bg-emerald-100 text-emerald-800',
    trial: 'bg-sky-100 text-sky-800',
    past_due: 'bg-amber-100 text-amber-800',
    suspended: 'bg-orange-100 text-orange-800',
    blocked: 'bg-rose-100 text-rose-800',
    cancelled: 'bg-gray-200 text-gray-700',
    canceled: 'bg-gray-200 text-gray-700',
    none: 'bg-gray-100 text-gray-600',
  };
  return map[s] || 'bg-slate-100 text-slate-700';
}

function StatusPills({ snap, product }) {
  const row = snap?.[product] || {};
  const items = [];
  if (row.status === 'active' || row.plan) items.push(['Active', 'active']);
  if (row.isAdminTrial) items.push(['Trial', 'trial']);
  if (row.autoRenew === false) items.push(['No Renew', 'cancelled']);
  if (row.status === 'past_due') items.push(['Past Due', 'past_due']);
  if (row.status === 'suspended' || row.suspended) items.push(['Suspended', 'suspended']);
  if (row.blocked) items.push(['Blocked', 'blocked']);
  if (!items.length) items.push(['Locked', 'none']);
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map(([label, key]) => (
        <span key={label} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${pill(key)}`}>{label}</span>
      ))}
    </div>
  );
}

export default function AdminUserProductPanel({ userId }) {
  const [tab, setTab] = useState('overview');
  const [snap, setSnap] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [trialDays, setTrialDays] = useState(7);
  const [dialerCustom, setDialerCustom] = useState('');
  const [voiceCustom, setVoiceCustom] = useState('');
  const [numberLimit, setNumberLimit] = useState(1);
  const [assignNumber, setAssignNumber] = useState('');

  const token = () => localStorage.getItem('adminToken');
  const headers = () => ({ Authorization: `Bearer ${token()}` });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await API.get(`/api/admin/products/${userId}`, { headers: headers() });
      if (res.error) throw new Error(res.error);
      setSnap(res.data);
    } catch (err) {
      setError(err?.response?.data?.error || err.message || 'Failed to load product controls');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => { load(); }, [load]);

  const run = async (path, body, label) => {
    if (String(reason).trim().length < 3) {
      setError('Enter a reason note before making this change.');
      return;
    }
    setBusy(label);
    setError('');
    try {
      const res = await API.post(`/api/admin/products/${userId}${path}`, { ...body, reason }, { headers: headers() });
      if (res.error || res.data?.success === false) throw new Error(res.error || res.data?.error || 'Action failed');
      setToast(label + ' saved');
      setConfirm(null);
      await load();
      window.setTimeout(() => setToast(''), 2500);
    } catch (err) {
      setError(err?.response?.data?.error || err.message || 'Action failed');
    } finally {
      setBusy('');
    }
  };

  const assignDialerNumber = async () => {
    if (String(reason).trim().length < 3) {
      setError('Enter a reason note before making this change.');
      return;
    }
    if (!String(assignNumber).trim()) {
      setError('Enter a phone number to assign.');
      return;
    }
    setBusy('Assign number');
    setError('');
    try {
      const res = await API.post('/api/admin/actions/telnyx/assign-number', {
        userId,
        phoneNumber: String(assignNumber).trim(),
        reason,
      }, { headers: headers() });
      if (res.error || res.data?.success === false) throw new Error(res.error || res.data?.error || 'Assign failed');
      setToast('Number assigned');
      setAssignNumber('');
      await load();
    } catch (err) {
      setError(err?.response?.data?.error || err.message || 'Assign failed');
    } finally {
      setBusy('');
    }
  };

  const ask = (label, path, body) => setConfirm({ label, path, body });

  if (loading && !snap) {
    return (
      <div className="animate-pulse rounded-2xl bg-white p-6 shadow dark:bg-slate-800">
        <div className="h-4 w-40 rounded bg-gray-200 dark:bg-slate-700" />
        <div className="mt-4 h-24 rounded bg-gray-100 dark:bg-slate-700" />
      </div>
    );
  }

  const dialer = snap?.otodial || {};
  const voice = snap?.otovoice || {};

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition-all dark:border-slate-700 dark:bg-slate-800">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Product controls</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">OTO DIAL and OTO Voice are billed separately. Either product can be granted even if the other is already active. Admin grants never charge the card.</p>
        </div>
        {toast && <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">{toast}</span>}
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-full px-3 py-1.5 text-sm font-medium transition ${tab === t.id ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-slate-700 dark:text-gray-200'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <label className="mb-4 block text-sm">
        <span className="text-gray-600 dark:text-gray-300">Reason note (required)</span>
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900 dark:text-white"
          placeholder="Why is this change being made?"
        />
      </label>

      {error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

      {tab === 'overview' && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-gray-200 p-4 dark:border-slate-700">
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-600">OTO DIAL Wallet: ${Number(dialer.walletUsd || 0).toFixed(2)}</p>
            <p className="mt-2 text-2xl font-semibold text-gray-900 dark:text-white">${Number(dialer.walletUsd || 0).toFixed(2)}</p>
            <p className="mt-1 text-sm text-gray-500">{dialer.plan || 'No plan'} · {dialer.status || 'locked'}</p>
            <div className="mt-2"><StatusPills snap={snap} product="otodial" /></div>
          </div>
          <div className="rounded-xl border border-gray-200 p-4 dark:border-slate-700">
            <p className="text-xs font-semibold uppercase tracking-wide text-sky-600">OTO Voice Wallet: ${Number(voice.balanceUsd || 0).toFixed(2)}</p>
            <p className="mt-2 text-2xl font-semibold text-gray-900 dark:text-white">${Number(voice.balanceUsd || 0).toFixed(2)}</p>
            <p className="mt-1 text-sm text-gray-500">{voice.plan || 'none'} · {voice.status || 'none'}</p>
            <div className="mt-2"><StatusPills snap={snap} product="otovoice" /></div>
          </div>
        </div>
      )}

      {tab === 'otodial' && (
        <div className="space-y-4">
          <p className="text-sm text-gray-500">OTO DIAL controls stay available even if this user already has OTO Voice.</p>
          <StatusPills snap={snap} product="otodial" />
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">OTO DIAL Wallet: ${Number(dialer.walletUsd || 0).toFixed(2)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!!busy} onClick={() => run('/otodial/plan', { planKey: 'basic', autoRenew: true }, 'Assign Basic')} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white hover:bg-indigo-700">Assign Basic $19.99</button>
            <button type="button" disabled={!!busy} onClick={() => run('/otodial/plan', { planKey: 'super', autoRenew: true }, 'Assign Super')} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white hover:bg-indigo-700">Assign Super $29.99</button>
            <button type="button" disabled={!!busy} onClick={() => run('/otodial/auto-renew', { autoRenew: true }, 'Renew on')} className="rounded-lg bg-gray-800 px-3 py-2 text-sm text-white">Renew</button>
            <button type="button" disabled={!!busy} onClick={() => run('/otodial/auto-renew', { autoRenew: false }, 'No Renew')} className="rounded-lg bg-gray-600 px-3 py-2 text-sm text-white">No Renew</button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {TRIALS.map((d) => (
              <button key={d} type="button" disabled={!!busy} onClick={() => { setTrialDays(d); run('/otodial/trial', { days: d, planKey: 'basic' }, `Grant ${d}-day trial`); }} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm text-white">{d} days</button>
            ))}
            <label className="text-sm">Custom days
              <input type="number" min="1" max="90" value={trialDays} onChange={(e) => setTrialDays(e.target.value)} className="ml-2 w-20 rounded border px-2 py-1 dark:bg-slate-900" />
            </label>
            <button type="button" disabled={!!busy} onClick={() => run('/otodial/trial', { days: Number(trialDays), planKey: 'basic' }, 'Grant trial')} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm text-white">Grant trial</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {QUICK.map((n) => (
              <button key={n} type="button" disabled={!!busy} onClick={() => ask(`Credit OTO DIAL wallet $${n}`, '/otodial/wallet', { amountUsd: n })} className="rounded-lg border px-3 py-2 text-sm hover:bg-gray-50 dark:hover:bg-slate-700">+${n}</button>
            ))}
            <input value={dialerCustom} onChange={(e) => setDialerCustom(e.target.value)} placeholder="Custom $" className="w-24 rounded border px-2 py-1 text-sm dark:bg-slate-900" />
            <button type="button" disabled={!!busy} onClick={() => ask('Credit custom OTO DIAL amount', '/otodial/wallet', { amountUsd: Number(dialerCustom) })} className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white">Credit</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => ask('Suspend OTO DIAL', '/otodial/access', { mode: 'suspend' })} className="rounded-lg bg-orange-600 px-3 py-2 text-sm text-white">Suspend</button>
            <button type="button" onClick={() => run('/otodial/access', { mode: 'unsuspend' }, 'Unsuspend dialer')} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm text-white">Unsuspend</button>
            <button type="button" onClick={() => ask('Block OTO DIAL', '/otodial/access', { mode: 'block' })} className="rounded-lg bg-rose-600 px-3 py-2 text-sm text-white">Block</button>
          </div>
        </div>
      )}

      {tab === 'otovoice' && (
        <div className="space-y-4">
          <p className="text-sm text-gray-500">OTO Voice controls stay available even if this user already has OTO DIAL Basic or Super.</p>
          <StatusPills snap={snap} product="otovoice" />
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">OTO Voice Wallet: ${Number(voice.balanceUsd || 0).toFixed(2)}</p>
          <div className="flex flex-wrap gap-2">
            {['payg', 'starter', 'pro', 'elite'].map((key) => (
              <button key={key} type="button" disabled={!!busy} onClick={() => run('/otovoice/plan', { planKey: key, autoRenew: true }, `Assign ${key}`)} className="rounded-lg bg-sky-600 px-3 py-2 text-sm text-white hover:bg-sky-700">{key === 'payg' ? 'PAYG' : key === 'starter' ? 'Starter $25' : key === 'pro' ? 'Pro $99.99' : 'Elite $299'}</button>
            ))}
            <button type="button" disabled={!!busy} onClick={() => run('/otovoice/auto-renew', { autoRenew: true }, 'Voice renew')} className="rounded-lg bg-gray-800 px-3 py-2 text-sm text-white">Renew</button>
            <button type="button" disabled={!!busy} onClick={() => run('/otovoice/auto-renew', { autoRenew: false }, 'Voice no renew')} className="rounded-lg bg-gray-600 px-3 py-2 text-sm text-white">No Renew</button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {TRIALS.map((d) => (
              <button key={d} type="button" disabled={!!busy} onClick={() => { setTrialDays(d); run('/otovoice/trial', { days: d, planKey: 'starter' }, `Voice ${d}-day trial`); }} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm text-white">{d} days</button>
            ))}
            <label className="text-sm">Custom days
              <input type="number" min="1" max="90" value={trialDays} onChange={(e) => setTrialDays(e.target.value)} className="ml-2 w-20 rounded border px-2 py-1 dark:bg-slate-900" />
            </label>
            <button type="button" disabled={!!busy} onClick={() => run('/otovoice/trial', { days: Number(trialDays), planKey: 'starter' }, 'Voice trial')} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm text-white">Grant trial</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {QUICK.map((n) => (
              <button key={n} type="button" disabled={!!busy} onClick={() => ask(`Credit OTO Voice wallet $${n}`, '/otovoice/wallet', { amountUsd: n })} className="rounded-lg border px-3 py-2 text-sm hover:bg-gray-50 dark:hover:bg-slate-700">+${n}</button>
            ))}
            <input value={voiceCustom} onChange={(e) => setVoiceCustom(e.target.value)} placeholder="Custom $" className="w-24 rounded border px-2 py-1 text-sm dark:bg-slate-900" />
            <button type="button" disabled={!!busy} onClick={() => ask('Credit custom OTO Voice amount', '/otovoice/wallet', { amountUsd: Number(voiceCustom) })} className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white">Credit</button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">Number limit override
              <input type="number" min="1" max="10" value={numberLimit} onChange={(e) => setNumberLimit(e.target.value)} className="ml-2 w-20 rounded border px-2 py-1 dark:bg-slate-900" />
            </label>
            <button type="button" disabled={!!busy} onClick={() => run('/otovoice/number-limit', { limit: Number(numberLimit) }, 'Number limit')} className="rounded-lg border px-3 py-2 text-sm">Save limit</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => ask('Suspend OTO Voice', '/otovoice/access', { mode: 'suspend' })} className="rounded-lg bg-orange-600 px-3 py-2 text-sm text-white">Suspend</button>
            <button type="button" onClick={() => run('/otovoice/access', { mode: 'unsuspend' }, 'Unsuspend voice')} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm text-white">Unsuspend</button>
            <button type="button" onClick={() => ask('Block OTO Voice', '/otovoice/access', { mode: 'block' })} className="rounded-lg bg-rose-600 px-3 py-2 text-sm text-white">Block</button>
          </div>
        </div>
      )}

      {tab === 'numbers' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">Assign OTO DIAL number
              <input value={assignNumber} onChange={(e) => setAssignNumber(e.target.value)} placeholder="+1..." className="ml-2 rounded border px-2 py-1 text-sm dark:bg-slate-900" />
            </label>
            <button type="button" disabled={!!busy} onClick={assignDialerNumber} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white">Assign</button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-semibold">OTO DIAL numbers</h3>
              {(dialer.numbers || []).length === 0 && <p className="text-sm text-gray-500">None</p>}
              {(dialer.numbers || []).map((n) => (
                <div key={n.id} className="mb-2 flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                  <span>{n.phoneNumber} · {n.status}</span>
                  <button type="button" onClick={() => ask('Release this OTO DIAL number', '/numbers/release', { product: 'otodial', numberId: n.id })} className="text-rose-600">Release</button>
                </div>
              ))}
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold">OTO Voice numbers</h3>
              {(voice.numbers || []).length === 0 && <p className="text-sm text-gray-500">None</p>}
              {(voice.numbers || []).map((n) => (
                <div key={n.id} className="mb-2 flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                  <span>{n.phoneNumber} · {n.status}</span>
                  <button type="button" onClick={() => ask('Release this OTO Voice number', '/numbers/release', { product: 'otovoice', numberId: n.id })} className="text-rose-600">Release</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="max-h-80 overflow-auto text-sm">
          {(snap?.audit || []).length === 0 && <p className="text-gray-500">No admin actions yet.</p>}
          {(snap?.audit || []).map((row) => (
            <div key={row._id} className="border-b border-gray-100 py-2 dark:border-slate-700">
              <p className="font-medium text-gray-900 dark:text-white">{row.action} · {row.product}</p>
              <p className="text-xs text-gray-500">{new Date(row.createdAt).toLocaleString()} · {row.reason} {row.stripeInvoiceId ? `· ${row.stripeInvoiceId}` : ''} {row.amountUsd ? `· $${row.amountUsd}` : ''}</p>
            </div>
          ))}
        </div>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-800">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Confirm</h3>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{confirm.label}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirm(null)} className="rounded-lg px-3 py-2 text-sm">Cancel</button>
              <button type="button" disabled={!!busy} onClick={() => run(confirm.path, confirm.body, confirm.label)} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white">Confirm</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
