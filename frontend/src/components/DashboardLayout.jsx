import { Suspense, useState, useEffect } from 'react';
import { DashboardPageFallback } from './loadingFallbacks';
import { useLocation, useNavigate } from 'react-router-dom';
import Sidebar from './Sidebar';
import MobileDock from './MobileDock';
import IdentityVerificationBanner from './IdentityVerificationBanner';
import { MobileSidebarContext } from '../context/MobileSidebarContext';
import { useAuth } from '../context/AuthContext';
import { shouldShowIdentityBanner } from '../utils/identityBanner';
import RecordingAutoDownloader from './RecordingAutoDownloader';
import CallbackReminder from './leads/CallbackReminder';

const MenuIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);

const CloseIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
  </svg>
);

const BackIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
  </svg>
);

// Routes that show the mobile docked bar, and which tab is highlighted (null = none).
const DOCK_ROUTES = {
  '/contacts': 'people',
  '/profile': 'me',
  '/support': 'me',
  '/dashboard': null,
  '/analytics': null,
  '/campaign': null,
};

function DashboardLayout({ children }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { token, user } = useAuth();
  const emailBannerPad = Boolean(token && user?.isEmailVerified === false);

  // Pages that should open sidebar instead of going back
  const pagesWithSidebarToggle = [
    '/dashboard',
    '/recents',
    '/voice',
    '/campaign',
    '/support',
    '/leads'
  ];

  // Pages that have their own back button, so hide the mobile button completely
  const pagesWithOwnBackButton = [
    '/subscription-details'
  ];

  // Sidebar toggle is merged into the page header (Dashboard / Profile / Billing)
  const pagesWithMergedMobileHeader = ['/dashboard', '/analytics', '/profile', '/billing', '/buy-number', '/identity-verification'];

  const shouldToggleSidebar = pagesWithSidebarToggle.includes(location.pathname);
  const shouldHideMobileButton = pagesWithOwnBackButton.includes(location.pathname);
  const mergedMobileHeader = pagesWithMergedMobileHeader.includes(location.pathname);
  
  const handleButtonClick = () => {
    if (shouldToggleSidebar) {
      // Open/close the drawer on pages that have one
      setMobileMenuOpen(!mobileMenuOpen);
    } else {
      // Go back on other pages
      navigate(-1);
    }
  };

  // Voice (/recents, /voice) renders its own docked bar so it can switch tabs in place.
  const isVoiceRoute = location.pathname === '/recents' || location.pathname === '/voice';
  const voiceEnabled = user?.features?.voiceEnabled !== false;
  const dockActive = DOCK_ROUTES[location.pathname];
  const showDock = Boolean(token) && voiceEnabled && !isVoiceRoute && dockActive !== undefined;

  const handleDockSelect = (id) => {
    setMobileMenuOpen(false);
    if (id === 'people') navigate('/contacts');
    else if (id === 'me') navigate('/profile');
    else {
      const tab = id === 'inbox' ? 'chats' : id === 'dialer' ? 'dialer' : 'recents';
      navigate('/recents', { state: { tab } });
    }
  };

  const identityBannerVisible = shouldShowIdentityBanner({
    token,
    user,
    pathname: location.pathname,
  });

  const showFloatingMobileBtn =
    !shouldHideMobileButton &&
    !mergedMobileHeader &&
    !isVoiceRoute &&
    !showDock &&
    !identityBannerVisible;

  const mobileMenuForBanner =
    identityBannerVisible &&
    !shouldHideMobileButton &&
    !mergedMobileHeader &&
    !isVoiceRoute
      ? {
          onClick: handleButtonClick,
          ariaLabel: shouldToggleSidebar ? 'Toggle menu' : 'Go back',
          icon: shouldToggleSidebar ? (mobileMenuOpen ? 'close' : 'menu') : 'back',
        }
      : null;

  const sidebarContextValue = {
    toggleSidebar: () => setMobileMenuOpen((o) => !o),
    closeSidebar: () => setMobileMenuOpen(false),
    isOpen: mobileMenuOpen,
  };

  return (
    <MobileSidebarContext.Provider value={sidebarContextValue}>
      <div className="h-[100dvh] lg:h-screen w-screen flex flex-col lg:flex-row overflow-hidden bg-gray-50 dark:bg-slate-900">
        {/* Mobile Back/Sidebar — hidden when page merges menu into its own header */}
        {showFloatingMobileBtn && (
          <button
            onClick={handleButtonClick}
            className={`lg:hidden fixed left-3 z-40 w-10 h-10 bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-300 rounded-lg flex items-center justify-center shadow-lg hover:bg-gray-50 dark:hover:bg-slate-700 border border-gray-200 dark:border-slate-600 transition-all duration-300 ${
              emailBannerPad ? 'top-[4.25rem]' : 'top-3'
            }`}
            aria-label={shouldToggleSidebar ? "Toggle menu" : "Go back"}
          >
            {shouldToggleSidebar ? (mobileMenuOpen ? <CloseIcon /> : <MenuIcon />) : <BackIcon />}
          </button>
        )}

        <Sidebar mobileMenuOpen={mobileMenuOpen} setMobileMenuOpen={setMobileMenuOpen} />
        <div
          className={`flex-1 min-h-0 overflow-auto bg-gray-50 dark:bg-slate-800 lg:ml-0 ${
            emailBannerPad ? 'pt-12 sm:pt-14' : 'pt-0'
          }`}
        >
          <IdentityVerificationBanner mobileMenuButton={mobileMenuForBanner} />
          <Suspense fallback={<DashboardPageFallback />}>{children}</Suspense>
        </div>
        {showDock && <MobileDock active={dockActive} onSelect={handleDockSelect} />}
        <RecordingAutoDownloader />
        {Boolean(token) && voiceEnabled && <CallbackReminder />}
      </div>
    </MobileSidebarContext.Provider>
  );
}

export default DashboardLayout;
