const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const cookie = require('cookie');

let wss = null;
const clients = new Map(); // ws -> userId

function initWs(server) {
  wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/api/ws')) {
      socket.destroy();
      return;
    }
    try {
      const cookies = cookie.parse(req.headers.cookie || '');
      const token = cookies.access_token;
      if (!token) throw new Error('no token');
      const user = jwt.verify(token, process.env.JWT_SECRET);
      req.user = user;
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.user = user;
        clients.set(ws, user.sub);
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

function broadcast(type, payload) {
  const msg = JSON.stringify({ type, ...payload });
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

function getOnlineUserIds() {
  return new Set(clients.values());
}

module.exports = { initWs, broadcast, getOnlineUserIds };
