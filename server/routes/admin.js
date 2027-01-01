import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { db, parseJson, UPLOAD_DIR } from '../db.js';
import { requireAuth } from '../auth.js';
import {
  getAssessments, getQuestions, getSession, refreshSession, deadlineFor, hydrateQuestion, STATUS,
} from '../sessions.js';
import { buildSummary, riskScore, verdictFor } from '../summary.js';
import { addClient, broadcast, clearLive, liveState } from '../live.js';

const router = Router();
router.use(requireAuth('admin'));

const LANGUAGES = ['javascript', 'python', 'java', 'cpp'];

// ---- Live dashboard (SSE) ----
router.get('/live', (req, res) => addClient(res));

// ---- Exams ----

router.get('/exams', (req, res) => {
  const exams = db.prepare('SELECT * FROM exams ORDER BY created_at DESC').all();
  res.json(
    exams.map((e) => ({
      ...e,
      assessments: getAssessments(e.id).map((a) => ({
        ...a,
        question_count: db.prepare('SELECT COUNT(*) c FROM questions WHERE assessment_id = ?').get(a.id).c,
      })),
      assigned: db.prepare('SELECT COUNT(*) c FROM sessions WHERE exam_id = ?').get(e.id).c,
    })),
  );
});

router.post('/exams', (req, res) => {
  const { title, description = '', break_minutes = 45, max_violations = 5, require_screen_share = true } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Title is required' });
  const tx = db.transaction(() => {
    const id = Number(
      db.prepare('INSERT INTO exams (title, description, break_minutes, max_violations, require_screen_share, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(title.trim(), description, Number(break_minutes) || 45, Math.max(0, Number(max_violations) || 0), require_screen_share ? 1 : 0, Date.now()).lastInsertRowid,
    );
    const ins = db.prepare('INSERT INTO assessments (exam_id, position, title, duration_minutes) VALUES (?, ?, ?, ?)');
    ins.run(id, 1, 'Assessment 1', 60);
    ins.run(id, 2, 'Assessment 2', 60);
    return id;
  });
  res.json({ id: tx() });
});

router.get('/exams/:id', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(Number(req.params.id));
  if (!exam) return res.status(404).json({ error: 'Exam not found' });
  res.json({ ...exam, assessments: getAssessments(exam.id).map((a) => ({ ...a, questions: getQuestions(a.id) })) });
});

router.put('/exams/:id', (req, res) => {
  const { title, description, break_minutes, max_violations, require_screen_share } = req.body || {};
  db.prepare(`UPDATE exams SET title = COALESCE(?, title), description = COALESCE(?, description),
      break_minutes = COALESCE(?, break_minutes), max_violations = COALESCE(?, max_violations),
      require_screen_share = COALESCE(?, require_screen_share) WHERE id = ?`)
    .run(
      title ?? null, description ?? null, break_minutes != null ? Number(break_minutes) : null,
      max_violations != null ? Math.max(0, Number(max_violations) || 0) : null,
      require_screen_share != null ? (require_screen_share ? 1 : 0) : null, Number(req.params.id),
    );
  res.json({ ok: true });
});

// Deleting an exam or a candidate also deletes their sessions (foreign keys); their incident
// photos on disk go too, so no candidate's images outlive their record.
function removeSessionFiles(ids) {
  for (const sid of ids) {
    rmSync(join(UPLOAD_DIR, `s${sid}`), { recursive: true, force: true });
    clearLive(sid);
  }
}

router.delete('/exams/:id', (req, res) => {
  const id = Number(req.params.id);
  const sessions = db.prepare('SELECT id FROM sessions WHERE exam_id = ?').all(id).map((r) => r.id);
  db.prepare('DELETE FROM exams WHERE id = ?').run(id);
  removeSessionFiles(sessions);
  res.json({ ok: true });
});

router.put('/assessments/:id', (req, res) => {
  const { title, duration_minutes } = req.body || {};
  db.prepare('UPDATE assessments SET title = COALESCE(?, title), duration_minutes = COALESCE(?, duration_minutes) WHERE id = ?')
    .run(title ?? null, duration_minutes != null ? Math.max(1, Number(duration_minutes)) : null, Number(req.params.id));
  res.json({ ok: true });
});

// ---- Questions ----

function normalizeQuestion(b) {
  const type = b.type === 'coding' ? 'coding' : 'mcq';
  const prompt = String(b.prompt || '').trim();
  if (!prompt) throw new Error('Question text is required');
  const points = Math.max(0, Number(b.points) || 1);
  if (type === 'mcq') {
    const options = (b.options || []).map((o) => String(o).trim()).filter(Boolean);
    if (options.length < 2) throw new Error('MCQ needs at least two options');
    const correct = Number(b.correct_index);
    if (!(correct >= 0 && correct < options.length)) throw new Error('Pick the correct option');
    return { type, prompt, points, options: JSON.stringify(options), correct_index: correct, language: null, starter_code: null, function_name: null, test_cases: null };
  }
  const language = LANGUAGES.includes(b.language) ? b.language : 'javascript';
  const tests = (b.test_cases || []).map((t) => {
    if (!Array.isArray(t.args)) throw new Error('Test case arguments must be a JSON array');
    return { args: t.args, expected: t.expected, hidden: !!t.hidden };
  });
  const function_name = String(b.function_name || '').trim();
  if (language === 'javascript' && tests.length && !/^[A-Za-z_$][\w$]*$/.test(function_name)) {
    throw new Error('A valid function name is required for auto-graded JavaScript questions');
  }
  return {
    type, prompt, points, options: null, correct_index: null, language,
    starter_code: String(b.starter_code || ''), function_name, test_cases: JSON.stringify(tests),
  };
}

router.post('/assessments/:id/questions', (req, res) => {
  try {
    const q = normalizeQuestion(req.body || {});
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 p FROM questions WHERE assessment_id = ?').get(Number(req.params.id)).p;
    const info = db.prepare(`
      INSERT INTO questions (assessment_id, position, type, prompt, points, options, correct_index, language, starter_code, function_name, test_cases)
      VALUES (@assessment_id, @position, @type, @prompt, @points, @options, @correct_index, @language, @starter_code, @function_name, @test_cases)
    `).run({ ...q, assessment_id: Number(req.params.id), position: pos });
    res.json(hydrateQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(info.lastInsertRowid)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/questions/:id', (req, res) => {
  try {
    const q = normalizeQuestion(req.body || {});
    db.prepare(`
      UPDATE questions SET type = @type, prompt = @prompt, points = @points, options = @options, correct_index = @correct_index,
        language = @language, starter_code = @starter_code, function_name = @function_name, test_cases = @test_cases
      WHERE id = @id
    `).run({ ...q, id: Number(req.params.id) });
    res.json(hydrateQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(Number(req.params.id))));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/questions/:id', (req, res) => {
  db.prepare('DELETE FROM questions WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---- Candidates ----

router.get('/candidates', (req, res) => {
  const users = db.prepare("SELECT id, name, email, created_at FROM users WHERE role = 'candidate' ORDER BY name").all();
  const sessions = db.prepare('SELECT s.id, s.user_id, s.exam_id, s.status, e.title FROM sessions s JOIN exams e ON e.id = s.exam_id').all();
  res.json(users.map((u) => ({ ...u, sessions: sessions.filter((s) => s.user_id === u.id) })));
});

router.post('/candidates', (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name?.trim() || !email?.trim() || !password || password.length < 6) {
    return res.status(400).json({ error: 'Name, email and a password of 6+ characters are required' });
  }
  try {
    const info = db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'candidate', ?)")
      .run(name.trim(), email.trim().toLowerCase(), bcrypt.hashSync(password, 10), Date.now());
    res.json({ id: Number(info.lastInsertRowid) });
  } catch {
    res.status(409).json({ error: 'A user with that email already exists' });
  }
});

router.delete('/candidates/:id', (req, res) => {
  const id = Number(req.params.id);
  const sessions = db.prepare("SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.id = ? AND u.role = 'candidate'").all(id).map((r) => r.id);
  const { changes } = db.prepare("DELETE FROM users WHERE id = ? AND role = 'candidate'").run(id);
  if (changes) removeSessionFiles(sessions);
  res.json({ ok: true });
});

router.post('/exams/:id/assign', (req, res) => {
  const examId = Number(req.params.id);
  const ins = db.prepare('INSERT OR IGNORE INTO sessions (exam_id, user_id, created_at) VALUES (?, ?, ?)');
  const tx = db.transaction((ids) => ids.forEach((uid) => ins.run(examId, Number(uid), Date.now())));
  tx(req.body?.user_ids || []);
  res.json({ ok: true });
});

// ---- Sessions & reports ----

const sessionEvents = (id) => db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY started_at').all(id);

router.get('/sessions', (req, res) => {
  const rows = db.prepare(`
    SELECT s.*, u.name AS candidate, u.email, e.title AS exam_title
    FROM sessions s JOIN users u ON u.id = s.user_id JOIN exams e ON e.id = s.exam_id
    ORDER BY s.created_at DESC
  `).all();
  res.json(
    rows.map((row) => {
      const s = { ...refreshSession(row), candidate: row.candidate, email: row.email, exam_title: row.exam_title };
      const events = sessionEvents(s.id);
      const score = riskScore(events);
      return {
        id: s.id, candidate: s.candidate, email: s.email, exam_title: s.exam_title, exam_id: s.exam_id, status: s.status,
        a1_started_at: s.a1_started_at, a1_deadline: deadlineFor(s, 1), break_ends_at: s.break_ends_at,
        a2_started_at: s.a2_started_at, a2_deadline: deadlineFor(s, 2), a2_submitted_at: s.a2_submitted_at,
        a1_auto_reason: s.a1_auto_reason, a2_auto_reason: s.a2_auto_reason,
        event_count: events.length, high_count: events.filter((e) => e.severity === 'high').length,
        risk_score: score, verdict: verdictFor(score, events),
        live: liveState.get(s.id) || null,
      };
    }),
  );
});

router.get('/sessions/:id/report', (req, res) => {
  const s = refreshSession(getSession(Number(req.params.id)));
  if (!s) return res.status(404).json({ error: 'Session not found' });
  const user = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(s.user_id);
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(s.exam_id);
  const assessments = getAssessments(s.exam_id);
  const events = sessionEvents(s.id).map((e) => ({ ...e, meta: parseJson(e.meta) }));
  const metrics = parseJson(s.metrics, {});
  const answers = new Map(db.prepare('SELECT * FROM answers WHERE session_id = ?').all(s.id).map((a) => [a.question_id, a]));
  const times = new Map(db.prepare('SELECT * FROM question_time WHERE session_id = ?').all(s.id).map((t) => [t.question_id, t]));

  const sections = assessments.map((a) => {
    const questions = getQuestions(a.id).map((q) => {
      const ans = answers.get(q.id);
      return {
        ...q,
        answer_id: ans?.id ?? null,
        answer: parseJson(ans?.answer, null),
        auto_score: ans?.auto_score ?? null,
        manual_score: ans?.manual_score ?? null,
        result: parseJson(ans?.result, null),
        time_ms: times.get(q.id)?.ms ?? 0,
        visits: times.get(q.id)?.visits ?? 0,
      };
    });
    const total = questions.reduce((t, q) => t + q.points, 0);
    const scored = questions.reduce((t, q) => t + (q.manual_score ?? q.auto_score ?? 0), 0);
    return { ...a, questions, total_points: total, scored_points: Math.round(scored * 100) / 100 };
  });

  res.json({
    session: {
      id: s.id, status: s.status, reference_photo: s.reference_photo,
      a1_started_at: s.a1_started_at, a1_submitted_at: s.a1_submitted_at, break_ends_at: s.break_ends_at,
      a2_started_at: s.a2_started_at, a2_submitted_at: s.a2_submitted_at,
      a1_auto_reason: s.a1_auto_reason, a2_auto_reason: s.a2_auto_reason,
    },
    candidate: user,
    exam,
    metrics,
    events,
    screens: db.prepare('SELECT id, assessment, taken_at, reason, path FROM screen_captures WHERE session_id = ? AND path != \'\' ORDER BY taken_at').all(s.id),
    sections,
    summary: buildSummary({ session: s, exam, assessments, events, metrics, candidateName: user?.name ?? 'Candidate' }),
  });
});

// Testing helper: lets an admin end the 45 minute break immediately.
router.post('/sessions/:id/skip-break', (req, res) => {
  const s = getSession(Number(req.params.id));
  if (!s || s.status !== STATUS.BREAK) return res.status(409).json({ error: 'Session is not on a break' });
  db.prepare('UPDATE sessions SET break_ends_at = ? WHERE id = ?').run(Date.now(), s.id);
  broadcast('session', { sessionId: s.id, status: s.status });
  res.json({ ok: true });
});

router.post('/sessions/:id/reset', (req, res) => {
  const id = Number(req.params.id);
  db.transaction(() => {
    db.prepare('DELETE FROM events WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM answers WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM question_time WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM screen_captures WHERE session_id = ?').run(id);
    db.prepare(`UPDATE sessions SET status = 'assigned', reference_descriptor = NULL, reference_photo = NULL,
      a1_started_at = NULL, a1_submitted_at = NULL, break_ends_at = NULL, a2_started_at = NULL, a2_submitted_at = NULL,
      a1_auto_reason = NULL, a2_auto_reason = NULL, metrics = '{}' WHERE id = ?`).run(id);
  })();
  rmSync(join(UPLOAD_DIR, `s${id}`), { recursive: true, force: true });
  clearLive(id);
  broadcast('session', { sessionId: id, status: 'assigned' });
  res.json({ ok: true });
});

router.delete('/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  rmSync(join(UPLOAD_DIR, `s${id}`), { recursive: true, force: true });
  clearLive(id);
  res.json({ ok: true });
});

router.put('/answers/:id/score', (req, res) => {
  const v = req.body?.manual_score;
  db.prepare('UPDATE answers SET manual_score = ? WHERE id = ?').run(v === null || v === '' ? null : Number(v), Number(req.params.id));
  res.json({ ok: true });
});

export default router;
