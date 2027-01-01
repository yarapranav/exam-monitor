// Starts the real app on a free port against a temporary database and a stub web build.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'exam-monitor-test-'));
process.env.DATA_DIR = join(dir, 'data');
process.env.CLIENT_DIST = join(dir, 'dist');
mkdirSync(join(dir, 'dist', 'assets'), { recursive: true });
writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><title>Exam Monitor</title><div id="root"></div>');
writeFileSync(join(dir, 'dist', 'assets', 'app-abc123.js'), 'console.log(1)');

const { createApp } = await import('../app.js');
const { db } = await import('../db.js');
const bcrypt = (await import('bcryptjs')).default;

export { db };

export async function startServer() {
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

let n = 0;
export function makeUser(role, password = 'secret123') {
  const email = `${role}${++n}-${Date.now()}@test.local`;
  const id = Number(db.prepare('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(`Test ${role} ${n}`, email, bcrypt.hashSync(password, 4), role, Date.now()).lastInsertRowid);
  return { id, email, password };
}

/** A minimal fetch client that keeps cookies, like a browser tab. */
export function client(base) {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(jar.size ? { Cookie: cookieHeader() } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'X-Requested-With': 'exam-monitor' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [k, ...v] = pair.split('=');
      const value = v.join('=');
      if (!value || /expires=Thu, 01 Jan 1970/i.test(c)) jar.delete(k.trim());
      else jar.set(k.trim(), value);
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, json, text };
  }
  return {
    jar,
    get: (p, h) => req('GET', p, undefined, h),
    post: (p, b = {}, h) => req('POST', p, b, h),
    put: (p, b = {}, h) => req('PUT', p, b, h),
    patch: (p, b = {}, h) => req('PATCH', p, b, h),
    del: (p, h) => req('DELETE', p, undefined, h),
    login: (u) => req('POST', '/api/auth/login', { email: u.email, password: u.password }),
  };
}

/** An exam with one MCQ in each assessment, assigned to `candidate`; returns ids. */
export async function makeExam(admin, candidate, { maxViolations = 5, screen = true } = {}) {
  const exam = (await admin.post('/api/admin/exams', { title: `Exam ${Date.now()}`, max_violations: maxViolations, require_screen_share: screen })).json.id;
  const full = (await admin.get(`/api/admin/exams/${exam}`)).json;
  for (const a of full.assessments) {
    await admin.post(`/api/admin/assessments/${a.id}/questions`, { type: 'mcq', prompt: 'Pick B', options: ['A', 'B'], correct_index: 1, points: 1 });
  }
  await admin.post(`/api/admin/exams/${exam}/assign`, { user_ids: [candidate.id] });
  const session = db.prepare('SELECT id FROM sessions WHERE exam_id = ? AND user_id = ?').get(exam, candidate.id).id;
  return { exam, session };
}

export const descriptor = () => Array.from({ length: 128 }, (_, i) => Math.sin(i) / 10);
export const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
