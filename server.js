require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const friendRoutes = require('./routes/friends');
const groupRoutes = require('./routes/groups');
const { apiLimiter, authLimiter } = require('./middleware/rateLimit');

const http = require('http');
const { initWs } = require('./ws');
const tableRoutes = require('./routes/tables');

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  },
  crossOriginResourcePolicy: { policy: 'same-origin' },
}));

app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

// CSRF: custom header zorunlu (SameSite=Strict cookie'ye ek katman)
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.get('X-Requested-With') !== 'fetch') {
    return res.status(403).json({ error: 'csrf' });
  }
  return next();
});

app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/friends', friendRoutes);
app.use('/api/groups', groupRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

app.use('/api/tables', tableRoutes);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[server]', err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'server_error' });
});

const PORT = Number(process.env.PORT) || 4000;
const server = http.createServer(app);
initWs(server);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[server] listening on 127.0.0.1:${PORT}`);
});