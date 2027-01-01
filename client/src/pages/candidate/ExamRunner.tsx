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
import { ScreenShareError, isLive, requestScreenShare, screenShareSupported } from '../../proctoring/screen';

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
  { icon: 'monitor', text: 'Stay on this tab in full screen. Switching tabs or windows, or leaving full screen, is recorded.' },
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
                {r.icon === 'monitor' && session.exam.require_screen_share && 'You share your entire screen during each assessment; screenshots of it are taken for the examiner, and stopping the share counts as a violation. '}
                {r.text}
                {r.icon === 'flag' && session.exam.max_violations > 0 && <strong className="font-semibold"> Limit: {session.exam.max_violations} per assessment.</strong>}
              </span>
            </li>
          ))}
        </ul>
        <div className="border-t border-neutral-200 bg-neutral-50 px-5 py-4">
          <div className="flex items-start gap-3 text-sm text-neutral-800">
            <input id="consent" name="consent" type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-neutral-950" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <label htmlFor="consent">
              I have read the rules and consent to camera, microphone and screen monitoring{session.exam.require_screen_share ? ', including screenshots of my shared screen,' : ''} during the assessments.
            </label>
          </div>
          <button className="btn-primary btn-lg mt-4 w-full sm:w-auto" disabled={!agreed} onClick={onContinue}>
            Continue to system check <Icon name="chevronRight" />
          </button>
        </div>
      </section>
    </div>
  );
}

type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
const fullscreenSupported = () => document.fullscreenEnabled !== false || !!(document.documentElement as FsElement).webkitRequestFullscreen;

/** Enters full screen. Must run directly in a click handler (browsers require a user action). */
async function enterFullscreen(): Promise<boolean> {
  const el = document.documentElement as FsElement;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    else await el.webkitRequestFullscreen?.();
  } catch { /* reported below */ }
  return !!document.fullscreenElement;
}

function StepRow({ n, title, text, done, doneText, action, error }: {
  n: number; title: string; text: string; done: boolean; doneText: string; action: ReactNode; error?: string;
}) {
  return (
    <li className="flex gap-4 px-5 py-4 text-left">
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[13px] font-semibold ${done ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-400 text-neutral-700'}`}>
        {done ? <Icon name="check" className="h-3.5 w-3.5" strokeWidth={3} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-neutral-950">{title}</div>
        <p className="mt-0.5 text-[13px] text-neutral-600">{done ? doneText : text}</p>
        {error && <div className="mt-2"><Alert>{error}</Alert></div>}
        {!done && <div className="mt-3">{action}</div>}
      </div>
    </li>
  );
}

function Ready({ session, n, resume, screen, onScreen, onStart, error }: {
  session: CandidateSession; n: N; resume: boolean; screen: MediaStream | null;
  onScreen: (s: MediaStream) => void; onStart: () => void; error: string;
}) {
  const a = session.assessments[n - 1];
  const needScreen = session.exam.require_screen_share;
  const [busy, setBusy] = useState(false);
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const [fsError, setFsError] = useState('');
  const [shareError, setShareError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [, rerender] = useState(0);
  const canFullscreen = fullscreenSupported();
  const screenOk = !needScreen || isLive(screen);

  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  // Re-render when the candidate stops the share from the browser's own bar.
  useEffect(() => {
    const track = screen?.getVideoTracks()[0];
    if (!track) return;
    const onEnded = () => rerender((x) => x + 1);
    track.addEventListener('ended', onEnded);
    return () => track.removeEventListener('ended', onEnded);
  }, [screen]);

  const share = async () => {
    setShareError('');
    setSharing(true);
    try {
      onScreen(await requestScreenShare());
    } catch (e) {
      setShareError(e instanceof ScreenShareError ? e.message : (e as Error).message);
    } finally {
      setSharing(false);
    }
  };

  const goFullscreen = async () => {
    setFsError('');
    if (!(await enterFullscreen())) {
      setFsError('The browser did not switch to full screen. Click "Enter full screen" again and allow full screen if the browser asks.');
    }
  };

  const fsOk = fullscreen || !canFullscreen;
  const ready = screenOk && fsOk;
  let step = 0;

  return (
    <div className="mx-auto max-w-xl">
      <section className="card overflow-hidden">
        <div className="px-8 pt-8 text-center">
          <div className="section-label">Part {n} of 2</div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-neutral-950">{a?.title}</h1>
          <div className="mt-4 flex justify-center gap-6 text-sm text-neutral-700">
            <span className="inline-flex items-center gap-1.5"><Icon name="list" /> {plural(a?.question_count, 'question')}</span>
            <span className="inline-flex items-center gap-1.5"><Icon name="clock" /> {plural(a?.duration_minutes, 'minute')}</span>
          </div>
          <p className="mx-auto mt-4 max-w-sm text-sm text-neutral-600">
            {resume ? 'Your timer kept running while you were away.' : 'The timer starts when you press Start.'} Complete these steps first:
          </p>
        </div>
        <ol className="mt-6 divide-y divide-neutral-100 border-y border-neutral-200">
          {needScreen && (
            <StepRow
              n={++step}
              title="Share your entire screen"
              text={screenShareSupported()
                ? 'In the browser window that opens, choose "Entire screen", then select Share. Screenshots of your screen are taken during the assessment.'
                : 'This browser cannot share the screen. Use Chrome or Edge on a computer.'}
              done={screenOk}
              doneText="Entire screen shared. Keep sharing until you submit; stopping counts as a violation."
              error={shareError}
              action={
                <button className="btn-secondary" onClick={() => void share()} disabled={sharing || !screenShareSupported()}>
                  <Icon name="monitor" /> {sharing ? 'Waiting for the browser…' : 'Share entire screen'}
                </button>
              }
            />
          )}
          <StepRow
            n={++step}
            title="Enter full screen"
            text={canFullscreen
              ? 'The assessment runs in full screen. Leaving full screen during the assessment is recorded.'
              : 'Full screen is not available in this browser. This is recorded for the examiner.'}
            done={fsOk}
            doneText={fullscreen ? 'Full screen is on.' : 'Full screen is not available in this browser.'}
            error={fsError}
            action={
              <button className="btn-secondary" onClick={() => void goFullscreen()} disabled={!screenOk}>
                <Icon name="maximize" /> Enter full screen
              </button>
            }
          />
        </ol>
        <div className="px-8 py-6 text-center">
          {error && <div className="mb-4 text-left"><Alert>{error}</Alert></div>}
          <button className="btn-primary btn-lg min-w-[240px]" disabled={!ready || (busy && !error)} onClick={() => { setBusy(true); onStart(); }}>
            {busy && !error ? 'Starting…' : resume ? `Resume Assessment ${n}` : `Start Assessment ${n}`} <Icon name="chevronRight" />
          </button>
          {!ready && <p className="mt-2 text-xs text-neutral-500">Complete the steps above to start.</p>}
        </div>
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
  const [screen, setScreen] = useState<MediaStream | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const streamRef = useRef<MediaStream | null>(null);
  streamRef.current = stream;
  const screenRef = useRef<MediaStream | null>(null);
  screenRef.current = screen;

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
    screenRef.current?.getTracks().forEach((t) => t.stop());
    setScreen(null);
  }, []);

  const replaceScreen = useCallback((s: MediaStream) => {
    if (screenRef.current !== s) screenRef.current?.getTracks().forEach((t) => t.stop());
    setScreen(s);
  }, []);

  useEffect(() => {
    fetchSession().then((s) => setPhase(phaseFor(s))).catch((e) => setError(e.message));
  }, [fetchSession]);

  // Release the camera and the screen share when leaving the page.
  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    screenRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  const onChecked = async (n: N, mode: 'enroll' | 'verify', s: MediaStream, r: CheckResult) => {
    setStream(s);
    setError('');
    if (mode === 'enroll') {
      try {
        applySession(await api.post<CandidateSession>(`/candidate/sessions/${sessionId}/enroll`, { descriptor: r.descriptor, photo: r.photo }));
      } catch (e) {
        setError((e as Error).message);
      }
    }
    setPhase({ kind: 'ready', n });
  };

  // Screen sharing and full screen were set up on the Ready page, each with its own click.
  const start = async (n: N) => {
    setError('');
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
        screen={screen}
        onScreen={replaceScreen}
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
        <Ready
          session={session}
          n={phase.n}
          resume={session.status === `a${phase.n}`}
          screen={screen}
          onScreen={replaceScreen}
          error={error}
          onStart={() => void start(phase.n)}
        />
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
