import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import Icon from '../../components/Icon';
import { Alert, Badge, Loading, Modal, PageLoading, useNow } from '../../components/ui';
import { fmtCountdown } from '../../lib/format';
import { EVENT_TYPES, eventLabel, type EventType } from '../../proctoring/eventTypes';
import { loadVisionModels, warmUpVision } from '../../proctoring/models';
import { ProctorEngine, type ProctorEventStart } from '../../proctoring/ProctorEngine';
import { ProctorReporter } from '../../proctoring/reporter';
import { ScreenRecorder, ScreenShareError, isLive, requestScreenShare } from '../../proctoring/screen';
import type { Answer, CandidateQuestion, CandidateSession } from '../../types';
import { CodingQuestion, McqQuestion } from './Questions';

interface AssessmentData {
  assessment: { position: number; title: string; duration_minutes: number };
  deadline: number;
  questions: CandidateQuestion[];
}

/** The one notice shown to the candidate. Incident details are only in the admin portal. */
interface Warning { key: number; kind: 'violation' | 'warning'; title: string; text: string }
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const WARNING_MS = 10_000;

// What the candidate is told to do. Types not listed here (low severity) are recorded
// without telling them.
const GUIDANCE: Partial<Record<EventType, string>> = {
  camera_lost: 'Turn your camera back on.',
  screen_share_stopped: 'Share your entire screen again to continue.',
  no_person: 'Stay in front of the camera at all times.',
  multiple_people: 'Only you may be visible to the camera.',
  identity_mismatch: 'Keep your own face clearly visible to the camera.',
  phone_detected: 'Put your phone away, out of reach.',
  headphones_detected: 'Remove headphones and earphones.',
  book_detected: 'Remove books and notes from view.',
  device_detected: 'Remove other laptops and screens from view.',
  talking: 'Do not talk during the assessment.',
  voice_detected: 'Keep the room quiet and do not talk.',
  other_voice: 'No one else may speak in the room during the assessment.',
  repeated_looking_away: 'Keep your eyes on the screen.',
  camera_blocked: 'Uncover your camera.',
  frozen_frame: 'Your camera stopped updating. Check your camera.',
  virtual_camera: 'Use your real camera, not virtual camera software.',
  mic_lost: 'Reconnect your microphone.',
  tab_switch: 'Stay on the exam tab.',
  window_blur: 'Keep the exam window active.',
  copy_paste: 'Copy and paste are not allowed.',
  devtools_shortcut: 'That shortcut is not allowed.',
  multiple_monitors: 'Disconnect extra monitors.',
};

// Mirrors the server: serious incidents count towards auto-submit.
const countsAsViolation = (t: EventType) => EVENT_TYPES[t].severity === 'high';

const sameTypes = (a: EventType[], b: EventType[]) => a.length === b.length && a.every((t, i) => t === b[i]);

const initialAnswer = (q: CandidateQuestion): Answer =>
  q.saved ?? (q.type === 'mcq' ? { choice: null } : { code: q.starter_code ?? '', language: q.language ?? 'javascript' });

const isAnswered = (q: CandidateQuestion, a: Answer | undefined) =>
  q.type === 'mcq' ? a?.choice != null : !!a?.code?.trim() && a.code.trim() !== (q.starter_code ?? '').trim();

// Mark-for-review flags are a personal aid, so they live in this browser only.
const flagsKey = (sessionId: number, n: number) => `exam-monitor.flags.${sessionId}.${n}`;
const loadFlags = (key: string): number[] => {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; }
};

export default function AssessmentView({ session, n, stream, offset, screen, onScreen, onSubmitted, onReconnect }: {
  session: CandidateSession;
  n: 1 | 2;
  stream: MediaStream;
  offset: number;
  /** The candidate's shared screen (required when the exam asks for it). */
  screen: MediaStream | null;
  onScreen: (s: MediaStream) => void;
  onSubmitted: (s: CandidateSession) => void;
  onReconnect: () => Promise<void>;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [data, setData] = useState<AssessmentData | null>(null);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const [flags, setFlags] = useState<number[]>(() => loadFlags(flagsKey(session.id, n)));
  const [idx, setIdx] = useState(0);
  const [warning, setWarning] = useState<Warning | null>(null);
  const warningRef = useRef<Warning | null>(null);
  const hideTimer = useRef(0);
  const [violations, setViolations] = useState(session.violations?.[n] ?? 0);
  const violationsRef = useRef(violations);
  const lookAwayEvery = session.look_away_per_violation ?? 5;
  const [lookAway, setLookAway] = useState(session.look_away?.[n] ?? 0);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const [cameraLost, setCameraLost] = useState(false);
  // Incidents in progress, from the engine: drive the blocking notices below.
  const [active, setActive] = useState<EventType[]>([]);
  const screenRequired = !!session.exam.require_screen_share;
  const [screenStopped, setScreenStopped] = useState(screenRequired && !isLive(screen));
  const [shareError, setShareError] = useState('');
  const [sharing, setSharing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const saveTimers = useRef<Record<number, number>>({});
  const pendingSaves = useRef(0);
  const submittedRef = useRef(false);
  const warningKey = useRef(0);
  // Time on each question while the page is visible, sent with each heartbeat and on submit.
  const qTime = useRef<Record<number, { ms: number; visits: number }>>({});
  const onQuestion = useRef<{ qid: number | null; since: number }>({ qid: null, since: performance.now() });
  const now = useNow(1000, offset);
  const limit = session.exam.max_violations;

  useEffect(() => {
    api.get<AssessmentData>(`/candidate/sessions/${session.id}/assessment/${n}`)
      .then((d) => {
        setData(d);
        setAnswers(Object.fromEntries(d.questions.map((q) => [q.id, initialAnswer(q)])));
      })
      .catch((e) => setError(e.message));
  }, [session.id, n]);

  useEffect(() => {
    try { localStorage.setItem(flagsKey(session.id, n), JSON.stringify(flags)); } catch { /* ignore */ }
  }, [flags, session.id, n]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.srcObject = stream;
    v.play().catch(() => {});
  }, [stream, data]);

  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const flushTime = useCallback(() => {
    const c = onQuestion.current;
    const t = performance.now();
    if (c.qid != null && !document.hidden) {
      const e = (qTime.current[c.qid] ??= { ms: 0, visits: 0 });
      e.ms += t - c.since;
    }
    c.since = t;
  }, []);

  /** Time accumulated since the last call, as { [questionId]: { ms, visits } }. */
  const takeQuestionTime = useCallback(() => {
    flushTime();
    const out = Object.fromEntries(Object.entries(qTime.current).map(([k, v]) => [k, { ms: Math.round(v.ms), visits: v.visits }]));
    qTime.current = {};
    return out;
  }, [flushTime]);

  // Switching question: close the previous question's time and count a visit to the new one.
  const currentQid = data?.questions[idx]?.id ?? null;
  useEffect(() => {
    if (currentQid == null) return;
    flushTime();
    onQuestion.current.qid = currentQid;
    (qTime.current[currentQid] ??= { ms: 0, visits: 0 }).visits += 1;
  }, [currentQid, flushTime]);

  // Tick once a second, and at the moment the page is hidden or shown, so hidden time is skipped.
  useEffect(() => {
    const timer = window.setInterval(flushTime, 1000);
    document.addEventListener('visibilitychange', flushTime);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', flushTime);
    };
  }, [flushTime]);

  const dismissWarning = useCallback(() => {
    window.clearTimeout(hideTimer.current);
    warningRef.current = null;
    setWarning(null);
  }, []);

  const showWarning = useCallback((w: Omit<Warning, 'key'>) => {
    // A counted violation is not replaced by a lesser warning while it is showing.
    if (warningRef.current?.kind === 'violation' && w.kind === 'warning') return;
    const next = { ...w, key: ++warningKey.current };
    warningRef.current = next;
    setWarning(next);
    window.clearTimeout(hideTimer.current);
    // The countdown only runs while the page is visible, so a candidate who
    // switched tabs still sees the warning when they come back.
    const schedule = () => {
      hideTimer.current = document.hidden ? window.setTimeout(schedule, 1000) : window.setTimeout(dismissWarning, WARNING_MS);
    };
    schedule();
  }, [dismissWarning]);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  // Counted violations are announced once the server confirms the new count (onViolation below).
  const notify = useCallback((e: ProctorEventStart) => {
    const guidance = GUIDANCE[e.type];
    if (!guidance || countsAsViolation(e.type)) return;
    showWarning({ kind: 'warning', title: eventLabel(e.type), text: guidance });
  }, [showWarning]);

  // The server ended the assessment (violation limit, time, or the examiner).
  const handleClosed = useCallback(async (s?: CandidateSession) => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    const latest = s ?? (await api.get<CandidateSession>(`/candidate/sessions/${session.id}`).catch(() => null));
    if (latest) onSubmitted(latest);
  }, [session.id, onSubmitted]);

  // Proctoring engine lifecycle — restarted if the camera stream is replaced.
  const hasData = !!data;
  useEffect(() => {
    const video = videoRef.current;
    if (!hasData || !video) return;
    let cancelled = false;
    let engine: ProctorEngine | null = null;
    const reporter = new ProctorReporter(session.id, {
      onViolation: (count, max, type) => {
        if (count <= violationsRef.current) return;
        violationsRef.current = count;
        setViolations(count);
        // Without a limit set by the college there is no auto-submit, but the candidate is still warned.
        const consequence = max <= 0 ? ''
          : count >= max - 1 ? 'One more violation will submit this assessment automatically.'
          : `At ${max} violations this assessment is submitted automatically.`;
        showWarning({
          kind: 'violation',
          title: max > 0 ? `Violation ${count} of ${max}: ${eventLabel(type)}` : `Violation ${count}: ${eventLabel(type)}`,
          text: `${GUIDANCE[type] ?? ''} ${consequence}`.trim(),
        });
      },
      onAttention: (a) => {
        setLookAway(a.total);
        // The fifth warning is announced as a violation (onViolation) when a limit is set.
        if (a.violation && limit > 0) return;
        showWarning(a.violation
          ? { kind: 'violation', title: 'Repeatedly looking away from the screen', text: `You looked away ${a.every} times. Keep your eyes on the screen.` }
          : {
            kind: 'warning',
            title: `Warning ${a.warning} of ${a.every}: Looking away from the screen`,
            text: `Keep your eyes on the screen. Every ${a.every} warnings count as one violation.`,
          });
      },
      collect: () => ({ qtime: takeQuestionTime() }),
      onClosed: (s) => void handleClosed(s),
    });

    loadVisionModels().then(async (models) => {
      // Normally already done during the system check; this covers a page reload.
      await warmUpVision(models, video);
      if (cancelled) return;
      engine = new ProctorEngine(video, stream, models, session.reference_descriptor, {
        onEventStart: (id, e) => { reporter.start(id, e); notify(e); },
        onEventEnd: (id, at) => reporter.end(id, at),
        onLive: (l) => setActive((prev) => (sameTypes(prev, l.active) ? prev : l.active)),
      });
      engine.start();
      if (screenRequired) engine.setScreenShare(isLive(screen) ? 'shared' : 'stopped');
      reporter.startHeartbeat(engine, video);
    }).catch((err) => setError(`Proctoring failed to start: ${err.message}`));

    const track = stream.getVideoTracks()[0];
    const onEnded = () => setCameraLost(true);
    track?.addEventListener('ended', onEnded);

    // Screenshots of the shared screen; ending the share is a violation and pauses the exam.
    let recorder: ScreenRecorder | null = null;
    const screenTrack = screenRequired ? screen?.getVideoTracks()[0] : undefined;
    const onScreenEnded = () => {
      setScreenStopped(true);
      engine?.setScreenShare('stopped');
    };
    if (screenRequired && screen && isLive(screen)) {
      setScreenStopped(false);
      recorder = new ScreenRecorder(screen, (image, reason) => {
        api.post(`/candidate/sessions/${session.id}/screens`, { image, reason }).catch(() => {});
      });
      recorder.start();
      screenTrack?.addEventListener('ended', onScreenEnded);
    } else if (screenRequired) {
      setScreenStopped(true);
    }
    return () => {
      cancelled = true;
      engine?.stop();
      reporter.stopHeartbeat();
      recorder?.stop();
      track?.removeEventListener('ended', onEnded);
      screenTrack?.removeEventListener('ended', onScreenEnded);
    };
  }, [hasData, stream, screen, screenRequired, session.id, session.reference_descriptor, notify, showWarning, handleClosed, limit, takeQuestionTime]);

  const shareAgain = async () => {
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

  // The exam is hidden while monitoring cannot work, and while the person at the camera is not
  // the enrolled candidate: answering stays possible only with the camera on and uncovered, the
  // screen shared and the candidate's own face recognised. The identity check keeps running, so
  // the exam reopens as soon as the candidate faces the camera again (usually within a second).
  const cameraOff = cameraLost || active.includes('camera_lost');
  const cameraCovered = !cameraOff && (active.includes('camera_blocked') || active.includes('frozen_frame'));
  const wrongPerson = !cameraOff && !cameraCovered && active.includes('identity_mismatch');
  const paused = cameraOff || cameraCovered || wrongPerson || (screenRequired && screenStopped);
  const notVisible = !paused && active.includes('no_person');
  useEffect(() => {
    contentRef.current?.toggleAttribute('inert', paused);
    if (paused && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, [paused]);

  const setAnswer = (qid: number, a: Answer) => {
    setAnswers((prev) => ({ ...prev, [qid]: a }));
    setSaveState('saving');
    window.clearTimeout(saveTimers.current[qid]);
    saveTimers.current[qid] = window.setTimeout(() => {
      pendingSaves.current++;
      api.put(`/candidate/sessions/${session.id}/answers`, { question_id: qid, answer: a })
        .then(() => { if (--pendingSaves.current === 0) setSaveState('saved'); })
        .catch(() => { pendingSaves.current--; setSaveState('error'); });
    }, 700);
  };

  const toggleFlag = (qid: number) => setFlags((f) => (f.includes(qid) ? f.filter((x) => x !== qid) : [...f, qid]));

  const submit = useCallback(async (reason?: 'time') => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    setSubmitting(true);
    Object.values(saveTimers.current).forEach((t) => window.clearTimeout(t));
    const qtime = takeQuestionTime();
    try {
      const s = await api.post<CandidateSession>(`/candidate/sessions/${session.id}/submit`, {
        assessment: n,
        reason,
        answers: Object.entries(answersRef.current).map(([qid, answer]) => ({ question_id: Number(qid), answer })),
        qtime,
      });
      try { localStorage.removeItem(flagsKey(session.id, n)); } catch { /* ignore */ }
      onSubmitted(s);
    } catch (err) {
      submittedRef.current = false;
      setSubmitting(false);
      for (const [qid, v] of Object.entries(qtime)) {
        const e = (qTime.current[Number(qid)] ??= { ms: 0, visits: 0 });
        e.ms += v.ms;
        e.visits += v.visits;
      }
      setError(`Submit failed: ${(err as Error).message}. Check your connection and try again.`);
    }
  }, [session.id, n, onSubmitted, takeQuestionTime]);

  const remaining = data ? data.deadline - now : Infinity;
  useEffect(() => {
    if (data && remaining <= 0) void submit('time');
  }, [data, remaining, submit]);

  if (!data) return error ? <div className="p-8"><Alert>{error}</Alert></div> : <PageLoading label="Loading questions…" />;

  // Started before the examiner added questions (the server now refuses this).
  if (data.questions.length === 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-50 p-6">
        <div className="card w-full max-w-md p-6 text-center">
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-neutral-950"><Icon name="info" className="h-5 w-5" /></span>
          <h1 className="mt-3 text-base font-semibold text-neutral-950">{data.assessment.title} has no questions</h1>
          <p className="mt-1 text-sm text-neutral-600">The examiner has not added questions to this assessment yet. Please contact your examiner so they can reset your attempt.</p>
          <a className="btn-primary mt-5 w-full" href="/candidate">Back to my exams</a>
        </div>
      </div>
    );
  }

  const q = data.questions[idx];
  const total = data.questions.length;
  const answeredCount = data.questions.filter((x) => isAnswered(x, answers[x.id])).length;
  const unanswered = data.questions.map((x, i) => (isAnswered(x, answers[x.id]) ? null : i + 1)).filter((x): x is number => x != null);
  const flaggedNums = data.questions.map((x, i) => (flags.includes(x.id) ? i + 1 : null)).filter((x): x is number => x != null);
  const lowTime = remaining < 5 * 60_000;
  const lastMinute = remaining < 60_000;
  const isFlagged = flags.includes(q.id);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-neutral-50">
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-neutral-200 bg-white px-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-neutral-950 text-white"><Icon name="shield" className="h-[18px] w-[18px]" strokeWidth={2} /></span>
          <div className="min-w-0">
            <div className="truncate text-xs text-neutral-500">{session.exam.title}</div>
            <div className="truncate text-sm font-semibold text-neutral-950">{data.assessment.title}</div>
          </div>
        </div>
        <div className="flex items-center gap-2 sm:gap-4">
          <span className="hidden items-center gap-1.5 text-[13px] text-neutral-600 md:inline-flex">
            {saveState === 'saving' && <><Icon name="clock" className="h-3.5 w-3.5" /> Saving…</>}
            {saveState === 'saved' && <><Icon name="check" className="h-3.5 w-3.5" /> All answers saved</>}
            {saveState === 'error' && <span className="font-medium text-neutral-950"><Icon name="alert" className="mr-1 inline h-3.5 w-3.5" />Not saved — check connection</span>}
          </span>
          <span className="hidden text-[13px] text-neutral-600 sm:inline">Answered <strong className="font-semibold text-neutral-950">{answeredCount}/{total}</strong></span>
          <span className={`hidden rounded border px-2 py-1 text-[13px] sm:inline ${lookAway % lookAwayEvery > 0 ? 'border-neutral-950 font-semibold text-neutral-950' : 'border-neutral-200 text-neutral-600'}`} title={`Looking away from the screen for 2 seconds is a warning. Every ${lookAwayEvery} warnings count as one violation.`}>
            Warnings {lookAway % lookAwayEvery}/{lookAwayEvery}
          </span>
          <span className={`hidden rounded border px-2 py-1 text-[13px] sm:inline ${violations > 0 ? 'border-neutral-950 font-semibold text-neutral-950' : 'border-neutral-200 text-neutral-600'}`} title={limit > 0 ? 'Reaching the violation limit submits the assessment automatically' : 'Violations are recorded for the examiner'}>
            Violations {limit > 0 ? `${violations}/${limit}` : violations}
          </span>
          <div className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 ${lowTime ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-300 bg-white text-neutral-950'}`} aria-live="polite">
            <Icon name="clock" className="h-4 w-4" />
            <span className="font-mono text-base font-semibold tabular-nums">{fmtCountdown(remaining)}</span>
          </div>
          <button className="btn-primary" onClick={() => setConfirmOpen(true)} disabled={submitting}>Submit</button>
        </div>
      </header>

      {/* Violation warning — the only proctoring feedback the candidate sees */}
      {warning && (
        <div
          key={warning.key}
          role="alert"
          className={`flex shrink-0 items-start justify-between gap-4 border-b px-4 py-3 ${
            warning.kind === 'violation'
              ? 'border-neutral-950 bg-neutral-950 text-white'
              : 'border-b-neutral-300 border-l-4 border-l-neutral-950 bg-white text-neutral-950'
          }`}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
            <div className="min-w-0">
              <div className="text-sm font-semibold">{warning.kind === 'warning' && !warning.title.startsWith('Warning') ? `Warning: ${warning.title}` : warning.title}</div>
              <div className={`mt-0.5 text-[13px] ${warning.kind === 'violation' ? 'text-neutral-300' : 'text-neutral-600'}`}>{warning.text}</div>
            </div>
          </div>
          <button
            className={`shrink-0 rounded p-1 ${warning.kind === 'violation' ? 'text-neutral-300 hover:bg-white/10 hover:text-white' : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-950'}`}
            onClick={dismissWarning}
            aria-label="Dismiss warning"
          >
            <Icon name="x" className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Banners */}
      {!fullscreen && (
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-neutral-950 bg-neutral-950 px-4 py-2 text-[13px] text-white">
          <span className="flex items-center gap-2"><Icon name="alert" className="h-4 w-4" /> You are not in fullscreen mode. Time outside fullscreen is recorded and reported.</span>
          <button className="rounded bg-white px-3 py-1 text-xs font-semibold text-neutral-950" onClick={() => document.documentElement.requestFullscreen().catch(() => {})}>
            Return to fullscreen
          </button>
        </div>
      )}
      {lowTime && (
        <div className="flex shrink-0 items-center gap-2 border-b border-neutral-300 bg-white px-4 py-2 text-[13px] font-medium text-neutral-950">
          <Icon name="clock" className="h-4 w-4" />
          {lastMinute
            ? 'Less than one minute left. Your answers will be submitted automatically when the timer reaches zero.'
            : 'Less than five minutes left. Your answers will be submitted automatically when time runs out.'}
        </div>
      )}

      {notVisible && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-neutral-950 bg-neutral-950 px-4 py-2 text-[13px] font-medium text-white">
          <Icon name="user" className="h-4 w-4" /> You are not visible to the camera. Sit in front of the camera with your face clearly visible.
        </div>
      )}

      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
        {/* Question navigator and question share one centred column, so checking the
            question list does not mean looking towards the edge of the screen. */}
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
            <nav className="card mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3" aria-label="Questions">
              <div className="flex flex-wrap gap-1.5">
                {data.questions.map((x, i) => {
                  const done = isAnswered(x, answers[x.id]);
                  const flagged = flags.includes(x.id);
                  return (
                    <button
                      key={x.id}
                      onClick={() => setIdx(i)}
                      aria-current={i === idx ? 'step' : undefined}
                      aria-label={`Question ${i + 1}${done ? ', answered' : ''}${flagged ? ', marked for review' : ''}`}
                      className={`relative flex h-9 w-9 items-center justify-center rounded border text-[13px] font-semibold tabular-nums ${
                        done ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-300 bg-white text-neutral-800 hover:border-neutral-950'
                      } ${i === idx ? 'outline outline-2 outline-offset-2 outline-neutral-950' : ''}`}
                    >
                      {i + 1}
                      {flagged && <span className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-neutral-950 bg-white text-neutral-950"><Icon name="flag" className="h-2.5 w-2.5" strokeWidth={2.5} /></span>}
                    </button>
                  );
                })}
              </div>
              <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
                <div className="flex items-center gap-1.5"><dt className="flex items-center gap-1.5 text-neutral-600"><span className="h-3 w-3 rounded-sm bg-neutral-950" /> Answered</dt><dd className="font-semibold tabular-nums">{answeredCount}</dd></div>
                <div className="flex items-center gap-1.5"><dt className="flex items-center gap-1.5 text-neutral-600"><span className="h-3 w-3 rounded-sm border border-neutral-300" /> Not answered</dt><dd className="font-semibold tabular-nums">{total - answeredCount}</dd></div>
                <div className="flex items-center gap-1.5"><dt className="flex items-center gap-1.5 text-neutral-600"><Icon name="flag" className="h-3 w-3" /> Marked</dt><dd className="font-semibold tabular-nums">{flags.length}</dd></div>
              </dl>
            </nav>

            <article className="card">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-neutral-950">Question {idx + 1} <span className="font-normal text-neutral-500">of {total}</span></span>
                  <Badge tone="muted" icon={q.type === 'coding' ? 'code' : 'list'}>{q.type === 'coding' ? 'Coding' : 'Multiple choice'}</Badge>
                  <span className="text-[13px] text-neutral-500">{q.points} point{q.points === 1 ? '' : 's'}</span>
                </div>
                <button className={isFlagged ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'} onClick={() => toggleFlag(q.id)} aria-pressed={isFlagged}>
                  <Icon name="flag" className="h-3.5 w-3.5" /> {isFlagged ? 'Marked for review' : 'Mark for review'}
                </button>
              </div>
              <div className="px-5 py-5">
                {q.type === 'mcq'
                  ? <McqQuestion key={q.id} q={q} answer={answers[q.id]} onChange={(a) => setAnswer(q.id, a)} />
                  : <CodingQuestion key={q.id} q={q} answer={answers[q.id]} onChange={(a) => setAnswer(q.id, a)} />}
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-neutral-200 bg-neutral-50 px-5 py-3">
                <button className="btn-secondary" disabled={idx === 0} onClick={() => setIdx(idx - 1)}><Icon name="chevronLeft" /> Previous</button>
                {idx < total - 1
                  ? <button className="btn-primary" onClick={() => setIdx(idx + 1)}>Save & next <Icon name="chevronRight" /></button>
                  : <button className="btn-primary" onClick={() => setConfirmOpen(true)}>Review & submit</button>}
              </div>
            </article>
            {error && <div className="mt-4"><Alert>{error}</Alert></div>}
          </div>
        </main>
      </div>

      {/* Camera preview. It must stay rendered: the proctoring engine reads frames from it. */}
      <div className={`fixed bottom-3 right-3 overflow-hidden rounded-md border bg-neutral-900 ${wrongPerson ? 'z-50 w-56 border-white lg:w-64' : 'z-30 w-36 border-neutral-950 lg:w-44'}`}>
        <video ref={videoRef} autoPlay muted playsInline className="mirror aspect-[4/3] w-full object-cover" />
        <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-neutral-950/80 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wide text-white">
          <Icon name="camera" className="h-3 w-3" /> Monitoring
        </span>
      </div>

      {paused && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-neutral-950 p-4" role="alertdialog" aria-modal="true" aria-labelledby="paused-title">
          <div className="card w-full max-w-md p-6 text-center">
            <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-neutral-950">
              <Icon name={cameraOff || cameraCovered || wrongPerson ? 'camera' : 'monitor'} className="h-5 w-5" />
            </span>
            {cameraOff ? (
              <>
                <h2 id="paused-title" className="mt-3 text-base font-semibold">Your camera is off</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  The assessment is hidden until your camera is back on. Your timer is still running and this has been recorded as a violation.
                  Turn the camera on (check any privacy switch or shutter), or reconnect it.
                </p>
                <button className="btn-primary mt-4 w-full" onClick={() => onReconnect().then(() => setCameraLost(false)).catch((e) => setError(e.message))}>Reconnect camera</button>
              </>
            ) : cameraCovered ? (
              <>
                <h2 id="paused-title" className="mt-3 text-base font-semibold">Your camera is covered</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  The camera shows a dark, blank or frozen picture, so your face cannot be seen. The assessment is hidden until it can.
                  Your timer is still running and this has been recorded as a violation. Uncover the camera and sit in front of it.
                </p>
              </>
            ) : wrongPerson ? (
              <>
                <h2 id="paused-title" className="mt-3 text-base font-semibold">Face does not match</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  The person in front of the camera does not match the photo taken at the start of the exam, so the assessment is hidden.
                  Your timer is still running and this has been recorded as a violation.
                </p>
                <p className="mt-2 text-sm text-neutral-600">
                  Only the registered candidate may continue. Sit in front of the camera, face it directly with your face well lit and
                  uncovered (see the preview in the corner), and the assessment will reopen as soon as you are recognised.
                </p>
              </>
            ) : (
              <>
                <h2 id="paused-title" className="mt-3 text-base font-semibold">Screen sharing stopped</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  This assessment requires your entire screen to be shared. The assessment is hidden until you share it again.
                  Your timer is still running and this has been recorded as a violation.
                </p>
                {shareError && <div className="mt-3 text-left"><Alert>{shareError}</Alert></div>}
                <button className="btn-primary mt-4 w-full" disabled={sharing} onClick={() => void shareAgain()}>
                  <Icon name="monitor" /> {sharing ? 'Waiting for the browser…' : 'Share entire screen'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={`Submit ${data.assessment.title}?`}
        description="You cannot change your answers after submitting."
        footer={
          <>
            <button className="btn-secondary" onClick={() => setConfirmOpen(false)}>Keep working</button>
            <button className="btn-primary" disabled={submitting} onClick={() => { setConfirmOpen(false); void submit(); }}>
              {submitting ? 'Submitting…' : 'Submit assessment'}
            </button>
          </>
        }
      >
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-md border border-neutral-200 p-3"><div className="text-xl font-semibold tabular-nums">{answeredCount}</div><div className="text-xs text-neutral-500">Answered</div></div>
          <div className="rounded-md border border-neutral-200 p-3"><div className="text-xl font-semibold tabular-nums">{total - answeredCount}</div><div className="text-xs text-neutral-500">Not answered</div></div>
          <div className="rounded-md border border-neutral-200 p-3"><div className="text-xl font-semibold tabular-nums">{flags.length}</div><div className="text-xs text-neutral-500">Marked for review</div></div>
        </div>
        {(unanswered.length > 0 || flaggedNums.length > 0) && (
          <div className="mt-4 space-y-1 text-[13px] text-neutral-700">
            {unanswered.length > 0 && <p>Not answered: questions {unanswered.join(', ')}. Unanswered questions score zero.</p>}
            {flaggedNums.length > 0 && <p>Marked for review: questions {flaggedNums.join(', ')}.</p>}
          </div>
        )}
        {n === 1 && <p className="mt-4 text-[13px] text-neutral-600">A {session.exam.break_minutes}-minute break follows. Monitoring stops during the break.</p>}
      </Modal>

      {submitting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-white/85"><Loading label="Submitting your answers…" /></div>
      )}
    </div>
  );
}
