const express = require('express');
const argon2 = require('argon2');
const { query } = require('../db');
const { requireAuth, clearAuthCookies } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();
router.use(requireAuth);

async function fetchMe(userId) {
  const { rows } = await query(
    `SELECT u.id, u.email, u.nickname, u.locale, u.chips, u.created_at, u.last_login_at,
            u.avatar_id,
            a.file_path   AS avatar_path,
            a.name        AS avatar_name,
            a.category    AS avatar_category,
            a.subcategory AS avatar_subcategory
     FROM users u
     LEFT JOIN avatar_repo a ON a.id = u.avatar_id
     WHERE u.id = $1`,
    [userId]
  );
  if (!rows[0]) return null;
  const u = rows[0];
  return {
    id: u.id,
    email: u.email,
    nickname: u.nickname,
    locale: u.locale,
    chips: u.chips,
    created_at: u.created_at,
    last_login_at: u.last_login_at,
    avatar: u.avatar_id ? {
      id: u.avatar_id,
      path: u.avatar_path,
      name: u.avatar_name,
      category: u.avatar_category,
      subcategory: u.avatar_subcategory,
    } : null,
  };
}

// GET /api/users/me
router.get('/me', async (req, res) => {
  try {
    const user = await fetchMe(req.user.sub);
    if (!user) return res.status(404).json({ error: 'not_found' });
    res.json({ user });
  } catch (err) {
    console.error('[users.get]', err);
    res.status(500).json({ error: 'server_error' });
  }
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

    if (fields.length === 0) {
      // Değişiklik yok; yine de güncel user (avatar dahil) dön
      const user = await fetchMe(req.user.sub);
      return res.json({ ok: true, user });
    }

    values.push(req.user.sub);
    await query(
      `UPDATE users SET ${fields.join(', ')} WHERE id = $${idx}`,
      values
    );

    const user = await fetchMe(req.user.sub);
    res.json({ ok: true, user });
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