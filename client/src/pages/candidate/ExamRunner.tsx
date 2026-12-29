import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../api';
import Icon, { type IconName } from '../../components/Icon';
import { Alert, PageLoading, useNow } from '../../components/ui';
import { fmtCountdown, plural } from '../../lib/format';
import type { AutoReason, CandidateSession } from '../../types';
import AssessmentView from './AssessmentView';
import { CandidateHeader } from './CandidateHome';
import SystemCheck, { requestMedia, type CheckResult } from './SystemCheck';

type N = 1 | 2;
type Phase =
  | { kind: 'loading' }
  | { kind: 'intro' }
  | { kind: 'check'; n: N; mode: 'enroll' | 'verify' }
  | { kind: 'ready'; n: N }
  | { kind: 'assessment'; n: N }
  | { kind: 'break' }
  | { kind: 'done' };

// Where a (re)loaded session should land. Without a live camera stream every
// monitored step first goes back through the system check.
function phaseFor(s: CandidateSession): Phase {
  switch (s.status) {
    case 'assigned': return s.enrolled ? { kind: 'check', n: 1, mode: 'verify' } : { kind: 'intro' };
    case 'a1': return { kind: 'check', n: 1, mode: 'verify' };
    case 'break': return { kind: 'break' };
    case 'a2': return { kind: 'check', n: 2, mode: 'verify' };
    default: return { kind: 'done' };
  }
}

const STEPS = ['Instructions', 'System check', 'Assessment 1', 'Break', 'Assessment 2', 'Complete'];

function stepIndex(p: Phase): number {
  switch (p.kind) {
    case 'intro': return 0;
    case 'check': return p.n === 1 ? 1 : 4;
    case 'ready':
    case 'assessment': return p.n === 1 ? 2 : 4;
    case 'break': return 3;
    case 'done': return 5;
    default: return 0;
  }
}

function Stepper({ current }: { current: number }) {
  return (
    <ol className="flex items-center gap-2 overflow-x-auto pb-1" aria-label="Exam progress">
      {STEPS.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s} className="flex shrink-0 items-center gap-2">
            <span
              aria-current={active ? 'step' : undefined}
              className={`flex h-6 w-6 items-center justify-center rounded-full border text-2xs font-semibold ${
                done ? 'border-neutral-950 bg-neutral-950 text-white' : active ? 'border-neutral-950 bg-white text-neutral-950' : 'border-neutral-300 bg-white text-neutral-400'
              }`}
            >
              {done ? <Icon name="check" className="h-3 w-3" strokeWidth={3} /> : i + 1}
            </span>
            <span className={`text-[13px] ${active ? 'font-semibold text-neutral-950' : done ? 'text-neutral-700' : 'text-neutral-400'}`}>{s}</span>
            {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-neutral-300" />}
          </li>
        );
      })}
    </ol>
  );
}

const RULES: { icon: IconName; text: string }[] = [
  { icon: 'user', text: 'Sit alone in a quiet, well-lit room facing the camera. Leaving the camera view for 4 seconds or more counts as a violation.' },
  { icon: 'alert', text: 'Phones, headphones or earphones, books, notes, second screens and other people are not allowed.' },
  { icon: 'eye', text: 'Keep your eyes on the screen. Looking away for 2 seconds or more is a warning, and every 5 warnings count as one violation.' },
  { icon: 'monitor', text: 'Stay on this tab in fullscreen. Switching tabs or windows, or leaving fullscreen, is recorded.' },
  { icon: 'x', text: 'Copy, paste, right-click and developer shortcuts are disabled and logged.' },
  { icon: 'flag', text: 'Serious violations are counted. Reaching the limit submits the assessment automatically.' },
  { icon: 'clock', text: 'Each assessment is timed and is submitted automatically when the time runs out.' },
  { icon: 'coffee', text: 'Assessment 1 is followed by an unmonitored break, then Assessment 2.' },
  { icon: 'camera', text: 'Your camera and microphone are analysed on this device. The examiner sees a small live preview and snapshots of any violations.' },
];

function Intro({ session, onContinue }: { session: CandidateSession; onContinue: () => void }) {
  const [agreed, setAgreed] = useState(false);
  const [a1, a2] = session.assessments;
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-[22px] font-semibold tracking-tight text-neutral-950">{session.exam.title}</h1>
      {session.exam.description && <p className="mt-1 text-sm text-neutral-600">{session.exam.description}</p>}

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <div className="card px-4 py-3"><div className="section-label">Assessment 1</div><div className="mt-1 font-medium">{plural(a1?.duration_minutes, 'minute')}</div><div className="text-xs text-neutral-500">{plural(a1?.question_count, 'question')}</div></div>
        <div className="card border-dashed px-4 py-3"><div className="section-label">Break</div><div className="mt-1 font-medium">{plural(session.exam.break_minutes, 'minute')}</div><div className="text-xs text-neutral-500">Not monitored</div></div>
        <div className="card px-4 py-3"><div className="section-label">Assessment 2</div><div className="mt-1 font-medium">{plural(a2?.duration_minutes, 'minute')}</div><div className="text-xs text-neutral-500">{plural(a2?.question_count, 'question')}</div></div>
      </div>

      <section className="card mt-6">
        <div className="card-header"><h2 className="card-title">Exam rules</h2></div>
        <ul className="divide-y divide-neutral-100">
          {RULES.map((r) => (
            <li key={r.text} className="flex gap-3 px-5 py-3 text-sm text-neutral-800">
              <Icon name={r.icon} className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
              <span>
                {r.text}
                {r.icon === 'flag' && session.exam.max_violations > 0 && <strong className="font-semibold"> Limit: {session.exam.max_violations} per assessment.</strong>}
              </span>
            </li>
          ))}
        </ul>
        <div className="border-t border-neutral-200 bg-neutral-50 px-5 py-4">
          <label className="flex items-start gap-3 text-sm text-neutral-800">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-neutral-950" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            I have read the rules and consent to camera, microphone and screen-activity monitoring during the assessments.
          </label>
          <button className="btn-primary btn-lg mt-4 w-full sm:w-auto" disabled={!agreed} onClick={onContinue}>
            Continue to system check <Icon name="chevronRight" />
          </button>
        </div>
      </section>
    </div>
  );
}

function Ready({ session, n, resume, onStart, error }: { session: CandidateSession; n: N; resume: boolean; onStart: () => void; error: string }) {
  const a = session.assessments[n - 1];
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto max-w-xl">
      <section className="card p-8 text-center">
        <div className="section-label">Part {n} of 2</div>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-neutral-950">{a?.title}</h1>
        <div className="mt-4 flex justify-center gap-6 text-sm text-neutral-700">
          <span className="inline-flex items-center gap-1.5"><Icon name="list" /> {plural(a?.question_count, 'question')}</span>
          <span className="inline-flex items-center gap-1.5"><Icon name="clock" /> {plural(a?.duration_minutes, 'minute')}</span>
        </div>
        <p className="mx-auto mt-6 max-w-sm text-sm text-neutral-600">
          {resume
            ? 'Your timer kept running while you were away. The assessment reopens in fullscreen.'
            : 'The timer starts when you press start. The assessment opens in fullscreen and is submitted automatically when time runs out.'}
        </p>
        {error && <div className="mt-6 text-left"><Alert>{error}</Alert></div>}
        <button className="btn-primary btn-lg mt-6 min-w-[220px]" disabled={busy && !error} onClick={() => { setBusy(true); onStart(); }}>
          <Icon name="maximize" /> {busy && !error ? 'Starting…' : resume ? `Resume Assessment ${n}` : `Start Assessment ${n}`}
        </button>
      </section>
    </div>
  );
}

function AutoNotice({ reason }: { reason: AutoReason }) {
  if (!reason) return null;
  return (
    <div className="mx-auto mb-6 max-w-xl">
      <Alert tone="warning" title="Submitted automatically">
        {reason === 'time'
          ? 'The time limit was reached, so your saved answers were submitted automatically.'
          : 'The limit of serious violations was reached, so your assessment was submitted automatically. The examiner will review the recorded incidents.'}
      </Alert>
    </div>
  );
}

function BreakRoom({ session, offset, onRefresh, onContinue }: { session: CandidateSession; offset: number; onRefresh: () => void; onContinue: () => void }) {
  const now = useNow(1000, offset);
  const left = (session.break_ends_at ?? 0) - now;
  // Poll so an examiner ending the break early is picked up.
  useEffect(() => {
    const t = window.setInterval(onRefresh, 15000);
    return () => window.clearInterval(t);
  }, [onRefresh]);
  return (
    <div className="mx-auto max-w-xl">
      <AutoNotice reason={session.a1_auto_reason} />
      <section className="card p-8 text-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700">
          <Icon name="camera" className="h-3.5 w-3.5" /> Camera off · not monitored
        </span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-neutral-950">Assessment 1 submitted</h1>
        <p className="mt-2 text-sm text-neutral-600">Take a break. Assessment 2 unlocks when the timer reaches zero.</p>
        <div className="mt-8 font-mono text-6xl font-semibold tabular-nums tracking-tight text-neutral-950">{fmtCountdown(left)}</div>
        <p className="mt-2 text-[13px] text-neutral-500">{session.assessments[1]?.title} · {plural(session.assessments[1]?.duration_minutes, 'minute')} · {plural(session.assessments[1]?.question_count, 'question')}</p>
        <button className="btn-primary btn-lg mt-8 min-w-[240px]" disabled={left > 0} onClick={onContinue}>
          {left > 0 ? 'Break in progress' : <>Continue to Assessment 2 <Icon name="chevronRight" /></>}
        </button>
        <p className="mt-4 text-xs text-neutral-500">You may close this page and return from your dashboard when the break ends.</p>
      </section>
    </div>
  );
}

function Done({ session }: { session: CandidateSession }) {
  return (
    <div className="mx-auto max-w-xl">
      <AutoNotice reason={session.a2_auto_reason} />
      <section className="card p-10 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-neutral-950 text-white"><Icon name="check" className="h-6 w-6" strokeWidth={2.5} /></span>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-neutral-950">Exam complete</h1>
        <p className="mt-2 text-sm text-neutral-600">Both assessments have been submitted. Your results will be shared by the examiner. You can now close this window.</p>
        <Link to="/candidate" className="btn-secondary mt-8">Back to dashboard</Link>
      </section>
    </div>
  );
}

function Shell({ phase, children }: { phase: Phase; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-neutral-50">
      <CandidateHeader />
      <div className="border-b border-neutral-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-3 sm:px-6"><Stepper current={stepIndex(phase)} /></div>
      </div>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}

export default function ExamRunner() {
  const { sessionId } = useParams();
  const [session, setSession] = useState<CandidateSession | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [offset, setOffset] = useState(0);
  const [mismatch, setMismatch] = useState<number | null>(null);
  const [error, setError] = useState('');
  const streamRef = useRef<MediaStream | null>(null);
  streamRef.current = stream;

  const applySession = useCallback((s: CandidateSession) => {
    setSession(s);
    setOffset(s.server_now - Date.now());
    return s;
  }, []);

  const fetchSession = useCallback(
    () => api.get<CandidateSession>(`/candidate/sessions/${sessionId}`).then(applySession),
    [sessionId, applySession],
  );

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    setStream(null);
  }, []);

  useEffect(() => {
    fetchSession().then((s) => setPhase(phaseFor(s))).catch((e) => setError(e.message));
  }, [fetchSession]);

  // Release the camera when leaving the page.
  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  const onChecked = async (n: N, mode: 'enroll' | 'verify', s: MediaStream, r: CheckResult) => {
    setStream(s);
    setError('');
    if (mode === 'enroll') {
      try {
        applySession(await api.post<CandidateSession>(`/candidate/sessions/${sessionId}/enroll`, { descriptor: r.descriptor, photo: r.photo }));
      } catch (e) {
        setError((e as Error).message);
      }
    } else {
      setMismatch(r.verified ? null : r.distance ?? 1);
    }
    setPhase({ kind: 'ready', n });
  };

  const start = async (n: N) => {
    setError('');
    // Must be the first call in the click handler so the user gesture still counts.
    try { await document.documentElement.requestFullscreen(); } catch { /* recorded as fullscreen_exit */ }
    try {
      applySession(await api.post<CandidateSession>(`/candidate/sessions/${sessionId}/start`, { assessment: n }));
      setPhase({ kind: 'assessment', n });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const onSubmitted = useCallback((s: CandidateSession) => {
    applySession(s);
    stopStream(); // no monitoring during the break
    setMismatch(null);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setPhase(s.status === 'break' ? { kind: 'break' } : { kind: 'done' });
  }, [applySession, stopStream]);

  const reconnect = useCallback(async () => {
    const fresh = await requestMedia();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    setStream(fresh);
  }, []);

  if (phase.kind === 'loading' || !session) {
    return error ? <div className="p-8"><Alert>{error}</Alert></div> : <PageLoading />;
  }

  if (phase.kind === 'assessment' && stream) {
    return (
      <AssessmentView
        session={session}
        n={phase.n}
        stream={stream}
        offset={offset}
        preflightMismatch={mismatch}
        onSubmitted={onSubmitted}
        onReconnect={reconnect}
      />
    );
  }

  return (
    <Shell phase={phase}>
      {phase.kind === 'intro' && <Intro session={session} onContinue={() => setPhase({ kind: 'check', n: 1, mode: 'enroll' })} />}
      {phase.kind === 'check' && (
        <SystemCheck
          key={`${phase.n}-${phase.mode}`}
          mode={phase.mode}
          reference={session.reference_descriptor}
          heading={phase.mode === 'enroll' ? 'System check & identity enrollment' : `Identity check · Assessment ${phase.n}`}
          onReady={(s, r) => void onChecked(phase.n, phase.mode, s, r)}
        />
      )}
      {phase.kind === 'ready' && (
        <Ready session={session} n={phase.n} resume={session.status === `a${phase.n}`} error={error} onStart={() => void start(phase.n)} />
      )}
      {phase.kind === 'assessment' && !stream && (
        <div className="mx-auto max-w-md card p-8 text-center">
          <p className="text-sm text-neutral-600">The camera is not connected.</p>
          <button className="btn-primary mt-4" onClick={() => setPhase({ kind: 'check', n: phase.n, mode: 'verify' })}>Run system check</button>
        </div>
      )}
      {phase.kind === 'break' && (
        <BreakRoom
          session={session}
          offset={offset}
          onRefresh={() => void fetchSession().catch(() => {})}
          onContinue={() => fetchSession().then((s) => setPhase(s.status === 'break' || s.status === 'a2' ? { kind: 'check', n: 2, mode: 'verify' } : phaseFor(s)))}
        />
      )}
      {phase.kind === 'done' && <Done session={session} />}
    </Shell>
  );
}
