import { describe, expect, test } from 'vitest';
import { BLOCKED, frameStats, isBlocked } from '../src/proctoring/FrameAnalyzer';

const W = 64, H = 48;
const image = (fn: (x: number, y: number) => number) => {
  const a = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = fn(x, y);
  return a;
};
// deterministic pseudo-random texture, like a room or a face
const noise = (seed: number) => (x: number, y: number) => {
  const s = Math.sin(x * 12.9898 + y * 78.233 + seed) * 43758.5453;
  return 60 + (s - Math.floor(s)) * 120;
};

describe('F-01 covered or switched-off camera', () => {
  test('frame statistics', () => {
    const flat = frameStats(image(() => 100), null);
    expect(flat.brightness).toBe(100);
    expect(flat.contrast).toBe(0);
    expect(flat.detail).toBe(0);
    expect(flat.change).toBe(1);
    const stripes = frameStats(image((x) => (x % 2 ? 200 : 0)), null);
    expect(stripes.detail).toBeGreaterThan(90);
    const a = image(() => 10), b = image(() => 30);
    expect(frameStats(b, a).change).toBe(20);
  });

  test('a dark picture (lens covered, shutter closed) is blocked', () => {
    expect(isBlocked(frameStats(image(noise(1)).map((v) => v / 12), null), false)).toBe(true);
  });

  test('a flat grey "camera off" picture is blocked', () => {
    expect(isBlocked(frameStats(image(() => 90), null), false)).toBe(true);
  });

  test('a smooth bright glow (finger or palm over the lens) is blocked when no face is seen', () => {
    const glow = image((x, y) => 120 + 60 * Math.sin(x / 20) * Math.cos(y / 15));
    const f = frameStats(glow, null);
    expect(f.contrast).toBeGreaterThan(BLOCKED.minContrast); // brightness/contrast alone missed it
    expect(f.detail).toBeLessThan(BLOCKED.minDetail);
    expect(isBlocked(f, false)).toBe(true);
    expect(isBlocked(f, true)).toBe(false); // a face in view means the camera is not covered
  });

  test('a normal camera picture is not blocked', () => {
    const f = frameStats(image(noise(7)), null);
    expect(isBlocked(f, false)).toBe(false);
    expect(isBlocked(f, true)).toBe(false);
  });
});
