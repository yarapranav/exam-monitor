import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// DATA_DIR can point elsewhere (a mounted disk in production, a temporary folder in tests).
export const DATA_DIR = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(here, 'data');
export const UPLOAD_DIR = join(DATA_DIR, 'uploads');
mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new Database(join(DATA_DIR, 'exam-monitor.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'candidate')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  break_minutes INTEGER NOT NULL DEFAULT 45,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assessments (
  id INTEGER PRIMARY KEY,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  UNIQUE (exam_id, position)
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL CHECK (type IN ('mcq', 'coding')),
  prompt TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 1,
  options TEXT,
  correct_index INTEGER,
  language TEXT,
  starter_code TEXT,
  function_name TEXT,
  test_cases TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'assigned',
  reference_descriptor TEXT,
  reference_photo TEXT,
  a1_started_at INTEGER,
  a1_submitted_at INTEGER,
  break_ends_at INTEGER,
  a2_started_at INTEGER,
  a2_submitted_at INTEGER,
  metrics TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  UNIQUE (exam_id, user_id)
);

CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer TEXT,
  auto_score REAL,
  manual_score REAL,
  result TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE (session_id, question_id)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  assessment INTEGER NOT NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  confidence REAL,
  snapshot TEXT,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_session ON events (session_id, started_at);
`);

// Additive migrations for databases created by earlier versions.
const ensureColumn = (table, column, ddl) => {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
};
// Serious incidents per assessment before it is submitted automatically (0 = never).
ensureColumn('exams', 'max_violations', 'max_violations INTEGER NOT NULL DEFAULT 5');
// Why an assessment was submitted without the candidate pressing Submit: 'time' | 'violations'.
ensureColumn('sessions', 'a1_auto_reason', 'a1_auto_reason TEXT');
ensureColumn('sessions', 'a2_auto_reason', 'a2_auto_reason TEXT');

// Time a candidate spent on each question (only while the exam page was visible),
// and how many times they opened it.
db.exec(`
CREATE TABLE IF NOT EXISTS question_time (
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  ms INTEGER NOT NULL DEFAULT 0,
  visits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, question_id)
);
`);

// Signed-in browsers. The cookie holds a random token; only its SHA-256 is stored, so the
// database alone cannot be used to sign in. Deleting a row signs that browser out.
db.exec(`
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  portal TEXT NOT NULL CHECK (portal IN ('admin', 'candidate')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions (user_id);
`);

// Screenshots of the candidate's shared screen, taken during assessments (admin only).
db.exec(`
CREATE TABLE IF NOT EXISTS screen_captures (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  assessment INTEGER NOT NULL,
  taken_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_screen_captures_session ON screen_captures (session_id, taken_at);
`);
// Whether candidates must share their entire screen during assessments (1 = required).
ensureColumn('exams', 'require_screen_share', 'require_screen_share INTEGER NOT NULL DEFAULT 1');

export const parseJson = (s, fallback = null) => {
  if (s == null) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};
