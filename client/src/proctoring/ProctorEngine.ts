import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { LiveState } from '../types';
import { AudioMonitor } from './AudioMonitor';
import { BrowserMonitor } from './BrowserMonitor';
import { ConditionTracker, type ConditionOptions, type EventHandle } from './ConditionTracker';
import type { EventType } from './eventTypes';
import { FrameAnalyzer, captureSnapshot } from './FrameAnalyzer';
import { MATCH_THRESHOLD, bestMatch, describeFaces } from './identity';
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
const HAND_EVERY_MS = 450;      // hand landmarks (hand-over-face, and where to zoom for phones)
const IDENTITY_EVERY_MS = 12000; // face recognition against the enrolled photo
// Runs in a worker (~0.1 s per pass with WebGPU, ~0.2 s on CPU), so it can run back to back
// without slowing the page: about 4 passes a second, most of them looking for phones.
const OPEN_IMAGES_EVERY_MS = 200;

const SOURCE_LABEL: Record<string, string> = {
  coco: 'in view', frame: 'in view', head: 'near the head', ears: 'at the ear', hands: 'in hand',
};

/**
 * Fuses sightings of one object from several detectors and zoomed passes.
 * On when a single strong sighting is seen, or enough weaker ones repeat
 * within the window — so a briefly or partly visible object still counts.
 */
interface Sighting { t: number; score: number; source: string; snapshot?: string; nearHead?: boolean }

class Sightings {
  private hits: Sighting[] = [];
  constructor(private windowMs: number, private strong: number, private minHits: number) {}

  /** `snapshot` is the analysed frame, for detectors that answer after the moment has passed. */
  add(t: number, score: number, source: string, snapshot?: string, nearHead = false) {
    this.hits.push({ t, score, source, snapshot, nearHead });
  }

  /** Any sighting in the last `ms`, optionally only from sources other than `except`. */
  seen(t: number, ms: number, except?: string) {
    return this.hits.some((h) => t - h.t < ms && h.source !== except);
  }

  /** `skip` leaves out sightings that are not trusted (yet). */
  state(t: number, skip: (h: Sighting) => boolean = () => false) {
    this.hits = this.hits.filter((h) => t - h.t < this.windowMs);
    const counted = this.hits.filter((h) => !skip(h));
    const top = counted.reduce<Sighting | null>((b, h) => (!b || h.score > b.score ? h : b), null);
    return { on: !!top && (top.score >= this.strong || counted.length >= this.minHits), top };
  }
}

/** How long a COCO "phone" beside the head waits for the Open Images model's opinion. */
const NEAR_HEAD_HOLD_MS = 700;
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
  private cleanups: (() => void)[] = [];

  private objects = { at: -Infinity, persons: 0, labels: [] as string[] };
  /** Primary face bounds (0..1 of the frame) from the latest tick, or null. */
  private faceBox: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private hands = { at: -Infinity, nearFace: false, landmarks: [] as NormalizedLandmark[][] };
  private lastObjectRun = -Infinity;
  private lastHandRun = -Infinity;
  private lastIdentityRun: number;
  private identityBusy = false;
  private identityStreak = 0;
  private lastLoudNoise = 0;
  // Phone: one sighting at 40%+, or two weaker ones within 3 s, is enough.
  private phone = new Sightings(3000, 0.4, 2);
  private headphones = new Sightings(8000, 0.5, 2);
  private objectsOn = { phone: false, headphones: false };
  private openImages = { last: -Infinity, busy: false, next: 0 };
  private oiFrame = document.createElement('canvas');

  private calibration: { yaw: number[]; pitch: number[] } = { yaw: [], pitch: [] };
  private baseline: { yaw: number; pitch: number } | null = null;
  private jaw: { t: number; v: number }[] = [];
  private mouthStill = false;
  private watch = { sideways: false, gazeAway: false, head: null as LiveState['head'], gaze: null as LiveState['gaze'] };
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
    // first identity check ~4s after start, then every IDENTITY_EVERY_MS
    this.lastIdentityRun = performance.now() - IDENTITY_EVERY_MS + 4000;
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
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    this.audio?.close();
    this.audio = null;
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

    const track = this.stream.getVideoTracks()[0];
    const cameraOk = !!track && track.readyState === 'live' && !track.muted;
    this.cond('camera_lost', 'camera_lost', !cameraOk, now, { minMs: 1500, message: 'Camera stopped sending video (unplugged, disabled or taken by another app)' });

    this.sampleAudio(now);

    if (!cameraOk || v.readyState < 2 || !v.videoWidth) {
      this.emitLive(now);
      return;
    }

    // --- camera integrity
    const f = this.frame.analyze(v);
    this.live.brightness = Math.round(f.brightness);
    const blocked = f.brightness < 18 || f.contrast < 6;
    this.cond('camera_blocked', 'camera_blocked', blocked, now, { minMs: 2000, message: `Camera view is dark or uniform (brightness ${Math.round(f.brightness)}/255)` });
    this.cond('low_light', 'low_light', !blocked && f.brightness < 50, now, { minMs: 5000, releaseMs: 3000, message: `Lighting too low (brightness ${Math.round(f.brightness)}/255)` });
    // A covered camera is one incident (camera_blocked), not also "frozen" and "not in frame".
    this.cond('frozen_frame', 'frozen_frame', !document.hidden && !blocked && f.change < 0.05, now, { minMs: 4000, message: 'Camera image has not changed at all — possible frozen or fake feed' });

    // --- face mesh every tick (first: object checks use the face position)
    const fr = this.models.face.detectForVideo(v, ts);
    const faces = fr.faceLandmarks.length;
    if (faces > 0) {
      const lm = fr.faceLandmarks[this.primaryFace(fr.faceLandmarks)];
      const xs = lm.map((p) => p.x), ys = lm.map((p) => p.y);
      this.faceBox = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    } else {
      this.faceBox = null;
    }

    // --- periodic heavier models (objects and hands never share a tick)
    let ranObjects = false;
    if (ts - this.lastObjectRun >= OBJECT_EVERY_MS) {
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

    if (this.reference && !this.identityBusy && faces > 0 && ts - this.lastIdentityRun >= IDENTITY_EVERY_MS) {
      void this.checkIdentity();
    }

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
    // Low threshold on purpose: phone sightings are fused with the Open Images
    // model (see Sightings); a single hit raises an incident only from 40%.
    const phone = best((d) => (d.label === 'cell phone' && d.score >= 0.25) || (d.label === 'remote' && d.score >= 0.4));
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
      this.phone.add(ts, phone.score, 'coco', undefined, this.besideHead(phone.box));
    }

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

  private async checkIdentity() {
    this.identityBusy = true;
    this.lastIdentityRun = performance.now();
    try {
      const descriptors = await describeFaces(this.video);
      if (!this.running || !descriptors.length || !this.reference) return;
      const dist = bestMatch(descriptors, this.reference)!;
      const mismatch = dist > MATCH_THRESHOLD;
      this.delta.identityChecks++;
      if (mismatch) this.delta.identityMismatches++;
      this.identityStreak = mismatch ? this.identityStreak + 1 : 0;
      this.live.identity = mismatch ? 'mismatch' : 'match';
      this.live.identityDistance = Math.round(dist * 100) / 100;
      // Two failed checks in a row before raising, to ride out bad angles.
      this.cond('identity', 'identity_mismatch', this.identityStreak >= 2, Date.now(), {
        minMs: 0,
        releaseMs: 0,
        message: `Face does not match the enrolled photo (distance ${dist.toFixed(2)}, threshold ${MATCH_THRESHOLD})`,
        confidence: Math.min(1, (dist - MATCH_THRESHOLD) / 0.3 + 0.5),
        meta: { distance: dist },
      });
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
    const order: OIPass[] = ['frame', 'hands', 'head', 'frame', 'hands', 'ears'];
    const possible = (p: OIPass) => (p === 'head' || p === 'ears' ? !!face : p === 'hands' ? hands.length > 0 : true);
    let pass: OIPass = 'frame';
    for (let i = 0; i < order.length; i++) {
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
      const { hits } = await this.models.openImages!.detect(pass, v, face, hands);
      if (!this.running) return;
      const t = performance.now();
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

  /** Whether a COCO box (pixels) is centred around the head: on it or just beside it, where ear-cups are. */
  private besideHead(box?: { originX: number; originY: number; width: number; height: number }) {
    const f = this.faceBox;
    const v = this.video;
    if (!f || !box || !v.videoWidth) return false;
    const cx = (box.originX + box.width / 2) / v.videoWidth;
    const cy = (box.originY + box.height / 2) / v.videoHeight;
    const w = f.x1 - f.x0, h = f.y1 - f.y0;
    return cx > f.x0 - 0.7 * w && cx < f.x1 + 0.7 * w && cy > f.y0 - 0.3 * h && cy < f.y1 + 0.2 * h;
  }

  /** Turns fused phone / headphone sightings into incidents. Runs every tick so they also release. */
  private updateHeldObjects(ts: number, now: number) {
    // Large over-ear headphones can look like a phone to the COCO model. A COCO "phone"
    // around the head waits briefly for the Open Images model, which knows both: if it sees
    // headphones and no phone, the sighting is dropped. Elsewhere a phone counts at once.
    const headphonesSeen = this.headphones.seen(ts, 3000);
    const phoneConfirmed = this.phone.seen(ts, 3000, 'coco');
    const phone = this.phone.state(ts, (h) =>
      !!h.nearHead && (ts - h.t < NEAR_HEAD_HOLD_MS || (headphonesSeen && !phoneConfirmed)));
    const hp = this.headphones.state(ts);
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

  private emitLive(now: number) {
    if (this.cb.onLive && now - this.lastLiveEmit >= LIVE_EVERY_MS) {
      this.lastLiveEmit = now;
      this.cb.onLive(this.getLive());
    }
  }
}
