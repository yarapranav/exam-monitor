import jwt from 'jsonwebtoken';
import { db } from './db.js';

const SECRET = process.env.JWT_SECRET || 'exam-monitor-local-dev-secret';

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
