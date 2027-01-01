import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

/**
 * Auth gate: redirect if no token only. Never blocks first paint with a full-app skeleton.
 */
function ProtectedRoute({ children }) {
  const auth = useAuth();
  const isAuthenticated = auth?.isAuthenticated ?? false;
  const location = useLocation();

  if (!isAuthenticated) {
    const qs = new URLSearchParams(location.search || '');
    if (!qs.get('product')) {
      if (location.pathname.startsWith('/otovoice')) qs.set('product', 'otovoice');
      else if (!location.pathname.startsWith('/adminbobby')) qs.set('product', 'otodial');
    }
    const search = qs.toString();
    return <Navigate to={`/login${search ? `?${search}` : ''}`} state={{ from: location }} replace />;
  }

  return children;
}

export default ProtectedRoute;
