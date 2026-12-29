import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jwt from 'jsonwebtoken';
import { DATA_DIR, db } from './db.js';

// Key that signs login tokens. Set JWT_SECRET in production; otherwise a random key is
// created on first start and kept in server/data/ (not in git), so every installation
// has its own and nobody can forge a login from the public source code.
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = join(DATA_DIR, 'jwt-secret');
  if (existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  }
  const secret = randomBytes(48).toString('hex');
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
const SECRET = loadSecret();

export const signToken = (user) =>
  jwt.sign({ id: user.id, role: user.role }, SECRET, { expiresIn: '12h' });

export const verifyToken = (token) => {
  try {
    const payload = jwt.verify(token, SECRET);
    return db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(payload.id) || null;
  } catch {
    return null;
  }
};

// EventSource cannot send headers, so the token is also accepted as ?token=
export const requireAuth = (role) => (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const user = token && verifyToken(token);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (role && user.role !== role) return res.status(403).json({ error: 'Forbidden' });
  req.user = user;
  next();
};
