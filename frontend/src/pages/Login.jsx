import { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeViteApiBaseUrl } from '../utils/viteApiBase';
import { trackLogin } from '../utils/analyticsClient';

import { AuthShell, AuthAlert, AuthField, PasswordField, GoogleButton, AuthDivider, PrimaryButton } from '../components/auth/AuthUI';

const buildGoogleOAuthUrl = () => {
  const apiBase = normalizeViteApiBaseUrl(import.meta.env.VITE_API_URL || '');
  return apiBase ? `${apiBase}/api/auth/google` : '/api/auth/google';
};

function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, isAuthenticated } = useAuth();

  const [formData, setFormData] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const fromLocation = location.state?.from;
  const from =
    fromLocation?.pathname
      ? `${fromLocation.pathname}${fromLocation.search || ''}`
      : '/recents';

  useEffect(() => {
    if (isAuthenticated) {
      navigate(from, { replace: true });
    }
  }, [isAuthenticated, navigate, from]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const oauthError = params.get('oauth_error');
    const verified = params.get('verified');

    if (oauthError) {
      setError(oauthError);
    }
    if (verified === '1') {
      setInfoMessage('Email verified. You can sign in now.');
    }
    if (verified === '0') {
      setError('Email verification failed or the link expired.');
    }

    if (verified !== null) {
      navigate('/login', { replace: true });
    }
  }, [location.search, navigate]);

  useEffect(() => {
    const msg = location.state?.verifyEmailMessage;
    if (msg) {
      setInfoMessage(msg);
      navigate('/login', { replace: true, state: {} });
    }
  }, [location.state?.verifyEmailMessage, navigate]);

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

    try {
      const result = await login(formData.email, formData.password);
      if (!result.success) throw new Error(result.error);

      try {
        trackLogin(result.user?.id || result.user?._id || null, { method: 'email' });
      } catch {
        /* analytics must never block login */
      }

      // Check if there's session info (user logged in elsewhere)
      if (result.sessionInfo) {
        const { message, existingSessions } = result.sessionInfo;
        const sessionDetails = existingSessions.map(s => 
          `Device: ${s.device}, Last Login: ${new Date(s.lastLogin).toLocaleString()}, IP: ${s.ipAddress}`
        ).join('\n');
        setSuccess(`${message}\n\n${sessionDetails}\n\nYou can continue using this device.`);
      } else {
        setSuccess('Login successful! Redirecting...');
      }
      
      setTimeout(() => navigate(from, { replace: true }), result.sessionInfo ? 3000 : 500);
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    window.location.href = buildGoogleOAuthUrl();
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to your Otodial account"
      footer={
        <>
          New to Otodial?{' '}
          <Link to="/signup" className="font-semibold text-oto-brand dark:text-oto-night-brand hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <AuthAlert tone="success">{success}</AuthAlert>
      <AuthAlert tone="info">{infoMessage}</AuthAlert>
      <AuthAlert tone="error">{error}</AuthAlert>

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
        <PrimaryButton loading={loading} loadingLabel="Signing in…">Sign in</PrimaryButton>
      </form>
    </AuthShell>
  );
}

export default Login;
