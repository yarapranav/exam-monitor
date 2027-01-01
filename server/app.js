import express from 'express';
import bcrypt from 'bcryptjs';
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, UPLOAD_DIR } from './db.js';
import {
  PORTALS, clearLoginCookie, createLogin, requireAuth, revokeToken, revokeUserLogins, setLoginCookie, tokenFrom, userForToken,
} from './auth.js';
import { sameOriginWrites, securityHeaders } from './security.js';
import adminRoutes from './routes/admin.js';
import candidateRoutes from './routes/candidate.js';

const here = dirname(fileURLToPath(import.meta.url));
// The built web app (npm run build). When present, this server serves it too, so one
// process runs the whole site in production.
const CLIENT_DIST = process.env.CLIENT_DIST ? resolve(process.env.CLIENT_DIST) : join(here, '..', 'client', 'dist');

// Pages of the web app; any other path gets the "Page not found" view with a 404 status.
const CLIENT_ROUTES = [
  /^\/$/,
  /^\/login\/?$/,
  /^\/admin(\/(exams(\/\d+)?|candidates|results(\/\d+)?))?\/?$/,
  /^\/candidate(\/exam\/\d+)?\/?$/,
];
export const isClientRoute = (path) => CLIENT_ROUTES.some((r) => r.test(path));

// Public address used in robots.txt and sitemap.xml; set PUBLIC_URL when hosting.
const siteUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

const portalOf = (v) => (PORTALS.includes(v) ? v : null);

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Behind a hosting proxy (Render, nginx…) the original protocol comes from X-Forwarded-Proto,
  // which decides whether cookies are marked Secure.
  app.set('trust proxy', process.env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal');
  app.use(securityHeaders);

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(`User-agent: *\nAllow: /login\nDisallow: /\n\nSitemap: ${siteUrl(req)}/sitemap.xml\n`);
  });
  app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml').send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${siteUrl(req)}/login</loc></url>\n</urlset>\n`,
    );
  });

  const api = express.Router();
  api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  api.use(express.json({ limit: '5mb' })); // snapshots and screen captures arrive as base64 JPEGs
  api.use(sameOriginWrites);

  api.post('/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase());
    if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    // Signing in again replaces this browser's earlier login to the same portal.
    revokeToken(tokenFrom(req, user.role));
    setLoginCookie(req, res, user.role, createLogin(user));
    res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  });

  api.get('/auth/me', (req, res) => {
    const portal = portalOf(req.query.portal);
    if (!portal) return res.status(400).json({ error: 'Unknown portal' });
    const user = userForToken(tokenFrom(req, portal), portal);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    res.json({ user });
  });

  // Ends the login on the server as well, so the old cookie can never be used again. A
  // candidate's sign-out ends all of that candidate's logins (other tabs, windows and devices),
  // so no exam page left open anywhere can carry on.
  api.post('/auth/logout', (req, res) => {
    const portal = portalOf(req.body?.portal);
    if (!portal) return res.status(400).json({ error: 'Unknown portal' });
    const token = tokenFrom(req, portal);
    const user = userForToken(token, portal);
    if (user && portal === 'candidate') revokeUserLogins(user.id, portal);
    else revokeToken(token);
    clearLoginCookie(req, res, portal);
    res.json({ ok: true });
  });

  // Evidence snapshots and screen captures: admin only.
  api.get('/files/*', requireAuth('admin'), (req, res) => {
    const root = resolve(UPLOAD_DIR);
    const full = resolve(root, req.params[0]);
    if (!full.startsWith(root + sep)) return res.status(400).end();
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(full, (err) => err && !res.headersSent && res.status(404).end());
  });

  api.use('/admin', adminRoutes);
  api.use('/candidate', candidateRoutes);
  api.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use('/api', api);

  if (existsSync(join(CLIENT_DIST, 'index.html'))) {
    app.use(express.static(CLIENT_DIST, {
      index: false,
      setHeaders(res, path) {
        // Built assets have content hashes in their names; models and runtimes change rarely.
        if (path.includes(`${sep}assets${sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else if (path.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
        else res.setHeader('Cache-Control', 'public, max-age=86400');
      },
    }));
    app.get('*', (req, res) => {
      res.status(isClientRoute(req.path) ? 200 : 404);
      // Not stored: a page restored from the browser's cache or back/forward history could show
      // a signed-in screen after signing out.
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(join(CLIENT_DIST, 'index.html'));
    });
  }

  app.use((err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
