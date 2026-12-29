import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { resolve } from 'node:path';
import { db, UPLOAD_DIR } from './db.js';
import { signToken, requireAuth } from './auth.js';
import adminRoutes from './routes/admin.js';
import candidateRoutes from './routes/candidate.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' })); // event snapshots arrive as base64 JPEGs

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  res.json({ token: signToken(user), user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.get('/api/auth/me', requireAuth(), (req, res) => res.json({ user: req.user }));

// Evidence snapshots are private: admin only, token may be passed as ?token= for <img> tags.
app.get('/api/files/*', requireAuth('admin'), (req, res) => {
  const full = resolve(UPLOAD_DIR, req.params[0]);
  if (!full.startsWith(resolve(UPLOAD_DIR))) return res.status(400).end();
  res.sendFile(full, (err) => err && !res.headersSent && res.status(404).end());
});

app.use('/api/admin', adminRoutes);
app.use('/api/candidate', candidateRoutes);

app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const PORT = Number(process.env.API_PORT) || 4580;
app.listen(PORT, () => console.log(`Exam Monitor API listening on http://localhost:${PORT}`));
