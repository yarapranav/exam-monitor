import { useEffect, useRef, useState } from 'react';
import type { FaceLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OpenImagesDetector, THRESHOLDS, type OILabel, type OIPass } from '../../proctoring/OpenImagesDetector';
import Icon from '../../components/Icon';
import { Alert } from '../../components/ui';
import { AudioMonitor } from '../../proctoring/AudioMonitor';
import { FrameAnalyzer, captureSnapshot } from '../../proctoring/FrameAnalyzer';
import { MATCH_THRESHOLD, describeFaces, faceDistance } from '../../proctoring/identity';
import { loadAllModels, loadFaceLandmarker, warmUpVision } from '../../proctoring/models';

export interface CheckResult {
  descriptor?: number[];
  photo?: string;
  verified?: boolean;
  distance?: number;
}

type Status = 'pending' | 'ok' | 'fail' | 'warn';

export async function requestMedia(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
    // Noise suppression off so background voices are not filtered out.
    audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
  });
}

function Check({ status, label, detail }: { status: Status; label: string; detail?: string }) {
  const icon = {
    pending: <span className="flex h-5 w-5 items-center justify-center rounded-full border border-neutral-300 text-neutral-400"><Icon name="clock" className="h-3 w-3" /></span>,
    ok: <span className="flex h-5 w-5 items-center justify-center rounded-full bg-neutral-950 text-white"><Icon name="check" className="h-3 w-3" strokeWidth={3} /></span>,
    fail: <span className="flex h-5 w-5 items-center justify-center rounded-full border-2 border-neutral-950 text-neutral-950"><Icon name="x" className="h-3 w-3" strokeWidth={3} /></span>,
    warn: <span className="flex h-5 w-5 items-center justify-center rounded-full border-2 border-dashed border-neutral-950 text-neutral-950"><Icon name="alert" className="h-3 w-3" strokeWidth={2.5} /></span>,
  }[status];
  const state = { pending: 'Checking', ok: 'Passed', fail: 'Action needed', warn: 'Warning' }[status];
  return (
    <li className="flex items-start gap-3 px-4 py-2.5">
      <span className="mt-px shrink-0" aria-label={state}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-neutral-950">{label}</span>
          <span className={`text-2xs font-semibold uppercase tracking-wide ${status === 'ok' ? 'text-neutral-400' : 'text-neutral-950'}`}>{state}</span>
        </div>
        {detail && <div className="mt-0.5 text-xs text-neutral-500">{detail}</div>}
      </div>
    </li>
  );
}

/**
 * Camera / microphone / environment check. In "enroll" mode it captures the
 * reference face; in "verify" mode it matches the candidate against it.
 * Ownership of the media stream passes to the parent through onReady.
 */
export default function SystemCheck({ mode, reference, heading, onReady }: {
  mode: 'enroll' | 'verify';
  reference: number[] | null;
  heading: string;
  onReady: (stream: MediaStream, result: CheckResult) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const handedOff = useRef(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [mediaError, setMediaError] = useState('');
  const [modelsState, setModelsState] = useState<'loading' | 'warming' | 'ready' | 'error'>('loading');
  const [faceDetector, setFaceDetector] = useState<FaceLandmarker | null>(null);
  const [faceError, setFaceError] = useState('');
  const [faces, setFaces] = useState<number | null>(null);
  const lastFace = useRef<NormalizedLandmark[] | null>(null);
  const [oiDetector, setOiDetector] = useState<OpenImagesDetector | null | 'unavailable'>(null);
  const [held, setHeld] = useState<Record<OILabel, boolean> | null>(null);
  const [peak, setPeak] = useState<Record<OILabel, number>>({ headphones: 0, phone: 0 });
  const [brightness, setBrightness] = useState<number | null>(null);
  const [level, setLevel] = useState(0);
  const [peakLevel, setPeakLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mismatch, setMismatch] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  const extended = !!(window.screen as Screen & { isExtended?: boolean }).isExtended;
  const camLabel = stream?.getVideoTracks()[0]?.label ?? '';
  const virtualCam = /virtual|obs|manycam|snap camera|xsplit|droidcam|epoccam|iriun|camo|mmhmm|vcam/i.test(camLabel);
  const chromium = /Chrome|Edg\//.test(navigator.userAgent);

  // Camera + mic
  useEffect(() => {
    let cancelled = false;
    setMediaError('');
    requestMedia()
      .then((s) => {
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = s;
        setStream(s);
      })
      .catch((err: Error) => {
        setMediaError(
          err.name === 'NotAllowedError'
            ? 'Camera and microphone access was blocked. Allow access in the browser address bar, then retry.'
            : err.name === 'NotFoundError'
              ? 'No camera or microphone was found. Connect one and retry.'
              : `Could not start the camera: ${err.message}`,
        );
      });
    return () => {
      cancelled = true;
      if (!handedOff.current) streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [attempt]);

  useEffect(() => {
    if (videoRef.current && stream) videoRef.current.srcObject = stream;
  }, [stream]);

  // Run every model once on the camera now, so their one-time start-up cost
  // (several seconds on integrated graphics) is not paid during the assessment.
  useEffect(() => {
    const v = videoRef.current;
    if (modelsState !== 'warming' || !stream || !v) return;
    let live = true;
    loadAllModels()
      .then(([models]) => warmUpVision(models, v))
      .catch((err) => console.warn('[system-check] warm-up failed', err))
      .finally(() => { if (live) setModelsState('ready'); });
    return () => { live = false; };
  }, [modelsState, stream]);

  // Models (shared singletons, so later steps start instantly). The face
  // landmarker comes first so the face check can start before the rest load.
  useEffect(() => {
    loadFaceLandmarker().then(setFaceDetector).catch((err) => {
      console.error('[system-check] face detector failed to load', err);
      setFaceError(`Face detector failed to load: ${err?.message ?? err}`);
    });
    loadAllModels().then(() => setModelsState('warming')).catch((err) => {
      console.error('[system-check] models failed to load', err);
      setModelsState('error');
    });
  }, []);

  // Live environment checks
  useEffect(() => {
    if (!stream) return;
    const frame = new FrameAnalyzer();
    let audio: AudioMonitor | null = null;
    try { audio = new AudioMonitor(stream); } catch { /* mic unavailable */ }
    let running = true;
    const meter = window.setInterval(() => {
      if (!audio) return;
      const l = audio.sample().level;
      setLevel(l);
      setPeakLevel((p) => Math.max(p, l));
    }, 120);
    const tick = window.setInterval(() => {
      const v = videoRef.current;
      if (!running || !v || v.readyState < 2 || !v.videoWidth) return;
      setBrightness(Math.round(frame.analyze(v).brightness));
      if (!faceDetector) return;
      try {
        const found = faceDetector.detectForVideo(v, performance.now()).faceLandmarks;
        lastFace.current = found[0] ?? null;
        setFaces(found.length);
        setFaceError('');
      } catch (err) {
        console.error('[system-check] face detection failed', err);
        setFaceError(`Face detection error: ${(err as Error)?.message ?? err}`);
      }
    }, 500);
    return () => {
      running = false;
      window.clearInterval(meter);
      window.clearInterval(tick);
      audio?.close();
    };
  }, [stream, faceDetector]);

  // Headphones / phone: same rule as the exam engine — one strong sighting, or
  // two weaker ones close together. `peak` shows the model's raw confidence.
  useEffect(() => {
    OpenImagesDetector.load().then((d) => setOiDetector(d ?? 'unavailable'));
  }, []);
  useEffect(() => {
    if (!stream || !oiDetector || oiDetector === 'unavailable') return;
    let running = true;
    let busy = false;
    let i = 0;
    const passes: OIPass[] = ['head', 'frame', 'ears'];
    const hits: Record<OILabel, { t: number; score: number }[]> = { headphones: [], phone: [] };
    const recentBest: Record<OILabel, { t: number; score: number }[]> = { headphones: [], phone: [] };
    const t = window.setInterval(async () => {
      const v = videoRef.current;
      if (!running || busy || !v || v.readyState < 2 || !v.videoWidth) return;
      busy = true;
      try {
        const face = lastFace.current;
        let pass = passes[i++ % passes.length];
        if (!face && pass !== 'frame') pass = 'frame';
        const { hits: found, best } = await oiDetector.detect(pass, v, face);
        const now = performance.now();
        const next = { headphones: false, phone: false };
        const nextPeak = { headphones: 0, phone: 0 };
        for (const label of ['headphones', 'phone'] as OILabel[]) {
          const windowMs = label === 'phone' ? 4000 : 8000;
          const mine = found.filter((h) => h.label === label);
          hits[label] = [...hits[label].filter((h) => now - h.t < windowMs), ...mine.map((h) => ({ t: now, score: h.score }))];
          next[label] = hits[label].some((h) => h.score >= 0.5) || hits[label].length >= 2;
          recentBest[label] = [...recentBest[label].filter((h) => now - h.t < 6000), { t: now, score: best[label] }];
          nextPeak[label] = Math.max(...recentBest[label].map((h) => h.score));
        }
        if (running) {
          setHeld(next);
          setPeak(nextPeak);
        }
      } catch (err) {
        console.warn('[system-check] object check failed', err);
      } finally {
        busy = false;
      }
    }, 1000);
    return () => { running = false; window.clearInterval(t); };
  }, [stream, oiDetector]);

  const hasMic = !!stream?.getAudioTracks().length;
  const lightingOk = brightness != null && brightness >= 50;
  const oneFace = faces === 1;
  const canContinue = !!stream && hasMic && modelsState === 'ready' && lightingOk && oneFace && !busy;

  const capture = async () => {
    const v = videoRef.current;
    if (!v || !stream) return;
    setBusy(true);
    setError('');
    try {
      // MediaPipe (the live check) decides how many people are present; face-api
      // only provides the recognition descriptor of the largest face.
      if (faces !== 1) {
        setError(faces ? 'More than one face is visible. Make sure you are alone.' : 'No face found — look straight at the camera.');
        return;
      }
      const descs = await describeFaces(v);
      if (!descs.length) {
        setError("Couldn't capture your face clearly. Face the camera directly with your face well lit, then try again.");
        return;
      }
      if (mode === 'enroll') {
        handedOff.current = true;
        onReady(stream, { descriptor: Array.from(descs[0]), photo: captureSnapshot(v, 480, 0.85) });
        return;
      }
      const dist = faceDistance(descs[0], reference ?? []);
      if (dist <= MATCH_THRESHOLD) {
        handedOff.current = true;
        onReady(stream, { verified: true, distance: dist });
      } else {
        setMismatch(dist);
      }
    } catch (err) {
      setError(`Face capture failed: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const continueFlagged = () => {
    if (!stream) return;
    handedOff.current = true;
    onReady(stream, { verified: false, distance: mismatch ?? undefined });
  };

  return (
    <div>
      <h1 className="text-[22px] font-semibold tracking-tight text-neutral-950">{heading}</h1>
      <p className="mt-1 text-sm text-neutral-600">
        {mode === 'enroll'
          ? 'We check your camera, microphone and surroundings, then take a reference photo used to confirm your identity during the exam.'
          : 'Confirm your setup and identity before continuing. Look straight at the camera.'}
      </p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="card self-start overflow-hidden">
          <div className="relative aspect-[4/3] bg-neutral-900">
            <video ref={videoRef} autoPlay muted playsInline className="mirror h-full w-full object-cover" />
            {!stream && !mediaError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-neutral-400">
                <Icon name="camera" className="h-6 w-6" /> Waiting for camera permission…
              </div>
            )}
            {stream && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className={`h-[70%] w-[45%] rounded-[50%] border-2 border-dashed ${oneFace ? 'border-white' : 'border-white/40'}`} />
              </div>
            )}
            {stream && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded bg-neutral-950/80 px-3 py-1 text-xs font-medium text-white">
                {oneFace ? 'Face detected — hold still' : 'Position your face inside the oval'}
              </div>
            )}
          </div>
          <div className="flex items-center gap-3 border-t border-neutral-200 px-4 py-3">
            <Icon name="mic" className="h-4 w-4 text-neutral-500" />
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-200" role="meter" aria-label="Microphone level" aria-valuenow={Math.round(level * 100)}>
              <div className="h-full bg-neutral-950" style={{ width: `${Math.round(level * 100)}%` }} />
            </div>
            <span className="w-24 text-right text-xs text-neutral-500">{peakLevel > 0.05 ? 'Mic working' : 'Say something'}</span>
          </div>
        </div>

        <div className="space-y-4">
          <div className="card overflow-hidden">
            <div className="card-header"><h2 className="card-title">Pre-exam checks</h2></div>
            <ul className="divide-y divide-neutral-100">
              <Check status={mediaError ? 'fail' : stream ? 'ok' : 'pending'} label="Camera access" detail={camLabel || undefined} />
              <Check status={mediaError ? 'fail' : !stream ? 'pending' : hasMic ? (peakLevel > 0.05 ? 'ok' : 'warn') : 'fail'} label="Microphone" detail={hasMic && peakLevel <= 0.05 ? 'Say something to test your microphone' : undefined} />
              <Check status={modelsState === 'ready' ? 'ok' : modelsState === 'error' ? 'fail' : 'pending'} label="Proctoring engine" detail={modelsState === 'loading' ? 'Loading detection models (first time can take a few seconds)…' : modelsState === 'warming' ? 'Preparing detection models…' : modelsState === 'error' ? 'Failed to load — refresh the page' : undefined} />
              <Check status={brightness == null ? 'pending' : lightingOk ? 'ok' : 'fail'} label="Lighting" detail={brightness != null && !lightingOk ? 'Too dark — face a light source' : undefined} />
              <Check
                status={faceError ? 'fail' : faces == null ? 'pending' : oneFace ? 'ok' : 'fail'}
                label="Only you in frame"
                detail={
                  faceError ||
                  (faces == null ? 'Loading face detector…'
                    : faces === 0 ? 'No face detected — centre your face in the oval'
                    : faces > 1 ? `${faces} faces detected — only you may be in frame`
                    : '1 face detected')
                }
              />
              {(['headphones', 'phone'] as OILabel[]).map((label) => {
                const what = label === 'phone' ? 'mobile phone' : 'headphones / earphones';
                const seen = held?.[label];
                // Raw model confidence is shown so thresholds can be judged against a real camera.
                const conf = `Model confidence ${Math.round(peak[label] * 100)}% (alerts from ${Math.round(THRESHOLDS[label].head * 100)}%)`;
                return (
                  <Check
                    key={label}
                    // Warn rather than block: a persistent false positive must not lock a candidate out.
                    status={oiDetector === 'unavailable' || seen ? 'warn' : held == null ? 'pending' : 'ok'}
                    label={`No ${what}`}
                    detail={
                      oiDetector === 'unavailable' ? 'Object detector unavailable on this device'
                        : held == null ? 'Checking…'
                        : seen ? `${what[0].toUpperCase()}${what.slice(1)} detected — remove it (this will be recorded). ${conf}`
                        : conf
                    }
                  />
                );
              })}
              <Check status={extended ? 'warn' : 'ok'} label="Single display" detail={extended ? 'Disconnect extra monitors — this will be recorded' : undefined} />
              {virtualCam && <Check status="warn" label="Virtual camera detected" detail="Use your real webcam — this will be recorded" />}
              {!chromium && <Check status="warn" label="Browser" detail="Chrome or Edge is recommended for best accuracy" />}
            </ul>
          </div>

          {mediaError && (
            <div className="space-y-2">
              <Alert title="Camera unavailable">{mediaError}</Alert>
              <button className="btn-secondary w-full" onClick={() => setAttempt((a) => a + 1)}><Icon name="reset" /> Retry camera</button>
            </div>
          )}
          {error && <Alert>{error}</Alert>}

          {mismatch != null ? (
            <div className="card space-y-3 border-neutral-950 p-4">
              <Alert tone="warning" title="Face does not match">
                Your face does not match the photo taken at the start of the exam. Make sure your face is well lit and centred, then try again. Continuing anyway will flag your attempt for review.
              </Alert>
              <div className="flex gap-2">
                <button className="btn-primary flex-1" onClick={() => { setMismatch(null); void capture(); }} disabled={busy}>Try again</button>
                <button className="btn-secondary flex-1" onClick={continueFlagged}>Continue anyway</button>
              </div>
            </div>
          ) : (
            <>
              <button className="btn-primary btn-lg w-full" disabled={!canContinue} onClick={capture}>
                <Icon name="camera" />
                {busy ? 'Capturing…' : mode === 'enroll' ? 'Capture reference photo & continue' : 'Verify identity & continue'}
              </button>
              {!canContinue && !busy && <p className="text-center text-xs text-neutral-500">Complete the required checks above to continue.</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
