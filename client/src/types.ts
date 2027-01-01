import type { EventType, Severity, Category } from './proctoring/eventTypes';

export type Role = 'admin' | 'candidate';
export interface User { id: number; name: string; email: string; role: Role }

export type SessionStatus = 'assigned' | 'a1' | 'break' | 'a2' | 'completed';
export type Language = 'javascript' | 'python' | 'java' | 'cpp';

export interface TestCase { args: unknown[]; expected: unknown; hidden?: boolean }

export type AutoReason = 'time' | 'violations' | null;

export interface CandidateSession {
  id: number;
  status: SessionStatus;
  exam: { id: number; title: string; description: string; break_minutes: number; max_violations: number; require_screen_share: boolean };
  assessments: { position: number; title: string; duration_minutes: number; question_count: number }[];
  a1_started_at: number | null;
  a1_submitted_at: number | null;
  a1_deadline: number | null;
  break_ends_at: number | null;
  a2_started_at: number | null;
  a2_submitted_at: number | null;
  a2_deadline: number | null;
  a1_auto_reason: AutoReason;
  a2_auto_reason: AutoReason;
  violations: Record<1 | 2, number>;
  /** Look-away warnings so far per assessment; every `look_away_per_violation` adds a violation. */
  look_away?: Record<1 | 2, number>;
  look_away_per_violation?: number;
  enrolled: boolean;
  reference_descriptor: number[] | null;
  server_now: number;
}

export interface CandidateQuestion {
  id: number;
  type: 'mcq' | 'coding';
  prompt: string;
  points: number;
  options?: string[];
  language?: Language;
  starter_code?: string;
  function_name?: string;
  examples?: TestCase[];
  hidden_tests?: number;
  saved: Answer | null;
}

export type Answer = { choice?: number | null; code?: string; language?: Language };

export interface AdminQuestion {
  id: number;
  assessment_id: number;
  position: number;
  type: 'mcq' | 'coding';
  prompt: string;
  points: number;
  options: string[];
  correct_index: number | null;
  language: Language | null;
  starter_code: string | null;
  function_name: string | null;
  test_cases: TestCase[];
}

export interface AdminAssessment {
  id: number;
  exam_id: number;
  position: number;
  title: string;
  duration_minutes: number;
  question_count?: number;
  questions?: AdminQuestion[];
}

export interface AdminExam {
  id: number;
  title: string;
  description: string;
  break_minutes: number;
  max_violations: number;
  /** 1 when candidates must share their entire screen during assessments. */
  require_screen_share: number;
  created_at: number;
  assigned?: number;
  assessments: AdminAssessment[];
}

export interface ProctorEventRow {
  id: number;
  session_id: number;
  assessment: number;
  type: EventType;
  category: Category;
  severity: Severity;
  message: string;
  started_at: number;
  ended_at: number | null;
  confidence: number | null;
  snapshot: string | null;
  meta: Record<string, unknown> | null;
  candidate?: string;
}

export type Verdict = 'Clean' | 'Review' | 'Flagged';

export interface LiveState {
  peopleCount: number;
  faceCount: number;
  personCount: number;
  faceVisible: boolean;
  head: 'center' | 'left' | 'right' | 'up' | 'down' | null;
  gaze: 'center' | 'left' | 'right' | 'up' | 'down' | null;
  eyesClosed: boolean;
  talking: boolean;
  handNearFace: boolean;
  objects: string[];
  identity: 'match' | 'mismatch' | 'unknown';
  identityDistance: number | null;
  brightness: number;
  audioLevel: number;
  voice: boolean;
  fullscreen: boolean;
  tabVisible: boolean;
  /** Whether the candidate's entire screen is being shared (absent when the exam does not require it). */
  screenShared?: boolean;
  active: EventType[];
  fps: number;
}

export interface LiveEntry {
  assessment?: number;
  candidate?: string;
  live?: Partial<LiveState>;
  thumb?: string;
  at?: number;
}

export interface ScreenCapture {
  id: number;
  assessment: number;
  taken_at: number;
  reason: 'interval' | 'focus_lost' | 'share_started';
  path: string;
}

export interface AdminSessionRow {
  id: number;
  candidate: string;
  email: string;
  exam_title: string;
  exam_id: number;
  status: SessionStatus;
  a1_started_at: number | null;
  a1_deadline: number | null;
  break_ends_at: number | null;
  a2_started_at: number | null;
  a2_deadline: number | null;
  a2_submitted_at: number | null;
  a1_auto_reason: AutoReason;
  a2_auto_reason: AutoReason;
  event_count: number;
  high_count: number;
  risk_score: number;
  verdict: Verdict;
  live: LiveEntry | null;
}
