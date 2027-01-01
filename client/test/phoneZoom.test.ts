import { describe, expect, test } from 'vitest';
import { ZOOM_PHONE_MIN, handView, headView, nextViews, tileView, toFrame } from '../src/proctoring/phoneZoom';

const W = 640, H = 480;
const face = { x0: 0.4, y0: 0.2, x1: 0.6, y1: 0.6 }; // 128 x 192 px
const hand = [{ x: 0.7, y: 0.7 }, { x: 0.8, y: 0.85 }];

describe('zoomed phone views', () => {
  test('head view is a square around head and shoulders, larger than the face', () => {
    const v = headView(face, W, H);
    expect(v.sw).toBe(v.sh);
    expect(v.sw).toBeCloseTo(Math.max(128 * 2.2, 192 * 1.9));
    expect(v.sx + v.sw / 2).toBeCloseTo(320);           // centred on the face horizontally
    expect(v.sy + v.sh / 2).toBeCloseTo(0.2 * H + 192 * 0.45);
    expect([v.dw, v.dh]).toEqual([320, 320]);
  });

  test('hand view is three times the hand, centred on it', () => {
    const v = handView(hand, W, H);
    expect(v.sw).toBeCloseTo(Math.max(0.1 * W, 0.15 * H) * 3);
    expect(v.sx + v.sw / 2).toBeCloseTo(0.75 * W);
    expect(v.sy + v.sh / 2).toBeCloseTo(0.775 * H);
  });

  test('four tiles of 60% cover the whole frame', () => {
    const tiles = [0, 1, 2, 3].map((i) => tileView(i, W, H));
    expect(Math.min(...tiles.map((t) => t.sx))).toBe(0);
    expect(Math.max(...tiles.map((t) => t.sx + t.sw))).toBeCloseTo(W);
    expect(Math.max(...tiles.map((t) => t.sy + t.sh))).toBeCloseTo(H);
    expect(tileView(4, W, H)).toEqual(tiles[0]);
  });

  test('rotation goes head, hands, tile and visits every tile', () => {
    let turn = 0;
    const kinds: string[] = [];
    const tiles = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const r = nextViews(turn, face, [hand], W, H);
      turn = r.turn;
      kinds.push(r.views[0].kind);
      if (r.views[0].kind === 'tile') tiles.add(r.views[0].sx * 10 + r.views[0].sy);
    }
    expect(kinds.slice(0, 3)).toEqual(['head', 'hand', 'tile']);
    expect(tiles.size).toBe(4);
  });

  test('views that are not possible are skipped: no face, no hands', () => {
    const r = nextViews(0, null, [], W, H);
    expect(r.views.map((v) => v.kind)).toEqual(['tile']);
    expect(nextViews(0, null, [hand, hand], W, H).views.map((v) => v.kind)).toEqual(['hand', 'hand']);
  });

  test('a box found in a zoomed view maps back to frame pixels', () => {
    const v = headView(face, W, H);
    const centre = toFrame({ originX: 150, originY: 150, width: 20, height: 20 }, v);
    expect(centre.originX + centre.width / 2).toBeCloseTo(v.sx + v.sw / 2);
    expect(centre.width).toBeCloseTo(20 * (v.sw / 320));
    const t = tileView(3, W, H);
    expect(toFrame({ originX: 0, originY: 0, width: t.dw, height: t.dh }, t)).toEqual({ originX: t.sx, originY: t.sy, width: t.sw, height: t.sh });
  });

  test('zoomed views need a higher score than the whole frame (0.25)', () => {
    expect(ZOOM_PHONE_MIN).toBe(0.3);
  });
});
