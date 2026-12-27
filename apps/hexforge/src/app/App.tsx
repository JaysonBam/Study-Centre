import { Suspense, createElement, lazy, type ComponentType } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppProviders } from '@/app/providers/AppProviders';
import { AuthGuard } from '@/app/guards/AuthGuard';

const PUBLIC_OR_AUTH_PATHS = new Set([
  '/login',
  '/auth-callback',
  '/about',
  '/home',
  '/homepage',
  '/privacy',
  '/privacy-policy',
  '/terms',
  '/terms-of-service',
  '/terms-and-conditions',
]);

// Preloadable route wrapper: once preloaded, renders synchronously without hitting
// React.lazy or React 19's 300ms Suspense fallback reveal throttle, while keeping
// non-preloaded routes (like /login) completely split from the workspace bundle.
function createPreloadable(loader: () => Promise<{ default: ComponentType }>) {
  let resolved: ComponentType | null = null;
  let pending: Promise<{ default: ComponentType }> | null = null;

  const preload = () => {
    if (resolved) return Promise.resolve({ default: resolved });
    if (!pending) {
      pending = loader().then(
        (module) => {
          resolved = module.default;
          return module;
        },
        (error) => {
          pending = null;
          throw error;
        },
      );
    }
    return pending;
  };

  const LazyComponent = lazy(preload);
  const Component = () => (resolved ? createElement(resolved) : createElement(LazyComponent));
  return { Component, preload };
}

const workspaceEntry = createPreloadable(() => import('./Workspace'));
const dashboardEntry = createPreloadable(() =>
  import('@/pages/dashboard/DashboardPage').then((module) => ({ default: module.Dashboard })),
);
const projectsEntry = createPreloadable(() =>
  import('@/pages/projects/ProjectsPage').then((module) => ({ default: module.ProjectsPage })),
);
const projectTimelineEntry = createPreloadable(() =>
  import('@/pages/project/ProjectTimelinePage').then((module) => ({ default: module.ProjectTimeline })),
);
const settingsEntry = createPreloadable(() =>
  import('@/pages/settings/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);

const preloadInitialWorkspace = (): Promise<unknown> | null => {
  if (typeof window === 'undefined') return null;
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  if (PUBLIC_OR_AUTH_PATHS.has(pathname.toLowerCase())) return null;

  const tasks: Array<Promise<unknown>> = [workspaceEntry.preload()];
  if (pathname === '/') tasks.push(dashboardEntry.preload());
  else if (pathname === '/projects') tasks.push(projectsEntry.preload());
  else if (pathname.startsWith('/project/')) tasks.push(projectTimelineEntry.preload());
  else if (pathname === '/settings') tasks.push(settingsEntry.preload());

  return Promise.all(tasks).catch(() => undefined);
};

// Start fetching signed-in workspace + route chunks at module boot in parallel with auth init.
const initialWorkspacePreload = preloadInitialWorkspace();
const waitForInitialWorkspace = () => initialWorkspacePreload ?? Promise.resolve();

const Workspace = workspaceEntry.Component;
const Dashboard = dashboardEntry.Component;
const ProjectsPage = projectsEntry.Component;
const ProjectTimeline = projectTimelineEntry.Component;
const SettingsPage = settingsEntry.Component;
const LoginPage = lazy(() => import('@/pages/login/page'));
const AuthCallbackPage = lazy(() => import('@/pages/auth-callback/page'));
const PublicAppInfoPage = lazy(() =>
  import('@/pages/public/LegalPages').then((module) => ({ default: module.PublicAppInfoPage })),
);
const PrivacyPolicyPage = lazy(() =>
  import('@/pages/public/LegalPages').then((module) => ({ default: module.PrivacyPolicyPage })),
);
const TermsOfServicePage = lazy(() =>
  import('@/pages/public/LegalPages').then((module) => ({ default: module.TermsOfServicePage })),
);

const routeFallback = (
  <div className="flex min-h-screen items-center justify-center bg-slate-100 dark:bg-slate-900 px-4 text-sm font-bold text-slate-700 dark:text-slate-300">
    Loading...
  </div>
);

export default function App() {
  return (
    <AppProviders>
      <Suspense fallback={routeFallback}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/auth-callback" element={<AuthCallbackPage />} />
          <Route path="/about" element={<PublicAppInfoPage />} />
          <Route path="/home" element={<PublicAppInfoPage />} />
          <Route path="/homepage" element={<PublicAppInfoPage />} />
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
          <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsOfServicePage />} />
          <Route path="/terms-of-service" element={<TermsOfServicePage />} />
          <Route path="/terms-and-conditions" element={<TermsOfServicePage />} />
          <Route
            path="/"
            element={
              <AuthGuard waitForReady={waitForInitialWorkspace}>
                <Workspace />
              </AuthGuard>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="projects" element={<ProjectsPage />} />
            <Route path="project/:id" element={<ProjectTimeline />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </AppProviders>
  );
}
