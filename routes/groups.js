const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();
router.use(requireAuth);

// GET /api/groups  → üye olduğum gruplar + bana gelen davetler
router.get('/', async (req, res) => {
  const me = req.user.sub;
  const groups = await query(
    `SELECT g.id, g.name, g.owner_id, gm.role, g.created_at,
            (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS member_count
     FROM groups g
     JOIN group_members gm ON gm.group_id = g.id
     WHERE gm.user_id = $1
     ORDER BY g.created_at DESC`,
    [me]
  );
  const invitations = await query(
    `SELECT gi.id, gi.group_id, g.name AS group_name,
            u.nickname AS inviter_nickname, gi.created_at
     FROM group_invitations gi
     JOIN groups g ON g.id = gi.group_id
     JOIN users u ON u.id = gi.inviter_id
     WHERE gi.invitee_id = $1 AND gi.status = 'pending'
     ORDER BY gi.created_at DESC`,
    [me]
  );
  res.json({ groups: groups.rows, invitations: invitations.rows });
});

// POST /api/groups  { name }
router.post('/', validate('groupCreate'), async (req, res) => {
  const me = req.user.sub;
  const { name } = req.body;
  try {
    const g = await query(
      'INSERT INTO groups (name, owner_id) VALUES ($1, $2) RETURNING id, name, created_at',
      [name, me]
    );
    await query(
      `INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [g.rows[0].id, me]
    );
    res.status(201).json({ group: g.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'group_name_taken' });
    console.error('[groups.create]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// GET /api/groups/:id  → detay + üyeler
router.get('/:id', async (req, res) => {
  const me = req.user.sub;
  const groupId = req.params.id;
  const member = await query(
    'SELECT role FROM group_members WHERE group_id=$1 AND user_id=$2',
    [groupId, me]
  );
  if (member.rowCount === 0) return res.status(403).json({ error: 'forbidden' });

  const group = await query('SELECT id, name, owner_id, created_at FROM groups WHERE id=$1', [groupId]);
  if (group.rowCount === 0) return res.status(404).json({ error: 'not_found' });

  const members = await query(
    `SELECT u.id, u.nickname, u.email, gm.role, gm.joined_at
     FROM group_members gm JOIN users u ON u.id = gm.user_id
     WHERE gm.group_id = $1
     ORDER BY (gm.role='owner') DESC, u.nickname`,
    [groupId]
  );
  res.json({ group: group.rows[0], members: members.rows, my_role: member.rows[0].role });
});

// POST /api/groups/invite  { group_id, invitee_id }
router.post('/invite', validate('groupInvite'), async (req, res) => {
  const me = req.user.sub;
  const { group_id, invitee_id } = req.body;
  try {
    // ben owner mıyım?
    const owner = await query(
      `SELECT 1 FROM groups WHERE id=$1 AND owner_id=$2`,
      [group_id, me]
    );
    if (owner.rowCount === 0) return res.status(403).json({ error: 'forbidden' });

    // davet edilen benim arkadaşım mı?
    const friendship = await query(
      `SELECT 1 FROM friendships
       WHERE status='accepted'
         AND ((requester_id=$1 AND addressee_id=$2)
           OR (requester_id=$2 AND addressee_id=$1))`,
      [me, invitee_id]
    );
    if (friendship.rowCount === 0) return res.status(400).json({ error: 'not_friends' });

    // zaten üye mi?
    const member = await query(
      'SELECT 1 FROM group_members WHERE group_id=$1 AND user_id=$2',
      [group_id, invitee_id]
    );
    if (member.rowCount > 0) return res.status(409).json({ error: 'already_member' });

    await query(
      `INSERT INTO group_invitations (group_id, inviter_id, invitee_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (group_id, invitee_id)
       DO UPDATE SET status='pending', inviter_id=$2, updated_at=NOW()`,
      [group_id, me, invitee_id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[groups.invite]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// POST /api/groups/invitation/action  { id, action: 'accept'|'reject' }
router.post('/invitation/action', validate('groupAction'), async (req, res) => {
  const me = req.user.sub;
  const { id, action } = req.body;
  try {
    const inv = await query(
      `SELECT group_id FROM group_invitations WHERE id=$1 AND invitee_id=$2 AND status='pending'`,
      [id, me]
    );
    if (inv.rowCount === 0) return res.status(404).json({ error: 'not_found' });
    const groupId = inv.rows[0].group_id;

    if (action === 'accept') {
      await query(
        `INSERT INTO group_members (group_id, user_id, role)
         VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING`,
        [groupId, me]
      );
    }
    await query(`UPDATE group_invitations SET status=$1 WHERE id=$2`,
      [action === 'accept' ? 'accepted' : 'rejected', id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[groups.invitation.action]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// DELETE /api/groups/:id  → owner grubu siler
router.delete('/:id', async (req, res) => {
  const me = req.user.sub;
  const { rowCount } = await query(
    'DELETE FROM groups WHERE id=$1 AND owner_id=$2',
    [req.params.id, me]
  );
  if (rowCount === 0) return res.status(403).json({ error: 'forbidden' });
  res.json({ ok: true });
});

// POST /api/groups/:id/leave  → üye gruptan ayrılır
router.post('/:id/leave', async (req, res) => {
  const me = req.user.sub;
  const { rowCount } = await query(
    `DELETE FROM group_members
     WHERE group_id=$1 AND user_id=$2 AND role='member'`,
    [req.params.id, me]
  );
  if (rowCount === 0) return res.status(403).json({ error: 'forbidden' });
  res