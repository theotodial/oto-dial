import { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { trackSignUp } from '../utils/analytics';
import { trackSignupCompleted, rememberAttribution } from '../lib/analytics';
import { track } from '../utils/analyticsClient';
import { ANALYTICS_EVENTS } from '../constants/analyticsEvents';
import { readFirstTouch, withProductIntent } from '../utils/firstTouchAttribution';
import { normalizeViteApiBaseUrl } from '../utils/viteApiBase';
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

import { AuthShell, AuthAlert, AuthField, PasswordField, GoogleButton, AuthDivider, PrimaryButton, FieldLabel, INPUT_BASE } from '../components/auth/AuthUI';
import { RouteSeo, SITE } from '../components/dialer-landing/Seo';

// Country codes with flags (emoji) - extended global & European coverage
const countries = [
  // North America
  { code: '+1', name: 'United States', flag: '🇺🇸' },
  { code: '+1', name: 'Canada', flag: '🇨🇦' },
  { code: '+52', name: 'Mexico', flag: '🇲🇽' },

  // Western Europe
  { code: '+44', name: 'United Kingdom', flag: '🇬🇧' },
  { code: '+353', name: 'Ireland', flag: '🇮🇪' },
  { code: '+33', name: 'France', flag: '🇫🇷' },
  { code: '+49', name: 'Germany', flag: '🇩🇪' },
  { code: '+39', name: 'Italy', flag: '🇮🇹' },
  { code: '+34', name: 'Spain', flag: '🇪🇸' },
  { code: '+31', name: 'Netherlands', flag: '🇳🇱' },
  { code: '+32', name: 'Belgium', flag: '🇧🇪' },
  { code: '+41', name: 'Switzerland', flag: '🇨🇭' },
  { code: '+43', name: 'Austria', flag: '🇦🇹' },
  { code: '+352', name: 'Luxembourg', flag: '🇱🇺' },
  { code: '+353', name: 'Ireland', flag: '🇮🇪' },
  { code: '+356', name: 'Malta', flag: '🇲🇹' },

  // Northern Europe & Nordics
  { code: '+47', name: 'Norway', flag: '🇳🇴' },
  { code: '+46', name: 'Sweden', flag: '🇸🇪' },
  { code: '+45', name: 'Denmark', flag: '🇩🇰' },
  { code: '+358', name: 'Finland', flag: '🇫🇮' },
  { code: '+354', name: 'Iceland', flag: '🇮🇸' },

  // Southern Europe
  { code: '+351', name: 'Portugal', flag: '🇵🇹' },
  { code: '+30', name: 'Greece', flag: '🇬🇷' },
  { code: '+357', name: 'Cyprus', flag: '🇨🇾' },

  // Central & Eastern Europe
  { code: '+48', name: 'Poland', flag: '🇵🇱' },
  { code: '+420', name: 'Czech Republic', flag: '🇨🇿' },
  { code: '+421', name: 'Slovakia', flag: '🇸🇰' },
  { code: '+36', name: 'Hungary', flag: '🇭🇺' },
  { code: '+40', name: 'Romania', flag: '🇷🇴' },
  { code: '+359', name: 'Bulgaria', flag: '🇧🇬' },
  { code: '+385', name: 'Croatia', flag: '🇭🇷' },
  { code: '+386', name: 'Slovenia', flag: '🇸🇮' },
  { code: '+372', name: 'Estonia', flag: '🇪🇪' },
  { code: '+371', name: 'Latvia', flag: '🇱🇻' },
  { code: '+370', name: 'Lithuania', flag: '🇱🇹' },

  // Other Europe / nearby
  { code: '+7', name: 'Russia', flag: '🇷🇺' },
  { code: '+90', name: 'Turkey', flag: '🇹🇷' },
  { code: '+380', name: 'Ukraine', flag: '🇺🇦' },

  // Asia
  { code: '+91', name: 'India', flag: '🇮🇳' },
  { code: '+86', name: 'China', flag: '🇨🇳' },
  { code: '+81', name: 'Japan', flag: '🇯🇵' },
  { code: '+82', name: 'South Korea', flag: '🇰🇷' },
  { code: '+65', name: 'Singapore', flag: '🇸🇬' },
  { code: '+60', name: 'Malaysia', flag: '🇲🇾' },
  { code: '+971', name: 'UAE', flag: '🇦🇪' },
  { code: '+977', name: 'Nepal', flag: '🇳🇵' },
  { code: '+92', name: 'Pakistan', flag: '🇵🇰' },
  { code: '+880', name: 'Bangladesh', flag: '🇧🇩' },
  { code: '+94', name: 'Sri Lanka', flag: '🇱🇰' },

  // Oceania & Latin America
  { code: '+61', name: 'Australia', flag: '🇦🇺' },
  { code: '+64', name: 'New Zealand', flag: '🇳🇿' },
  { code: '+55', name: 'Brazil', flag: '🇧🇷' },
  { code: '+54', name: 'Argentina', flag: '🇦🇷' },
];

function Signup() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signup, isAuthenticated } = useAuth();

  const [formData, setFormData] = useState({ 
    firstName: '', 
    lastName: '', 
    email: '', 
    phone: '',
    countryCode: '+1',
    password: '',
    confirmPassword: ''
  });
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showCountryDropdown, setShowCountryDropdown] = useState(false);
  const [affiliateCode, setAffiliateCode] = useState('');
  const [product, setProduct] = useState(() => initialProductForLocation(location));
  const destination = resolvePostAuthPath({ product, ...authTargets(location) });

  const buildGoogleOAuthUrl = (refCode = '', chosen = product) => {
    const apiBase = normalizeViteApiBaseUrl(import.meta.env.VITE_API_URL || '');
    const baseUrl = apiBase ? `${apiBase}/api/auth/google` : '/api/auth/google';
    const q = new URLSearchParams();
    q.set('product', chosen);
    if (refCode) q.set('affiliateCode', refCode);
    return `${baseUrl}?${q.toString()}`;
  };

  const chooseProduct = (next) => {
    const chosen = rememberAuthProduct(next) || next;
    setProduct(chosen);
    rememberAttribution(chosen);
    const nextParams = new URLSearchParams(location.search);
    nextParams.set('product', chosen);
    navigate({ pathname: '/signup', search: `?${nextParams.toString()}` }, { replace: true });
  };

  useEffect(() => { rememberAttribution(product); rememberAuthProduct(product); }, [product]);
  useEffect(() => {
    if (isAuthenticated && !isAuthRedirectHeld()) navigate(destination, { replace: true });
  }, [isAuthenticated, navigate, destination]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const oauthError = params.get('oauth_error');
    const refParam = (params.get('ref') || '').trim().toUpperCase();
    if (oauthError) {
      setError(oauthError);
    }
    if (refParam) {
      setAffiliateCode(refParam);
    }
  }, [location.search]);

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    track(ANALYTICS_EVENTS.SIGNUP_STARTED, { method: 'email' });

    try {
      if (!agreedToTerms) {
        throw new Error('Please accept the Terms and Conditions');
      }

      if (formData.password !== formData.confirmPassword) {
        throw new Error('Passwords do not match');
      }

      if (formData.password.length < 6) {
        throw new Error('Password must be at least 6 characters');
      }

      if (!formData.email) {
        throw new Error('Email is required');
      }

      holdAuthRedirect(true);
      const result = await signup(formData.email, formData.password, {
        firstName: formData.firstName,
        lastName: formData.lastName,
        phone: formData.countryCode + formData.phone,
        name: `${formData.firstName} ${formData.lastName}`.trim(),
        affiliateCode: affiliateCode || undefined,
        attribution: withProductIntent(readFirstTouch(), product)
      });
      if (!result.success) throw new Error(result.error);

      // Track signup event
      if (result.user?.id) {
        try { await trackSignUp(result.user.id); } catch (_) { /* analytics never blocks signup */ }
      }
      try { trackSignupCompleted(result.user?.id || result.user?._id, product); } catch (_) { /* analytics never blocks signup */ }

      holdAuthRedirect(false);
      navigate(destination, { replace: true });
    } catch (err) {
      holdAuthRedirect(false);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignup = () => {
    rememberAuthProduct(product);
    rememberOAuthNext(destination);
    window.location.href = buildGoogleOAuthUrl(affiliateCode, product);
  };

  const flag = countries.find((c) => c.code === formData.countryCode)?.flag || '🇺🇸';
  const mismatch = formData.confirmPassword.length > 0 && formData.password !== formData.confirmPassword;

  return (
    <>
    <RouteSeo
      title="Get started with OTODIAL — Create an OTO Voice or OTO DIAL account"
      description="Create an OTODIAL account for OTO Voice, the 24/7 AI receptionist, or OTO DIAL, the US business phone. Calling on OTO DIAL requires a paid plan."
      canonical={SITE + '/signup'}
    />
    <AuthShell
      wide
      toolbar={<ThemeToggle />}
      title="Create your account"
      subtitle={`Start with ${productLabel(product)}. The other product stays separately billed.`}
      footer={
        <>
          Already have an account?{' '}
          <Link to={authHref('login', product)} className="font-semibold text-oto-brand dark:text-oto-night-brand hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <ProductSelector value={product} onChange={chooseProduct} />
      <AuthAlert tone="error">{error}</AuthAlert>
      {affiliateCode ? (
        <AuthAlert tone="info">
          Referral applied: <span className="font-semibold">{affiliateCode}</span>
        </AuthAlert>
      ) : null}

      <div className="mx-auto w-full max-w-[26rem]">
      <GoogleButton onClick={handleGoogleSignup} disabled={loading} label="Sign up with Google" />
      <AuthDivider>or use email</AuthDivider>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <AuthField label="First name" name="firstName" autoComplete="given-name" value={formData.firstName} onChange={handleChange} required placeholder="John" />
          <AuthField label="Last name" name="lastName" autoComplete="family-name" value={formData.lastName} onChange={handleChange} required placeholder="Doe" />
        </div>
        <AuthField label="Email" type="email" name="email" autoComplete="email" inputMode="email" value={formData.email} onChange={handleChange} required placeholder="you@example.com" />

        <div>
          <FieldLabel htmlFor="signup-phone">Phone number</FieldLabel>
          <div className="flex gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowCountryDropdown(!showCountryDropdown)}
                aria-haspopup="listbox"
                aria-expanded={showCountryDropdown}
                className="h-12 px-3 rounded-xl border border-oto-stroke dark:border-oto-night-stroke bg-white dark:bg-oto-night-card-alt text-oto-ink dark:text-oto-night-ink flex items-center gap-1.5 min-w-[5.5rem] hover:bg-oto-card-alt dark:hover:bg-oto-night-bg-alt focus:outline-none focus-visible:ring-2 focus-visible:ring-oto-brand/40"
              >
                <span className="text-lg leading-none">{flag}</span>
                <span className="text-sm font-medium">{formData.countryCode}</span>
                <svg className="w-4 h-4 text-oto-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {showCountryDropdown && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setShowCountryDropdown(false)} />
                  <div role="listbox" className="absolute top-full mt-1 left-0 z-20 w-64 max-h-60 overflow-y-auto bg-white dark:bg-oto-night-card-alt border border-oto-stroke dark:border-oto-night-stroke rounded-xl shadow-xl">
                    {countries.map((country, i) => (
                      <button
                        key={`${country.code}-${country.name}-${i}`}
                        type="button"
                        role="option"
                        aria-selected={country.code === formData.countryCode}
                        onClick={() => {
                          setFormData({ ...formData, countryCode: country.code });
                          setShowCountryDropdown(false);
                        }}
                        className="w-full px-4 py-2 text-left hover:bg-oto-card-alt dark:hover:bg-oto-night-bg-alt flex items-center gap-3 text-oto-ink dark:text-oto-night-ink transition-colors"
                      >
                        <span className="text-lg">{country.flag}</span>
                        <span className="flex-1 text-sm">{country.name}</span>
                        <span className="text-xs text-oto-muted dark:text-oto-night-muted">{country.code}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <input
              id="signup-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              value={formData.phone}
              onChange={handleChange}
              placeholder="Phone (optional)"
              className={`${INPUT_BASE} flex-1 min-w-0 border-oto-stroke dark:border-oto-night-stroke`}
            />
          </div>
        </div>

        <PasswordField label="Password" name="password" autoComplete="new-password" value={formData.password} onChange={handleChange} required minLength={6} placeholder="At least 6 characters" />
        <PasswordField
          label="Confirm password"
          name="confirmPassword"
          autoComplete="new-password"
          value={formData.confirmPassword}
          onChange={handleChange}
          required
          placeholder="Re-enter your password"
          error={mismatch ? 'Passwords do not match' : undefined}
        />

        <label className="flex items-start gap-2.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={agreedToTerms}
            onChange={(e) => setAgreedToTerms(e.target.checked)}
            className="mt-0.5 w-4 h-4 rounded border-oto-stroke dark:border-oto-night-stroke accent-indigo-600 focus:ring-2 focus:ring-oto-brand/40"
          />
          <span className="text-sm text-oto-soft dark:text-oto-night-soft">
            I agree to the{' '}
            <Link to="/terms" className="font-semibold text-oto-brand dark:text-oto-night-brand hover:underline">Terms and Conditions</Link>
          </span>
        </label>

        <PrimaryButton loading={loading} loadingLabel="Creating account…">Create {productLabel(product)} account</PrimaryButton>
      </form>
      <p className="mt-3 text-center text-xs text-slate-500 dark:text-zinc-400">After signup you will open {destination}.</p>
      </div>
    </AuthShell>
    </>
  );
}

export default Signup;
