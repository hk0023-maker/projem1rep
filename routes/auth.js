const express = require('express');
const crypto = require('crypto');
const argon2 = require('argon2');
const { query } = require('../db');
const { validate } = require('../middleware/validate');
const {
  signAccess, signRefresh, verifyRefresh,
  setAuthCookies, clearAuthCookies,
} = require('../middleware/auth');

const router = express.Router();

function hashToken(t) {
  return crypto.createHash('sha256').update(t).digest('hex');
}

async function generateUniqueNickname(base) {
  let candidate = base.slice(0, 30);
  for (let i = 0; i < 50; i++) {
    const { rowCount } = await query('SELECT 1 FROM users WHERE nickname = $1', [candidate]);
    if (rowCount === 0) return candidate;
    candidate = `${base.slice(0, 26)}_${i + 1}`;
  }
  return `${base.slice(0, 20)}_${Date.now()}`;
}

// POST /api/auth/register
router.post('/register', validate('register'), async (req, res) => {
  const { email, password, nickname, locale } = req.body;
  try {
    const password_hash = await argon2.hash(password, { type: argon2.argon2id });

    let finalNickname = nickname;
    if (!finalNickname) {
      const localPart = email.split('@')[0].replace(/[^a-zA-Z0-9_.-]/g, '') || 'user';
      finalNickname = await generateUniqueNickname(localPart);
    }

    const { rows } = await query(
      `INSERT INTO users (email, nickname, password_hash, locale)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, nickname, locale`,
      [email, finalNickname, password_hash, locale || 'tr']
    );
    const user = rows[0];

    const refresh = signRefresh({ sub: user.id, jti: crypto.randomUUID() });
    await query(
      `INSERT INTO refresh_tokens (user_id, token_hash, remember, expires_at)
       VALUES ($1, $2, FALSE, NOW() + INTERVAL '1 day')`,
      [user.id, hashToken(refresh)]
    );

    setAuthCookies(res, signAccess(user), refresh, false);
    return res.status(201).json({ user });
  } catch (err) {
    if (err.code === '23505') {
      if (err.constraint?.includes('email')) return res.status(409).json({ error: 'email_taken' });
      if (err.constraint?.includes('nickname')) return res.status(409).json({ error: 'nickname_taken' });
      return res.status(409).json({ error: 'conflict' });
    }
    console.error('[register]', err);
    return res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/auth/login
router.post('/login', validate('login'), async (req, res) => {
  const { email, password, remember } = req.body;
  try {
    const { rows } = await query(
      `SELECT id, email, nickname, locale, password_hash, is_active
       FROM users WHERE email = $1`,
      [email]
    );
    const user = rows[0];
    if (!user || !user.is_active) return res.status(401).json({ error: 'invalid_credentials' });

    const ok = await argon2.verify(user.password_hash, password);
    if (!ok) return res.status(401).json({ error: 'invalid_credentials' });

    const refresh = signRefresh({ sub: user.id, jti: crypto.randomUUID() });
    const expires = remember ? "30 days" : "1 day";
    await query(
      `INSERT INTO refresh_tokens (user_id, token_hash, remember, expires_at)
       VALUES ($1, $2, $3, NOW() + $4::interval)`,
      [user.id, hashToken(refresh), !!remember, expires]
    );
    await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);

    setAuthCookies(res, signAccess(user), refresh, !!remember);
    return res.json({
      user: { id: user.id, email: user.email, nickname: user.nickname, locale: user.locale },
    });
  } catch (err) {
    console.error('[login]', err);
    return res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/auth/refresh
router.post('/refresh', async (req, res) => {
  const token = req.cookies?.refresh_token;
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  try {
    const payload = verifyRefresh(token);
    const { rows } = await query(
      `SELECT rt.id, rt.user_id, rt.remember, rt.revoked_at, rt.expires_at,
              u.email, u.nickname, u.locale, u.is_active
       FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1`,
      [hashToken(token)]
    );
    const row = rows[0];
    if (!row || row.revoked_at || new Date(row.expires_at) < new Date() || !row.is_active) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'unauthorized' });
    }
    // rotate
    const newRefresh = signRefresh({ sub: row.user_id, jti: crypto.randomUUID() });
    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1', [row.id]);
    const expires = row.remember ? "30 days" : "1 day";
    await query(
      `INSERT INTO refresh_tokens (user_id, token_hash, remember, expires_at)
       VALUES ($1, $2, $3, NOW() + $4::interval)`,
      [row.user_id, hashToken(newRefresh), row.remember, expires]
    );

    setAuthCookies(
      res,
      signAccess({ id: row.user_id, email: row.email, nickname: row.nickname, locale: row.locale }),
      newRefresh,
      row.remember
    );
    return res.json({ ok: true });
  } catch {
    clearAuthCookies(res);
    return res.status(401).json({ error: 'unauthorized' });
  }
});

// POST /api/auth/logout
router.post('/logout', async (req, res) => {
  const token = req.cookies?.refresh_token;
  if (token) {
    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1',
      [hashToken(token)]).catch(() => {});
  }
  clearAuthCookies(res);
  res.json({ ok: true });
});

module.exports = router;