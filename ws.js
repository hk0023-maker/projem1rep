const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const cookie = require('cookie');

let wss = null;
const clients = new Map(); // ws -> { userId, tableId }

function initWs(server) {
  wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/api/ws')) { socket.destroy(); return; }
    try {
      const cookies = cookie.parse(req.headers.cookie || '');
      const token = cookies.access_token;
      if (!token) throw new Error('no token');
      const user = jwt.verify(token, process.env.JWT_SECRET);
      req.user = user;
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.user = user;
        clients.set(ws, { userId: user.sub, tableId: null });
        ws.on('message', (data) => onMessage(ws, data));
        ws.on('close', () => clients.delete(ws));
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'hello', userId: ws.user.sub }));
    broadcast('tables_changed', { reason: 'online_changed' });
  });
}

async function onMessage(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  const ctx = clients.get(ws);
  if (!ctx) return;
  const manager = require('./game/manager');

  if (msg.type === 'join_game') {
    const tableId = msg.tableId;
    const g = manager.getGame(tableId);
    if (!g) return ws.send(JSON.stringify({ type: 'error', error: 'game_not_found' }));
    ctx.tableId = tableId;
    const s = manager.sanitizeState(g.state, ctx.userId);
    ws.send(JSON.stringify({ type: 'game_state', tableId, state: s, forUserId: ctx.userId }));
    return;
  }

  if (msg.type === 'action') {
    const tableId = msg.tableId || ctx.tableId;
    if (!tableId) return;
    const result = await manager.handleAction(tableId, ctx.userId, msg.action, msg.raiseTo);
    if (result.error) {
      ws.send(JSON.stringify({ type: 'error', error: result.error }));
    }
    return;
  }

  if (msg.type === 'start_hand') {
    const tableId = msg.tableId || ctx.tableId;
    if (!tableId) return;
    const g = manager.getGame(tableId);
    if (!g) return;
    const state = g.state;
    const nextDealerIdx = (state.dealerIdx + 1) % state.players.length;
    const nextDealer = state.players[nextDealerIdx];
    const isFirstHand = state.handNo <= 1;
    const allowed = isFirstHand
      ? state.ownerId === ctx.userId
      : (nextDealer && nextDealer.userId === ctx.userId);
    if (!allowed) {
      return ws.send(JSON.stringify({ type: 'error', error: 'forbidden' }));
    }
    await manager.startHand(tableId);
    return;
  }

  if (msg.type === 'leave_game') {
    const tableId = msg.tableId || ctx.tableId;
    if (!tableId) return;
    await manager.handleLeave(tableId, ctx.userId);
    ctx.tableId = null;
    return;
  }
}

function broadcast(type, payload) {
  const msg = JSON.stringify({ type, ...payload });
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

function sendToUser(userId, type, payload) {
  const msg = JSON.stringify({ type, ...payload });
  for (const [ws, ctx] of clients.entries()) {
    if (ctx.userId === userId && ws.readyState === 1) ws.send(msg);
  }
}

function getOnlineUserIds() {
  return new Set([...clients.values()].map((c) => c.userId));
}

module.exports = { initWs, broadcast, sendToUser, getOnlineUserIds };