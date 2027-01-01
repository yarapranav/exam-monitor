import { describe, expect, test, vi } from 'vitest';
import { ConditionTracker } from '../src/proctoring/ConditionTracker';

const setup = () => {
  const ends: number[] = [];
  const start = vi.fn((_type, _at) => ({ end: (at: number) => ends.push(at) }));
  return { t: new ConditionTracker(start), start, ends };
};

describe('incident debouncing', () => {
  test('an incident starts only after the condition holds for minMs, dated from its start', () => {
    const { t, start } = setup();
    t.update('k', 'phone_detected', true, 0, { minMs: 1000 });
    t.update('k', 'phone_detected', true, 900, { minMs: 1000 });
    expect(start).not.toHaveBeenCalled();
    t.update('k', 'phone_detected', true, 1000, { minMs: 1000 });
    expect(start).toHaveBeenCalledOnce();
    expect(start.mock.calls[0][1]).toBe(0);
    expect(t.isActive('k')).toBe(true);
    expect(t.activeTypes()).toEqual(['phone_detected']);
  });

  test('a short gap does not split an incident; a longer one ends it', () => {
    const { t, start, ends } = setup();
    t.update('k', 'no_person', true, 0, { minMs: 0, releaseMs: 1500 });
    t.update('k', 'no_person', false, 1000, { minMs: 0, releaseMs: 1500 });
    t.update('k', 'no_person', true, 1200, { minMs: 0, releaseMs: 1500 });
    expect(start).toHaveBeenCalledOnce();
    t.update('k', 'no_person', false, 3000, { minMs: 0, releaseMs: 1500 });
    expect(ends).toEqual([1200]);
    expect(t.isActive('k')).toBe(false);
  });

  test('a flicker shorter than minMs is ignored', () => {
    const { t, start } = setup();
    t.update('k', 'phone_detected', true, 0, { minMs: 1000 });
    t.update('k', 'phone_detected', false, 2000, { minMs: 1000 });
    t.update('k', 'phone_detected', true, 2100, { minMs: 1000 });
    expect(start).not.toHaveBeenCalled();
  });

  test('closeAll ends every open incident', () => {
    const { t, ends } = setup();
    t.update('a', 'camera_blocked', true, 0, { minMs: 0 });
    t.update('b', 'no_person', true, 0, { minMs: 0 });
    t.closeAll(500);
    expect(ends).toEqual([500, 500]);
    expect(t.activeTypes()).toEqual([]);
  });
});
