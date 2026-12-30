import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import API from '../api';

const SEAT_COPY = 'Extra Team User + Concurrent Line: $12/mo (+1 user, +1 active call, +1,000 fair-use mins/mo, +150 calls/day)';
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const dateFmt = (d) => (d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

function Card({ children, className = '' }) {
  return <div className={`rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800/60 ${className}`}>{children}</div>;
}

function ConfirmDialog({ open, title, body, confirmLabel, busy, onCancel, onConfirm, tone = 'indigo' }) {
  if (!open) return null;
  const btn = tone === 'red' ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700';
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="team-confirm-title">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl dark:bg-slate-900">
        <h3 id="team-confirm-title" className="text-lg font-semibold text-gray-900 dark:text-white">{title}</h3>
        <div className="mt-2 space-y-2 text-sm text-gray-600 dark:text-gray-300">{body}</div>
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-slate-600 dark:text-gray-200 dark:hover:bg-slate-800">
            Cancel
          </button>
          <button type="button" onClick={onConfirm} disabled={busy} className={`rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60 ${btn}`}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function Team() {
  const navigate = useNavigate();
  const [team, setTeam] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [inviteResult, setInviteResult] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null); // { kind: 'add'|'remove'|'member', member }
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const res = await API.get('/api/dialer-plan/team');
    if (res?.data?.success) {
      setTeam(res.data.team);
      setViewer(res.data.viewer);
      setError('');
    } else {
      setError(res?.error || 'Could not load your team.');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const isOwner = viewer?.role !== 'member';
  const isSuper = team?.planKey === 'super';

  const sendInvite = async (e) => {
    e.preventDefault();
    setBusy('invite');
    setError('');
    setNotice('');
    setInviteResult(null);
    const res = await API.post('/api/dialer-plan/team/invites', { email: email.trim(), name: name.trim() });
    setBusy('');
    if (res?.data?.success) {
      setInviteResult(res.data);
      setEmail('');
      setName('');
      load();
    } else {
      setError(res?.error || 'Could not send the invite.');
    }
  };

  const resend = async (m) => {
    setBusy(`resend:${m.id}`);
    setError('');
    const res = await API.post(`/api/dialer-plan/team/invites/${m.id}/resend`, {});
    setBusy('');
    if (res?.data?.success) {
      setInviteResult(res.data);
      setNotice(`New invite link created for ${m.email}.`);
    } else setError(res?.error || 'Could not resend the invite.');
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setBusy('confirm');
    setError('');
    setNotice('');
    let res;
    if (confirm.kind === 'member') {
      res = await API.delete(`/api/dialer-plan/team/members/${confirm.member.id}`);
    } else {
      const seats = (team?.extraUserSeats || 0) + (confirm.kind === 'add' ? 1 : -1);
      res = await API.post('/api/dialer-plan/team/seats', { seats, confirm: true });
    }
    setBusy('');
    setConfirm(null);
    if (res?.data?.success) {
      if (confirm.kind === 'add') setNotice('Extra seat added. Your limits went up right away.');
      else if (confirm.kind === 'remove') setNotice('Seat removed. Your next invoice is credited for the unused time.');
      else setNotice(`${confirm.member.email} no longer has access.`);
      if (res.data.team) setTeam(res.data.team);
      load();
    } else {
      setError(res?.error || 'That change did not go through.');
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteResult.inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-gray-50 dark:bg-slate-900">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
      </div>
    );
  }

  const seatsUsed = team?.seatsUsed || 1;
  const maxUsers = team?.maxUsers || 1;
  const extra = team?.extraUserSeats || 0;
  const minExtra = team?.minExtraSeats || 0;
  const seatPct = Math.min(100, Math.round((seatsUsed / Math.max(1, maxUsers)) * 100));

  return (
    <div className="min-h-full bg-gray-50 px-4 py-6 dark:bg-slate-900 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Team</p>
            <h1 className="mt-1 text-2xl font-bold text-gray-900 dark:text-white">Users & seats</h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Teammates log in with their own email and share your numbers, wallet and fair-use limits.</p>
          </div>
          <div className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-gray-200 dark:bg-slate-800 dark:text-white dark:ring-slate-700" data-testid="seats-used">
            {seatsUsed} / {maxUsers} seats used
          </div>
        </div>

        {error ? <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" role="alert">{error}</div> : null}
        {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">{notice}</div> : null}

        {!isOwner ? (
          <Card>
            <p className="text-sm text-gray-700 dark:text-gray-300">You're a member of this team account. Only the account owner can invite users or change seats and billing.</p>
          </Card>
        ) : null}

        {isOwner && !isSuper ? (
          <Card className="text-center">
            <p className="text-base font-semibold text-gray-900 dark:text-white">1 user max — upgrade to Super to add team seats</p>
            <p className="mx-auto mt-2 max-w-lg text-sm text-gray-600 dark:text-gray-400">
              Super includes 2 users and 2 concurrent calls, 2,500 fair-use minutes and 250 SMS segments a month. Add more users any time with an Extra Team User + Concurrent Line ($12/mo).
            </p>
            <button type="button" onClick={() => navigate('/billing#plans')} className="mt-4 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              {team?.planKey === 'basic' ? 'Upgrade to Super ($29.99/mo)' : 'Choose a plan'}
            </button>
          </Card>
        ) : null}

        {isSuper ? (
          <Card>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-gray-900 dark:text-white">Seats</h2>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                  Super includes 2 users. {extra > 0 ? `You have ${extra} extra seat${extra === 1 ? '' : 's'}.` : 'No extra seats yet.'}
                </p>
                <div className="mt-3 h-2 w-full max-w-xs overflow-hidden rounded-full bg-gray-100 dark:bg-slate-700" role="progressbar" aria-valuenow={seatPct} aria-valuemin={0} aria-valuemax={100} aria-label="Seats used">
                  <div className={`h-full rounded-full ${seatsUsed >= maxUsers ? 'bg-amber-500' : 'bg-indigo-600'}`} style={{ width: `${seatPct}%` }} />
                </div>
                {team?.limits ? (
                  <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                    <div><dt className="text-gray-500 dark:text-gray-400">Users</dt><dd className="font-semibold text-gray-900 dark:text-white">{fmt(team.limits.maxUsers)}</dd></div>
                    <div><dt className="text-gray-500 dark:text-gray-400">Active calls</dt><dd className="font-semibold text-gray-900 dark:text-white">{fmt(team.limits.maxConcurrentCalls)}</dd></div>
                    <div><dt className="text-gray-500 dark:text-gray-400">Fair-use mins/mo</dt><dd className="font-semibold text-gray-900 dark:text-white">{fmt(team.limits.monthlyFairUseMinutes)}</dd></div>
                    <div><dt className="text-gray-500 dark:text-gray-400">Calls/day</dt><dd className="font-semibold text-gray-900 dark:text-white">{fmt(team.limits.dailyOutboundCallCap)}</dd></div>
                  </dl>
                ) : null}
              </div>
              {isOwner ? (
                <div className="flex shrink-0 flex-col gap-2 sm:w-56">
                  <button
                    type="button"
                    onClick={() => setConfirm({ kind: 'add' })}
                    disabled={!team?.canBuySeats || Boolean(busy)}
                    className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    + Add Extra Seat ($12/mo)
                  </button>
                  {extra > 0 ? (
                    <button
                      type="button"
                      onClick={() => setConfirm({ kind: 'remove' })}
                      disabled={!team?.canBuySeats || extra <= minExtra || Boolean(busy)}
                      title={extra <= minExtra ? 'Remove a team member first' : undefined}
                      className="rounded-xl border border-gray-300 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-slate-600 dark:text-gray-200 dark:hover:bg-slate-800"
                    >
                      Remove a seat
                    </button>
                  ) : null}
                  {extra > 0 && extra <= minExtra ? <p className="text-xs text-gray-500 dark:text-gray-400">All seats are in use. Remove a team member before removing a seat.</p> : null}
                  {!team?.stripeManaged ? <p className="text-xs text-gray-500 dark:text-gray-400">Your plan is billed manually. Contact support to add seats.</p> : null}
                  {team?.stripeManaged && !team?.seatPriceConfigured ? <p className="text-xs text-gray-500 dark:text-gray-400">Extra seats are temporarily unavailable.</p> : null}
                </div>
              ) : null}
            </div>
            <p className="mt-4 rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-slate-900/60 dark:text-gray-400">{SEAT_COPY}</p>
          </Card>
        ) : null}

        {isSuper && isOwner ? (
          <Card>
            <h2 className="text-base font-semibold text-gray-900 dark:text-white">Invite a teammate</h2>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">They'll get a link to set their own password. Invites expire after 7 days.</p>
            <form onSubmit={sendInvite} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
              <label className="sr-only" htmlFor="invite-email">Email</label>
              <input id="invite-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-white" />
              <label className="sr-only" htmlFor="invite-name">Name</label>
              <input id="invite-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-white" />
              <button type="submit" disabled={!team?.canInvite || busy === 'invite' || !email.trim()} className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                {busy === 'invite' ? 'Sending…' : 'Send invite'}
              </button>
            </form>
            {!team?.canInvite ? <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">All {maxUsers} seats are in use. Add an extra seat ($12/mo) to invite someone else.</p> : null}
            {inviteResult?.inviteUrl ? (
              <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50 p-3 dark:border-indigo-900 dark:bg-indigo-950/40">
                <p className="text-sm text-indigo-900 dark:text-indigo-200">
                  {inviteResult.emailSent ? `Invite emailed to ${inviteResult.member?.email}.` : 'Share this invite link with your teammate:'}
                </p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input readOnly value={inviteResult.inviteUrl} className="w-full min-w-0 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs text-gray-700 dark:border-indigo-900 dark:bg-slate-900 dark:text-gray-200" onFocus={(e) => e.target.select()} />
                  <button type="button" onClick={copyLink} className="shrink-0 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700">{copied ? 'Copied' : 'Copy link'}</button>
                </div>
              </div>
            ) : null}
          </Card>
        ) : null}

        <Card className="p-0 sm:p-0">
          <div className="border-b border-gray-100 px-5 py-4 dark:border-slate-700">
            <h2 className="text-base font-semibold text-gray-900 dark:text-white">People</h2>
          </div>
          <ul className="divide-y divide-gray-100 dark:divide-slate-700">
            <li className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-gray-900 dark:text-white">{isOwner ? 'You' : 'Account owner'}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">Owner · billing & settings</p>
              </div>
              <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">Owner</span>
            </li>
            {(team?.members || []).map((m) => (
              <li key={m.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-gray-900 dark:text-white">
                    {m.name || m.email}
                    {viewer?.userId === m.id ? <span className="ml-1 text-xs font-normal text-gray-500">(you)</span> : null}
                  </p>
                  <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                    {m.name ? `${m.email} · ` : ''}
                    {m.status === 'invited' ? `Invited ${dateFmt(m.invitedAt)}` : `Joined ${dateFmt(m.joinedAt)}`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${m.status === 'active' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300'}`}>
                    {m.status === 'active' ? 'Member' : 'Invite pending'}
                  </span>
                  {isOwner && m.status === 'invited' ? (
                    <button type="button" onClick={() => resend(m)} disabled={Boolean(busy)} className="rounded-lg px-2.5 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 disabled:opacity-50 dark:text-indigo-400 dark:hover:bg-slate-700">
                      New link
                    </button>
                  ) : null}
                  {isOwner ? (
                    <button type="button" onClick={() => setConfirm({ kind: 'member', member: m })} disabled={Boolean(busy)} className="rounded-lg px-2.5 py-1 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-slate-700">
                      Remove
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
            {isSuper && (team?.members || []).length === 0 ? <li className="px-5 py-4 text-sm text-gray-500 dark:text-gray-400">No teammates yet. Your Super plan includes 1 more user.</li> : null}
          </ul>
        </Card>
      </div>

      <ConfirmDialog
        open={confirm?.kind === 'add'}
        title="Add an extra seat?"
        confirmLabel="Add seat — $12/mo"
        busy={busy === 'confirm'}
        onCancel={() => setConfirm(null)}
        onConfirm={runConfirm}
        body={
          <>
            <p>{SEAT_COPY}.</p>
            <p>Your card on file is charged a prorated amount today for the rest of this billing period, then $12/mo with your Super plan. Remove the seat any time.</p>
          </>
        }
      />
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        title="Remove an extra seat?"
        confirmLabel="Remove seat"
        tone="red"
        busy={busy === 'confirm'}
        onCancel={() => setConfirm(null)}
        onConfirm={runConfirm}
        body={<p>You'll lose 1 user, 1 active call, 1,000 fair-use mins/mo and 150 calls/day right away. Unused time is credited on your next invoice.</p>}
      />
      <ConfirmDialog
        open={confirm?.kind === 'member'}
        title="Remove this teammate?"
        confirmLabel="Remove access"
        tone="red"
        busy={busy === 'confirm'}
        onCancel={() => setConfirm(null)}
        onConfirm={runConfirm}
        body={<p>{confirm?.member?.email} will lose access to your numbers, calls and messages right away. Their seat stays on your plan until you remove it.</p>}
      />
    </div>
  );
}
