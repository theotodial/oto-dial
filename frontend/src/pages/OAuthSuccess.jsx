import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import API from '../api';
import { persistFirstTouch } from '../utils/firstTouchAttribution';
import {
  normalizeProduct,
  readOAuthNext,
  readStoredAuthProduct,
  rememberAuthProduct,
  rememberOAuthNext,
  resolvePostAuthPath,
} from '../utils/authProduct';

function OAuthSuccess() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { setAuthFromToken, refreshUser } = useAuth();

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      const token = searchParams.get('token');
      const product = normalizeProduct(searchParams.get('product')) || readStoredAuthProduct() || 'otovoice';

      if (!token) {
        navigate(`/login?product=${product}`, { replace: true });
        return;
      }

      try {
        rememberAuthProduct(product);
        setAuthFromToken(token);
        await refreshUser();
        // The server only stores this for newly created accounts.
        await persistFirstTouch((url, body) => API.post(url, body), product);
        if (!cancelled) {
          const destination = resolvePostAuthPath({ product, next: readOAuthNext() });
          rememberOAuthNext('');
          navigate(destination, { replace: true });
        }
      } catch (e) {
        console.error('Failed to complete OAuth sign-in', e);
        if (!cancelled) {
          navigate(`/login?product=${product}`, { replace: true });
        }
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [searchParams, navigate, setAuthFromToken, refreshUser]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FFFFFF] dark:bg-[#09090B]">
      <div className="text-center">
        <div className="w-12 h-12 border-4 border-teal-600 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
        <p className="text-[#0F172A] dark:text-[#FAFAFA] font-medium">
          Signing you in with Google...
        </p>
      </div>
    </div>
  );
}

export default OAuthSuccess;
