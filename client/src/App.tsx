import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import type { Role } from './types';
import { PageLoading } from './components/ui';
import ErrorBoundary from './components/ErrorBoundary';
import Login from './pages/Login';
import NotFound from './pages/NotFound';
import AdminLayout from './pages/admin/AdminLayout';
import LiveDashboard from './pages/admin/LiveDashboard';
import Exams from './pages/admin/Exams';
import ExamEditor from './pages/admin/ExamEditor';
import Candidates from './pages/admin/Candidates';
import Results from './pages/admin/Results';
import Report from './pages/admin/Report';
import CandidateHome from './pages/candidate/CandidateHome';

// The exam runner pulls in the ML runtimes (tfjs, MediaPipe) — load it only when needed.
const ExamRunner = lazy(() => import('./pages/candidate/ExamRunner'));

// Each portal needs its own sign-in; being signed in to the other one doesn't count.
function RequireRole({ role, children }: { role: Role; children: JSX.Element }) {
  const { users, ready } = useAuth();
  if (!ready) return <PageLoading />;
  if (!users[role]) return <Navigate to="/login" replace />;
  return children;
}

function Home() {
  const { user, ready } = useAuth();
  if (!ready) return <PageLoading />;
  return <Navigate to={!user ? '/login' : user.role === 'admin' ? '/admin' : '/candidate'} replace />;
}

export default function App() {
  return (
    <ErrorBoundary>
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<Login />} />
      <Route path="/admin" element={<RequireRole role="admin"><AdminLayout /></RequireRole>}>
        <Route index element={<LiveDashboard />} />
        <Route path="exams" element={<Exams />} />
        <Route path="exams/:id" element={<ExamEditor />} />
        <Route path="candidates" element={<Candidates />} />
        <Route path="results" element={<Results />} />
        <Route path="results/:id" element={<Report />} />
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="/candidate" element={<RequireRole role="candidate"><CandidateHome /></RequireRole>} />
      <Route
        path="/candidate/exam/:sessionId"
        element={<RequireRole role="candidate"><Suspense fallback={<PageLoading />}><ExamRunner /></Suspense></RequireRole>}
      />
      <Route path="*" element={<NotFound />} />
    </Routes>
    </ErrorBoundary>
  );
}
