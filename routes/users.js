const express = require('express');
const argon2 = require('argon2');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { clearAuthCookies } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// GET /api/users/me
router.get('/me', async (req, res) => {
  const { rows } = await query(
    'SELECT id, email, nickname, locale, chips, created_at, last_login_at FROM users WHERE id = $1',
    [req.user.sub]
  );
  if (!rows[0]) return res.status(404).json({ error: 'not_found' });
  res.json({ user: rows[0] });
});

// PATCH /api/users/me
router.patch('/me', validate('updateProfile'), async (req, res) => {
  const { nickname, locale, current_password, new_password } = req.body;
  try {
    const fields = [];
    const values = [];
    let idx = 1;

    if (nickname !== undefined) { fields.push(`nickname = $${idx++}`); values.push(nickname); }
    if (locale !== undefined)   { fields.push(`locale = $${idx++}`);   values.push(locale); }

    if (new_password) {
      const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.sub]);
      const ok = await argon2.verify(rows[0].password_hash, current_password || '');
      if (!ok) return res.status(400).json({ error: 'invalid_current_password' });
      const hash = await argon2.hash(new_password, { type: argon2.argon2id });
      fields.push(`password_hash = $${idx++}`); values.push(hash);
    }

    if (fields.length === 0) return res.json({ ok: true });

    values.push(req.user.sub);
    const { rows } = await query(
      `UPDATE users SET ${fields.join(', ')} WHERE id = $${idx}
       RETURNING id, email, nickname, locale`,
      values
    );
    res.json({ user: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'nickname_taken' });
    console.error('[users.patch]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// DELETE /api/users/me  (soft delete + tüm oturumları kapat)
router.delete('/me', async (req, res) => {
  try {
    await query('UPDATE users SET is_active = FALSE WHERE id = $1', [req.user.sub]);
    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1', [req.user.sub]);
    clearAuthCookies(res);
    res.json({ ok: true });
  } catch (err) {
    console.error('[users.delete]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;