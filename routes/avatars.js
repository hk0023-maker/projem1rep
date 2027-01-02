const express = require('express');
const { query } = require('../db');
const { authRequired } = require('../middleware/auth');

const router = express.Router();

// GET /api/avatars?category=&subcategory=&q=&page=&limit=
router.get('/', authRequired, async (req, res) => {
  try {
    const { category, subcategory, q } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
    const offset = (page - 1) * limit;

    const where = [];
    const params = [];
    if (category) { params.push(category); where.push(`category = $${params.length}`); }
    if (subcategory) { params.push(subcategory); where.push(`subcategory = $${params.length}`); }
    if (q) { params.push(`%${q}%`); where.push(`(name ILIKE $${params.length} OR slug ILIKE $${params.length})`); }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const countRes = await query(`SELECT COUNT(*)::int AS n FROM avatar_repo ${whereSql}`, params);
    const listRes = await query(
      `SELECT id, slug, category, subcategory, name, file_path, sort_order
       FROM avatar_repo ${whereSql}
       ORDER BY sort_order ASC, id ASC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    res.json({
      total: countRes.rows[0].n,
      page,
      limit,
      items: listRes.rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        category: r.category,
        subcategory: r.subcategory,
        name: r.name,
        path: r.file_path,
      })),
    });
  } catch (err) {
    console.error('[avatars list]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// GET /api/avatars/categories
router.get('/categories', authRequired, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT category, subcategory, COUNT(*)::int AS count
       FROM avatar_repo
       GROUP BY category, subcategory
       ORDER BY category, subcategory`
    );
    const cats = {};
    for (const r of rows) {
      if (!cats[r.category]) cats[r.category] = [];
      cats[r.category].push({ subcategory: r.subcategory, count: r.count });
    }
    res.json({ categories: cats });
  } catch (err) {
    console.error('[avatars categories]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// PATCH /api/avatars/me  { avatarId } veya { avatarId: null }
router.patch('/me', authRequired, async (req, res) => {
  try {
    const { avatarId } = req.body || {};
    if (avatarId === null || avatarId === undefined) {
      await query('UPDATE users SET avatar_id = NULL WHERE id = $1', [req.user.sub]);
      return res.json({ ok: true, avatar: null });
    }
    const id = Number(avatarId);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid_avatar' });
    }
    const found = await query('SELECT id, file_path, name, category, subcategory FROM avatar_repo WHERE id = $1', [id]);
    if (found.rows.length === 0) {
      return res.status(404).json({ error: 'avatar_not_found' });
    }
    await query('UPDATE users SET avatar_id = $1 WHERE id = $2', [id, req.user.sub]);
    const a = found.rows[0];
    res.json({
      ok: true,
      avatar: { id: a.id, name: a.name, category: a.category, subcategory: a.subcategory, path: a.file_path },
    });
  } catch (err) {
    console.error('[avatars patch me]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;