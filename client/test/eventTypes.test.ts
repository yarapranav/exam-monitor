import { describe, expect, test } from 'vitest';
import { EVENT_TYPES } from '../src/proctoring/eventTypes';
import { plural } from '../src/lib/format';

describe('incident catalogue shared with the server', () => {
  test('camera off and stopped screen sharing are serious (counted) incidents', () => {
    expect(EVENT_TYPES.camera_lost.severity).toBe('high');
    expect(EVENT_TYPES.camera_lost.label).toBe('Camera turned off or disconnected');
    expect(EVENT_TYPES.screen_share_stopped.severity).toBe('high');
  });

  test('every type has a label, category and severity', () => {
    for (const [k, v] of Object.entries(EVENT_TYPES)) {
      expect(v.label, k).toBeTruthy();
      expect(['high', 'medium', 'low'], k).toContain(v.severity);
      expect(v.category, k).toBeTruthy();
    }
  });

  test('plural', () => {
    expect(plural(1, 'minute')).toBe('1 minute');
    expect(plural(45, 'minute')).toBe('45 minutes');
    expect(plural(undefined, 'question')).toBe('0 questions');
  });
});
