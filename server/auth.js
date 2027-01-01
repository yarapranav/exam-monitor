import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.js';

// Admin and candidate logins are separate cookies, so both portals can be open in one
// browser without one sign-in replacing the other.
export const PORTALS = ['admin', 'candidate'];
export const SESSION_MS = 12 * 60 * 60 * 1000;
export const cookieName = (portal) => `em_${portal}`;

const hash = (token) => createHash('sha256').update(token).digest('hex');

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (!key || key in out) continue;
    try { out[key] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* malformed value */ }
  }
  return out;
}

export const tokenFrom = (req, portal) => parseCookies(req.headers.cookie)[cookieName(portal)] || null;

/** Starts a login and returns the token for the cookie. */
export function createLogin(user) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO auth_sessions (id, user_id, portal, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(hash(token), user.id, user.role, now, now + SESSION_MS);
  return token;
}

/** The user a portal's login token belongs to, or null if it is unknown, expired or signed out. */
export function userForToken(token, portal) {
  if (typeof token !== 'string' || !token || token.length > 128) return null;
  const row = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, s.portal, s.expires_at
    FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?
  `).get(hash(token));
  if (!row || row.expires_at <= Date.now() || row.portal !== portal || row.role !== portal) return null;
  return { id: row.id, name: row.name, email: row.email, role: row.role };
}

export function revokeToken(token) {
  if (typeof token === 'string' && token) db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(hash(token));
}

/** Ends every login of a user to a portal (all browsers, tabs and devices). */
export function revokeUserLogins(userId, portal) {
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND portal = ?').run(userId, portal);
}

// HttpOnly: page scripts cannot read it. SameSite=Strict: other sites cannot send it.
// Secure whenever the site is served over HTTPS.
const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });

export function setLoginCookie(req, res, portal, token) {
  res.cookie(cookieName(portal), token, { ...cookieOptions(req), maxAge: SESSION_MS });
}

export function clearLoginCookie(req, res, portal) {
  res.clearCookie(cookieName(portal), cookieOptions(req));
}

export const requireAuth = (portal) => (req, res, next) => {
  const user = userForToken(tokenFrom(req, portal), portal);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  req.user = user;
  next();
};
