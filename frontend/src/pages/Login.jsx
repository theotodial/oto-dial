import { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeViteApiBaseUrl } from '../utils/viteApiBase';
import { trackLogin } from '../utils/analyticsClient';
import API from '../api';
import ThemeToggle from '../components/dialer-landing/ThemeToggle';
import ProductSelector from '../components/auth/ProductSelector';
import {
  authHref,
  authTargets,
  holdAuthRedirect,
  initialProductForLocation,
  isAuthRedirectHeld,
  productLabel,
  rememberAuthProduct,
  rememberOAuthNext,
  resolvePostAuthPath,
} from '../utils/authProduct';

import { AuthShell, AuthAlert, AuthField, PasswordField, GoogleButton, AuthDivider, PrimaryButton } from '../components/auth/AuthUI';

function googleOAuthUrl(product) {
  const apiBase = normalizeViteApiBaseUrl(import.meta.env.VITE_API_URL || '');
  const base = apiBase ? `${apiBase}/api/auth/google` : '/api/auth/google';
  return `${base}?product=${encodeURIComponent(product)}`;
}

async function accountProductNote(product) {
  try {
    const access = await Promise.race([
      API.get('/api/product-access').catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    const dialActive = access?.data?.otodial?.active === true;
    const voiceActive = access?.data?.otovoice?.active === true;
    if (product === 'otovoice' && dialActive && !voiceActive) {
      return 'This account is active on OTO DIAL. OTO Voice is a separate product with its own wallet. You can still open OTO Voice, or switch the destination above.';
    }
    if (product === 'otodial' && voiceActive && !dialActive) {
      return 'This account is active on OTO Voice. OTO DIAL is a separate phone system with its own wallet. You can still open OTO DIAL, or switch the destination above.';
    }
  } catch {
    /* note is optional */
  }
  return '';
}

function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, isAuthenticated } = useAuth();

  const [product, setProduct] = useState(() => initialProductForLocation(location));
  const [formData, setFormData] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [productNote, setProductNote] = useState('');
  const [awaitingChoice, setAwaitingChoice] = useState(false);
  const destination = resolvePostAuthPath({ product, ...authTargets(location) });

  const chooseProduct = (next) => {
    const chosen = rememberAuthProduct(next) || next;
    setProduct(chosen);
    const nextParams = new URLSearchParams(location.search);
    nextParams.set('product', chosen);
    navigate({ pathname: '/login', search: `?${nextParams.toString()}` }, { replace: true, state: location.state });
  };

  useEffect(() => () => holdAuthRedirect(false), []);

  useEffect(() => {
    rememberAuthProduct(product);
  }, [product]);

  useEffect(() => {
    if (isAuthenticated && !isAuthRedirectHeld()) {
      navigate(destination, { replace: true });
    }
  }, [isAuthenticated, navigate, destination]);

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const oauthError = q.get('oauth_error');
    const verified = q.get('verified');

    if (oauthError) setError(oauthError);
    if (verified === '1') setInfoMessage('Email verified. You can sign in now.');
    if (verified === '0') setError('Email verification failed or the link expired.');

    if (verified !== null) {
      navigate(authHref('login', product), { replace: true });
    }
  }, [location.search, navigate, product]);

  useEffect(() => {
    const msg = location.state?.verifyEmailMessage;
    if (msg) {
      setInfoMessage(msg);
      navigate(authHref('login', product), { replace: true, state: {} });
    }
  }, [location.state?.verifyEmailMessage, navigate, product]);

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
    setError('');
    setSuccess('');
    setInfoMessage('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    holdAuthRedirect(true);

    try {
      const result = await login(formData.email, formData.password);
      if (!result.success) throw new Error(result.error);

      try {
        trackLogin(result.user?.id || result.user?._id || null, { method: 'email', product });
      } catch {
        /* analytics must never block login */
      }

      const note = await accountProductNote(product);
      if (note) {
        setSuccess('Login successful.');
        setProductNote(note);
        setAwaitingChoice(true);
        return;
      }

      holdAuthRedirect(false);
      navigate(destination, { replace: true });
    } catch (err) {
      holdAuthRedirect(false);
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    rememberAuthProduct(product);
    rememberOAuthNext(destination);
    window.location.href = googleOAuthUrl(product);
  };

  return (
    <AuthShell
      wide
      toolbar={<ThemeToggle />}
      title="Welcome back"
      subtitle={`Sign in and continue to ${productLabel(product)}`}
      footer={awaitingChoice ? null : (
        <>
          New to Otodial?{' '}
          <Link to={authHref('signup', product)} className="font-semibold text-oto-brand dark:text-oto-night-brand hover:underline">
            Create an account
          </Link>
        </>
      )}
    >
      <ProductSelector value={product} onChange={chooseProduct} />
      <p className="mb-4 text-center text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
        OTO Voice and OTO DIAL are billed separately. Pick the product you want to open. You can switch even if this account is already active on the other product.
      </p>
      <AuthAlert tone="success">{success}</AuthAlert>
      <AuthAlert tone="info">{productNote || infoMessage}</AuthAlert>
      <AuthAlert tone="error">{error}</AuthAlert>

      {awaitingChoice ? (
        <div className="mx-auto w-full max-w-[26rem]">
          <PrimaryButton type="button" onClick={() => { holdAuthRedirect(false); navigate(destination, { replace: true }); }}>
            Continue to {productLabel(product)}
          </PrimaryButton>
        </div>
      ) : (
      <div className="mx-auto w-full max-w-[26rem]">
        <GoogleButton onClick={handleGoogleLogin} disabled={loading} />
        <AuthDivider>or sign in with email</AuthDivider>

        <form onSubmit={handleSubmit} className="space-y-4">
          <AuthField
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            value={formData.email}
            onChange={handleChange}
            required
            placeholder="you@example.com"
          />
          <PasswordField
            label="Password"
            name="password"
            autoComplete="current-password"
            value={formData.password}
            onChange={handleChange}
            required
            placeholder="Enter your password"
            labelAside={
              <Link to="/forgot-password" className="text-[13px] font-semibold text-oto-brand dark:text-oto-night-brand hover:underline">
                Forgot password?
              </Link>
            }
          />
          <PrimaryButton loading={loading} loadingLabel="Signing in…">Sign in to {productLabel(product)}</PrimaryButton>
        </form>
        <p className="mt-3 text-center text-xs text-slate-500 dark:text-zinc-400">After sign-in you will open {destination}.</p>
      </div>
      )}
    </AuthShell>
  );
}

export default Login;
