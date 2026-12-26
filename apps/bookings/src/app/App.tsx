import { getSession, signOut, onAuthStateChange } from '@/api/auth';
import { getCurrentProfile } from '@/api/profiles';
import { clearReadCache } from '@/api/readCache';
import { Routes, Route, Navigate, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Box, CircularProgress, Toolbar } from '@mui/material';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CustomThemeProvider } from '@/shared/context/ThemeContext';

import Header from '@/shared/ui/Header';
import LightsaberCursor from '@/shared/ui/LightsaberCursor';
import { LayoutProvider, useLayout } from '@/shared/context/LayoutContext';
import { hasProfileAccess } from '@/features/access/model/accessExpiry';

const loadSidebar = () => import('./layout/Sidebar');
const Sidebar = lazy(loadSidebar);

const loadLoginPage = () => import('@/pages/login/LoginPage');
const loadAboutPage = () => import('@/pages/about/AboutPage');
const loadBookingsPage = () => import('@/pages/bookings/BookingsPage');
const loadCollectionsPage = () => import('@/pages/collections/CollectionsPage');
const loadAccessPage = () => import('@/pages/access/AccessPage');
const loadBugPage = () => import('@/pages/bug/FeedbackPage');
const loadDocumentPage = () => import('@/pages/document/HelpPage');
const loadMaintenancePage = () => import('@/pages/maintenance/MaintenancePage');
const loadPrivacyPolicyPage = () => import('@/pages/privacy-policy/PrivacyPage');
const loadReportPage = () => import('@/pages/report/ReportsPage');
const loadSettingsPage = () => import('@/pages/settings/SettingsPage');
const loadTermsOfServicePage = () => import('@/pages/terms-of-service/TermsPage');

const LoginPage = lazy(loadLoginPage);
const AboutPage = lazy(loadAboutPage);
const BookingsPage = lazy(loadBookingsPage);
const CollectionsPage = lazy(loadCollectionsPage);
const AccessPage = lazy(loadAccessPage);
const BugPage = lazy(loadBugPage);
const DocumentPage = lazy(loadDocumentPage);
const MaintenancePage = lazy(loadMaintenancePage);
const PrivacyPolicyPage = lazy(loadPrivacyPolicyPage);
const ReportPage = lazy(loadReportPage);
const SettingsPage = lazy(loadSettingsPage);
const TermsOfServicePage = lazy(loadTermsOfServicePage);

const routeLoaders: Record<string, () => Promise<unknown>> = {
  '/login': loadLoginPage,
  '/about': loadAboutPage,
  '/bookings': loadBookingsPage,
  '/collections': loadCollectionsPage,
  '/access': loadAccessPage,
  '/bug': loadBugPage,
  '/document': loadDocumentPage,
  '/maintenance': loadMaintenancePage,
  '/privacy': loadPrivacyPolicyPage,
  '/report': loadReportPage,
  '/settings': loadSettingsPage,
  '/terms': loadTermsOfServicePage,
};

function prefetchRoute(path: string) {
  const loader = routeLoaders[path];
  if (loader) {
    void loader().catch(() => {});
  }
}

type User = {
  id: string;
  name: string;
  avatarUrl?: string;
  authorisation?: boolean;
  analytics?: boolean;
  settings?: boolean;
};

function RouteFallback() {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '40vh', flex: 1 }}>
      <CircularProgress size={28} />
    </Box>
  );
}

function RequirePermission({
  permission,
  user,
  children,
}: {
  permission: 'authorisation' | 'analytics' | 'settings';
  user: User;
  children: React.ReactNode;
}) {
  if (!user[permission]) {
    return <Navigate to="/bookings" replace />;
  }
  return <>{children}</>;
}

function AuthenticatedLayout({
  currentUser,
  setCurrentUser,
}: {
  currentUser: User | undefined;
  setCurrentUser: React.Dispatch<React.SetStateAction<User | undefined>>;
}) {
  const { open, onToggle, drawerWidth } = useLayout();
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const checkingRef = useRef(false);
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  // Start downloading the active route and sidebar chunks immediately in parallel with auth verification.
  useEffect(() => {
    void loadSidebar().catch(() => {});
    prefetchRoute(location.pathname);
  }, [location.pathname]);

  const verifyProfile = useCallback(async () => {
    if (checkingRef.current || !mountedRef.current) return;
    checkingRef.current = true;
    try {
      const {
        data: { session },
        error: sessionError,
      } = await getSession();

      const { data: profile, error } =
        session?.user.email && !sessionError
          ? await getCurrentProfile(session.user.email)
          : { data: null, error: null };

      if (!mountedRef.current) return;
      if (!session || !profile || error || !hasProfileAccess(profile)) {
        clearReadCache();
        setCurrentUser(undefined);
        setLoading(true);
        navigate('/login', { replace: true });
        if (session) await signOut({ scope: 'local' });
        return;
      }

      setCurrentUser({
        id: session.user.id,
        name: profile.full_name || session.user.user_metadata.full_name || 'User',
        avatarUrl:
          profile.profile_url ||
          session.user.user_metadata.avatar_url ||
          session.user.user_metadata.picture ||
          undefined,
        settings: profile.settings,
        authorisation: profile.authorisation,
        analytics: profile.analytics,
      });
      setLoading(false);
      clearTimeout(expiryTimerRef.current);
      if (profile.access_expires_at) {
        expiryTimerRef.current = setTimeout(
          () => void verifyProfile(),
          Math.min(2_147_483_647, Math.max(0, Date.parse(profile.access_expires_at) - Date.now())),
        );
      }
    } catch {
      if (mountedRef.current) {
        clearReadCache();
        setCurrentUser(undefined);
        setLoading(true);
        navigate('/login', { replace: true });
      }
    } finally {
      checkingRef.current = false;
    }
  }, [navigate, setCurrentUser]);

  useEffect(() => {
    mountedRef.current = true;
    void verifyProfile();
    // Backend enforcement is immediate. These checks also close an already-open
    // screen after expiry/deactivation and refresh permissions on navigation/focus.
    const interval = setInterval(() => void verifyProfile(), 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void verifyProfile();
    };
    const onFocus = () => void verifyProfile();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    const {
      data: { subscription },
    } = onAuthStateChange(() => {
      clearReadCache();
      // Keep Supabase calls outside its auth callback to avoid a session-lock wait.
      queueMicrotask(() => void verifyProfile());
    });
    return () => {
      mountedRef.current = false;
      clearTimeout(expiryTimerRef.current);
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      subscription.unsubscribe();
    };
  }, [verifyProfile]);

  const didInitialPathCheckRef = useRef(false);
  useEffect(() => {
    if (!didInitialPathCheckRef.current) {
      didInitialPathCheckRef.current = true;
      return;
    }
    void verifyProfile();
  }, [location.pathname, verifyProfile]);

  const handleSignOut = useCallback(async () => {
    clearReadCache();
    setCurrentUser(undefined);
    await signOut();
    navigate('/login');
  }, [navigate, setCurrentUser]);

  if (loading || !currentUser) {
    return null;
  }

  const isBookings = location.pathname === '/bookings';

  return (
    <Box sx={{ display: 'flex', height: '100vh', overflow: 'hidden', width: '100%' }}>
      <Suspense fallback={null}>
        <Sidebar
          drawerWidth={drawerWidth}
          open={open}
          onToggle={onToggle}
          onSignOut={handleSignOut}
          currentUser={currentUser}
          onPrefetchRoute={prefetchRoute}
        />
      </Suspense>
      <Header />
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          p: 0,
          ml: open ? `${drawerWidth}px` : 0,
          width: open ? `calc(100% - ${drawerWidth}px)` : '100%',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          height: '100vh', // Explicitly strict height
          overflow: 'hidden',
        }}
      >
        <Toolbar />
        <Box
          sx={{
            flex: 1,
            display: isBookings ? 'flex' : 'block',
            flexDirection: 'column',
            minHeight: 0,
            overflow: isBookings ? 'hidden' : 'auto',
            bgcolor: 'background.default',
            pt: isBookings ? 0 : { xs: 2, md: 3 },
            px: isBookings ? 0 : { xs: 1, md: 3 },
            pb: isBookings ? 0 : { xs: 8, md: 10 },
          }}
        >
          <Suspense fallback={<RouteFallback />}>
            <Outlet key={currentUser.id} />
          </Suspense>
        </Box>
      </Box>
    </Box>
  );
}

function App() {
  const [currentUser, setCurrentUser] = useState<User | undefined>(undefined);

  return (
    <CustomThemeProvider>
      <LayoutProvider>
        <LightsaberCursor />
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
            <Route path="/terms" element={<TermsOfServicePage />} />
            <Route path="/privacy-policy" element={<Navigate to="/privacy" replace />} />
            <Route path="/terms-of-service" element={<Navigate to="/terms" replace />} />

            <Route
              element={<AuthenticatedLayout currentUser={currentUser} setCurrentUser={setCurrentUser} />}
            >
              <Route path="/bookings" element={<BookingsPage />} />
              <Route path="/collections" element={<CollectionsPage />} />
              <Route
                path="/access"
                element={
                  currentUser ? (
                    <RequirePermission permission="authorisation" user={currentUser}>
                      <AccessPage />
                    </RequirePermission>
                  ) : null
                }
              />
              <Route path="/bug" element={<BugPage />} />
              <Route path="/document" element={<DocumentPage />} />
              <Route path="/maintenance" element={<MaintenancePage />} />
              <Route
                path="/report"
                element={
                  currentUser ? (
                    <RequirePermission permission="analytics" user={currentUser}>
                      <ReportPage />
                    </RequirePermission>
                  ) : null
                }
              />
              <Route
                path="/settings"
                element={
                  currentUser ? (
                    <RequirePermission permission="settings" user={currentUser}>
                      <SettingsPage />
                    </RequirePermission>
                  ) : null
                }
              />
            </Route>
          </Routes>
        </Suspense>
      </LayoutProvider>
    </CustomThemeProvider>
  );
}

export default App;
