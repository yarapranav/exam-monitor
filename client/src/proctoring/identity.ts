import * as faceapi from '@vladmandic/face-api';

// Euclidean distance between 128-d face descriptors. dlib's model is trained so that the
// same person scores below 0.6, but that is a loose limit for proctoring: measured on a real
// webcam, the candidate's own frames sat at 0.25-0.48 (median 0.36) while a different person
// scored 0.63. 0.5 sits between the two; the verdict takes the best of several frames, so
// the candidate's occasional poor frame does not decide (see docs/DETAILS.md).
export const MATCH_THRESHOLD = 0.5;

// The tiny detector only crops faces for recognition (MediaPipe does presence and
// counting), so favour recall: a 0.5 threshold misses many real webcam faces.
const detectorOptions = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 });

type FaceInput = HTMLVideoElement | HTMLCanvasElement;

// Recognition runs on a square crop around the face the face mesh is tracking. On the full
// 640x480 webcam frame the tiny detector missed the face in most frames (the face is small
// and often dimly lit), so checks were silently skipped; cropped and enlarged, it is found
// about three times as often. If the first crop fails, a wider one is tried.
const CROPS = [
  { scale: 1.6, size: 224, minScore: 0.15 },
  { scale: 2.0, size: 320, minScore: 0.15 },
];
/** A detection counts as the tracked face if its centre is this close to the crop centre (fraction of the crop). */
const MAX_CENTRE_OFFSET = 0.25;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A face area as fractions (0..1) of the frame. */
export interface FaceBox { x0: number; y0: number; x1: number; y1: number }
export interface FaceDescription { descriptor: Float32Array; box: FaceBox; score: number }

/** Every face found, with its recognition descriptor, most confident first. */
export async function describeFaces(input: FaceInput): Promise<FaceDescription[]> {
  const w = input instanceof HTMLVideoElement ? input.videoWidth : input.width;
  const h = input instanceof HTMLVideoElement ? input.videoHeight : input.height;
  if (!w || !h) return [];
  // The full 68-point landmark model aligns the face more precisely than the tiny one.
  const results = await faceapi.detectAllFaces(input, detectorOptions()).withFaceLandmarks().withFaceDescriptors();
  return results
    .map((r) => {
      const b = r.detection.box;
      return { descriptor: r.descriptor, score: r.detection.score, box: { x0: b.x / w, y0: b.y / h, x1: (b.x + b.width) / w, y1: (b.y + b.height) / h } };
    })
    .sort((a, b) => b.score - a.score);
}

const overlap = (a: FaceBox, b: FaceBox) => {
  const iw = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const ih = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = iw * ih;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 ? inter / union : 0;
};

/**
 * The candidate's own face among the detections: the one on the face that MediaPipe tracks
 * (`tracked`). Picking the largest detection instead went wrong whenever something else in
 * view looked like a bigger face, which produced false "face does not match" results.
 * Without a tracked face the most confident detection is used.
 */
export function pickFace(faces: FaceDescription[], tracked: FaceBox | null): FaceDescription | null {
  if (!faces.length) return null;
  if (!tracked) return faces[0];
  let best: FaceDescription | null = null;
  let bestOverlap = 0.2; // must clearly be the same area
  for (const f of faces) {
    const o = overlap(f.box, tracked);
    if (o > bestOverlap) { best = f; bestOverlap = o; }
  }
  return best;
}

/** Source rectangle (pixels) of a square crop of side `scale` × the tracked face, centred on it. */
export function cropAround(tracked: FaceBox, width: number, height: number, scale: number) {
  const side = Math.max((tracked.x1 - tracked.x0) * width, (tracked.y1 - tracked.y0) * height) * scale;
  return {
    sx: ((tracked.x0 + tracked.x1) / 2) * width - side / 2,
    sy: ((tracked.y0 + tracked.y1) / 2) * height - side / 2,
    side,
  };
}

/** Index of the box (pixels within a size × size crop) nearest the crop centre, or -1 if none is close enough. */
export function nearestCentre(boxes: { x: number; y: number; width: number; height: number }[], size: number): number {
  let best = -1;
  let bestOffset = MAX_CENTRE_OFFSET;
  boxes.forEach((b, i) => {
    const offset = Math.hypot(b.x + b.width / 2 - size / 2, b.y + b.height / 2 - size / 2) / size;
    if (offset < bestOffset) { best = i; bestOffset = offset; }
  });
  return best;
}

let cropCanvas: HTMLCanvasElement | null = null;

/**
 * Recognition descriptor of the tracked face, from a crop around it. Without a tracked face
 * the most confident detection in the whole frame is used. Null if no face is found.
 */
export async function describeTrackedFace(input: FaceInput, tracked: FaceBox | null): Promise<Float32Array | null> {
  const w = input instanceof HTMLVideoElement ? input.videoWidth : input.width;
  const h = input instanceof HTMLVideoElement ? input.videoHeight : input.height;
  if (!w || !h) return null;
  if (!tracked) return (await describeFaces(input))[0]?.descriptor ?? null;
  cropCanvas ??= document.createElement('canvas');
  const c = cropCanvas;
  for (const crop of CROPS) {
    const { sx, sy, side } = cropAround(tracked, w, h, crop.scale);
    c.width = crop.size;
    c.height = crop.size;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#808080'; // neutral padding where the crop runs past the frame edge
    ctx.fillRect(0, 0, crop.size, crop.size);
    ctx.drawImage(input, sx, sy, side, side, 0, 0, crop.size, crop.size);
    const found = await faceapi
      .detectAllFaces(c, new faceapi.TinyFaceDetectorOptions({ inputSize: crop.size, scoreThreshold: crop.minScore }))
      .withFaceLandmarks()
      .withFaceDescriptors();
    const i = nearestCentre(found.map((f) => f.detection.box), crop.size);
    if (i >= 0) return found[i].descriptor;
  }
  return null;
}

/**
 * The candidate's face descriptor in up to `frames` frames, `gapMs` apart. `tracked` gives
 * the tracked face's position at the moment of each frame.
 */
export async function sampleFace(
  input: FaceInput, frames: number, gapMs: number, tracked: () => FaceBox | null,
): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < frames; i++) {
    if (i) await sleep(gapMs);
    const descriptor = await describeTrackedFace(input, tracked());
    if (descriptor) out.push(descriptor);
  }
  return out;
}

/** Bounds of a set of landmarks (MediaPipe face mesh), as fractions of the frame. */
export function boxOf(points: { x: number; y: number }[] | null | undefined): FaceBox | null {
  if (!points?.length) return null;
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of points) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

export function faceDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

/** Average of several descriptors of one face: steadier than any single frame. */
export function meanDescriptor(descriptors: ArrayLike<number>[]): number[] {
  if (!descriptors.length) return [];
  const out = new Array<number>(descriptors[0].length).fill(0);
  for (const d of descriptors) for (let i = 0; i < out.length; i++) out[i] += d[i] / descriptors.length;
  return out;
}

/** One identity sample taken during the exam: when, and its distance to the enrolled face. */
export interface IdentitySample { t: number; dist: number }

// Someone else is flagged once every sample from the last IDENTITY_WINDOW_MS is a mismatch,
// with at least IDENTITY_MIN_SAMPLES of them. Samples are attempted every 0.5 s (one takes
// about 80 ms) and, with the other models running, land about once a second; so a different
// person is flagged about 3-4 s after they appear, while a poor frame of the candidate (motion
// blur, a half-turned head) is outvoted by any good frame around it. Frames taken while
// talking or with a hand over the face are not compared: on the candidate's real webcam
// frames those made up most of the poor matches.
export const IDENTITY_WINDOW_MS = 3000;
export const IDENTITY_MIN_SAMPLES = 3;

/**
 * Verdict over the recent samples: 'mismatch' when every one is over the threshold,
 * 'match' when the best is within it, 'unknown' when there are too few to tell.
 * `best` is the smallest recent distance.
 */
export function identityVerdict(samples: IdentitySample[], now: number): { verdict: 'match' | 'mismatch' | 'unknown'; best: number | null } {
  const recent = samples.filter((s) => now - s.t <= IDENTITY_WINDOW_MS);
  if (!recent.length) return { verdict: 'unknown', best: null };
  const best = Math.min(...recent.map((s) => s.dist));
  if (best <= MATCH_THRESHOLD) return { verdict: 'match', best };
  return { verdict: recent.length >= IDENTITY_MIN_SAMPLES ? 'mismatch' : 'unknown', best };
}

/** Best (smallest) distance of any descriptor to the reference; null if there are none. */
export function bestMatch(descriptors: ArrayLike<number>[], reference: ArrayLike<number>): number | null {
  if (!descriptors.length || !reference.length) return null;
  return Math.min(...descriptors.map((d) => faceDistance(d, reference)));
}
