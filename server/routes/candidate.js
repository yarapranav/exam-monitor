import { Router } from 'express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, UPLOAD_DIR, parseJson } from '../db.js';
import { requireAuth } from '../auth.js';
import {
  STATUS, DEADLINE_GRACE_MS, getSession, refreshSession, publicSession, deadlineFor,
  getAssessment, getQuestions, finalizeAssessment, addMetrics, violationCount, countsAsViolation,
  LOOK_AWAY_TYPES, LOOK_AWAY_PER_VIOLATION, lookAwayCount,
} from '../sessions.js';
import { EVENT_TYPES } from '../summary.js';
import { broadcast, updateLive, clearLive } from '../live.js';

const router = Router();
router.use(requireAuth('candidate'));

// Saves a base64 JPEG data URL under uploads/s<session>/ and returns the relative path.
function saveImage(sessionId, name, dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(dataUrl || '');
  if (!m) return null;
  const dir = join(UPLOAD_DIR, `s${sessionId}`);
  mkdirSync(dir, { recursive: true });
  const file = `${name}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  writeFileSync(join(dir, file), Buffer.from(m[2], 'base64'));
  return `s${sessionId}/${file}`;
}

// Loads the caller's own session (404 otherwise) and applies lazy auto-submit.
router.param('id', (req, res, next, id) => {
  const s = getSession(Number(id));
  if (!s || s.user_id !== req.user.id) return res.status(404).json({ error: 'Session not found' });
  req.session = refreshSession(s);
  next();
});

// Positions of this exam's assessments that have no questions yet.
const emptyAssessments = (examId) => db.prepare(`
  SELECT a.position FROM assessments a
  WHERE a.exam_id = ? AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.assessment_id = a.id)
  ORDER BY a.position
`).all(examId).map((r) => r.position);

const notReady = (positions) =>
  `This exam is not ready yet: ${positions.length > 1 ? `Assessments ${positions.join(' and ')} have` : `Assessment ${positions[0]} has`} no questions. Please contact your examiner.`;

const activeAssessment = (s) => (s.status === STATUS.A1 ? 1 : s.status === STATUS.A2 ? 2 : null);

router.get('/sessions', (req, res) => {
  const rows = db.prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
  res.json(rows.map((s) => publicSession(refreshSession(s))));
});

router.get('/sessions/:id', (req, res) => res.json(publicSession(req.session)));

router.post('/sessions/:id/enroll', (req, res) => {
  const s = req.session;
  const { descriptor, photo } = req.body || {};
  if (s.status !== STATUS.ASSIGNED) return res.status(409).json({ error: 'Enrollment is only possible before the exam starts' });
  if (!Array.isArray(descriptor) || descriptor.length !== 128) return res.status(400).json({ error: 'Invalid face descriptor' });
  const path = saveImage(s.id, 'reference', photo);
  db.prepare('UPDATE sessions SET reference_descriptor = ?, reference_photo = ? WHERE id = ?').run(
    JSON.stringify(descriptor), path, s.id,
  );
  res.json(publicSession(getSession(s.id)));
});

router.post('/sessions/:id/start', (req, res) => {
  const s = req.session;
  const n = Number(req.body?.assessment);
  const now = Date.now();
  if (n === 1) {
    if (s.status === STATUS.A1) return res.json(publicSession(s)); // resume
    if (s.status !== STATUS.ASSIGNED) return res.status(409).json({ error: 'Assessment 1 has already been taken' });
    if (!s.reference_descriptor) return res.status(409).json({ error: 'Face enrollment is required first' });
    // Both parts are checked up front so a candidate is never stranded after the break.
    const empty = emptyAssessments(s.exam_id);
    if (empty.length) return res.status(409).json({ error: notReady(empty) });
    db.prepare('UPDATE sessions SET status = ?, a1_started_at = ? WHERE id = ?').run(STATUS.A1, now, s.id);
  } else if (n === 2) {
    if (s.status === STATUS.A2) return res.json(publicSession(s));
    if (s.status !== STATUS.BREAK) return res.status(409).json({ error: 'Assessment 2 is not available yet' });
    if (now < s.break_ends_at) return res.status(409).json({ error: 'The break has not finished yet' });
    if (emptyAssessments(s.exam_id).includes(2)) return res.status(409).json({ error: notReady([2]) });
    db.prepare('UPDATE sessions SET status = ?, a2_started_at = ? WHERE id = ?').run(STATUS.A2, now, s.id);
  } else {
    return res.status(400).json({ error: 'Unknown assessment' });
  }
  const updated = getSession(s.id);
  broadcast('session', { sessionId: s.id, status: updated.status });
  res.json(publicSession(updated));
});

router.get('/sessions/:id/assessment/:n', (req, res) => {
  const s = req.session;
  const n = Number(req.params.n);
  if (activeAssessment(s) !== n) return res.status(409).json({ error: 'This assessment is not open' });
  const a = getAssessment(s.exam_id, n);
  const saved = new Map(
    db.prepare('SELECT question_id, answer FROM answers WHERE session_id = ?').all(s.id).map((r) => [r.question_id, parseJson(r.answer)]),
  );
  // Strip answer keys and hidden test cases before sending to the candidate.
  const questions = getQuestions(a.id).map((q) => ({
    id: q.id,
    type: q.type,
    prompt: q.prompt,
    points: q.points,
    options: q.type === 'mcq' ? q.options : undefined,
    language: q.language,
    starter_code: q.starter_code,
    function_name: q.function_name,
    examples: q.type === 'coding' ? q.test_cases.filter((t) => !t.hidden) : undefined,
    hidden_tests: q.type === 'coding' ? q.test_cases.filter((t) => t.hidden).length : undefined,
    saved: saved.get(q.id) ?? null,
  }));
  res.json({ assessment: { position: n, title: a.title, duration_minutes: a.duration_minutes }, deadline: deadlineFor(s, n), questions });
});

const canAnswer = (s, questionId) => {
  const n = activeAssessment(s);
  if (!n) return false;
  if (Date.now() > deadlineFor(s, n) + DEADLINE_GRACE_MS) return false;
  const a = getAssessment(s.exam_id, n);
  return !!db.prepare('SELECT 1 FROM questions WHERE id = ? AND assessment_id = ?').get(questionId, a.id);
};

const saveAnswer = db.prepare(`
  INSERT INTO answers (session_id, question_id, answer, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (session_id, question_id) DO UPDATE SET answer = excluded.answer, updated_at = excluded.updated_at
`);

const addTime = db.prepare(`
  INSERT INTO question_time (session_id, question_id, ms, visits) VALUES (?, ?, ?, ?)
  ON CONFLICT (session_id, question_id) DO UPDATE SET ms = ms + excluded.ms, visits = visits + excluded.visits
`);

// Adds per-question time sent by the client: { [questionId]: { ms, visits } }.
// Each report covers at most a few seconds (heartbeat) or the rest of the assessment
// (submit), so values are capped at the assessment's length to keep bad data out.
function recordQuestionTime(s, qtime) {
  if (!qtime || typeof qtime !== 'object') return;
  const n = activeAssessment(s);
  if (!n) return;
  const a = getAssessment(s.exam_id, n);
  const maxMs = a.duration_minutes * 60_000;
  db.transaction(() => {
    for (const [qid, v] of Object.entries(qtime)) {
      const ms = Math.round(Number(v?.ms) || 0);
      const visits = Math.round(Number(v?.visits) || 0);
      if (ms < 0 || visits < 0 || (ms === 0 && visits === 0)) continue;
      if (!db.prepare('SELECT 1 FROM questions WHERE id = ? AND assessment_id = ?').get(Number(qid), a.id)) continue;
      addTime.run(s.id, Number(qid), Math.min(ms, maxMs), Math.min(visits, 1000));
    }
  })();
}

router.put('/sessions/:id/answers', (req, res) => {
  const { question_id, answer } = req.body || {};
  if (!canAnswer(req.session, question_id)) return res.status(409).json({ error: 'Answers are closed' });
  saveAnswer.run(req.session.id, question_id, JSON.stringify(answer ?? null), Date.now());
  res.json({ ok: true });
});

router.post('/sessions/:id/submit', (req, res) => {
  const s = req.session;
  const n = Number(req.body?.assessment);
  if (activeAssessment(s) !== n) {
    // Already auto-submitted (e.g. time ran out) — report the current state.
    return res.json(publicSession(s));
  }
  for (const { question_id, answer } of req.body?.answers || []) {
    if (canAnswer(s, question_id)) saveAnswer.run(s.id, question_id, JSON.stringify(answer ?? null), Date.now());
  }
  recordQuestionTime(s, req.body?.qtime);
  // The client submits by itself when its timer reaches zero.
  const timedOut = req.body?.reason === 'time' && Date.now() >= deadlineFor(s, n) - 5000;
  const updated = finalizeAssessment(s, n, Date.now(), timedOut ? 'time' : null);
  clearLive(s.id);
  broadcast('session', { sessionId: s.id, status: updated.status });
  res.json(publicSession(updated));
});

// ---- Proctoring telemetry (only accepted while an assessment is running) ----

router.post('/sessions/:id/events', (req, res) => {
  const s = req.session;
  const n = activeAssessment(s);
  if (!n) return res.status(409).json({ error: 'Monitoring is off outside assessments' });
  const b = req.body || {};
  const def = EVENT_TYPES.types[b.type];
  if (!def) return res.status(400).json({ error: 'Unknown event type' });

  const record = (type, message, startedAt, endedAt, confidence, meta, snapshotPath) => {
    const d = EVENT_TYPES.types[type];
    const info = db.prepare(`
      INSERT INTO events (session_id, assessment, type, category, severity, message, started_at, ended_at, confidence, meta, snapshot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(s.id, n, type, d.category, d.severity, String(message || d.label).slice(0, 300), startedAt, endedAt, confidence, meta, snapshotPath);
    const row = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(info.lastInsertRowid));
    broadcast('event', { ...row, candidate: req.user.name });
    return row;
  };

  const startedAt = Number(b.started_at) || Date.now();
  let event = record(
    b.type, b.message, startedAt, b.ended_at ? Number(b.ended_at) : null,
    typeof b.confidence === 'number' ? b.confidence : null, b.meta ? JSON.stringify(b.meta) : null, null,
  );
  const id = event.id;
  const snapshot = b.snapshot ? saveImage(s.id, `e${id}`, b.snapshot) : null;
  if (snapshot) {
    db.prepare('UPDATE events SET snapshot = ? WHERE id = ?').run(snapshot, id);
    event = { ...event, snapshot };
  }

  // Looking away is a warning; every LOOK_AWAY_PER_VIOLATION-th one also records a violation.
  let attention;
  if (LOOK_AWAY_TYPES.includes(event.type)) {
    const total = lookAwayCount(s.id, n);
    const every = LOOK_AWAY_PER_VIOLATION;
    const violation = total % every === 0;
    attention = { warning: ((total - 1) % every) + 1, every, total, violation };
    if (violation) {
      record(
        'repeated_looking_away', `Looked away from the screen ${every} times (warnings ${total - every + 1}–${total})`,
        startedAt, startedAt, null, JSON.stringify({ warnings: total }), snapshot,
      );
    }
  }

  const violations = violationCount(s.id, n);
  const counted = countsAsViolation(event.type, event.severity) || attention?.violation;
  const { max_violations: limit } = db.prepare('SELECT max_violations FROM exams WHERE id = ?').get(s.exam_id);
  if (counted && limit > 0 && violations >= limit) {
    const updated = finalizeAssessment(s, n, Date.now(), 'violations');
    clearLive(s.id);
    broadcast('session', { sessionId: s.id, status: updated.status });
    return res.json({ id, violations, limit, attention, autoSubmitted: true, session: publicSession(updated) });
  }
  res.json({ id, violations, limit, attention });
});

router.patch('/sessions/:id/events/:eventId', (req, res) => {
  const ended = Number(req.body?.ended_at) || Date.now();
  db.prepare('UPDATE events SET ended_at = ? WHERE id = ? AND session_id = ? AND ended_at IS NULL').run(
    ended, Number(req.params.eventId), req.session.id,
  );
  broadcast('event_end', { id: Number(req.params.eventId), sessionId: req.session.id, ended_at: ended });
  res.json({ ok: true });
});

// Screenshots of the shared screen: one a minute, plus one when focus leaves the exam.
const SCREEN_REASONS = ['interval', 'focus_lost', 'share_started'];
const SCREEN_LIMIT_PER_MINUTE = 6;

router.post('/sessions/:id/screens', (req, res) => {
  const s = req.session;
  const n = activeAssessment(s);
  if (!n) return res.status(409).json({ error: 'Monitoring is off outside assessments' });
  const now = Date.now();
  const recent = db.prepare('SELECT COUNT(*) c FROM screen_captures WHERE session_id = ? AND taken_at > ?').get(s.id, now - 60_000).c;
  if (recent >= SCREEN_LIMIT_PER_MINUTE) return res.status(429).json({ error: 'Too many screen captures' });
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(req.body?.image || '')) return res.status(400).json({ error: 'Invalid image' });
  const reason = SCREEN_REASONS.includes(req.body?.reason) ? req.body.reason : 'interval';
  const id = Number(db.prepare('INSERT INTO screen_captures (session_id, assessment, taken_at, reason) VALUES (?, ?, ?, ?)')
    .run(s.id, n, now, reason).lastInsertRowid);
  const path = saveImage(s.id, `screen${id}`, req.body.image);
  db.prepare('UPDATE screen_captures SET path = ? WHERE id = ?').run(path, id);
  res.json({ id });
});

router.post('/sessions/:id/heartbeat', (req, res) => {
  const s = req.session;
  const n = activeAssessment(s);
  if (!n) return res.status(409).json({ error: 'Monitoring is off outside assessments', status: s.status });
  const { live, delta, thumb, qtime } = req.body || {};
  addMetrics(s, n, delta);
  recordQuestionTime(s, qtime);
  updateLive(s.id, {
    assessment: n,
    candidate: req.user.name,
    live: live || {},
    ...(typeof thumb === 'string' && thumb.startsWith('data:image/') ? { thumb } : {}),
  });
  res.json({ ok: true, status: s.status });
});

export default router;
