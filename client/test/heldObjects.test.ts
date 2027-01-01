import { describe, expect, test } from 'vitest';
import { NEAR_HEAD_HOLD_MS, NEAR_HEAD_MAX_HOLD_MS, besideHead, bestCocoPhone, headphoneSightings, heldObjectState, phoneSightings } from '../src/proctoring/heldObjects';

const det = (categoryName: string, score: number, box = { originX: 0, originY: 0, width: 10, height: 10 }) =>
  ({ categories: [{ categoryName, score }], boundingBox: box });

describe('phone and headphone rules (shared by the exam and the system check)', () => {
  test('one strong phone sighting is enough', () => {
    const p = phoneSightings();
    p.add(0, 0.45, 'frame');
    expect(heldObjectState(p, headphoneSightings(), 100).phone.on).toBe(true);
  });

  test('two weaker sightings within 3 s are enough, one is not', () => {
    const p = phoneSightings();
    p.add(0, 0.27, 'frame');
    expect(heldObjectState(p, headphoneSightings(), 100).phone.on).toBe(false);
    p.add(900, 0.3, 'hands');
    expect(heldObjectState(p, headphoneSightings(), 1000).phone.on).toBe(true);
  });

  test('sightings older than 3 s no longer count', () => {
    const p = phoneSightings();
    p.add(0, 0.27, 'frame');
    p.add(500, 0.3, 'frame');
    expect(heldObjectState(p, headphoneSightings(), 3600).phone.on).toBe(false);
  });

  test('a COCO phone beside the head waits, then is dropped if the other model sees headphones', () => {
    const p = phoneSightings();
    const h = headphoneSightings();
    p.add(0, 0.45, 'coco', undefined, true);
    expect(heldObjectState(p, h, NEAR_HEAD_HOLD_MS - 100).phone.on).toBe(false);
    h.add(300, 0.6, 'ears');
    expect(heldObjectState(p, h, NEAR_HEAD_HOLD_MS + 100).phone.on).toBe(false);
    expect(heldObjectState(p, h, NEAR_HEAD_HOLD_MS + 100).headphones.on).toBe(true);
  });

  test('a COCO phone beside the head counts after the wait when no headphones are seen', () => {
    const p = phoneSightings();
    p.add(0, 0.45, 'coco', undefined, true);
    expect(heldObjectState(p, headphoneSightings(), NEAR_HEAD_HOLD_MS + 100).phone.on).toBe(true);
  });

  test('best COCO phone: cell phone from 25%, remote from 40%, nothing else', () => {
    expect(bestCocoPhone([det('cell phone', 0.24)])).toBeNull();
    expect(bestCocoPhone([det('cell phone', 0.26), det('cell phone', 0.5)])?.score).toBe(0.5);
    expect(bestCocoPhone([det('remote', 0.39)])).toBeNull();
    expect(bestCocoPhone([det('remote', 0.41)])?.score).toBe(0.41);
    expect(bestCocoPhone([det('book', 0.9)])).toBeNull();
  });

  test('beside the head: on or next to the face; away from it is not; no face tracked counts as beside', () => {
    const face = { x0: 0.4, y0: 0.2, x1: 0.6, y1: 0.6 };
    const at = (cx: number, cy: number) => ({ originX: cx * 640 - 10, originY: cy * 480 - 10, width: 20, height: 20 });
    expect(besideHead(at(0.5, 0.4), face, 640, 480)).toBe(true);
    expect(besideHead(at(0.7, 0.4), face, 640, 480)).toBe(true); // ear-cup
    expect(besideHead(at(0.5, 0.9), face, 640, 480)).toBe(false); // on the desk
    expect(besideHead(at(0.5, 0.9), null, 640, 480)).toBe(true);
  });

  describe('a COCO phone beside the head waits until the headphone model has looked at the head', () => {
    const coco = () => { const p = phoneSightings(); p.add(1000, 0.45, 'coco', undefined, true); return p; };

    test('held while the head has not been looked at since', () => {
      expect(heldObjectState(coco(), headphoneSightings(), 1900, { head: 900, ears: 1500 }).phone.on).toBe(false);
    });

    test('counts once the head was looked at and no headphones were seen', () => {
      expect(heldObjectState(coco(), headphoneSightings(), 1900, { head: 1200, ears: 800 }).phone.on).toBe(true);
    });

    test('dropped when the headphone model saw headphones (the race that showed headphones as a phone)', () => {
      const h = headphoneSightings();
      h.add(2300, 0.3, 'head');
      expect(heldObjectState(coco(), h, 2400, { head: 2100, ears: 1500 }).phone.on).toBe(false);
    });

    test('counts at once when the headphone model also sees a phone', () => {
      const p = coco();
      p.add(1100, 0.3, 'ears');
      expect(heldObjectState(p, headphoneSightings(), 1200, { head: 900 }).phone.on).toBe(true);
    });

    test('counts after the longest wait if that model never comes round', () => {
      expect(heldObjectState(coco(), headphoneSightings(), 1000 + NEAR_HEAD_MAX_HOLD_MS - 100, {}).phone.on).toBe(false);
      expect(heldObjectState(coco(), headphoneSightings(), 1000 + NEAR_HEAD_MAX_HOLD_MS + 100, {}).phone.on).toBe(true);
    });

    test('without a tracked face, one whole-frame look is enough', () => {
      expect(heldObjectState(coco(), headphoneSightings(), 1600, { frame: 1300 }, false).phone.on).toBe(true);
      expect(heldObjectState(coco(), headphoneSightings(), 1600, { frame: 900 }, false).phone.on).toBe(false);
    });

    test('a phone away from the head is not held at all', () => {
      const p = phoneSightings();
      p.add(1000, 0.45, 'coco', undefined, false);
      expect(heldObjectState(p, headphoneSightings(), 1050, {}).phone.on).toBe(true);
    });
  });
});
