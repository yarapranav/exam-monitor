import { db, parseJson } from './db.js';
import { gradeAnswer } from './grading.js';

// Grace period after an assessment deadline before the server auto-submits it
// (covers clock skew and a candidate whose browser closed mid-exam).
export const DEADLINE_GRACE_MS = 30_000;

export const STATUS = { ASSIGNED: 'assigned', A1: 'a1', BREAK: 'break', A2: 'a2', COMPLETED: 'completed' };

export function hydrateQuestion(row) {
  return {
    ...row,
    options: parseJson(row.options, []),
    test_cases: parseJson(row.test_cases, []),
  };
}

export function getAssessments(examId) {
  return db.prepare('SELECT * FROM assessments WHERE exam_id = ? ORDER BY position').all(examId);
}

export function getQuestions(assessmentId) {
  return db
    .prepare('SELECT * FROM questions WHERE assessment_id = ? ORDER BY position, id')
    .all(assessmentId)
    .map(hydrateQuestion);
}

export function getAssessment(examId, n) {
  return db.prepare('SELECT * FROM assessments WHERE exam_id = ? AND position = ?').get(examId, n);
}

export function deadlineFor(session, n) {
  const started = session[`a${n}_started_at`];
  if (!started) return null;
  const a = getAssessment(session.exam_id, n);
  return started + (a?.duration_minutes ?? 0) * 60_000;
}

export function getSession(id) {
  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
}

// Grades every question in assessment n from the saved answers and moves the
// session on: assessment 1 -> 45 minute (configurable) unmonitored break, assessment 2 -> completed.
// `reason` records an automatic submission: 'time' or 'violations'.
export function finalizeAssessment(session, n, now = Date.now(), reason = null) {
  const a = getAssessment(session.exam_id, n);
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.exam_id);
  const saved = new Map(
    db.prepare('SELECT * FROM answers WHERE session_id = ?').all(session.id).map((r) => [r.question_id, r]),
  );

  const upsert = db.prepare(`
    INSERT INTO answers (session_id, question_id, answer, auto_score, result, updated_at)
    VALUES (@session_id, @question_id, @answer, @auto_score, @result, @updated_at)
    ON CONFLICT (session_id, question_id) DO UPDATE SET
      auto_score = excluded.auto_score, result = excluded.result, updated_at = excluded.updated_at
  `);

  const tx = db.transaction(() => {
    for (const q of a ? getQuestions(a.id) : []) {
      const row = saved.get(q.id);
      const answer = parseJson(row?.answer, null);
      const { auto_score, result } = gradeAnswer(q, answer);
      upsert.run({
        session_id: session.id,
        question_id: q.id,
        answer: row?.answer ?? null,
        auto_score,
        result: JSON.stringify(result),
        updated_at: now,
      });
    }
    if (n === 1) {
      db.prepare('UPDATE sessions SET status = ?, a1_submitted_at = ?, a1_auto_reason = ?, break_ends_at = ? WHERE id = ?').run(
        STATUS.BREAK, now, reason, now + exam.break_minutes * 60_000, session.id,
      );
    } else {
      db.prepare('UPDATE sessions SET status = ?, a2_submitted_at = ?, a2_auto_reason = ? WHERE id = ?').run(
        STATUS.COMPLETED, now, reason, session.id,
      );
    }
    // Close any incident still open when the assessment ended.
    db.prepare('UPDATE events SET ended_at = ? WHERE session_id = ? AND assessment = ? AND ended_at IS NULL').run(
      now, session.id, n,
    );
  });
  tx();
  return getSession(session.id);
}

// Lazily auto-submits an assessment whose time ran out while nobody was connected.
export function refreshSession(session) {
  if (!session) return session;
  for (const n of [1, 2]) {
    if (session.status === `a${n}`) {
      const deadline = deadlineFor(session, n);
      if (deadline && Date.now() > deadline + DEADLINE_GRACE_MS) return finalizeAssessment(session, n, deadline, 'time');
    }
  }
  return session;
}

// Serious incidents that count towards the auto-submit limit. A dropped camera
// can be a hardware fault, so it is recorded but not counted.
const NOT_COUNTED = ['camera_lost'];

export function violationCount(sessionId, n) {
  return db.prepare(
    `SELECT COUNT(*) c FROM events WHERE session_id = ? AND assessment = ? AND severity = 'high' AND type NOT IN (${NOT_COUNTED.map(() => '?').join(',')})`,
  ).get(sessionId, n, ...NOT_COUNTED).c;
}

export const countsAsViolation = (type, severity) => severity === 'high' && !NOT_COUNTED.includes(type);

// Looking away from the screen is a warning. Every LOOK_AWAY_PER_VIOLATION warnings
// in one assessment add a violation (a 'repeated_looking_away' incident).
export const LOOK_AWAY_TYPES = ['looking_away', 'gaze_away'];
export const LOOK_AWAY_PER_VIOLATION = 5;

export function lookAwayCount(sessionId, n) {
  return db.prepare(
    `SELECT COUNT(*) c FROM events WHERE session_id = ? AND assessment = ? AND type IN (${LOOK_AWAY_TYPES.map(() => '?').join(',')})`,
  ).get(sessionId, n, ...LOOK_AWAY_TYPES).c;
}

export function publicSession(session) {
  const exam = db.prepare('SELECT id, title, description, break_minutes, max_violations FROM exams WHERE id = ?').get(session.exam_id);
  const assessments = getAssessments(session.exam_id).map((a) => ({
    position: a.position,
    title: a.title,
    duration_minutes: a.duration_minutes,
    question_count: db.prepare('SELECT COUNT(*) c FROM questions WHERE assessment_id = ?').get(a.id).c,
  }));
  return {
    id: session.id,
    status: session.status,
    exam,
    assessments,
    a1_started_at: session.a1_started_at,
    a1_submitted_at: session.a1_submitted_at,
    a1_deadline: deadlineFor(session, 1),
    break_ends_at: session.break_ends_at,
    a2_started_at: session.a2_started_at,
    a2_submitted_at: session.a2_submitted_at,
    a2_deadline: deadlineFor(session, 2),
    a1_auto_reason: session.a1_auto_reason,
    a2_auto_reason: session.a2_auto_reason,
    violations: { 1: violationCount(session.id, 1), 2: violationCount(session.id, 2) },
    look_away: { 1: lookAwayCount(session.id, 1), 2: lookAwayCount(session.id, 2) },
    look_away_per_violation: LOOK_AWAY_PER_VIOLATION,
    enrolled: !!session.reference_descriptor,
    reference_descriptor: parseJson(session.reference_descriptor, null),
    server_now: Date.now(),
  };
}

// Per-assessment counters sent by the client every heartbeat, accumulated server side.
export function addMetrics(session, n, delta) {
  const metrics = parseJson(session.metrics, {});
  const m = metrics[n] || {};
  for (const [k, v] of Object.entries(delta || {})) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    m[k] = k === 'maxPeople' ? Math.max(m[k] || 0, v) : (m[k] || 0) + v;
  }
  metrics[n] = m;
  db.prepare('UPDATE sessions SET metrics = ? WHERE id = ?').run(JSON.stringify(metrics), session.id);
}
