import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { client, db, descriptor, jpeg, makeExam, makeUser, startServer } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.close());

async function startedSession({ maxViolations = 5, screen = true } = {}) {
  const admin = client(srv.base);
  await admin.login(makeUser('admin'));
  const cu = makeUser('candidate');
  const cand = client(srv.base);
  await cand.login(cu);
  const { exam, session } = await makeExam(admin, cu, { maxViolations, screen });
  await cand.post(`/api/candidate/sessions/${session}/enroll`, { descriptor: descriptor(), photo: jpeg });
  const started = await cand.post(`/api/candidate/sessions/${session}/start`, { assessment: 1 });
  assert.equal(started.status, 200);
  return { admin, cand, exam, session, cu };
}

const event = (type, extra = {}) => ({ type, started_at: Date.now(), message: type, ...extra });

describe('F-01 camera turned off or covered counts as a violation', () => {
  for (const type of ['camera_lost', 'camera_blocked', 'no_person', 'frozen_frame']) {
    test(`${type} is a counted violation`, async () => {
      const { cand, session } = await startedSession();
      const r = await cand.post(`/api/candidate/sessions/${session}/events`, event(type));
      assert.equal(r.status, 200);
      assert.equal(r.json.violations, 1);
    });
  }

  test('reaching the limit with camera-off incidents submits the assessment automatically', async () => {
    const { cand, session } = await startedSession({ maxViolations: 2 });
    await cand.post(`/api/candidate/sessions/${session}/events`, event('camera_lost'));
    const r = await cand.post(`/api/candidate/sessions/${session}/events`, event('camera_blocked'));
    assert.equal(r.json.autoSubmitted, true);
    assert.equal(r.json.session.status, 'break');
    assert.equal(r.json.session.a1_auto_reason, 'violations');
  });

  test('the event type label names the camera being turned off', async () => {
    const { admin, cand, session } = await startedSession();
    await cand.post(`/api/candidate/sessions/${session}/events`, event('camera_lost', { message: undefined }));
    const rep = (await admin.get(`/api/admin/sessions/${session}/report`)).json;
    assert.equal(rep.events[0].message, 'Camera turned off or disconnected');
    assert.equal(rep.events[0].severity, 'high');
  });
});

describe('F-02 screen sharing', () => {
  test('exams require screen sharing by default, and the candidate is told', async () => {
    const { cand, session } = await startedSession();
    const s = (await cand.get(`/api/candidate/sessions/${session}`)).json;
    assert.equal(s.exam.require_screen_share, true);
  });

  test('the examiner can turn the requirement off', async () => {
    const { admin, cand, exam, session } = await startedSession();
    await admin.put(`/api/admin/exams/${exam}`, { require_screen_share: false });
    assert.equal((await cand.get(`/api/candidate/sessions/${session}`)).json.exam.require_screen_share, false);
    assert.equal((await admin.get(`/api/admin/exams/${exam}`)).json.require_screen_share, 0);
  });

  test('stopping the screen share is a counted violation', async () => {
    const { cand, session } = await startedSession();
    const r = await cand.post(`/api/candidate/sessions/${session}/events`, event('screen_share_stopped'));
    assert.equal(r.status, 200);
    assert.equal(r.json.violations, 1);
  });

  test('screen captures are stored and shown in the admin report, with the image readable by the admin only', async () => {
    const { admin, cand, session } = await startedSession();
    const r = await cand.post(`/api/candidate/sessions/${session}/screens`, { image: jpeg, reason: 'focus_lost' });
    assert.equal(r.status, 200);
    const rep = (await admin.get(`/api/admin/sessions/${session}/report`)).json;
    assert.equal(rep.screens.length, 1);
    assert.equal(rep.screens[0].reason, 'focus_lost');
    assert.equal(rep.screens[0].assessment, 1);
    const img = await admin.get(`/api/files/${rep.screens[0].path}`);
    assert.equal(img.status, 200);
    assert.match(img.headers.get('content-type'), /image\/jpeg/);
    assert.equal((await cand.get(`/api/files/${rep.screens[0].path}`)).status, 401);
  });

  test('screen captures are rate-limited and validated', async () => {
    const { cand, session } = await startedSession();
    assert.equal((await cand.post(`/api/candidate/sessions/${session}/screens`, { image: 'not an image' })).status, 400);
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await cand.post(`/api/candidate/sessions/${session}/screens`, { image: jpeg })).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429, 429]);
  });

  test('screen captures are refused outside an assessment and cleared by a reset', async () => {
    const { admin, cand, session } = await startedSession();
    await cand.post(`/api/candidate/sessions/${session}/screens`, { image: jpeg });
    await cand.post(`/api/candidate/sessions/${session}/submit`, { assessment: 1, answers: [] });
    assert.equal((await cand.post(`/api/candidate/sessions/${session}/screens`, { image: jpeg })).status, 409);
    await admin.post(`/api/admin/sessions/${session}/reset`);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM screen_captures WHERE session_id = ?').get(session).c, 0);
  });

  test('a candidate cannot upload to another candidate\'s session', async () => {
    const { session } = await startedSession();
    const other = client(srv.base);
    await other.login(makeUser('candidate'));
    assert.equal((await other.post(`/api/candidate/sessions/${session}/screens`, { image: jpeg })).status, 404);
  });
});

describe('existing rules still hold', () => {
  test('look-away warnings: every 5th adds a violation', async () => {
    const { cand, session } = await startedSession();
    let last;
    for (let i = 0; i < 5; i++) last = (await cand.post(`/api/candidate/sessions/${session}/events`, event('looking_away'))).json;
    assert.equal(last.attention.violation, true);
    assert.equal(last.violations, 1);
  });

  test('low-severity incidents are recorded but not counted', async () => {
    const { cand, session } = await startedSession();
    const r = await cand.post(`/api/candidate/sessions/${session}/events`, event('right_click'));
    assert.equal(r.json.violations, 0);
  });

  test('unknown event types are rejected', async () => {
    const { cand, session } = await startedSession();
    assert.equal((await cand.post(`/api/candidate/sessions/${session}/events`, event('made_up'))).status, 400);
  });
});

describe('deleting an exam or a candidate also deletes their photos', () => {
  const photosOf = (session) => join(process.env.DATA_DIR, 'uploads', `s${session}`);

  test('deleting an exam removes the incident photos of its sessions', async () => {
    const { admin, cand, exam, session } = await startedSession();
    await cand.post(`/api/candidate/sessions/${session}/events`, event('phone_detected', { snapshot: jpeg }));
    assert.ok(existsSync(photosOf(session)));
    assert.equal((await admin.del(`/api/admin/exams/${exam}`)).status, 200);
    assert.ok(!existsSync(photosOf(session)));
  });

  test('deleting a candidate removes their incident photos', async () => {
    const { admin, cand, session, cu } = await startedSession();
    await cand.post(`/api/candidate/sessions/${session}/events`, event('phone_detected', { snapshot: jpeg }));
    assert.ok(existsSync(photosOf(session)));
    assert.equal((await admin.del(`/api/admin/candidates/${cu.id}`)).status, 200);
    assert.ok(!existsSync(photosOf(session)));
  });

  test('deleting an admin through the candidate route does nothing', async () => {
    const { admin, cand, session } = await startedSession();
    await cand.post(`/api/candidate/sessions/${session}/events`, event('phone_detected', { snapshot: jpeg }));
    const other = makeUser('admin');
    await admin.del(`/api/admin/candidates/${other.id}`);
    assert.ok(db.prepare('SELECT id FROM users WHERE id = ?').get(other.id));
    assert.ok(existsSync(photosOf(session)));
  });
});
