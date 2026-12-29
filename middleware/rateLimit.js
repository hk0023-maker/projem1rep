const rateLimit = require('express-rate-limit');

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,                       // 10 → 50 (test/geliştirme için)
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests' },
  // Başarılı kayıt/giriş isteklerini sayma (sadece hatalıları say)
  skipSuccessfulRequests: true,
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,                      // 120 → 300
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests' },
});

module.exports = { authLimiter, apiLimiter };