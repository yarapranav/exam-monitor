import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { LiveState } from '../types';
import { AudioMonitor } from './AudioMonitor';
import { BrowserMonitor } from './BrowserMonitor';
import { ConditionTracker, type ConditionOptions, type EventHandle } from './ConditionTracker';
import type { EventType } from './eventTypes';
import { FrameAnalyzer, captureSnapshot, isBlocked } from './FrameAnalyzer';
import { IDENTITY_WINDOW_MS, MATCH_THRESHOLD, describeTrackedFace, faceDistance, identityVerdict, type IdentitySample } from './identity';
import { OI_ORDER, besideHead, bestCocoPhone, headphoneSightings, heldObjectState, phoneSightings, zoomedPhone, type OIChecked } from './heldObjects';
import type { VisionModels } from './models';
import type { OIPass } from './OpenImagesDetector';

export interface ProctorEventStart {
  type: EventType;
  started_at: number;
  ended_at?: number;
  message?: string;
  confidence?: number;
  meta?: Record<string, unknown>;
  snapshot?: string;
}

export interface EngineCallbacks {
  onEventStart(localId: number, e: ProctorEventStart): void;
  onEventEnd(localId: number, endedAt: number): void;
  onLive?(live: LiveState): void;
}

export type MetricsDelta = Record<
  | 'samples' | 'faceVisible' | 'noFace' | 'multiPeople' | 'lookingAway' | 'talking' | 'voice'
  | 'objectChecks' | 'phoneSeen' | 'identityChecks' | 'identityMismatches' | 'maxPeople',
  number
>;

const TICK_MS = 250;            // face, frame and audio analysis (~4 per second)
// Objects and hands alternate ticks, so each runs about twice a second: a phone
// shown for a single second is still seen in at least two frames.
const OBJECT_EVERY_MS = 450;    // person / phone / book / screen detection
// After a possible phone sighting the object model looks again every tick for a while, so a
// second sighting (needed below 40% confidence) comes within about a second.
const PHONE_RECHECK_MS = 2000;
const HAND_EVERY_MS = 450;      // hand landmarks (hand-over-face, and where to zoom for phones)
// Face recognition against the enrolled photo: one sample about every 0.5 s while the face
// is turned to the camera; the verdict covers the last 3 s (see identityVerdict).
const IDENTITY_SAMPLE_MS = 500;
// After the face has been out of view this long, earlier samples are dropped, so whoever
// comes back is judged on their own frames only.
const IDENTITY_GAP_RESET_MS = 500;
// Runs in a worker (~0.1 s per pass with WebGPU, ~0.2 s on CPU), so it can run back to back
// without slowing the page: about 4 passes a second, most of them looking for phones.
const OPEN_IMAGES_EVERY_MS = 200;

const SOURCE_LABEL: Record<string, string> = {
  coco: 'in view', frame: 'in view', head: 'near the head', ears: 'at the ear', hands: 'in hand',
};

const LIVE_EVERY_MS = 500;
// Not watching the screen for this long is a look-away warning (the server turns
// every fifth warning into a violation). Looking down is excluded: candidates
// look at the keyboard while typing, so that has its own, longer limit.
const LOOK_AWAY_MS = 2000;

const VIRTUAL_CAMERA =
  /virtual|obs|manycam|snap camera|xsplit|droidcam|epoccam|iriun|camo|mmhmm|vcam|e2esoft|splitcam|youcam|nvidia broadcast/i;

// MediaPipe face mesh landmark indices
const LM = { noseTip: 1, cheekR: 234, cheekL: 454, eyeOuterR: 33, eyeOuterL: 263, chin: 152 };

const emptyDelta = (): MetricsDelta => ({
  samples: 0, faceVisible: 0, noFace: 0, multiPeople: 0, lookingAway: 0, talking: 0, voice: 0,
  objectChecks: 0, phoneSeen: 0, identityChecks: 0, identityMismatches: 0, maxPeople: 0,
});

const initialLive = (): LiveState => ({
  peopleCount: 0, faceCount: 0, personCount: 0, faceVisible: false, head: null, gaze: null,
  eyesClosed: false, talking: false, handNearFace: false, objects: [], identity: 'unknown',
  identityDistance: null, brightness: 0, audioLevel: 0, voice: false, fullscreen: false,
  tabVisible: true, active: [], fps: 0,
});

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const avg = (...xs: (number | undefined)[]) => xs.reduce<number>((s, x) => s + (x ?? 0), 0) / xs.length;
const pct = (s: number) => `${Math.round(s * 100)}%`;

/**
 * Runs all on-device proctoring checks against the candidate's camera,
 * microphone and browser, and reports debounced incidents through callbacks.
 * Video never leaves the browser — only incidents, snapshots and counters do.
 */
export class ProctorEngine {
  private tracker: ConditionTracker;
  private browser: BrowserMonitor;
  private audio: AudioMonitor | null = null;
  private frame = new FrameAnalyzer();
  private running = false;
  private timer = 0;
  private nextId = 1;
  private persistent: EventHandle[] = [];
  private screenStopped: EventHandle | null = null;
  private cleanups: (() => void)[] = [];

  private objects = { at: -Infinity, persons: 0, labels: [] as string[] };
  /** Primary face bounds (0..1 of the frame) from the latest tick, or null. */
  private faceBox: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** Where the face last was: a phone held up in front of it hides the face itself. */
  private lastFace: { box: { x0: number; y0: number; x1: number; y1: number }; at: number } | null = null;
  private hands = { at: -Infinity, nearFace: false, landmarks: [] as NormalizedLandmark[][] };
  private zoomTurn = 0;
  private zoomCanvas = document.createElement('canvas');
  private lastObjectRun = -Infinity;
  private lastHandRun = -Infinity;
  private lastIdentityRun: number;
  private identityBusy = false;
  private identitySamples: IdentitySample[] = [];
  private identityOn = false;
  private identityBest = 0;
  private noFaceSince: number | null = null;
  private lastLoudNoise = 0;
  // Phone: one sighting at 40%+, or two weaker ones within 3 s, is enough (see heldObjects.ts).
  private phone = phoneSightings();
  private headphones = headphoneSightings();
  private objectsOn = { phone: false, headphones: false };
  // headWanted: a COCO phone sighting near the head is waiting for the headphone check.
  private openImages = { last: -Infinity, busy: false, next: 0, checked: {} as OIChecked, headWanted: false };
  private oiFrame = document.createElement('canvas');

  private calibration: { yaw: number[]; pitch: number[] } = { yaw: [], pitch: [] };
  private baseline: { yaw: number; pitch: number } | null = null;
  private jaw: { t: number; v: number }[] = [];
  private mouthStill = false;
  private watch = { sideways: false, gazeAway: false, head: null as LiveState['head'], gaze: null as LiveState['gaze'] };
  /** Absolute head pose of the primary face (yaw 0.5 = facing the camera), or null. */
  private pose: { yaw: number; pitch: number } | null = null;
  private tickTimes: number[] = [];
  private lastLiveEmit = 0;

  private live = initialLive();
  private delta = emptyDelta();

  constructor(
    private video: HTMLVideoElement,
    private stream: MediaStream,
    private models: VisionModels,
    private reference: ArrayLike<number> | null,
    private cb: EngineCallbacks,
  ) {
    this.tracker = new ConditionTracker((type, startedAt, opts) => this.open(type, opts.message, opts.meta, startedAt, opts.confidence, opts.snapshot));
    this.browser = new BrowserMonitor({
      open: (type, message, meta) => this.open(type, message, meta),
      instant: (type, message, meta) => this.instant(type, message, meta),
    });
    // first identity sample ~2 s after start, once the camera has settled
    this.lastIdentityRun = performance.now() - IDENTITY_SAMPLE_MS + 2000;
  }

  // ---------------------------------------------------------------- events

  private open(type: EventType, message?: string, meta?: Record<string, unknown>, startedAt = Date.now(), confidence?: number, snapshot?: string): EventHandle {
    const id = this.nextId++;
    this.cb.onEventStart(id, { type, started_at: startedAt, message, meta, confidence, snapshot: snapshot ?? captureSnapshot(this.video) });
    let ended = false;
    return {
      end: (at: number) => {
        if (ended) return;
        ended = true;
        this.cb.onEventEnd(id, Math.max(at, startedAt));
      },
    };
  }

  private instant(type: EventType, message?: string, meta?: Record<string, unknown>) {
    const now = Date.now();
    this.cb.onEventStart(this.nextId++, { type, started_at: now, ended_at: now, message, meta, snapshot: captureSnapshot(this.video) });
  }

  private cond(key: string, type: EventType, on: boolean, now: number, opts: ConditionOptions) {
    this.tracker.update(key, type, on, now, opts);
  }

  // ------------------------------------------------------------- lifecycle

  start() {
    if (this.running) return;
    this.running = true;
    try {
      if (this.stream.getAudioTracks().length) this.audio = new AudioMonitor(this.stream);
    } catch (err) {
      console.warn('[proctor] audio monitor unavailable', err);
    }
    this.browser.attach();

    const videoTrack = this.stream.getVideoTracks()[0];
    if (videoTrack && VIRTUAL_CAMERA.test(videoTrack.label)) {
      this.persistent.push(this.open('virtual_camera', `Camera "${videoTrack.label}" looks like virtual camera software`, { label: videoTrack.label }));
    }
    const audioTrack = this.stream.getAudioTracks()[0];
    if (audioTrack) {
      const onEnded = () => this.persistent.push(this.open('mic_lost', 'Microphone stopped sending audio'));
      audioTrack.addEventListener('ended', onEnded);
      this.cleanups.push(() => audioTrack.removeEventListener('ended', onEnded));
    }
    this.loop();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    window.clearTimeout(this.timer);
    const now = Date.now();
    this.browser.detach();
    this.tracker.closeAll(now);
    this.persistent.forEach((h) => h.end(now));
    this.persistent = [];
    this.screenStopped?.end(now);
    this.screenStopped = null;
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    this.audio?.close();
    this.audio = null;
  }

  /**
   * Screen sharing required by the exam: 'stopped' opens a "screen sharing stopped" incident
   * (a violation) that stays open until the screen is shared again.
   */
  setScreenShare(state: 'shared' | 'stopped') {
    this.live.screenShared = state === 'shared';
    if (!this.running) return;
    if (state === 'stopped' && !this.screenStopped) {
      this.screenStopped = this.open('screen_share_stopped', 'Candidate stopped sharing their screen');
    } else if (state === 'shared' && this.screenStopped) {
      this.screenStopped.end(Date.now());
      this.screenStopped = null;
    }
  }

  getLive(): LiveState {
    return {
      ...this.live,
      objects: [
        ...(this.objectsOn.phone ? ['phone'] : []),
        ...(this.objectsOn.headphones ? ['headphones'] : []),
        ...this.live.objects,
      ],
      fullscreen: this.browser.fullscreen,
      tabVisible: this.browser.tabVisible,
      active: this.tracker.activeTypes(),
    };
  }

  /** Counters accumulated since the last call (sent with each heartbeat). */
  takeDelta(): MetricsDelta {
    const d = this.delta;
    this.delta = emptyDelta();
    return d;
  }

  private loop = () => {
    if (!this.running) return;
    const t0 = performance.now();
    try {
      this.tick(t0);
    } catch (err) {
      console.error('[proctor] tick failed', err);
    }
    this.timer = window.setTimeout(this.loop, Math.max(40, TICK_MS - (performance.now() - t0)));
  };

  // ------------------------------------------------------------------ tick

  private tick(ts: number) {
    const now = Date.now();
    const v = this.video;
    this.tickTimes = [...this.tickTimes.filter((t) => ts - t < 1000), ts];
    this.live.fps = this.tickTimes.length;

    // Camera turned off (privacy switch or shutter that mutes it), disconnected, or taken by
    // another app. It counts as a violation, and the exam stays hidden until video returns.
    const track = this.stream.getVideoTracks()[0];
    const cameraOk = !!track && track.readyState === 'live' && !track.muted && track.enabled;
    this.cond('camera_lost', 'camera_lost', !cameraOk, now, {
      minMs: 1500,
      message: !track || track.readyState === 'ended'
        ? 'Camera stopped sending video (turned off, unplugged or taken by another app)'
        : 'Camera turned off (privacy switch or shutter) — no video',
    });

    this.sampleAudio(now);

    if (!cameraOk || v.readyState < 2 || !v.videoWidth) {
      this.faceBox = null;
      this.noFaceSince ??= ts;
      this.emitLive(now);
      return;
    }

    // --- face mesh every tick (first: object and cover checks use it)
    const fr = this.models.face.detectForVideo(v, ts);
    const faces = fr.faceLandmarks.length;
    if (faces > 0) {
      const lm = fr.faceLandmarks[this.primaryFace(fr.faceLandmarks)];
      const xs = lm.map((p) => p.x), ys = lm.map((p) => p.y);
      this.faceBox = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      this.lastFace = { box: this.faceBox, at: ts };
      if (this.noFaceSince !== null && ts - this.noFaceSince >= IDENTITY_GAP_RESET_MS) this.identitySamples = [];
      this.noFaceSince = null;
    } else {
      this.faceBox = null;
      this.noFaceSince ??= ts;
    }

    // --- camera integrity
    const f = this.frame.analyze(v);
    this.live.brightness = Math.round(f.brightness);
    const blocked = isBlocked(f, faces > 0);
    this.cond('camera_blocked', 'camera_blocked', blocked, now, {
      minMs: 2000,
      message: f.brightness < 18
        ? `Camera view is dark — covered or turned off (brightness ${Math.round(f.brightness)}/255)`
        : 'Camera view is blank or featureless — covered or showing a "camera off" picture',
      meta: { brightness: Math.round(f.brightness), contrast: Math.round(f.contrast * 10) / 10, detail: Math.round(f.detail * 100) / 100 },
    });
    this.cond('low_light', 'low_light', !blocked && f.brightness < 50, now, { minMs: 5000, releaseMs: 3000, message: `Lighting too low (brightness ${Math.round(f.brightness)}/255)` });
    // A covered camera is one incident (camera_blocked), not also "frozen" and "not in frame".
    this.cond('frozen_frame', 'frozen_frame', !document.hidden && !blocked && f.change < 0.05, now, { minMs: 4000, message: 'Camera image has not changed at all — possible frozen or fake feed' });

    // --- periodic heavier models (objects and hands never share a tick)
    let ranObjects = false;
    const phoneSuspected = this.phone.seen(ts, PHONE_RECHECK_MS) && !this.objectsOn.phone;
    if (ts - this.lastObjectRun >= (phoneSuspected ? 0 : OBJECT_EVERY_MS)) {
      this.lastObjectRun = ts;
      ranObjects = true;
      this.detectObjects(ts, now);
    }

    const personsFresh = ts - this.objects.at < 2500;
    const persons = personsFresh ? this.objects.persons : 0;
    const people = Math.max(faces, persons);

    this.live.faceCount = faces;
    this.live.personCount = persons;
    this.live.peopleCount = people;
    this.live.faceVisible = faces > 0;

    this.delta.samples++;
    this.delta.maxPeople = Math.max(this.delta.maxPeople, people);
    if (faces > 0) this.delta.faceVisible++;
    else this.delta.noFace++;
    if (people >= 2) this.delta.multiPeople++;

    this.cond('multiple_people', 'multiple_people', people >= 2, now, {
      minMs: 1500,
      message: `${people} people in frame (${faces} face${faces === 1 ? '' : 's'}, ${persons} bod${persons === 1 ? 'y' : 'ies'} detected)`,
      meta: { faces, persons },
    });
    this.cond('no_person', 'no_person', faces === 0 && persons === 0 && !blocked, now, { minMs: 4000, message: 'Candidate left the camera view for 4 seconds or more' });

    if (faces > 0) {
      const primary = this.primaryFace(fr.faceLandmarks);
      this.analyzeFace(fr.faceLandmarks[primary], fr.faceBlendshapes[primary]?.categories ?? [], ts, now, faces);
      if (this.models.hands && !ranObjects && ts - this.lastHandRun >= HAND_EVERY_MS) {
        this.lastHandRun = ts;
        this.detectHands(fr.faceLandmarks[primary], ts);
      }
    } else {
      this.resetFaceState(now);
    }

    const handNear = this.hands.nearFace && ts - this.hands.at < 2500 && faces > 0;
    this.live.handNearFace = handNear;
    this.cond('hand_face', 'face_covered', handNear, now, { minMs: 4000, releaseMs: 2000, message: 'Hand held over the face' });

    // Not watching the screen: head turned, eyes turned, or face turned out of view
    // while the body is still in frame. One continuous look-away is one warning.
    const w = this.watch;
    const away = faces > 0
      ? (w.sideways ? `Head turned ${w.head} away from the screen` : w.gazeAway ? `Eyes looking ${w.gaze}, away from the screen` : null)
      : persons > 0 ? 'Face turned away from the camera' : null;
    this.cond('looking_away', 'looking_away', !!away, now, {
      minMs: LOOK_AWAY_MS,
      message: away ? `${away} for 2 seconds or more` : undefined,
      meta: { direction: faces > 0 ? (w.sideways ? w.head : w.gaze) : 'away' },
    });

    // Speech while the candidate's own mouth is still: someone else in the room, a call or a recording.
    this.cond('other_voice', 'other_voice', faces > 0 && this.live.voice && this.mouthStill, now, {
      minMs: 2000,
      releaseMs: 3000,
      message: "Speech heard while the candidate's mouth was not moving — possibly another person, a phone call or a recording",
    });

    // Only while the face is turned to the camera: a profile or a head bent over the keyboard
    // is not a fair comparison with the enrolled photo. "Turned to the camera" is judged both
    // against the candidate's calibrated pose and in absolute terms (nose near the middle of
    // the face): someone else's face has different proportions, so against the candidate's
    // calibration alone it can look turned and would never be compared.
    // Also skipped while talking or with a hand over the face: on the candidate's own webcam
    // frames, most poor matches were taken mid-sentence.
    const p = this.pose;
    const facingCamera = w.head === 'center' || (!!p && Math.abs(p.yaw - 0.5) <= 0.2 && p.pitch <= 0.6);
    const fairView = facingCamera && !this.live.talking && !handNear;
    if (this.reference && !this.identityBusy && faces > 0 && fairView && ts - this.lastIdentityRun >= IDENTITY_SAMPLE_MS) {
      void this.sampleIdentity();
    }
    // Updated every tick (not only when a sample lands) so the incident's end time is when the
    // candidate was recognised again.
    const shown = this.identityBest;
    this.cond('identity', 'identity_mismatch', this.identityOn, now, {
      minMs: 0,
      releaseMs: 0,
      message: `Face does not match the enrolled photo (closest distance ${shown.toFixed(2)} over ${IDENTITY_WINDOW_MS / 1000} s, threshold ${MATCH_THRESHOLD})`,
      confidence: Math.min(1, (shown - MATCH_THRESHOLD) / 0.3 + 0.5),
      meta: { distance: shown },
    });

    const oi = this.openImages;
    if (this.models.openImages && !oi.busy && ts - oi.last >= OPEN_IMAGES_EVERY_MS) {
      oi.last = ts;
      const face = faces > 0 ? fr.faceLandmarks[this.primaryFace(fr.faceLandmarks)] : null;
      const hands = ts - this.hands.at < 1500 ? this.hands.landmarks : [];
      void this.checkOpenImages(face, hands);
    }

    this.updateHeldObjects(ts, now);
    this.emitLive(now);
  }

  private primaryFace(all: NormalizedLandmark[][]) {
    let best = 0;
    let bestW = -1;
    all.forEach((lm, i) => {
      const w = Math.abs(lm[LM.cheekL].x - lm[LM.cheekR].x);
      if (w > bestW) { bestW = w; best = i; }
    });
    return best;
  }

  private analyzeFace(lm: NormalizedLandmark[], categories: { categoryName: string; score: number }[], ts: number, now: number, faces: number) {
    const bs: Record<string, number> = {};
    for (const c of categories) bs[c.categoryName] = c.score;

    // Head pose from landmark geometry: nose position between the cheeks (yaw)
    // and between the eye line and chin (pitch), relative to a calibrated baseline.
    const width = lm[LM.cheekL].x - lm[LM.cheekR].x || 1e-6;
    const yaw = (lm[LM.noseTip].x - lm[LM.cheekR].x) / width;
    const eyeY = (lm[LM.eyeOuterR].y + lm[LM.eyeOuterL].y) / 2;
    const pitch = (lm[LM.noseTip].y - eyeY) / (lm[LM.chin].y - eyeY || 1e-6);
    this.pose = { yaw, pitch };

    if (!this.baseline && faces === 1) {
      this.calibration.yaw.push(yaw);
      this.calibration.pitch.push(pitch);
      if (this.calibration.yaw.length >= 8) {
        this.baseline = {
          yaw: clamp(median(this.calibration.yaw), 0.4, 0.6),
          pitch: clamp(median(this.calibration.pitch), 0.3, 0.6),
        };
      }
    }
    const base = this.baseline ?? { yaw: 0.5, pitch: 0.45 };
    const dy = yaw - base.yaw;
    const dp = pitch - base.pitch;
    const head: LiveState['head'] =
      Math.abs(dy) > 0.15 ? (dy > 0 ? 'left' : 'right') : dp > 0.12 ? 'down' : dp < -0.1 ? 'up' : 'center';

    const gl = avg(bs.eyeLookOutLeft, bs.eyeLookInRight);
    const gr = avg(bs.eyeLookInLeft, bs.eyeLookOutRight);
    const gu = avg(bs.eyeLookUpLeft, bs.eyeLookUpRight);
    const gd = avg(bs.eyeLookDownLeft, bs.eyeLookDownRight);
    const gaze: LiveState['gaze'] = gl > 0.55 ? 'left' : gr > 0.55 ? 'right' : gu > 0.5 ? 'up' : gd > 0.6 ? 'down' : 'center';

    const eyesClosed = avg(bs.eyeBlinkLeft, bs.eyeBlinkRight) > 0.55 && head !== 'down' && gd < 0.5;

    // Talking: the jaw opening and closing repeatedly over a short window.
    this.jaw = [...this.jaw.filter((p) => ts - p.t < 2000), { t: ts, v: bs.jawOpen ?? 0 }];
    const jv = this.jaw.map((p) => p.v);
    const jMean = jv.reduce((s, x) => s + x, 0) / jv.length;
    const jStd = Math.sqrt(jv.reduce((s, x) => s + (x - jMean) ** 2, 0) / jv.length);
    const talking = jv.length >= 5 && Math.max(...jv) - Math.min(...jv) > 0.12 && jStd > 0.035;
    // Much stricter than "not talking": the jaw has barely moved for 2 s. Speech
    // heard while the mouth is this still is not coming from the candidate.
    this.mouthStill = jv.length >= 5 && Math.max(...jv) - Math.min(...jv) < 0.06;

    this.live.head = head;
    this.live.gaze = gaze;
    this.live.eyesClosed = eyesClosed;
    this.live.talking = talking;

    const sideways = head === 'left' || head === 'right' || head === 'up';
    const gazeAway = head === 'center' && (gaze === 'left' || gaze === 'right' || gaze === 'up');
    if (sideways || gazeAway) this.delta.lookingAway++;
    if (talking) this.delta.talking++;

    this.watch = { sideways, gazeAway, head, gaze };
    this.cond('looking_down', 'looking_away', head === 'down', now, { minMs: 8000, message: 'Looking down, away from the screen, for 8 seconds or more', meta: { direction: 'down' } });
    this.cond('eyes_closed', 'eyes_closed', eyesClosed, now, { minMs: 4000, message: 'Eyes closed for more than 4 seconds' });
    this.cond('talking', 'talking', talking, now, {
      minMs: 2500,
      releaseMs: 2500,
      message: this.live.voice ? 'Mouth moving while voice is detected — likely speaking' : 'Repeated mouth movement — possibly speaking or whispering',
    });
  }

  private resetFaceState(now: number) {
    this.live.head = null;
    this.live.gaze = null;
    this.live.eyesClosed = false;
    this.live.talking = false;
    this.jaw = [];
    this.mouthStill = false;
    this.watch = { sideways: false, gazeAway: false, head: null, gaze: null };
    this.pose = null;
    // 'looking_away' is not cleared here: a face turned out of view continues the same look-away.
    for (const [key, type] of [
      ['looking_down', 'looking_away'], ['eyes_closed', 'eyes_closed'], ['talking', 'talking'],
    ] as const) {
      this.cond(key, type, false, now, { minMs: 0 });
    }
  }

  private detectObjects(ts: number, now: number) {
    const res = this.models.objects.detectForVideo(this.video, ts);
    const dets = res.detections.map((d) => ({
      label: d.categories[0]?.categoryName ?? '',
      score: d.categories[0]?.score ?? 0,
      box: d.boundingBox,
    }));
    const best = (pred: (d: (typeof dets)[number]) => boolean) =>
      dets.filter(pred).sort((a, b) => b.score - a.score)[0];

    const persons = dets.filter((d) => d.label === 'person' && d.score >= 0.5).length;
    const phone = bestCocoPhone(res.detections);
    // Books on a desk typically score 0.35–0.45; it must also persist for ~2 s (see below).
    const book = best((d) => d.label === 'book' && d.score >= 0.35);
    const device = best((d) => (d.label === 'laptop' || d.label === 'tv') && d.score >= 0.5);

    this.objects = {
      at: ts,
      persons,
      labels: [book && 'book', device && (device.label === 'tv' ? 'screen' : 'laptop')].filter(Boolean) as string[],
    };
    this.live.objects = this.objects.labels;
    this.delta.objectChecks++;
    if (phone) {
      this.delta.phoneSeen++;
      const nearHead = besideHead(phone.box, this.faceForPhone(ts), this.video.videoWidth, this.video.videoHeight);
      this.phone.add(ts, phone.score, 'coco', undefined, nearHead);
      if (nearHead) this.openImages.headWanted = true;
    }
    this.zoomPhone(ts);

    const opts = (d: (typeof dets)[number] | undefined, what: string, minMs: number): ConditionOptions => ({
      minMs,
      releaseMs: 2500,
      message: d ? `${what} detected (${pct(d.score)} confidence)` : undefined,
      confidence: d?.score,
      meta: d ? { label: d.label, box: d.box } : undefined,
    });
    this.cond('book_detected', 'book_detected', !!book, now, opts(book, 'Book / paper', 1900));
    this.cond('device_detected', 'device_detected', !!device, now, opts(device, device?.label === 'tv' ? 'Extra monitor / TV' : 'Laptop', 2900));
  }

  private detectHands(face: NormalizedLandmark[], ts: number) {
    const res = this.models.hands!.detectForVideo(this.video, ts);
    let minX = 1, minY = 1, maxX = 0, maxY = 0;
    for (const p of face) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const padX = (maxX - minX) * 0.1;
    const padY = (maxY - minY) * 0.1;
    const nearFace = res.landmarks.some(
      (hand) => hand.filter((p) => p.x > minX - padX && p.x < maxX + padX && p.y > minY - padY && p.y < maxY + padY).length >= 3,
    );
    this.hands = { at: ts, nearFace, landmarks: res.landmarks };
  }

  private async sampleIdentity() {
    this.identityBusy = true;
    this.lastIdentityRun = performance.now();
    try {
      // The face compared is the one the face mesh is tracking at that moment: a face-like
      // pattern elsewhere in view (a poster, a covered lens, an empty room) is never compared.
      const box = this.faceBox;
      if (!box || !this.reference) return;
      const descriptor = await describeTrackedFace(this.video, box);
      if (!this.running || !descriptor || !this.reference) return;
      const t = performance.now();
      const dist = faceDistance(descriptor, this.reference);
      this.identitySamples = [...this.identitySamples.filter((s) => t - s.t <= IDENTITY_WINDOW_MS), { t, dist }];
      this.delta.identityChecks++;
      if (dist > MATCH_THRESHOLD) this.delta.identityMismatches++;

      // The best recent frame decides, so one blurred frame or a turned head is not a mismatch.
      const { verdict, best } = identityVerdict(this.identitySamples, t);
      if (verdict !== 'unknown') this.identityOn = verdict === 'mismatch';
      this.live.identity = verdict === 'unknown' ? this.live.identity : verdict;
      this.live.identityDistance = best === null ? null : Math.round(best * 100) / 100;
      this.identityBest = best ?? dist;
    } catch (err) {
      console.warn('[proctor] identity check failed', err);
    } finally {
      this.identityBusy = false;
    }
  }

  /** One Open Images pass per call, rotating through the views that are possible right now. */
  private async checkOpenImages(face: NormalizedLandmark[] | null, hands: NormalizedLandmark[][]) {
    const oi = this.openImages;
    // Whole frame and hands come round most often: that is where a phone appears first.
    const order: readonly OIPass[] = OI_ORDER;
    const possible = (p: OIPass) => (p === 'head' || p === 'ears' ? !!face : p === 'hands' ? hands.length > 0 : true);
    let pass: OIPass = 'frame';
    // A phone sighting near the head is waiting for the headphone check: look at the head now.
    if (oi.headWanted && face) {
      pass = 'head';
      oi.headWanted = false;
    } else for (let i = 0; i < order.length; i++) {
      const at = (oi.next + i) % order.length;
      if (possible(order[at])) {
        pass = order[at];
        oi.next = (at + 1) % order.length;
        break;
      }
    }
    oi.busy = true;
    try {
      // Keep the analysed frame: the answer arrives after the moment has passed.
      const v = this.video;
      const c = this.oiFrame;
      c.width = 320;
      c.height = Math.round((v.videoHeight / v.videoWidth) * 320);
      c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
      const frameAt = performance.now();
      const { hits } = await this.models.openImages!.detect(pass, v, face, hands);
      if (!this.running) return;
      const t = performance.now();
      oi.checked[pass] = frameAt;
      const snapshot = hits.length ? c.toDataURL('image/jpeg', 0.6) : undefined;
      for (const h of hits) {
        if (h.label === 'phone') {
          this.delta.phoneSeen++;
          this.phone.add(t, h.score, h.where, snapshot);
        } else {
          this.headphones.add(t, h.score, h.where, snapshot);
        }
      }
    } catch (err) {
      console.warn('[proctor] open-images check failed', err);
    } finally {
      oi.busy = false;
    }
  }

  /** The face now, or where it was up to 3 s ago (a phone held in front of it hides it). */
  private faceForPhone(ts: number) {
    return this.faceBox ?? (this.lastFace && ts - this.lastFace.at < 3000 ? this.lastFace.box : null);
  }

  /** One zoomed look for a phone with the COCO model (see heldObjects.ts). */
  private zoomPhone(ts: number) {
    const hands = ts - this.hands.at < 1500 ? this.hands.landmarks : [];
    const { turn, hits } = zoomedPhone(this.models.objects, this.video, this.zoomCanvas, ts, this.zoomTurn, this.faceForPhone(ts), hands);
    this.zoomTurn = turn;
    for (const h of hits) {
      this.delta.phoneSeen++;
      this.phone.add(ts, h.score, 'coco', undefined, h.nearHead);
      if (h.nearHead) this.openImages.headWanted = true;
    }
  }

  /** Turns fused phone / headphone sightings into incidents. Runs every tick so they also release. */
  private updateHeldObjects(ts: number, now: number) {
    // A COCO "phone" around the head waits for the headphone check (see heldObjectState).
    const { phone, headphones: hp } = heldObjectState(this.phone, this.headphones, ts, this.models.openImages ? this.openImages.checked : null, !!this.faceBox);
    this.objectsOn = { phone: phone.on, headphones: hp.on };
    this.cond('phone_detected', 'phone_detected', phone.on, now, {
      minMs: 0,
      releaseMs: 3000,
      message: phone.top ? `Mobile phone detected ${SOURCE_LABEL[phone.top.source] ?? ''} (${pct(phone.top.score)} confidence)` : undefined,
      confidence: phone.top?.score,
      meta: phone.top ? { source: phone.top.source } : undefined,
      snapshot: phone.top?.snapshot,
    });
    this.cond('headphones', 'headphones_detected', hp.on, now, {
      minMs: 0,
      releaseMs: 4000,
      message: hp.top ? `Headphones / earphones detected ${SOURCE_LABEL[hp.top.source] ?? ''} (${pct(hp.top.score)} confidence)` : undefined,
      confidence: hp.top?.score,
      meta: hp.top ? { source: hp.top.source } : undefined,
      snapshot: hp.top?.snapshot,
    });
  }

  private sampleAudio(now: number) {
    if (!this.audio) return;
    const a = this.audio.sample();
    this.live.audioLevel = Math.round(a.level * 100) / 100;
    this.live.voice = a.voiceLike;
    if (a.voiceLike) this.delta.voice++;
    this.cond('voice_detected', 'voice_detected', a.voiceLike, now, { minMs: 1500, releaseMs: 2500, message: 'Speech-like sound picked up by the microphone' });
    if (a.loud && now - this.lastLoudNoise > 15000) {
      this.lastLoudNoise = now;
      this.instant('loud_noise', `Loud noise (${Math.round(a.db)} dBFS)`);
    }
  }

  private lastActiveKey = '';

  private emitLive(now: number) {
    if (!this.cb.onLive) return;
    // At once when an incident starts or ends (the exam screen locks and reopens on some),
    // otherwise twice a second.
    const key = this.tracker.activeTypes().join(',');
    if (key !== this.lastActiveKey || now - this.lastLiveEmit >= LIVE_EVERY_MS) {
      this.lastActiveKey = key;
      this.lastLiveEmit = now;
      this.cb.onLive(this.getLive());
    }
  }
}
