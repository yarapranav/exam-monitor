import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { WorkerHit, WorkerResult } from './openImages.worker';

const SIZE = 300; // the model's input size
const GREY = '#808080'; // padding colour (0 after the model's [-1, 1] scaling)

export type OIPass = 'frame' | 'head' | 'ears' | 'hands';
export type OILabel = 'headphones' | 'phone';
export interface OIHit { label: OILabel; score: number; where: OIPass }
export interface OIResult { hits: OIHit[]; best: Record<OILabel, number> }

const LABELS: Record<string, OILabel> = { Headphones: 'headphones', 'Mobile phone': 'phone' };

// Minimum confidence per label and pass, set from test photos: headphones on a head
// score ~0.35 in the whole frame and ~0.45 zoomed; a phone held in the hand ~0.7–0.9
// when clear, ~0.1–0.2 when small or blurred. A weak sighting only raises an incident
// when it repeats (see Sightings in ProctorEngine).
export const THRESHOLDS: Record<OILabel, Record<OIPass, number>> = {
  headphones: { frame: 0.25, head: 0.25, ears: 0.25, hands: 1 },
  phone: { frame: 0.25, head: 0.25, ears: 0.3, hands: 0.2 },
};

// MediaPipe face mesh landmarks at the left/right edge of the face.
const CHEEK_R = 234;
const CHEEK_L = 454;

type Rect = { x: number; y: number; w: number; h: number };

const bounds = (pts: NormalizedLandmark[], vw: number, vh: number): Rect => {
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return { x: minX * vw, y: minY * vh, w: (maxX - minX) * vw, h: (maxY - minY) * vh };
};

/**
 * Google's SSD MobileNet V2 trained on Open Images V4 (Apache-2.0), run in a Web
 * Worker. COCO has no headphone class and is weak on partly visible phones, so
 * this model covers both, looking at zoomed regions where those objects usually are:
 *  - head:  head & shoulders (over-ear headphones, phone held to the ear)
 *  - ears:  both ear regions side by side (earbuds)
 *  - hands: around each hand (a phone held in the hand, even partly hidden)
 *  - frame: the whole picture
 */
export class OpenImagesDetector {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private pending = new Map<number, (r: { ok: boolean; result?: WorkerResult; backend?: string; error?: string }) => void>();
  private nextId = 1;
  backend = '';

  private constructor(private worker: Worker) {
    this.canvas.width = SIZE;
    this.canvas.height = SIZE;
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.imageSmoothingQuality = 'high'; // large frames are scaled down to 300 px
    worker.onmessage = (e) => {
      this.pending.get(e.data.id)?.(e.data);
      this.pending.delete(e.data.id);
    };
  }

  private call(msg: Record<string, unknown>, transfer: Transferable[] = []) {
    const id = this.nextId++;
    return new Promise<{ ok: boolean; result?: WorkerResult; backend?: string; error?: string }>((resolve) => {
      this.pending.set(id, resolve);
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  private static instance: Promise<OpenImagesDetector | null> | null = null;

  /** Resolves to null (feature disabled) if the model is missing or fails to load. */
  static load(): Promise<OpenImagesDetector | null> {
    OpenImagesDetector.instance ??= (async () => {
      try {
        const worker = new Worker(new URL('./openImages.worker.ts', import.meta.url), { type: 'module' });
        const det = new OpenImagesDetector(worker);
        const r = await det.call({ type: 'init', base: location.origin });
        if (!r.ok) {
          console.warn('[open-images] detector unavailable:', r.error);
          worker.terminate();
          return null;
        }
        det.backend = r.backend ?? '';
        console.info(`[open-images] detector ready (${det.backend})`);
        return det;
      } catch (err) {
        console.warn('[open-images] detector unavailable:', err);
        return null;
      }
    })();
    return OpenImagesDetector.instance;
  }

  private clear() {
    this.ctx.fillStyle = GREY;
    this.ctx.fillRect(0, 0, SIZE, SIZE);
  }

  /** Draws a source crop into a destination box, preserving aspect ratio (centred). */
  private drawFit(video: HTMLVideoElement, src: Rect, dst: Rect) {
    const s = Math.min(dst.w / src.w, dst.h / src.h);
    const w = src.w * s;
    const h = src.h * s;
    this.ctx.drawImage(video, src.x, src.y, src.w, src.h, dst.x + (dst.w - w) / 2, dst.y + (dst.h - h) / 2, w, h);
  }

  private async run(where: OIPass): Promise<OIResult> {
    const bitmap = await createImageBitmap(this.canvas);
    const r = await this.call({ type: 'detect', bitmap, threshold: 0.15 }, [bitmap]);
    if (!r.ok || !r.result) throw new Error(r.error);
    const hits: OIHit[] = r.result.hits
      .map((h: WorkerHit) => ({ label: LABELS[h.label], score: h.score, where }))
      .filter((h) => h.label && h.score >= THRESHOLDS[h.label][where]);
    return {
      hits,
      best: { headphones: r.result.best.Headphones ?? 0, phone: r.result.best['Mobile phone'] ?? 0 },
    };
  }

  async detect(pass: OIPass, video: HTMLVideoElement, face: NormalizedLandmark[] | null, hands: NormalizedLandmark[][] = []): Promise<OIResult> {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    this.clear();
    const full: Rect = { x: 0, y: 0, w: SIZE, h: SIZE };

    if (pass === 'frame') {
      // Stretched, not letterboxed: the model was trained on images resized this way.
      this.ctx.drawImage(video, 0, 0, vw, vh, 0, 0, SIZE, SIZE);
    } else if (pass === 'head' && face) {
      // Head & shoulders, extended upwards for a headband.
      const f = bounds(face, vw, vh);
      const side = Math.max(f.w * 2.2, f.h * 1.9);
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h * 0.45;
      this.drawFit(video, { x: cx - side / 2, y: cy - side / 2, w: side, h: side }, full);
    } else if (pass === 'ears' && face) {
      const r = face[CHEEK_R];
      const l = face[CHEEK_L];
      const faceW = Math.abs(l.x - r.x) * vw;
      const earW = faceW * 0.6;
      const earH = earW * 2; // matches the half-width tile aspect (1:2)
      const dir = l.x > r.x ? 1 : -1; // which way "outwards" is in image space
      const tiles = [
        { cx: r.x * vw - dir * faceW * 0.12, cy: r.y * vh, dx: 0 },
        { cx: l.x * vw + dir * faceW * 0.12, cy: l.y * vh, dx: SIZE / 2 },
      ];
      for (const t of tiles) {
        this.ctx.drawImage(video, t.cx - earW / 2, t.cy - earH / 2, earW, earH, t.dx, 0, SIZE / 2, SIZE);
      }
    } else if (pass === 'hands' && hands.length) {
      // A square ~3× the hand's size around each hand; one hand fills the
      // input, two hands share it side by side.
      const boxes = hands.slice(0, 2).map((h) => {
        const b = bounds(h, vw, vh);
        const side = Math.max(b.w, b.h) * 3;
        return { x: b.x + b.w / 2 - side / 2, y: b.y + b.h / 2 - side / 2, w: side, h: side };
      });
      if (boxes.length === 1) this.drawFit(video, boxes[0], full);
      else boxes.forEach((b, i) => this.drawFit(video, b, { x: i * (SIZE / 2), y: 0, w: SIZE / 2, h: SIZE }));
    } else {
      return { hits: [], best: { headphones: 0, phone: 0 } };
    }
    return this.run(pass);
  }
}
