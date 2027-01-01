import type { NormalizedLandmark, ObjectDetector } from '@mediapipe/tasks-vision';
import type { OIPass } from './OpenImagesDetector';
import { ZOOM_PHONE_MIN, nextViews, toFrame, type FaceBox } from './phoneZoom';

// Phone and headphone detection shared by the exam (ProctorEngine) and the pre-exam
// system check, so the check shows exactly what the exam would flag.

/**
 * Fuses sightings of one object from several detectors and zoomed passes.
 * On when a single strong sighting is seen, or enough weaker ones repeat
 * within the window — so a briefly or partly visible object still counts.
 */
export interface Sighting { t: number; score: number; source: string; snapshot?: string; nearHead?: boolean }

export class Sightings {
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

// Phone: one sighting at 40%+, or two weaker ones within 3 s, is enough.
export const phoneSightings = () => new Sightings(3000, 0.4, 2);
export const headphoneSightings = () => new Sightings(8000, 0.5, 2);

/** How long a COCO "phone" beside the head waits for the Open Images model's opinion when that model is not running. */
export const NEAR_HEAD_HOLD_MS = 700;
/** The longest such a sighting waits for the Open Images model to look at the head (if it is slow). */
export const NEAR_HEAD_MAX_HOLD_MS = 2000;

/** When each Open Images pass last analysed a frame (the frame's time), for the headphone check. */
export type OIChecked = Partial<Record<OIPass, number>>;

type PixelBox = { originX: number; originY: number; width: number; height: number };
type Detection = { categories: { categoryName: string; score: number }[]; boundingBox?: PixelBox };

/**
 * Best COCO phone in a full-frame result. Low threshold on purpose: phone sightings are
 * fused with the Open Images model (see Sightings); a single hit counts only from 40%.
 */
export function bestCocoPhone(detections: Detection[]) {
  let best: { score: number; box?: PixelBox } | null = null;
  for (const d of detections) {
    const c = d.categories[0];
    if (!c) continue;
    const ok = (c.categoryName === 'cell phone' && c.score >= 0.25) || (c.categoryName === 'remote' && c.score >= 0.4);
    if (ok && (!best || c.score > best.score)) best = { score: c.score, box: d.boundingBox };
  }
  return best;
}

/**
 * Whether a COCO box (pixels) is where headphones could be mistaken for a phone: around the
 * head, on or just beside it where ear-cups are; also when the head position is unknown.
 * An upright, phone-shaped box over the middle of the face is not: that is a phone held up
 * in front of the face (headphones are never there), so it counts without waiting.
 * `face` may be the last known face position while the phone covers the face.
 */
export function besideHead(box: PixelBox | undefined, face: FaceBox | null, vw: number, vh: number) {
  if (!box || !vw) return false;
  if (!face) return true;
  const cx = (box.originX + box.width / 2) / vw;
  const cy = (box.originY + box.height / 2) / vh;
  const w = face.x1 - face.x0, h = face.y1 - face.y0;
  const around = cx > face.x0 - 0.7 * w && cx < face.x1 + 0.7 * w && cy > face.y0 - 0.3 * h && cy < face.y1 + 0.2 * h;
  const overFace = Math.abs(cx - (face.x0 + face.x1) / 2) < 0.3 * w && cy > face.y0 && cy < face.y1 + 0.1 * h;
  const upright = box.height > 1.2 * box.width;
  return around && !(overFace && upright);
}

/**
 * One zoomed look for a phone with the COCO model (see phoneZoom.ts): the head, the hands
 * or a quarter of the frame, in rotation. Returns the phone found in each view and the next turn.
 */
export function zoomedPhone(
  detector: ObjectDetector, video: HTMLVideoElement, canvas: HTMLCanvasElement,
  ts: number, turn: number, face: FaceBox | null, hands: NormalizedLandmark[][],
): { turn: number; hits: { score: number; nearHead: boolean }[] } {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return { turn, hits: [] };
  const next = nextViews(turn, face, hands, vw, vh);
  const hits: { score: number; nearHead: boolean }[] = [];
  next.views.forEach((view, i) => {
    canvas.width = view.dw;
    canvas.height = view.dh;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#808080'; // neutral padding where the view runs past the frame edge
    g.fillRect(0, 0, view.dw, view.dh);
    g.drawImage(video, view.sx, view.sy, view.sw, view.sh, 0, 0, view.dw, view.dh);
    // VIDEO mode needs a later timestamp for every call.
    const res = detector.detectForVideo(canvas, ts + 1 + i);
    let best: { score: number; box: PixelBox } | null = null;
    for (const d of res.detections) {
      const cat = d.categories[0];
      if (cat?.categoryName !== 'cell phone' || cat.score < ZOOM_PHONE_MIN || !d.boundingBox) continue;
      if (!best || cat.score > best.score) best = { score: cat.score, box: toFrame(d.boundingBox, view) };
    }
    // Around the head, headphones can look like a phone to this model, so such a sighting waits
    // for the headphone check (see besideHead and heldObjectState).
    if (best) hits.push({ score: best.score, nearHead: besideHead(best.box, face, vw, vh) });
  });
  return { turn: next.turn, hits };
}

/**
 * Phone and headphone verdicts from the fused sightings. Large over-ear headphones can look
 * like a phone to the COCO model: a COCO "phone" around the head waits for the Open Images
 * model, which knows both, to look at the head (its head-and-shoulders view, which found the
 * headphones in every test photo where any view did) in a frame taken after it. If that
 * model sees headphones and no phone, the sighting is dropped; if it sees a phone, or nothing,
 * it counts. A fixed short wait was not enough: the Open Images model can take 1.5-3 s to
 * come round to the head, and headphones were briefly reported as a phone meanwhile.
 * Elsewhere in the frame a phone counts at once.
 *
 * `checked`: when each Open Images pass last analysed a frame, or null if that model is not
 * running (then a short fixed wait applies). `faceTracked`: whether a head pass is possible.
 * Callers run the head pass next as soon as such a sighting appears, so the wait is short.
 */
export function heldObjectState(phone: Sightings, headphones: Sightings, ts: number, checked: OIChecked | null = null, faceTracked = true) {
  const headphonesSeen = headphones.seen(ts, 3000);
  const phoneConfirmed = phone.seen(ts, 3000, 'coco');
  const after = (pass: OIPass, t: number) => (checked?.[pass] ?? -Infinity) > t;
  const lookedAt = (t: number) => (faceTracked ? after('head', t) : after('frame', t));
  const waiting = (t: number) => (checked ? !lookedAt(t) && ts - t < NEAR_HEAD_MAX_HOLD_MS : ts - t < NEAR_HEAD_HOLD_MS);
  return {
    phone: phone.state(ts, (h) => !!h.nearHead && !phoneConfirmed && (headphonesSeen || waiting(h.t))),
    headphones: headphones.state(ts),
  };
}

/** Open Images passes in rotation: whole frame and hands most often, where a phone appears first. */
export const OI_ORDER = ['frame', 'hands', 'head', 'frame', 'hands', 'ears'] as const;
