import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { client, startServer } from './helpers.js';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.close());

const REQUIRED = {
  'content-security-policy': /default-src 'self'.*frame-ancestors 'none'/,
  'x-content-type-options': /^nosniff$/,
  'x-frame-options': /^DENY$/,
  'referrer-policy': /strict-origin-when-cross-origin/,
  'permissions-policy': /camera=\(self\).*microphone=\(self\).*display-capture=\(self\)/,
  'cross-origin-opener-policy': /^same-origin$/,
};

describe('F-03 security headers', () => {
  for (const [what, path, method, body] of [
    ['login page HTML', '/login', 'GET'],
    ['login API', '/api/auth/login', 'POST', { email: 'x@y.z', password: 'nope' }],
    ['robots.txt', '/robots.txt', 'GET'],
    ['unknown page', '/no-such-page', 'GET'],
  ]) {
    test(`${what} carries every security header`, async () => {
      const c = client(srv.base);
      const r = method === 'GET' ? await c.get(path) : await c.post(path, body);
      for (const [h, re] of Object.entries(REQUIRED)) assert.match(r.headers.get(h) ?? '', re, `${h} on ${path}`);
      assert.equal(r.headers.get('x-powered-by'), null);
    });
  }

  test('API does not allow other origins (no Access-Control-Allow-Origin)', async () => {
    const r = await client(srv.base).post('/api/auth/login', { email: 'a@b.c', password: 'x' }, { Origin: srv.base });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    const pre = await fetch(`${srv.base}/api/auth/login`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
  });

  test('HSTS is sent on HTTPS (behind a proxy) and not on plain HTTP', async () => {
    const plain = await client(srv.base).get('/login');
    assert.equal(plain.headers.get('strict-transport-security'), null);
    const https = await client(srv.base).get('/login', { 'X-Forwarded-Proto': 'https' });
    assert.match(https.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
  });

  test('API responses are not cached', async () => {
    const r = await client(srv.base).get('/api/auth/me?portal=admin');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });
});

describe('F-09 robots.txt, sitemap.xml and F-11 404 handling', () => {
  test('robots.txt allows only the sign-in page and points to the sitemap', async () => {
    const r = await client(srv.base).get('/robots.txt');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/plain/);
    assert.match(r.text, /User-agent: \*\nAllow: \/login\nDisallow: \//);
    assert.match(r.text, new RegExp(`Sitemap: ${srv.base}/sitemap.xml`));
  });

  test('sitemap.xml lists the sign-in page', async () => {
    const r = await client(srv.base).get('/sitemap.xml');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /xml/);
    assert.match(r.text, new RegExp(`<loc>${srv.base}/login</loc>`));
  });

  test('app pages answer 200; unknown pages answer 404 with the app (its "Page not found" view)', async () => {
    const c = client(srv.base);
    for (const p of ['/', '/login', '/admin', '/admin/exams/3', '/admin/results/12', '/candidate', '/candidate/exam/5']) {
      assert.equal((await c.get(p)).status, 200, p);
    }
    for (const p of ['/this-route-does-not-exist-qa', '/admin/nope', '/candidate/exam/abc']) {
      const r = await c.get(p);
      assert.equal(r.status, 404, p);
      assert.match(r.text, /<div id="root">/);
    }
  });

  test('unknown API paths answer JSON 404, not an HTML page', async () => {
    const r = await client(srv.base).get('/api/does-not-exist');
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, { error: 'Not found' });
  });

  test('built assets are cached long-term; the HTML is not', async () => {
    const c = client(srv.base);
    assert.match((await c.get('/assets/app-abc123.js')).headers.get('cache-control'), /immutable/);
    assert.equal((await c.get('/login')).headers.get('cache-control'), 'no-store');
  });
});
