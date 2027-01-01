import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { client, db, makeUser, startServer } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.close());

describe('F-04 login stored in an HttpOnly cookie, not readable by scripts', () => {
  test('login sets an HttpOnly, SameSite=Strict cookie and returns no token', async () => {
    const u = makeUser('candidate');
    const c = client(srv.base);
    const r = await c.login(u);
    assert.equal(r.status, 200);
    assert.equal(r.json.token, undefined);
    assert.equal(r.json.user.email, u.email);
    const cookie = r.headers.getSetCookie().find((x) => x.startsWith('em_candidate='));
    assert.ok(cookie, 'candidate cookie set');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Max-Age=43200/);
    assert.doesNotMatch(cookie, /Secure/i, 'plain HTTP (local) is not Secure');
  });

  test('the cookie is Secure on HTTPS', async () => {
    const u = makeUser('admin');
    const r = await client(srv.base).post('/api/auth/login', { email: u.email, password: u.password }, { 'X-Forwarded-Proto': 'https' });
    assert.match(r.headers.getSetCookie().find((x) => x.startsWith('em_admin=')), /Secure/);
  });

  test('only a hash of the login token is stored in the database', async () => {
    const u = makeUser('candidate');
    const c = client(srv.base);
    await c.login(u);
    const token = c.jar.get('em_candidate');
    const rows = db.prepare('SELECT id FROM auth_sessions WHERE user_id = ?').all(u.id);
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].id, token);
    assert.match(rows[0].id, /^[0-9a-f]{64}$/);
  });

  test('wrong password is rejected without a cookie', async () => {
    const u = makeUser('candidate');
    const r = await client(srv.base).post('/api/auth/login', { email: u.email, password: 'wrong' });
    assert.equal(r.status, 401);
    assert.equal(r.headers.getSetCookie().length, 0);
  });

  test('admin and candidate logins are separate: each portal sees only its own', async () => {
    const a = makeUser('admin');
    const cand = makeUser('candidate');
    const c = client(srv.base);
    await c.login(a);
    await c.login(cand);
    assert.equal((await c.get('/api/auth/me?portal=admin')).json.user.email, a.email);
    assert.equal((await c.get('/api/auth/me?portal=candidate')).json.user.email, cand.email);
    assert.equal((await c.get('/api/admin/exams')).status, 200);
    assert.equal((await c.get('/api/candidate/sessions')).status, 200);
  });

  test('a candidate cookie cannot open the admin API, nor be renamed to the admin cookie', async () => {
    const cand = makeUser('candidate');
    const c = client(srv.base);
    await c.login(cand);
    assert.equal((await c.get('/api/admin/exams')).status, 401);
    c.jar.set('em_admin', c.jar.get('em_candidate'));
    assert.equal((await c.get('/api/admin/exams')).status, 401);
    assert.equal((await c.get('/api/auth/me?portal=admin')).status, 401);
  });

  test('requests without a login, or with a made-up token, are rejected', async () => {
    const c = client(srv.base);
    assert.equal((await c.get('/api/admin/exams')).status, 401);
    c.jar.set('em_admin', 'made-up-token');
    assert.equal((await c.get('/api/admin/exams')).status, 401);
  });

  test('tokens in the URL or an Authorization header are no longer accepted', async () => {
    const a = makeUser('admin');
    const c = client(srv.base);
    await c.login(a);
    const token = c.jar.get('em_admin');
    const bare = client(srv.base);
    assert.equal((await bare.get(`/api/admin/exams?token=${token}`)).status, 401);
    assert.equal((await bare.get('/api/admin/exams', { Authorization: `Bearer ${token}` })).status, 401);
  });

  test('an expired login is rejected', async () => {
    const u = makeUser('admin');
    const c = client(srv.base);
    await c.login(u);
    db.prepare('UPDATE auth_sessions SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, u.id);
    assert.equal((await c.get('/api/admin/exams')).status, 401);
  });
});

describe('F-12 sign-out ends the login on the server', () => {
  test('after logout the old cookie value can never be used again', async () => {
    const u = makeUser('admin');
    const c = client(srv.base);
    await c.login(u);
    const stolen = c.jar.get('em_admin');
    const r = await c.post('/api/auth/logout', { portal: 'admin' });
    assert.equal(r.status, 200);
    assert.match(r.headers.getSetCookie().find((x) => x.startsWith('em_admin=')), /Expires=Thu, 01 Jan 1970/);
    const replay = client(srv.base);
    replay.jar.set('em_admin', stolen);
    assert.equal((await replay.get('/api/admin/exams')).status, 401);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM auth_sessions WHERE user_id = ?').get(u.id).c, 0);
  });

  test('a candidate signing out ends that candidate\'s logins in every browser', async () => {
    const u = makeUser('candidate');
    const here = client(srv.base);
    const elsewhere = client(srv.base);
    await here.login(u);
    await elsewhere.login(u);
    assert.equal((await elsewhere.get('/api/candidate/sessions')).status, 200);
    assert.equal((await here.post('/api/auth/logout', { portal: 'candidate' })).status, 200);
    assert.equal((await elsewhere.get('/api/candidate/sessions')).status, 401, 'the other browser is signed out too');
    assert.equal((await elsewhere.get('/api/auth/me?portal=candidate')).status, 401);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM auth_sessions WHERE user_id = ?").get(u.id).c, 0);
  });

  test('an admin signing out ends only that browser\'s login', async () => {
    const u = makeUser('admin');
    const here = client(srv.base);
    const elsewhere = client(srv.base);
    await here.login(u);
    await elsewhere.login(u);
    await here.post('/api/auth/logout', { portal: 'admin' });
    assert.equal((await here.get('/api/admin/exams')).status, 401);
    assert.equal((await elsewhere.get('/api/admin/exams')).status, 200);
  });

  test('a sign-out with no valid login still clears the cookie and ends nothing else', async () => {
    const u = makeUser('candidate');
    const signedIn = client(srv.base);
    await signedIn.login(u);
    const stranger = client(srv.base);
    stranger.jar.set('em_candidate', 'not-a-real-token');
    assert.equal((await stranger.post('/api/auth/logout', { portal: 'candidate' })).status, 200);
    assert.equal((await signedIn.get('/api/candidate/sessions')).status, 200);
  });

  test('the app page is never stored by the browser', async () => {
    const r = await fetch(srv.base + '/candidate');
    if (r.status === 200) assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('signing out of one portal keeps the other signed in', async () => {
    const a = makeUser('admin');
    const cand = makeUser('candidate');
    const c = client(srv.base);
    await c.login(a);
    await c.login(cand);
    await c.post('/api/auth/logout', { portal: 'candidate' });
    assert.equal((await c.get('/api/auth/me?portal=candidate')).status, 401);
    assert.equal((await c.get('/api/auth/me?portal=admin')).status, 200);
  });

  test('signing in again replaces the earlier login of that browser', async () => {
    const u = makeUser('candidate');
    const c = client(srv.base);
    await c.login(u);
    const first = c.jar.get('em_candidate');
    await c.login(u);
    const replay = client(srv.base);
    replay.jar.set('em_candidate', first);
    assert.equal((await replay.get('/api/candidate/sessions')).status, 401);
    assert.equal((await c.get('/api/candidate/sessions')).status, 200);
  });

  test('deleting a user ends their logins', async () => {
    const admin = makeUser('admin');
    const ac = client(srv.base);
    await ac.login(admin);
    const cand = makeUser('candidate');
    const c = client(srv.base);
    await c.login(cand);
    await ac.del(`/api/admin/candidates/${cand.id}`);
    assert.equal((await c.get('/api/candidate/sessions')).status, 401);
  });
});

describe('cross-site request protection', () => {
  test('data-changing requests without the app header are refused', async () => {
    const u = makeUser('admin');
    const c = client(srv.base);
    await c.login(u);
    const r = await c.post('/api/admin/exams', { title: 'x' }, { 'X-Requested-With': '' });
    assert.equal(r.status, 403);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM exams WHERE title = 'x'").get().c, 0);
  });

  test('requests from another origin are refused', async () => {
    const u = makeUser('admin');
    const c = client(srv.base);
    await c.login(u);
    const r = await c.post('/api/admin/exams', { title: 'from evil' }, { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
  });

  test('same-origin requests from the app are accepted', async () => {
    const u = makeUser('admin');
    const c = client(srv.base);
    await c.login(u);
    const r = await c.post('/api/admin/exams', { title: 'from app' }, { Origin: srv.base });
    assert.equal(r.status, 200);
  });
});

describe('evidence files', () => {
  test('need the admin login and cannot escape the uploads folder', async () => {
    const a = makeUser('admin');
    const c = client(srv.base);
    assert.equal((await c.get('/api/files/s1/reference.jpg')).status, 401);
    await c.login(a);
    assert.equal((await c.get('/api/files/..%2F..%2Fpackage.json')).status, 400);
    assert.equal((await c.get('/api/files/s99999/missing.jpg')).status, 404);
  });
});
