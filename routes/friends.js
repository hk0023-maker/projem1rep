const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();
router.use(requireAuth);

// GET /api/friends  → arkadaş listesi + gelen/giden istekler
router.get('/', async (req, res) => {
  const me = req.user.sub;

  const friends = await query(
    `SELECT u.id, u.nickname, u.email
     FROM friendships f
     JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
     WHERE f.status = 'accepted' AND (f.requester_id = $1 OR f.addressee_id = $1)`,
    [me]
  );
  const incoming = await query(
    `SELECT f.id, u.id AS user_id, u.nickname, u.email, f.created_at
     FROM friendships f JOIN users u ON u.id = f.requester_id
     WHERE f.addressee_id = $1 AND f.status = 'pending'
     ORDER BY f.created_at DESC`,
    [me]
  );
  const outgoing = await query(
    `SELECT f.id, u.id AS user_id, u.nickname, u.email, f.created_at
     FROM friendships f JOIN users u ON u.id = f.addressee_id
     WHERE f.requester_id = $1 AND f.status = 'pending'
     ORDER BY f.created_at DESC`,
    [me]
  );

  res.json({
    friends: friends.rows,
    incoming: incoming.rows,
    outgoing: outgoing.rows,
  });
});

// POST /api/friends/request  { identifier: email veya nickname }
router.post('/request', validate('friendRequest'), async (req, res) => {
  const me = req.user.sub;
  const { identifier } = req.body;
  try {
    const { rows } = await query(
      'SELECT id, nickname, email FROM users WHERE (email = $1 OR nickname = $1) AND is_active = TRUE',
      [identifier]
    );
    const target = rows[0];
    if (!target) return res.status(404).json({ error: 'user_not_found' });
    if (target.id === me) return res.status(400).json({ error: 'cannot_friend_self' });

    // mevcut kayıt var mı?
    const existing = await query(
      `SELECT id, status, requester_id FROM friendships
       WHERE (requester_id = $1 AND addressee_id = $2)
          OR (requester_id = $2 AND addressee_id = $1)`,
      [me, target.id]
    );
    const row = existing.rows[0];

    if (row) {
      if (row.status === 'accepted') return res.status(409).json({ error: 'already_friends' });
      if (row.status === 'pending') {
        if (row.requester_id === me) return res.status(409).json({ error: 'already_requested' });
        // karşı taraf bana istek atmış → otomatik kabul
        await query(`UPDATE friendships SET status='accepted' WHERE id=$1`, [row.id]);
        return res.json({ ok: true, auto_accepted: true });
      }
      // rejected → yeniden istek
      await query(
        `UPDATE friendships SET status='pending', requester_id=$1, addressee_id=$2 WHERE id=$3`,
        [me, target.id, row.id]
      );
      return res.json({ ok: true });
    }

    const ins = await query(
      `INSERT INTO friendships (requester_id, addressee_id) VALUES ($1, $2) RETURNING id`,
      [me, target.id]
    );
    res.json({ ok: true, id: ins.rows[0].id });
  } catch (err) {
    console.error('[friend.request]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/friends/action  { id, action: 'accept'|'reject' }
router.post('/action', validate('friendAction'), async (req, res) => {
  const me = req.user.sub;
  const { id, action } = req.body;
  const newStatus = action === 'accept' ? 'accepted' : 'rejected';
  try {
    const { rowCount } = await query(
      `UPDATE friendships SET status=$1
       WHERE id=$2 AND addressee_id=$3 AND status='pending'`,
      [newStatus, id, me]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[friend.action]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// DELETE /api/friends/:userId  → arkadaşlığı sonlandır
router.delete('/:userId', async (req, res) => {
  const me = req.user.sub;
  const other = req.params.userId;
  try {
    await query(
      `DELETE FROM friendships
       WHERE status='accepted'
         AND ((requester_id=$1 AND addressee_id=$2)
           OR (requester_id=$2 AND addressee_id=$1))`,
      [me, other]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[friend.delete]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;