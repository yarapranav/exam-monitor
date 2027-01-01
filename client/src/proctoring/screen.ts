// Screen sharing during assessments. A web page cannot see screen shares or recordings made by
// other apps or tabs, so the exam itself asks for the candidate's entire screen: what they do
// outside the exam is captured in screenshots for the examiner, and ending the share is a
// violation.

export type ScreenReason = 'interval' | 'focus_lost' | 'share_started';

export class ScreenShareError extends Error {
  constructor(message: string, public reason: 'unsupported' | 'cancelled' | 'not-entire-screen' | 'failed') {
    super(message);
  }
}

export const screenShareSupported = () => typeof navigator.mediaDevices?.getDisplayMedia === 'function';

export const isLive = (stream: MediaStream | null | undefined) =>
  !!stream && stream.getVideoTracks().some((t) => t.readyState === 'live');

/** Asks for the entire screen. Rejects windows and tabs, which would hide everything else. */
export async function requestScreenShare(): Promise<MediaStream> {
  if (!screenShareSupported()) {
    throw new ScreenShareError('This browser cannot share the screen. Use Chrome or Edge on a computer.', 'unsupported');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'monitor', frameRate: { ideal: 5, max: 10 } },
      audio: false,
      // Chrome and Edge: list whole screens, allow the exam's own tab to be in view, and do
      // not let the candidate switch to another surface while sharing.
      monitorTypeSurfaces: 'include',
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
    } as DisplayMediaStreamOptions);
  } catch (err) {
    const e = err as Error;
    throw e.name === 'NotAllowedError'
      ? new ScreenShareError('Screen sharing was cancelled. Click "Share entire screen", choose your entire screen and select Share.', 'cancelled')
      : new ScreenShareError(`Screen sharing failed: ${e.message}`, 'failed');
  }
  const track = stream.getVideoTracks()[0];
  const surface = (track?.getSettings() as MediaTrackSettings & { displaySurface?: string }).displaySurface;
  if (!track || (surface && surface !== 'monitor')) {
    stream.getTracks().forEach((t) => t.stop());
    throw new ScreenShareError(
      'You shared a single window or browser tab. Click "Share entire screen" again and choose the Entire screen option.',
      'not-entire-screen',
    );
  }
  return stream;
}

const INTERVAL_MS = 60_000;      // regular screenshot
const FOCUS_DELAY_MS = 1500;     // after focus leaves the exam: shows what the candidate switched to
const MIN_GAP_MS = 10_000;
const WIDTH = 1280;

interface GrabbableTrack { grabFrame(): Promise<ImageBitmap> }
type ImageCaptureCtor = new (track: MediaStreamTrack) => GrabbableTrack;

/** Takes screenshots of a shared screen and hands them to `upload` as JPEG data URLs. */
export class ScreenRecorder {
  private video = document.createElement('video');
  private canvas = document.createElement('canvas');
  private timers: number[] = [];
  private lastShot = 0;
  private cleanups: (() => void)[] = [];

  constructor(private stream: MediaStream, private upload: (image: string, reason: ScreenReason) => void) {}

  start() {
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = this.stream;
    void this.video.play().catch(() => {});
    this.timers.push(window.setTimeout(() => void this.shot('share_started', true), 2000));
    this.timers.push(window.setInterval(() => void this.shot('interval', true), INTERVAL_MS));
    let focusTimer = 0;
    const onLeave = () => {
      if (!document.hidden && document.hasFocus()) return;
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => void this.shot('focus_lost'), FOCUS_DELAY_MS);
    };
    document.addEventListener('visibilitychange', onLeave);
    window.addEventListener('blur', onLeave);
    this.cleanups.push(() => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('visibilitychange', onLeave);
      window.removeEventListener('blur', onLeave);
    });
  }

  stop() {
    this.timers.forEach((t) => { window.clearTimeout(t); window.clearInterval(t); });
    this.timers = [];
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    this.video.srcObject = null;
  }

  private async shot(reason: ScreenReason, regular = false) {
    const now = Date.now();
    if (!regular && now - this.lastShot < MIN_GAP_MS) return;
    const image = await this.grab();
    if (!image) return;
    this.lastShot = now;
    this.upload(image, reason);
  }

  private async grab(): Promise<string | undefined> {
    const track = this.stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') return undefined;
    let source: CanvasImageSource | null = null;
    let w = 0;
    let h = 0;
    // ImageCapture reads the track directly, so it also works while the exam tab is hidden.
    const IC = (window as unknown as { ImageCapture?: ImageCaptureCtor }).ImageCapture;
    if (IC) {
      try {
        const bmp = await new IC(track).grabFrame();
        source = bmp; w = bmp.width; h = bmp.height;
      } catch { /* fall back to the video element */ }
    }
    if (!source) {
      if (this.video.readyState < 2 || !this.video.videoWidth) return undefined;
      source = this.video; w = this.video.videoWidth; h = this.video.videoHeight;
    }
    const scale = Math.min(1, WIDTH / w);
    this.canvas.width = Math.round(w * scale);
    this.canvas.height = Math.round(h * scale);
    this.canvas.getContext('2d')!.drawImage(source, 0, 0, this.canvas.width, this.canvas.height);
    if (source instanceof ImageBitmap) source.close();
    return this.canvas.toDataURL('image/jpeg', 0.6);
  }
}
