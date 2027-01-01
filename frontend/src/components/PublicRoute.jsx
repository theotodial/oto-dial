import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { authTargets, initialProductForLocation, isAuthRedirectHeld, resolvePostAuthPath } from '../utils/authProduct';

/**
 * PublicRoute Component
 *
 * Prevents authenticated users from accessing login/signup pages.
 * Sends them to the product they chose, instead of always opening the dialer.
 */
function PublicRoute({ children }) {
  const { isAuthenticated } = useAuth();
  const location = useLocation();

  if (isAuthenticated && !isAuthRedirectHeld()) {
    const product = initialProductForLocation(location);
    return <Navigate to={resolvePostAuthPath({ product, ...authTargets(location) })} replace />;
  }

  return children;
}

export default PublicRoute;
