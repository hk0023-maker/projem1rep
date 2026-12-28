const jwt = require('jsonwebtoken');

function signAccess(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, nickname: user.nickname, locale: user.locale },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );
}

function signRefresh(payload) {
  return jwt.sign(payload, process.env.JWT_REFRESH_SECRET, { expiresIn: '30d' });
}

function verifyRefresh(token) {
  return jwt.verify(token, process.env.JWT_REFRESH_SECRET);
}

function requireAuth(req, res, next) {
  const token = req.cookies?.access_token;
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: 'unauthorized' });
  }
}

function setAuthCookies(res, accessToken, refreshToken, remember) {
  const base = {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === 'true',
    sameSite: 'strict',
    path: '/',
  };
  res.cookie('access_token', accessToken, { ...base, maxAge: 15 * 60 * 1000 });
  res.cookie('refresh_token', refreshToken, remember
    ? { ...base, maxAge: 30 * 24 * 60 * 60 * 1000 }
    : { ...base }); // session cookie
}

function clearAuthCookies(res) {
  const base = { path: '/' };
  res.clearCookie('access_token', base);
  res.clearCookie('refresh_token', base);
}

module.exports = {
  signAccess, signRefresh, verifyRefresh,
  requireAuth, setAuthCookies, clearAuthCookies,
};