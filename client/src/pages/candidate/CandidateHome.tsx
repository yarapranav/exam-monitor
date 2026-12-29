import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import Icon from '../../components/Icon';
import { Alert, Empty, Logo, PageLoading, StatusBadge } from '../../components/ui';
import type { CandidateSession } from '../../types';
import { plural } from '../../lib/format';

const ACTION: Record<CandidateSession['status'], string> = {
  assigned: 'Start exam',
  a1: 'Resume Assessment 1',
  break: 'Open break room',
  a2: 'Resume Assessment 2',
  completed: '',
};

export function CandidateHeader() {
  const { user, logout } = useAuth();
  return (
    <header className="border-b border-neutral-200 bg-white">
      <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
        <Link to="/candidate"><Logo subtitle="Candidate portal" /></Link>
        <div className="flex items-center gap-3">
          <span className="hidden text-sm text-neutral-600 sm:inline">{user?.name}</span>
          <button className="btn-ghost btn-sm" onClick={logout}><Icon name="logout" /> Sign out</button>
        </div>
      </div>
    </header>
  );
}

function Part({ label, title, meta, muted }: { label: string; title: string; meta: string; muted?: boolean }) {
  return (
    <div className={`rounded-md border px-4 py-3 ${muted ? 'border-dashed border-neutral-300 bg-neutral-50' : 'border-neutral-200 bg-white'}`}>
      <div className="section-label">{label}</div>
      <div className="mt-1 font-medium text-neutral-950">{title}</div>
      <div className="mt-0.5 text-xs text-neutral-500">{meta}</div>
    </div>
  );
}

export default function CandidateHome() {
  const { user } = useAuth();
  const [sessions, setSessions] = useState<CandidateSession[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get<CandidateSession[]>('/candidate/sessions').then(setSessions).catch((e) => setError(e.message));
  }, []);

  return (
    <div className="min-h-screen bg-neutral-50">
      <CandidateHeader />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <h1 className="text-[22px] font-semibold tracking-tight text-neutral-950">Welcome, {user?.name.split(' ')[0]}</h1>
        <p className="mt-1 text-sm text-neutral-600">Your assigned exams are listed below. Use Chrome or Edge on a computer with a webcam and microphone.</p>

        <div className="mt-8 space-y-4">
          {error && <Alert>{error}</Alert>}
          {!sessions && !error && <PageLoading />}
          {sessions?.length === 0 && <div className="card"><Empty icon="file" title="No exams assigned">Your administrator has not assigned an exam to you yet.</Empty></div>}
          {sessions?.map((s) => (
            <section key={s.id} className="card">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-neutral-950">{s.exam.title}</h2>
                    <StatusBadge status={s.status} />
                  </div>
                  {s.exam.description && <p className="mt-1 max-w-2xl text-sm text-neutral-600">{s.exam.description}</p>}
                </div>
                {ACTION[s.status]
                  ? <Link to={`/candidate/exam/${s.id}`} className="btn-primary"><Icon name="play" className="h-3.5 w-3.5" /> {ACTION[s.status]}</Link>
                  : <span className="inline-flex items-center gap-1.5 text-sm font-medium text-neutral-700"><Icon name="check" /> Submitted</span>}
              </div>
              <div className="grid gap-3 p-5 sm:grid-cols-3">
                <Part label="Part 1 · monitored" title={s.assessments[0]?.title ?? 'Assessment 1'} meta={`${s.assessments[0]?.duration_minutes} min · ${plural(s.assessments[0]?.question_count, 'question')}`} />
                <Part label="Break · not monitored" title={plural(s.exam.break_minutes, 'minute')} meta="Camera off" muted />
                <Part label="Part 2 · monitored" title={s.assessments[1]?.title ?? 'Assessment 2'} meta={`${s.assessments[1]?.duration_minutes} min · ${plural(s.assessments[1]?.question_count, 'question')}`} />
              </div>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
