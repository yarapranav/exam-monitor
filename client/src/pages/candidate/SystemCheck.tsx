import { useEffect, useRef, useState } from 'react';
import type { FaceLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OpenImagesDetector, THRESHOLDS, type OILabel, type OIPass } from '../../proctoring/OpenImagesDetector';
import Icon from '../../components/Icon';
import { Alert } from '../../components/ui';
import { AudioMonitor } from '../../proctoring/AudioMonitor';
import { FrameAnalyzer, captureSnapshot } from '../../proctoring/FrameAnalyzer';
import { MATCH_THRESHOLD, bestMatch, boxOf, meanDescriptor, sampleFace } from '../../proctoring/identity';
import { OI_ORDER, besideHead, bestCocoPhone, headphoneSightings, heldObjectState, phoneSightings, zoomedPhone, type OIChecked } from '../../proctoring/heldObjects';
import { loadAllModels, loadFaceLandmarker, warmUpVision, type VisionModels } from '../../proctoring/models';

export interface CheckResult {
  descriptor?: number[];
  photo?: string;
  verified?: boolean;
  distance?: number;
}

type Status = 'pending' | 'ok' | 'fail' | 'warn';

// Identity capture: frames sampled for the reference photo and for each later check.
const SAMPLE_FRAMES = 5;
const SAMPLE_GAP_MS = 200;
const MIN_ENROLL_FRAMES = 3;

interface Blocks { phone: boolean; headphones: boolean; others: boolean }

/** Why the next step is blocked, or '' if it is not. */
function blockReasonFor(b: Blocks): string {
  if (b.phone) return "A mobile phone is in view. Put it away, out of the camera's view, to continue.";
  if (b.headphones) return 'Headphones or earphones are in view. Take them off and put them away to continue.';
  if (b.others) return 'Someone else is in the camera view. Only you may be in frame to continue.';
  return '';
}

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
  // People whose body is in view (COCO), counted as in the exam: someone whose face is turned
  // away, partly out of frame or further back is still another person.
  const [persons, setPersons] = useState(0);
  const lastFace = useRef<NormalizedLandmark[] | null>(null);
  // Where the face last was, for up to 3 s: a phone held up in front of it hides the face itself.
  const lastSeenFace = useRef<{ box: ReturnType<typeof boxOf>; at: number } | null>(null);
  const [oiDetector, setOiDetector] = useState<OpenImagesDetector | null | 'unavailable'>(null);
  const [vision, setVision] = useState<VisionModels | null>(null);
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
      .then(async ([models]) => {
        try { await warmUpVision(models, v); } finally { if (live) setVision(models); }
      })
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
        if (found[0]) lastSeenFace.current = { box: boxOf(found[0]), at: performance.now() };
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

  // Headphones / phone: the same detectors, views and rule as the exam (heldObjects.ts), so
  // what this check shows is what the exam would flag. `peak` is the strongest recent model
  // confidence, shown so thresholds can be judged against a real camera.
  useEffect(() => {
    OpenImagesDetector.load().then((d) => setOiDetector(d ?? 'unavailable'));
  }, []);
  useEffect(() => {
    if (!stream || !oiDetector) return;
    const oi = oiDetector === 'unavailable' ? null : oiDetector;
    let running = true;
    let oiBusy = false;
    let oiTurn = 0;
    let zoomTurn = 0;
    let hands: NormalizedLandmark[][] = [];
    let handsAt = -Infinity;
    let personRuns: number[] = [];
    const checked: OIChecked = {};
    let headWanted = false; // a COCO phone near the head waits for the headphone check
    const canvas = document.createElement('canvas');
    const phone = phoneSightings();
    const headphones = headphoneSightings();
    const recent: Record<OILabel, { t: number; score: number }[]> = { headphones: [], phone: [] };
    const note = (label: OILabel, t: number, score: number) => { recent[label].push({ t, score }); };
    const publish = () => {
      if (!running) return;
      const now = performance.now();
      const state = heldObjectState(phone, headphones, now, oi ? checked : null, !!lastFace.current);
      const nextPeak = { headphones: 0, phone: 0 };
      for (const label of ['headphones', 'phone'] as OILabel[]) {
        recent[label] = recent[label].filter((h) => now - h.t < 6000);
        nextPeak[label] = Math.max(0, ...recent[label].map((h) => h.score));
      }
      // Headphones are detected as in the exam (two sightings within 8 s), but the block lifts
      // 4 s after the last sighting, so a candidate who has taken them off is not kept waiting.
      setHeld({ phone: state.phone.on, headphones: state.headphones.on && headphones.seen(now, 4000) });
      setPeak(nextPeak);
    };
    const frame = () => {
      const v = videoRef.current;
      return running && v && v.readyState >= 2 && v.videoWidth ? v : null;
    };

    // COCO on the whole frame plus one enlarged view, and hand positions: about twice a second.
    const coco = window.setInterval(() => {
      const v = frame();
      if (!v || !vision) return;
      try {
        const ts = performance.now();
        const seen = lastSeenFace.current;
        const face = boxOf(lastFace.current) ?? (seen && ts - seen.at < 3000 ? seen.box : null);
        if (vision.hands) {
          hands = vision.hands.detectForVideo(v, ts).landmarks;
          handsAt = ts;
        }
        const res = vision.objects.detectForVideo(v, ts + 1);
        // The middle of the last three readings, so one odd frame neither blocks nor clears the check.
        const bodies = res.detections.filter((d) => d.categories[0]?.categoryName === 'person' && d.categories[0].score >= 0.5).length;
        personRuns = [...personRuns.slice(-2), bodies];
        setPersons([...personRuns].sort((a, b) => a - b)[Math.floor(personRuns.length / 2)]);
        const found = bestCocoPhone(res.detections);
        if (found) {
          const nearHead = besideHead(found.box, face, v.videoWidth, v.videoHeight);
          phone.add(ts, found.score, 'coco', undefined, nearHead);
          if (nearHead) headWanted = true;
          note('phone', ts, found.score);
        }
        const zoom = zoomedPhone(vision.objects, v, canvas, ts + 1, zoomTurn, face, hands);
        zoomTurn = zoom.turn;
        for (const h of zoom.hits) {
          phone.add(ts, h.score, 'coco', undefined, h.nearHead);
          if (h.nearHead) headWanted = true;
          note('phone', ts, h.score);
        }
        publish();
      } catch (err) {
        console.warn('[system-check] object check failed', err);
      }
    }, 450);

    // Open Images (phones and headphones) on the frame, hands, head and ears in rotation.
    const openImages = window.setInterval(async () => {
      const v = frame();
      if (!v || !oi || oiBusy) return;
      oiBusy = true;
      try {
        const face = lastFace.current;
        const hs = performance.now() - handsAt < 1500 ? hands : [];
        const possible = (p: OIPass) => (p === 'head' || p === 'ears' ? !!face : p === 'hands' ? hs.length > 0 : true);
        let pass: OIPass = 'frame';
        if (headWanted && face) {
          pass = 'head';
          headWanted = false;
        } else for (let i = 0; i < OI_ORDER.length; i++) {
          const at = (oiTurn + i) % OI_ORDER.length;
          if (possible(OI_ORDER[at])) { pass = OI_ORDER[at]; oiTurn = at + 1; break; }
        }
        const frameAt = performance.now();
        const { hits, best } = await oi.detect(pass, v, face, hs);
        const t = performance.now();
        checked[pass] = frameAt;
        for (const h of hits) (h.label === 'phone' ? phone : headphones).add(t, h.score, h.where);
        note('phone', t, best.phone);
        note('headphones', t, best.headphones);
        publish();
      } catch (err) {
        console.warn('[system-check] object check failed', err);
      } finally {
        oiBusy = false;
      }
    }, 200);
    return () => { running = false; window.clearInterval(coco); window.clearInterval(openImages); };
  }, [stream, oiDetector, vision]);

  const hasMic = !!stream?.getAudioTracks().length;
  const lightingOk = brightness != null && brightness >= 50;
  const oneFace = faces === 1;
  const people = Math.max(faces ?? 0, persons);
  const alone = oneFace && persons <= 1;
  // A phone, headphones or anyone else in frame blocks the next step until it is resolved.
  const blocks: Blocks = { phone: !!held?.phone, headphones: !!held?.headphones, others: people > 1 };
  const blockReason = blockReasonFor(blocks);
  const canContinue = !!stream && hasMic && modelsState === 'ready' && lightingOk && alone && !blockReason && !busy;
  // Read again after the frames are captured, in case something changed meanwhile.
  const blocked = useRef(blocks);
  blocked.current = blocks;

  const capture = async () => {
    const v = videoRef.current;
    if (!v || !stream) return;
    setBusy(true);
    setError('');
    try {
      // MediaPipe (the live check) decides how many people are present; face-api
      // only provides the recognition descriptor of the largest face.
      if (blockReasonFor(blocked.current)) {
        setError(blockReasonFor(blocked.current));
        return;
      }
      if (faces !== 1) {
        setError(faces ? 'More than one face is visible. Make sure you are alone.' : 'No face found — look straight at the camera.');
        return;
      }
      // Several frames about a second apart, always of the face MediaPipe is tracking: the
      // reference is their average, and a check passes on its best frame.
      const descs = await sampleFace(v, SAMPLE_FRAMES, SAMPLE_GAP_MS, () => boxOf(lastFace.current));
      if (blockReasonFor(blocked.current)) {
        setError(blockReasonFor(blocked.current));
        return;
      }
      if (descs.length < (mode === 'enroll' ? MIN_ENROLL_FRAMES : 1)) {
        setError("Couldn't capture your face clearly. Face the camera directly with your face well lit, then try again.");
        return;
      }
      if (mode === 'enroll') {
        handedOff.current = true;
        onReady(stream, { descriptor: meanDescriptor(descs), photo: captureSnapshot(v, 480, 0.85) });
        return;
      }
      const dist = bestMatch(descs, reference ?? []) ?? 1;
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
                status={faceError ? 'fail' : faces == null ? 'pending' : alone ? 'ok' : 'fail'}
                label="Only you in frame"
                detail={
                  faceError ||
                  (faces == null ? 'Loading face detector…'
                    : faces === 0 ? 'No face detected — centre your face in the oval'
                    : people > 1 ? `${people} people detected — only you may be in frame`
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
                    // Either one blocks the next step until it is put away.
                    status={seen ? 'fail' : oiDetector === 'unavailable' ? 'warn' : held == null ? 'pending' : 'ok'}
                    label={`No ${what}`}
                    detail={
                      oiDetector === 'unavailable' ? 'Object detector unavailable on this device'
                        : held == null ? 'Checking…'
                        : seen && label === 'phone' ? `Mobile phone detected — put it away, out of the camera's view, to continue. ${conf}`
                        : seen ? `Headphones / earphones detected — take them off and put them away to continue. ${conf}`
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
                Your face does not match the photo taken at the start of the exam, so you cannot continue. Only the registered candidate may take this assessment.
                If that is you, face the camera directly with your face well lit, centred and uncovered, then try again. If it still fails, contact your examiner.
              </Alert>
              <button className="btn-primary w-full" onClick={() => { setMismatch(null); void capture(); }} disabled={busy || !!blockReason}>Try again</button>
            </div>
          ) : (
            <>
              <button className="btn-primary btn-lg w-full" disabled={!canContinue} onClick={capture}>
                <Icon name="camera" />
                {busy ? 'Capturing…' : mode === 'enroll' ? 'Capture reference photo & continue' : 'Verify identity & continue'}
              </button>
              {!canContinue && !busy && (
                <p className={`text-center text-xs ${blockReason ? 'font-medium text-neutral-950' : 'text-neutral-500'}`} role={blockReason ? 'alert' : undefined}>
                  {blockReason || 'Complete the required checks above to continue.'}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
