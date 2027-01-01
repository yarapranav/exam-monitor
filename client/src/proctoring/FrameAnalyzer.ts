export interface FrameStats {
  /** mean luminance 0..255 */
  brightness: number;
  /** luminance standard deviation — near 0 means a uniform image */
  contrast: number;
  /** mean absolute pixel change since the previous sample */
  change: number;
  /** mean absolute difference between neighbouring pixels: how much edge detail the image has */
  detail: number;
}

const W = 64;
const H = 48;

/** Statistics of a W×H luminance image (and the previous one, for change). */
export function frameStats(lum: Float32Array, prev: Float32Array | null, w = W, h = H): FrameStats {
  let sum = 0;
  for (let j = 0; j < lum.length; j++) sum += lum[j];
  const mean = sum / lum.length;
  let varSum = 0;
  let diff = 0;
  let edges = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = y * w + x;
      varSum += (lum[j] - mean) ** 2;
      if (prev) diff += Math.abs(lum[j] - prev[j]);
      if (x + 1 < w) edges += Math.abs(lum[j + 1] - lum[j]);
      if (y + 1 < h) edges += Math.abs(lum[j + w] - lum[j]);
    }
  }
  return {
    brightness: mean,
    contrast: Math.sqrt(varSum / lum.length),
    change: prev ? diff / lum.length : 1,
    detail: edges / ((w - 1) * h + w * (h - 1)),
  };
}

// A camera that is covered, has its privacy shutter closed or shows the driver's "camera off"
// picture gives a dark, flat or featureless image. Auto-exposure can brighten a covered lens
// into a smooth glow, so "featureless" (little edge detail) counts too — but only while no face
// is found, since a face in view means the camera is not covered.
export const BLOCKED = { maxBrightness: 18, minContrast: 6, minDetail: 3 };
export const isBlocked = (f: FrameStats, faceVisible: boolean) =>
  f.brightness < BLOCKED.maxBrightness || f.contrast < BLOCKED.minContrast || (!faceVisible && f.detail < BLOCKED.minDetail);

/** Cheap whole-frame statistics for camera-integrity checks. */
export class FrameAnalyzer {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private prev: Float32Array | null = null;

  constructor() {
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
  }

  analyze(source: CanvasImageSource): FrameStats {
    this.ctx.drawImage(source, 0, 0, W, H);
    const px = this.ctx.getImageData(0, 0, W, H).data;
    const lum = new Float32Array(W * H);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) lum[j] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const stats = frameStats(lum, this.prev);
    this.prev = lum;
    return stats;
  }
}

/** JPEG data URL of the current frame, used as incident evidence. */
export function captureSnapshot(video: HTMLVideoElement, width = 320, quality = 0.6): string | undefined {
  if (!video.videoWidth) return undefined;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = Math.round((video.videoHeight / video.videoWidth) * width);
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}
