import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { usePageMeta } from './hooks/usePageMeta';

const Home = lazy(() => import('./pages/Home'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const StudentWelcome = lazy(() => import('./pages/StudentWelcome'));
const ResumePage = lazy(() => import('./pages/ResumePage'));
const StudentDashboard = lazy(() => import('./pages/StudentDashboard'));
const StudentNotifications = lazy(() => import('./pages/StudentNotifications'));
const PanelAllocationsView = lazy(() =>
  import('./components/PanelAllocationsView').then(({ PanelAllocationsView }) => ({
    default: PanelAllocationsView,
  })),
);
const FacultyDashboard = lazy(() => import('./pages/ProfessorDashboard'));
const HODDashboard = lazy(() => import('./pages/HODDashboard'));
const RoleSelector = lazy(() => import('./pages/RoleSelector'));
const InternshipCoordinatorDashboard = lazy(() => import('./pages/InternshipCoordinatorDashboard'));
const AboutUs = lazy(() => import('./pages/AboutUs'));

// ─── Role → route mapping ─────────────────────────────────────────────────────
const ROLE_ROUTES: Record<string, string> = {
  HOD:                      '/hod/dashboard',
  INTERNSHIP_COORDINATOR:   '/internship-coordinator/dashboard',
  PROJECT_COORDINATOR:      '/project-coordinator/dashboard',
};

// Returns the correct landing path for a professor after login.
// • 0 known roles  → regular faculty dashboard
// • 1 known role   → that role's dashboard directly
// • 2+ known roles → role selector screen
function professorLanding(user: ReturnType<typeof useAuth>['user']): string {
  const roles = (user?.roles ?? []).filter(r => ROLE_ROUTES[r]);
  if (roles.length === 0) return '/faculty/dashboard';
  if (roles.length === 1) return ROLE_ROUTES[roles[0]];
  return '/select-role';
}

// ─── UnauthorizedPage ─────────────────────────────────────────────────────────
function UnauthorizedPage() {
  const { user } = useAuth();
  const landing  = user ? professorLanding(user) : '/login';
  return (
    <div style={{
      minHeight: '100vh', display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center',
      background: 'var(--ds-bg)', gap: 20, padding: 24,
    }}>
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--ds-brand-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
      </svg>
      <div style={{ textAlign: 'center' }}>
        <p style={{ fontSize: 22, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 8 }}>Access Denied</p>
        <p style={{ fontSize: 14, color: 'var(--ds-text-body)', marginBottom: 24 }}>You don't have the required role to view this page.</p>
        <a href={landing} style={{
          display: 'inline-block', padding: '10px 28px', fontSize: 14, fontWeight: 600,
          background: 'var(--ds-brand)', color: 'var(--ds-on-brand)', borderRadius: 8, textDecoration: 'none',
        }}>
          Go to my dashboard
        </a>
      </div>
    </div>
  );
}

// ─── ProtectedRoute ───────────────────────────────────────────────────────────
interface ProtectedRouteProps {
  children: React.ReactNode;
  requiredRole?: 'student' | 'professor';
  requiredRoleCode?: string;   // e.g. 'HOD' | 'INTERNSHIP_COORDINATOR'
}

function ProtectedRoute({ children, requiredRole, requiredRoleCode }: ProtectedRouteProps) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--ds-bg)' }}>
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--ds-brand-text)" strokeWidth="2.5" strokeLinecap="round"
          style={{ animation: 'spin 0.8s linear infinite' }}>
          <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
        </svg>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;

  // Wrong base role (student vs professor)
  if (requiredRole && user.role !== requiredRole) {
    const redirect = user.role === 'student' ? '/student/dashboard' : professorLanding(user);
    return <Navigate to={redirect} replace />;
  }

  // Specific role_code check — show 403 page rather than redirect
  if (requiredRoleCode && !user.roles?.includes(requiredRoleCode)) {
    return <UnauthorizedPage />;
  }

  return <>{children}</>;
}

// ─── GuestRoute ───────────────────────────────────────────────────────────────
function GuestRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user) {
    const redirect = user.role === 'professor' ? professorLanding(user) : '/student/dashboard';
    return <Navigate to={redirect} replace />;
  }
  return <>{children}</>;
}

// ─── Route table ──────────────────────────────────────────────────────────────
function AppRoutes() {
  usePageMeta();
  return (
    <Suspense fallback={<div role="status" style={{ padding: 24, textAlign: 'center' }}>Loading page...</div>}>
      <Routes>
        {/* ── Public ── */}
        <Route path="/"       element={<Home />} />
        <Route path="/about"  element={<AboutUs />} />
        <Route path="/resume" element={<ResumePage />} />

        {/* ── Auth ── */}
        <Route path="/login" element={<GuestRoute><LoginPage /></GuestRoute>} />
        <Route path="/student/login" element={<Navigate to="/login" replace />} />
        <Route path="/faculty/login" element={<Navigate to="/login" replace />} />

        {/* ── Role selector (multi-role professors) ── */}
        <Route path="/select-role"
          element={
            <ProtectedRoute requiredRole="professor">
              <RoleSelector />
            </ProtectedRoute>
          }
        />

        {/* ── Student ── */}
        <Route path="/student/welcome"
          element={<ProtectedRoute requiredRole="student"><StudentWelcome /></ProtectedRoute>}
        />
        <Route path="/student/dashboard"
          element={<ProtectedRoute requiredRole="student"><StudentDashboard /></ProtectedRoute>}
        />
        <Route path="/student/notifications"
          element={<ProtectedRoute requiredRole="student"><StudentNotifications /></ProtectedRoute>}
        />
        <Route path="/panel-allocations/:type/:year"
          element={<ProtectedRoute><PanelAllocationsView /></ProtectedRoute>}
        />

        {/* ── Regular faculty ── */}
        <Route path="/faculty/dashboard"
          element={<ProtectedRoute requiredRole="professor"><FacultyDashboard /></ProtectedRoute>}
        />
        <Route path="/faculty/internships"  element={<Navigate to="/faculty/dashboard" replace />} />
        <Route path="/faculty/projects"     element={<Navigate to="/faculty/dashboard" replace />} />
        <Route path="/faculty/students"     element={<Navigate to="/faculty/dashboard" replace />} />
        <Route path="/faculty/announcements" element={<Navigate to="/faculty/dashboard" replace />} />

        {/* ── HOD ── */}
        <Route path="/hod/dashboard"
          element={
            <ProtectedRoute requiredRole="professor" requiredRoleCode="HOD">
              <HODDashboard />
            </ProtectedRoute>
          }
        />

        {/* ── Internship Coordinator ── */}
        <Route path="/internship-coordinator/dashboard"
          element={
            <ProtectedRoute requiredRole="professor" requiredRoleCode="INTERNSHIP_COORDINATOR">
              <InternshipCoordinatorDashboard />
            </ProtectedRoute>
          }
        />

        {/* ── Project Coordinator (placeholder — own dashboard in a later phase) ── */}
        <Route path="/project-coordinator/dashboard"
          element={
            <ProtectedRoute requiredRole="professor" requiredRoleCode="PROJECT_COORDINATOR">
              {/* Reuses internship coordinator shell with PROJECT_COORDINATOR role */}
              <InternshipCoordinatorDashboard />
            </ProtectedRoute>
          }
        />

        {/* No university-admin role or data-backed dashboard exists yet. */}
        <Route path="/university/dashboard" element={<Navigate to="/" replace />} />

        {/* ── Fallback ── */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
