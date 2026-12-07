import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Toasts } from './components/Toasts';
import { canModerate, useAuth } from './store/auth';

const Workbench = lazy(() => import('./pages/Workbench'));
const Login = lazy(() => import('./pages/auth/Login'));
const Register = lazy(() => import('./pages/auth/Register'));
const ForgotPassword = lazy(() => import('./pages/auth/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/auth/ResetPassword'));
const MyWorks = lazy(() => import('./pages/MyWorks'));
const NewWork = lazy(() => import('./pages/NewWork'));
const Community = lazy(() => import('./pages/Community'));
const CommunityWork = lazy(() => import('./pages/CommunityWork'));
const Favorites = lazy(() => import('./pages/Favorites'));
const Profile = lazy(() => import('./pages/Profile'));
const Settings = lazy(() => import('./pages/Settings'));
const NotFound = lazy(() => import('./pages/NotFound'));
const VerifyEmail = lazy(() => import('./pages/auth/VerifyEmail'));
const AdminReports = lazy(() => import('./pages/admin/Reports'));

function Loading() {
  return (
    <div className="empty" style={{ height: '100dvh' }}>
      <span className="spinner" aria-hidden="true" />
      <span>加载中…</span>
    </div>
  );
}

/** Pages that need an account. Redirects to /login?next=… */
function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status);
  const loc = useLocation();
  if (status === 'unknown') return <Loading />;
  if (status === 'anon') return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

/** Moderator / admin pages. Others get a 404 (like the API). */
function RequireModerator({ children }: { children: ReactNode }) {
  const user = useAuth((s) => s.user);
  return (
    <RequireAuth>
      {canModerate(user?.role) ? children : <NotFound />}
    </RequireAuth>
  );
}

function Home() {
  const status = useAuth((s) => s.status);
  if (status === 'unknown') return <Loading />;
  return <Navigate to={status === 'authed' ? '/works' : '/community'} replace />;
}

export default function App() {
  const init = useAuth((s) => s.init);
  useEffect(() => {
    void init();
  }, [init]);

  return (
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/reset" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/community" element={<Community />} />
          <Route path="/community/:id" element={<CommunityWork />} />
          <Route path="/u/:handle" element={<Profile />} />
          <Route path="/works" element={<RequireAuth><MyWorks /></RequireAuth>} />
          <Route path="/new" element={<RequireAuth><NewWork /></RequireAuth>} />
          <Route path="/favorites" element={<RequireAuth><Favorites /></RequireAuth>} />
          <Route path="/settings" element={<RequireAuth><Settings /></RequireAuth>} />
          <Route path="/w/:workId" element={<RequireAuth><Workbench /></RequireAuth>} />
          <Route path="/admin/reports" element={<RequireModerator><AdminReports /></RequireModerator>} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      <Toasts />
    </BrowserRouter>
  );
}
