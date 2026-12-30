const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { z } = require('zod');
const { broadcast } = require('../ws');

const router = express.Router();
router.use(requireAuth);

const createSchema = z.object({
  name: z.string().trim().max(64).optional(),
  capacity: z.coerce.number().int().min(1).max(6),
  is_solo: z.boolean().optional(),
  start_chips: z.coerce.number().int().min(100).max(1000000).optional(),
  sb: z.coerce.number().int().min(1).max(10000).optional(),
  bb: z.coerce.number().int().min(2).max(20000).optional(),
  invitee_ids: z.array(z.string().uuid()).max(5).optional(),
});

// GET /api/tables
router.get('/', async (req, res) => {
  const me = req.user.sub;

  const myTable = await query(
    `SELECT t.id, t.name, t.status, t.capacity, t.is_solo, t.start_chips,
            t.sb, t.bb, t.owner_id, t.created_at
     FROM table_seats s
     JOIN poker_tables t ON t.id = s.table_id
     WHERE s.user_id = $1 AND t.status <> 'closed'
     LIMIT 1`,
    [me]
  );

  const invitations = await query(
    `SELECT ti.id, ti.table_id, t.name AS table_name, t.capacity, t.is_solo,
            t.start_chips, t.sb, t.bb, t.status AS table_status,
            u.nickname AS inviter_nickname, ti.created_at
     FROM table_invitations ti
     JOIN poker_tables t ON t.id = ti.table_id
     JOIN users u ON u.id = ti.inviter_id
     WHERE ti.invitee_id = $1 AND ti.status = 'pending'
       AND t.status IN ('open','playing')
     ORDER BY ti.created_at DESC`,
    [me]
  );

  const openTables = await query(
    `SELECT t.id, t.name, t.capacity, t.is_solo, t.start_chips,
            t.sb, t.bb, t.owner_id, u.nickname AS owner_nickname, t.created_at,
            (SELECT COUNT(*) FROM table_seats s WHERE s.table_id = t.id AND s.user_id IS NOT NULL)::int AS occupied,
            (SELECT COUNT(*) FROM table_invitations ti
              WHERE ti.table_id = t.id AND ti.status = 'pending')::int AS reserved
     FROM poker_tables t
     JOIN users u ON u.id = t.owner_id
     WHERE t.status = 'open' AND t.is_solo = FALSE
       AND NOT EXISTS (SELECT 1 FROM table_seats s WHERE s.table_id = t.id AND s.user_id = $1)
       AND NOT EXISTS (SELECT 1 FROM table_invitations ti
                       WHERE ti.table_id = t.id AND ti.invitee_id = $1 AND ti.status = 'pending')
     ORDER BY t.created_at DESC
     LIMIT 50`,
    [me]
  );

  res.json({
    myTable: myTable.rows[0] || null,
    invitations: invitations.rows,
    openTables: openTables.rows.map((t) => ({
      ...t,
      openSeats: Math.max(0, t.capacity - t.occupied - t.reserved),
    })),
  });
});

// POST /api/tables
router.post('/', async (req, res) => {
  const me = req.user.sub;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'validation_error' });
  const { name, capacity, is_solo, start_chips, sb, bb, invitee_ids } = parsed.data;

  if (is_solo && capacity !== 1) {
    return res.status(400).json({ error: 'solo_capacity_must_be_1' });
  }
  if (!is_solo && capacity < 2) {
    return res.status(400).json({ error: 'capacity_must_be_2_6' });
  }

  try {
    // Kullanıcı zaten bir masada mı?
    const existing = await query(
      `SELECT t.id, t.status FROM table_seats s JOIN poker_tables t ON t.id = s.table_id
       WHERE s.user_id = $1 LIMIT 1`,
      [me]
    );
    if (existing.rowCount > 0) {
      if (existing.rows[0].status !== 'closed') {
        return res.status(409).json({ error: 'already_in_a_table' });
      }
      await query('DELETE FROM table_seats WHERE user_id=$1 AND table_id=$2',
        [me, existing.rows[0].id]);
    }

    let finalName = name;
    if (!finalName) {
      const { rows: u } = await query('SELECT nickname FROM users WHERE id=$1', [me]);
      finalName = is_solo
        ? `${u[0].nickname} — Kasaya Karşı`
        : `${u[0].nickname} — ${capacity} kişilik`;
    }

    const startChips = start_chips || 1000;
    const finalSb = sb || Math.max(1, Math.floor(startChips / 100));
    const finalBb = bb || Math.max(finalSb * 2, Math.floor(startChips / 50));

    const t = await query(
      `INSERT INTO poker_tables (name, owner_id, capacity, original_capacity, is_solo, start_chips, sb, bb)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7)
       RETURNING id, name, capacity, is_solo, start_chips, sb, bb, owner_id, status, created_at`,
      [finalName, me, capacity, !!is_solo, startChips, finalSb, finalBb]
    );
    const table = t.rows[0];

    await query(
      `INSERT INTO table_seats (table_id, seat_no, user_id) VALUES ($1, 0, $2)`,
      [table.id, me]
    );

    if (is_solo) {
      await query(
        `INSERT INTO table_seats (table_id, seat_no, user_id, is_bot) VALUES ($1, 1, NULL, TRUE)`,
        [table.id]
      );
    } else if (Array.isArray(invitee_ids) && invitee_ids.length > 0) {
      for (const uid of invitee_ids) {
        if (uid === me) continue;
        const fr = await query(
          `SELECT 1 FROM friendships
           WHERE status='accepted'
             AND ((requester_id=$1 AND addressee_id=$2)
               OR (requester_id=$2 AND addressee_id=$1))`,
          [me, uid]
        );
        if (fr.rowCount === 0) continue;
        await query(
          `INSERT INTO table_invitations (table_id, inviter_id, invitee_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [table.id, me, uid]
        );
      }
    }

    broadcast('tables_changed', { reason: 'created', tableId: table.id });
    res.status(201).json({ table });
  } catch (err) {
    console.error('[tables.create]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/tables/invitation/action
router.post('/invitation/action', async (req, res) => {
  const me = req.user.sub;
  const parsed = z.object({
    id: z.string().uuid(),
    action: z.enum(['accept', 'reject']),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'validation_error' });
  const { id, action } = parsed.data;

  try {
    const inv = await query(
      `SELECT ti.id, ti.table_id, ti.invitee_id, t.status, t.capacity
       FROM table_invitations ti JOIN poker_tables t ON t.id = ti.table_id
       WHERE ti.id = $1 AND ti.invitee_id = $2 AND ti.status = 'pending'`,
      [id, me]
    );
    if (inv.rowCount === 0) return res.status(404).json({ error: 'not_found' });
    const tableId = inv.rows[0].table_id;

    if (action === 'reject') {
      await query(`UPDATE table_invitations SET status='rejected' WHERE id=$1`, [id]);
      await query(
        `UPDATE poker_tables SET capacity = GREATEST(1, capacity - 1) WHERE id=$1`,
        [tableId]
      );
      broadcast('tables_changed', { reason: 'invitation_rejected', tableId });
      return res.json({ ok: true });
    }

    // accept
    const existingSeat = await query(
      `SELECT t.id, t.status FROM table_seats s JOIN poker_tables t ON t.id = s.table_id
       WHERE s.user_id = $1 LIMIT 1`,
      [me]
    );
    if (existingSeat.rowCount > 0) {
      if (existingSeat.rows[0].status !== 'closed') {
        return res.status(409).json({ error: 'already_in_a_table' });
      }
      await query('DELETE FROM table_seats WHERE user_id=$1 AND table_id=$2',
        [me, existingSeat.rows[0].id]);
    }

    const seats = await query(
      `SELECT seat_no FROM table_seats WHERE table_id=$1 ORDER BY seat_no`,
      [tableId]
    );
    const used = new Set(seats.rows.map((r) => r.seat_no));
    let freeSeat = null;
    for (let i = 0; i < 6; i++) {
      if (!used.has(i)) { freeSeat = i; break; }
    }
    if (freeSeat === null) {
      await query(`UPDATE table_invitations SET status='rejected' WHERE id=$1`, [id]);
      return res.status(409).json({ error: 'table_full' });
    }

    await query(
      `INSERT INTO table_seats (table_id, seat_no, user_id) VALUES ($1, $2, $3)`,
      [tableId, freeSeat, me]
    );
    await query(`UPDATE table_invitations SET status='accepted' WHERE id=$1`, [id]);
    broadcast('tables_changed', { reason: 'invitation_accepted', tableId });
    res.json({ ok: true, table_id: tableId });
  } catch (err) {
    console.error('[tables.invitation.action]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/tables/:id/join — açık masaya katıl
router.post('/:id/join', async (req, res) => {
  const me = req.user.sub;
  const tableId = req.params.id;

  try {
    const t = await query(
      `SELECT id, capacity, is_solo, status FROM poker_tables WHERE id=$1`,
      [tableId]
    );
    if (t.rowCount === 0) return res.status(404).json({ error: 'not_found' });
    if (t.rows[0].is_solo) return res.status(400).json({ error: 'solo_cannot_join' });
    if (t.rows[0].status !== 'open') return res.status(409).json({ error: 'table_not_open' });

    const existingSeat = await query(
      `SELECT t.id, t.status FROM table_seats s JOIN poker_tables t ON t.id = s.table_id
       WHERE s.user_id = $1 LIMIT 1`,
      [me]
    );
    if (existingSeat.rowCount > 0) {
      if (existingSeat.rows[0].status !== 'closed') {
        return res.status(409).json({ error: 'already_in_a_table' });
      }
      await query('DELETE FROM table_seats WHERE user_id=$1 AND table_id=$2',
        [me, existingSeat.rows[0].id]);
    }

    const seats = await query(
      `SELECT seat_no FROM table_seats WHERE table_id=$1 ORDER BY seat_no`,
      [tableId]
    );
    const used = new Set(seats.rows.map((r) => r.seat_no));
    const pending = await query(
      `SELECT COUNT(*)::int AS n FROM table_invitations
       WHERE table_id=$1 AND status='pending'`,
      [tableId]
    );
    const occupied = seats.rowCount;
    const reserved = pending.rows[0].n;
    if (occupied + reserved >= t.rows[0].capacity) {
      return res.status(409).json({ error: 'table_full' });
    }

    let freeSeat = null;
    for (let i = 0; i < 6; i++) {
      if (!used.has(i)) { freeSeat = i; break; }
    }
    if (freeSeat === null) return res.status(409).json({ error: 'table_full' });

    await query(
      `INSERT INTO table_seats (table_id, seat_no, user_id) VALUES ($1, $2, $3)`,
      [tableId, freeSeat, me]
    );
    broadcast('tables_changed', { reason: 'joined', tableId });
    res.json({ ok: true, table_id: tableId });
  } catch (err) {
    console.error('[tables.join]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// GET /api/tables/:id — masa detay
router.get('/:id', async (req, res) => {
  const me = req.user.sub;
  const tableId = req.params.id;

  const t = await query(
    `SELECT t.id, t.name, t.capacity, t.original_capacity, t.is_solo, t.start_chips,
            t.sb, t.bb, t.status, t.owner_id, t.created_at, u.nickname AS owner_nickname
     FROM poker_tables t JOIN users u ON u.id = t.owner_id
     WHERE t.id=$1`,
    [tableId]
  );
  if (t.rowCount === 0) return res.status(404).json({ error: 'not_found' });

  const seats = await query(
    `SELECT s.seat_no, s.is_bot, u.id AS user_id, u.nickname, u.email
     FROM table_seats s
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.table_id=$1
     ORDER BY s.seat_no`,
    [tableId]
  );

  const pendingInv = await query(
    `SELECT ti.id, ti.invitee_id, u.nickname, u.email
     FROM table_invitations ti JOIN users u ON u.id = ti.invitee_id
     WHERE ti.table_id=$1 AND ti.status='pending'`,
    [tableId]
  );

  const mySeat = seats.rows.find((s) => s.user_id === me) || null;
  const isOwner = t.rows[0].owner_id === me;

  res.json({
    table: t.rows[0],
    seats: seats.rows,
    pendingInvitations: pendingInv.rows,
    mySeat,
    isOwner,
  });
});

// POST /api/tables/:id/start — oyunu başlat (sadece sahip, tüm koltuklar doluysa)
router.post('/:id/start', async (req, res) => {
  const me = req.user.sub;
  const tableId = req.params.id;
  try {
    const t = await query(
      'SELECT id, owner_id, capacity, status FROM poker_tables WHERE id=$1',
      [tableId]
    );
    if (t.rowCount === 0) return res.status(404).json({ error: 'not_found' });
    if (t.rows[0].owner_id !== me) return res.status(403).json({ error: 'forbidden' });
    if (t.rows[0].status !== 'open') return res.status(409).json({ error: 'table_not_open' });

    // Tüm koltuklar dolu mu? (bot dahil)
    const seats = await query(
      'SELECT COUNT(*)::int AS n FROM table_seats WHERE table_id=$1',
      [tableId]
    );
    if (seats.rows[0].n < t.rows[0].capacity) {
      return res.status(409).json({ error: 'table_not_full' });
    }

    const manager = require('../game/manager');
    await manager.initGame(tableId);
    await query('UPDATE poker_tables SET status=$1 WHERE id=$2', ['playing', tableId]);
    await manager.startHand(tableId);

    broadcast('tables_changed', { reason: 'started', tableId });
    res.json({ ok: true });
  } catch (err) {
    console.error('[tables.start]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// DELETE /api/tables/:id — oyunu bitir / masayı kapat (sahip)
router.delete('/:id', async (req, res) => {
  const me = req.user.sub;
  try {
    const t = await query(
      `SELECT id FROM poker_tables WHERE id=$1 AND owner_id=$2 AND status <> 'closed'`,
      [req.params.id, me]
    );
    if (t.rowCount === 0) return res.status(403).json({ error: 'forbidden' });

    try {
      const manager = require('../game/manager');
      await manager.closeGame(req.params.id);
    } catch (e) {
      console.error('[tables.delete] closeGame', e);
    }

    await query('DELETE FROM table_seats WHERE table_id=$1', [req.params.id]);
    await query(
      `UPDATE poker_tables SET status='closed', closed_at=NOW() WHERE id=$1`,
      [req.params.id]
    );
    broadcast('tables_changed', { reason: 'closed', tableId: req.params.id });
    res.json({ ok: true });
  } catch (err) {
    console.error('[tables.delete]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/tables/:id/leave — üye ayrılır
router.post('/:id/leave', async (req, res) => {
  const me = req.user.sub;
  const tableId = req.params.id;
  try {
    const t = await query('SELECT owner_id, status FROM poker_tables WHERE id=$1', [tableId]);
    if (t.rowCount === 0) return res.status(404).json({ error: 'not_found' });

    // Oyun sırasında ayrılma → motoru bilgilendir
    if (t.rows[0].status === 'playing') {
      try {
        const manager = require('../game/manager');
        await manager.handleLeave(tableId, me);
      } catch (e) {
        console.error('[tables.leave] handleLeave', e);
      }
    }

    if (t.rows[0].owner_id === me) {
      try {
        const manager = require('../game/manager');
        await manager.closeGame(tableId);
      } catch (e) {
        console.error('[tables.leave] closeGame', e);
      }
      await query('DELETE FROM table_seats WHERE table_id=$1', [tableId]);
      await query(
        `UPDATE poker_tables SET status='closed', closed_at=NOW() WHERE id=$1`,
        [tableId]
      );
    } else {
      await query('DELETE FROM table_seats WHERE table_id=$1 AND user_id=$2', [tableId, me]);
    }
    broadcast('tables_changed', { reason: 'left', tableId });
    res.json({ ok: true });
  } catch (err) {
    console.error('[tables.leave]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;