export interface FrameStats {
  /** mean luminance 0..255 */
  brightness: number;
  /** luminance standard deviation — near 0 means a uniform (covered) image */
  contrast: number;
  /** mean absolute pixel change since the previous sample */
  change: number;
}

const W = 64;
const H = 48;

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

  analyze(video: HTMLVideoElement): FrameStats {
    this.ctx.drawImage(video, 0, 0, W, H);
    const px = this.ctx.getImageData(0, 0, W, H).data;
    const lum = new Float32Array(W * H);
    let sum = 0;
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      lum[j] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      sum += lum[j];
    }
    const mean = sum / lum.length;
    let varSum = 0;
    let diff = 0;
    for (let j = 0; j < lum.length; j++) {
      varSum += (lum[j] - mean) ** 2;
      if (this.prev) diff += Math.abs(lum[j] - this.prev[j]);
    }
    const change = this.prev ? diff / lum.length : 1;
    this.prev = lum;
    return { brightness: mean, contrast: Math.sqrt(varSum / lum.length), change };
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
