import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import API from '../api';

export default function TeamAcceptInvite() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [invite, setInvite] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | invalid | done
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [doneEmail, setDoneEmail] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!token) {
        setState('invalid');
        return;
      }
      const res = await API.get(`/api/team-invite/invite?token=${encodeURIComponent(token)}`);
      if (!alive) return;
      if (res?.data?.success) {
        setInvite(res.data.invite);
        setName(res.data.invite?.name || '');
        setState('ready');
      } else setState('invalid');
    })();
    return () => {
      alive = false;
    };
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) return setError('Use at least 8 characters.');
    if (password !== confirmPw) return setError('Passwords do not match.');
    setBusy(true);
    const res = await API.post('/api/team-invite/accept', { token, password, name: name.trim() });
    setBusy(false);
    if (res?.data?.success) {
      setDoneEmail(res.data.email);
      setState('done');
    } else setError(res?.error || 'Could not accept the invite.');
  };

  const input = 'w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-white';

  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-gray-50 px-4 py-10 dark:bg-slate-900">
      <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        {state === 'loading' ? (
          <div className="flex justify-center py-8"><div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" /></div>
        ) : null}
        {state === 'invalid' ? (
          <div className="text-center">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">Invite link expired</h1>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">This invite link is invalid or has expired. Ask the account owner to send you a new one.</p>
            <Link to="/login?product=otodial" className="mt-5 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Go to login</Link>
          </div>
        ) : null}
        {state === 'ready' ? (
          <>
            <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">OTO DIAL team</p>
            <h1 className="mt-1 text-xl font-bold text-gray-900 dark:text-white">Join {invite?.ownerName}'s team</h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">You'll call and text from their numbers. Set a password for <span className="font-medium text-gray-900 dark:text-white">{invite?.email}</span>.</p>
            <form onSubmit={submit} className="mt-5 space-y-3">
              <div>
                <label htmlFor="ti-name" className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Your name</label>
                <input id="ti-name" className={input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              </div>
              <div>
                <label htmlFor="ti-pw" className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Password</label>
                <input id="ti-pw" type="password" className={input} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required minLength={8} />
              </div>
              <div>
                <label htmlFor="ti-pw2" className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Confirm password</label>
                <input id="ti-pw2" type="password" className={input} value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="new-password" required />
              </div>
              {error ? <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p> : null}
              <button type="submit" disabled={busy} className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                {busy ? 'Joining…' : 'Join team'}
              </button>
            </form>
          </>
        ) : null}
        {state === 'done' ? (
          <div className="text-center">
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">You're in</h1>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">Log in with {doneEmail} and the password you just set.</p>
            <Link to="/login?product=otodial" className="mt-5 inline-block rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Log in</Link>
          </div>
        ) : null}
      </div>
    </div>
  );
}
