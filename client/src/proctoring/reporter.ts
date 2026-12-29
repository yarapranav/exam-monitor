import { ApiError, api } from '../api';
import type { CandidateSession } from '../types';
import type { ProctorEngine, ProctorEventStart } from './ProctorEngine';
import { captureSnapshot } from './FrameAnalyzer';

const HEARTBEAT_MS = 2000;
const THUMB_EVERY = 3; // send a live thumbnail every 3rd heartbeat (~6s)

export interface Attention { warning: number; every: number; total: number; violation: boolean }
interface EventResponse { id: number; violations?: number; limit?: number; attention?: Attention; autoSubmitted?: boolean; session?: CandidateSession }

export interface ReporterHooks {
  /** The server's response to a recorded incident: the assessment's serious-violation count. */
  onViolation?(count: number, limit: number, type: ProctorEventStart['type']): void;
  /** A look-away warning was counted (`violation`: it was the one that adds a violation). */
  onAttention?(a: Attention): void;
  /** Extra fields for each heartbeat (e.g. time spent per question since the last one). */
  collect?(): Record<string, unknown>;
  /** The server closed the assessment (violation limit, time limit or admin action). */
  onClosed?(session?: CandidateSession): void;
}

/**
 * Ships engine incidents to the API. An incident can end before its POST has
 * returned the server id, so ends are chained on the pending create.
 */
export class ProctorReporter {
  private ids = new Map<number, Promise<number | null>>();
  private heartbeatTimer = 0;
  private beats = 0;
  private closed = false;

  constructor(private sessionId: number, private hooks: ReporterHooks = {}) {}

  private close(session?: CandidateSession) {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat();
    this.hooks.onClosed?.(session);
  }

  private async post(e: ProctorEventStart, attempt = 0): Promise<number | null> {
    if (this.closed) return null;
    try {
      const r = await api.post<EventResponse>(`/candidate/sessions/${this.sessionId}/events`, e);
      if (r.autoSubmitted) this.close(r.session);
      else {
        if (r.attention) this.hooks.onAttention?.(r.attention);
        if (typeof r.violations === 'number') {
          this.hooks.onViolation?.(r.violations, r.limit ?? 0, r.attention?.violation ? 'repeated_looking_away' : e.type);
        }
      }
      return r.id;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        this.close();
        return null;
      }
      if (attempt >= 2) return null;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      return this.post(e, attempt + 1);
    }
  }

  start(localId: number, e: ProctorEventStart) {
    this.ids.set(localId, this.post(e));
  }

  end(localId: number, endedAt: number) {
    void this.ids.get(localId)?.then((id) => {
      if (id && !this.closed) return api.patch(`/candidate/sessions/${this.sessionId}/events/${id}`, { ended_at: endedAt }).catch(() => {});
    });
  }

  startHeartbeat(engine: ProctorEngine, video: HTMLVideoElement) {
    const beat = () => {
      this.beats++;
      const body = {
        live: engine.getLive(),
        delta: engine.takeDelta(),
        thumb: this.beats % THUMB_EVERY === 1 ? captureSnapshot(video, 240, 0.5) : undefined,
        ...this.hooks.collect?.(),
      };
      api.post(`/candidate/sessions/${this.sessionId}/heartbeat`, body).catch((err) => {
        if (err instanceof ApiError && err.status === 409) this.close();
      });
    };
    this.heartbeatTimer = window.setInterval(beat, HEARTBEAT_MS);
  }

  stopHeartbeat() {
    window.clearInterval(this.heartbeatTimer);
  }
}
