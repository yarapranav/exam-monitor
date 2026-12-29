import type { EventType } from './eventTypes';

export interface EventHandle { end(at: number): void }

export interface ConditionOptions {
  /** how long the condition must hold before an incident is raised */
  minMs: number;
  /** how long it must be false before a pending/open incident is cleared */
  releaseMs?: number;
  message?: string;
  confidence?: number;
  meta?: Record<string, unknown>;
  /** evidence image taken when the condition was detected (default: the current frame) */
  snapshot?: string;
}

export type StartFn = (type: EventType, startedAt: number, opts: ConditionOptions) => EventHandle;

interface State { since: number | null; lastTrue: number; handle: EventHandle | null; type: EventType }

/**
 * Turns noisy per-frame booleans ("phone visible?") into debounced incidents
 * with a start and end time. Brief flickers are ignored; short gaps in an
 * ongoing condition don't split it into several incidents.
 */
export class ConditionTracker {
  private states = new Map<string, State>();

  constructor(private start: StartFn) {}

  update(key: string, type: EventType, on: boolean, now: number, opts: ConditionOptions) {
    const release = opts.releaseMs ?? 1500;
    let s = this.states.get(key);
    if (!s) {
      s = { since: null, lastTrue: 0, handle: null, type };
      this.states.set(key, s);
    }
    if (on) {
      s.lastTrue = now;
      s.since ??= now;
      if (!s.handle && now - s.since >= opts.minMs) s.handle = this.start(type, s.since, opts);
    } else if (s.since !== null && now - s.lastTrue >= release) {
      s.handle?.end(s.lastTrue);
      s.handle = null;
      s.since = null;
    }
  }

  isActive(key: string) {
    return !!this.states.get(key)?.handle;
  }

  activeTypes(): EventType[] {
    return [...new Set([...this.states.values()].filter((s) => s.handle).map((s) => s.type))];
  }

  closeAll(now: number) {
    for (const s of this.states.values()) {
      s.handle?.end(now);
      s.handle = null;
      s.since = null;
    }
  }
}
