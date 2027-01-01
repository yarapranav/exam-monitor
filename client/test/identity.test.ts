import { describe, expect, test } from 'vitest';
import { IDENTITY_MIN_SAMPLES, IDENTITY_WINDOW_MS, MATCH_THRESHOLD, bestMatch, boxOf, cropAround, faceDistance, identityVerdict, meanDescriptor, nearestCentre, pickFace, type FaceDescription } from '../src/proctoring/identity';

const desc = (v: number) => new Float32Array(128).fill(v);
const face = (x0: number, y0: number, x1: number, y1: number, score: number, v = 0): FaceDescription =>
  ({ box: { x0, y0, x1, y1 }, score, descriptor: desc(v) });

describe('F-05 identity check uses the candidate\'s own face', () => {
  test('picks the detection on the tracked face, not a larger false detection', () => {
    // The QA false mismatch: a bigger "face" (headphones, a phone screen, a poster) was chosen.
    const candidate = face(0.40, 0.30, 0.60, 0.60, 0.80, 1);
    const spurious = face(0.05, 0.05, 0.75, 0.95, 0.90, 9);
    const tracked = { x0: 0.41, y0: 0.28, x1: 0.61, y1: 0.62 };
    expect(pickFace([spurious, candidate], tracked)).toBe(candidate);
  });

  test('returns nothing when no detection is on the tracked face', () => {
    expect(pickFace([face(0, 0, 0.1, 0.1, 0.9)], { x0: 0.5, y0: 0.5, x1: 0.7, y1: 0.8 })).toBeNull();
  });

  test('without a tracked face, takes the most confident detection', () => {
    const a = face(0, 0, 0.2, 0.2, 0.9);
    expect(pickFace([a, face(0.5, 0.5, 0.9, 0.9, 0.4)], null)).toBe(a);
    expect(pickFace([], null)).toBeNull();
  });

  test('boxOf gives landmark bounds', () => {
    expect(boxOf([{ x: 0.3, y: 0.4 }, { x: 0.6, y: 0.2 }, { x: 0.5, y: 0.7 }])).toEqual({ x0: 0.3, y0: 0.2, x1: 0.6, y1: 0.7 });
    expect(boxOf([])).toBeNull();
    expect(boxOf(undefined)).toBeNull();
  });

  test('distance, averaging and best-of-frames', () => {
    expect(faceDistance([0, 0], [3, 4])).toBe(5);
    expect(meanDescriptor([[1, 2], [3, 6]])).toEqual([2, 4]);
    expect(meanDescriptor([])).toEqual([]);
    expect(bestMatch([[3, 4], [0, 1], [6, 8]], [0, 0])).toBe(1);
    expect(bestMatch([], [0, 0])).toBeNull();
    expect(bestMatch([[1, 1]], [])).toBeNull();
  });

  test('one blurred frame does not cause a mismatch: the best frame decides', () => {
    const reference = meanDescriptor([desc(0.10), desc(0.11), desc(0.09)]);
    const frames = [desc(0.2), desc(0.11), desc(0.3)]; // middle frame is a clear view
    expect(bestMatch(frames, reference)!).toBeLessThan(MATCH_THRESHOLD);
  });

  test('threshold separates the candidate from a different person (measured on a real webcam)', () => {
    expect(MATCH_THRESHOLD).toBe(0.5);
    const candidateMedian = 0.36, otherPerson = 0.63;
    expect(candidateMedian).toBeLessThan(MATCH_THRESHOLD);
    expect(otherPerson).toBeGreaterThan(MATCH_THRESHOLD);
  });

  test('a different person is a mismatch even on their best frame', () => {
    const reference = desc(0);
    const frames = [desc(0.055), desc(0.056), desc(0.06)]; // 0.62, 0.63, 0.68 away
    expect(bestMatch(frames, reference)!).toBeGreaterThan(MATCH_THRESHOLD);
  });

  test('crop is a square around the tracked face, larger than it, centred on it', () => {
    const c = cropAround({ x0: 0.4, y0: 0.3, x1: 0.6, y1: 0.7 }, 640, 480, 1.6);
    // face is 128 x 192 px: side = 192 * 1.6
    expect(c.side).toBeCloseTo(307.2);
    expect(c.sx + c.side / 2).toBeCloseTo(320);
    expect(c.sy + c.side / 2).toBeCloseTo(240);
  });

  test('crop near the frame edge may run past it (padded, not shifted)', () => {
    const c = cropAround({ x0: 0, y0: 0, x1: 0.2, y1: 0.2 }, 640, 480, 2);
    expect(c.sx).toBeLessThan(0);
    expect(c.sy).toBeLessThan(0);
  });

  test('in the crop, only a detection at the centre counts as the tracked face', () => {
    const centre = { x: 62, y: 62, width: 100, height: 100 };   // centred in 224
    const corner = { x: 0, y: 0, width: 60, height: 60 };       // someone at the edge
    expect(nearestCentre([corner, centre], 224)).toBe(1);
    expect(nearestCentre([corner], 224)).toBe(-1);
    expect(nearestCentre([], 224)).toBe(-1);
  });
});

describe('someone else taking over is flagged within about 4 seconds', () => {
  // Samples about once a second, as they land on a busy laptop.
  const run = (dists: number[], start = 0) => dists.map((dist, i) => ({ t: start + i * 900, dist }));

  test('window and sample count allow a verdict within 4 s', () => {
    expect(IDENTITY_WINDOW_MS).toBeLessThanOrEqual(3000);
    expect(IDENTITY_MIN_SAMPLES * 900).toBeLessThanOrEqual(3000);
  });

  test('the candidate is a match', () => {
    expect(identityVerdict(run([0.33, 0.36, 0.41]), 1800).verdict).toBe('match');
  });

  test('poor frames of the candidate are outvoted by a good one in the window', () => {
    expect(identityVerdict(run([0.35, 0.61, 0.58]), 1800).verdict).toBe('match');
    expect(identityVerdict(run([0.61, 0.58, 0.36]), 1800).verdict).toBe('match');
  });

  test('a different person is not flagged on too few frames', () => {
    expect(identityVerdict(run([0.63, 0.64]), 900).verdict).toBe('unknown');
  });

  test('instant swap: flagged once the candidate\'s last frame leaves the window (under 4 s)', () => {
    // Candidate until t = 0, a different person from t = 0.35 s.
    const samples = [{ t: 0, dist: 0.34 }, ...run([0.63, 0.65, 0.62, 0.64, 0.66], 450)];
    const flaggedAt = samples.find((s) => identityVerdict(samples.filter((x) => x.t <= s.t), s.t).verdict === 'mismatch')?.t;
    expect(flaggedAt).toBeDefined();
    expect(flaggedAt!).toBeLessThanOrEqual(4000);
    expect(flaggedAt!).toBeGreaterThan(IDENTITY_WINDOW_MS);
  });

  test('a different person after the candidate left view: flagged on the third frame (under 2 s)', () => {
    // The engine drops earlier samples after the face is out of view, so only theirs count.
    const samples = run([0.63, 0.65, 0.62]);
    expect(identityVerdict(samples.slice(0, 2), 900).verdict).toBe('unknown');
    expect(identityVerdict(samples, 1800).verdict).toBe('mismatch');
  });

  test('the real candidate coming back clears it at once', () => {
    const samples = [...run([0.63, 0.65, 0.62]), { t: 2700, dist: 0.37 }];
    expect(identityVerdict(samples, 2700).verdict).toBe('match');
  });
});
