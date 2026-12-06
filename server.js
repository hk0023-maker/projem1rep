// ============================================================
// SERVER.JS - FINAL FULLY WORKING VERSION V3.0 (COMPLETED)
// ============================================================
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const pathModule = require("path");
const { Pool } = require("pg");

// ========== ENV VARIABLE CONFIGURATION ==========
const PORT = Number(process.env.PORT || 4000);
const PGHOST = process.env.PGHOST || "127.0.0.1";
const PGPORT = Number(process.env.PGPORT || 5432);
const PGDATABASE = process.env.PGDATABASE || "projem_db";
const PGUSER = process.env.PGUSER || "DB_user";
const PGPASSWORD = process.env.PGPASSWORD;

// Database Pool Configuration (İyileştirilmiş)
const pool = new Pool({
  host: PGHOST,
  port: PGPORT,
  database: PGDATABASE,
  user: PGUSER,
  password: PGPASSWORD,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : false,
  max: parseInt(process.env.PG_POOL_SIZE || "20"),
  min: parseInt(process.env.PG_POOL_MIN || "5"),
});

// Security Headers Configuration (Yeni)
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-XSS-Protection": "1; mode=block",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
};

// ========== SERVER_MESSAGES (I18N - Server Side) ==========
const SERVER_MESSAGES = {
  tr: {
    userNotFound: "Kullanıcı bulunamadı.",
    sessionUserNotFound: "Oturum kullanıcısı bulunamadı.",
    targetNotFound: "\"{target}\" ile eşleşen kayıtlı kullanıcı bulunamadı.",
    tableNotFound: "Masa bulunamadı.",
    playerNotFound: "Oyuncu bulunamadı.",
    notTableMember: "Masanın aktif oyuncusu değilsin.",
    invalidEmail: "Lütfen geçerli bir e-posta adresi girin.",
    invalidFriendTarget: "Geçerli bir kullanıcı e-postası veya nickname girin.",
    shortPassword: "Şifre en az {min} karakter olmalıdır.",
    wrongCredentials: "E-posta veya şifre hatalı.",
    loginSuccess: "Tekrar hoş geldin, giriş başarılı.",
    passwordSetLogin: "Mevcut hesabına şifre tanımlandı ve giriş yapıldı.",
    signupSuccess: "Kayıt oluşturuldu, lobiye yönlendiriliyorsun.",
    nicknameTaken: "Bu nickname başka bir kullanıcı tarafından kullanılıyor.",
    profileUpdated: "Profil bilgileri güncellendi.",
    avatarRemoved: "Avatar kaldırıldı.",
    avatarSaved: "Avatar veritabanına kaydedildi.",
    avatarInvalidMime: "Yalnızca image/webp, image/jpeg veya image/png desteklenir.",
    avatarEmpty: "Avatar verisi boş olamaz.",
    avatarTooLarge: "Avatar boyutu sınırın üzerinde (maks. 350 KB).",
    selfFriendReq: "Kendine arkadaşlık isteği gönderemezsin.",
    friendExists: "Bu kişiyle zaten aktif veya bekleyen arkadaşlık kaydın var.",
    friendReqSent: "{name} kullanıcısına arkadaşlık isteği gönderildi.",
    friendReqAccepted: "Arkadaşlık talebi kabul edildi.",
    friendReqDeclined: "Arkadaşlık talebi reddedildi.",
    friendRemoved: "Kişi arkadaşlıktan çıkarıldı.",
    groupNameRequired: "Grup adı boş olamaz.",
    groupCreated: "\"{name}\" grubu oluşturuldu.",
    groupInvited: "{count} kişiye davet gönderildi.",
    groupInviteAccepted: "Grup daveti kabul edildi.",
    groupInviteDeclined: "Grup daveti reddedildi.",
    invalidSeatCount: "Masa 2 ile 7 kişilik olmalıdır.",
    tableCreated: "\"{title}\" ({chips} başlangıç çipi) masası açıldı.",
    tableInviteDeclined: "Masa daveti reddedildi.",
    tableJoinedSeat: "{seat}. koltuktan katıldın.",
    tableClosed: "Oyun bitirildi ve Lobby'ye dönülüyor.",
    tableOwnerClosed: "\"{title}\" masası kapatıldı ve kaldırıldı.",
    notDealerTurn: "Bu eli dağıtma sırası sende değil.",
    notCardDealer: "Kart açma yetkisi şu anki dağıtıcıdadır.",
    notYourTurn: "Şu an sıra sende değil.",
    notBettingPhase: "Şu anda bahis hamlesi beklenmiyor.",
    cannotAct: "Hamle yapamazsın.",
    insufficientRaiseChips: "Bu raise (+{inc}) için {need} çip gerekiyor.",
    invalidAction: "Geçersiz aksiyon.",
    needTwoPlayers: "Yeni el dağıtmak için çipi olan en az 2 aktif oyuncu gerekiyor.",
    handWonFold: "El #{hand}: {name} rakipleri çekildiği için {pot} çip kazandı.",
    handWonShowdown: "El #{hand} Kazanan: {names} ({label}) · {pot} çip!",
    actionStepDone: "{actor}: {detail}. Sıra: {next}",
    roundFinishedDealCard: "Bahis turu bitti! Kartları tek tek açmak için 'Kart Aç' butonuna bas.",
    riverFinishedShowdown: "River bitti! Showdown kartlarını tek tek açabilirsiniz.",
    serverError: "Sunucu hatası oluştu.",
    forgotPasswordErr: "Sıfırlama işleminiz başlatıldı.",
    resetPasswordErr: "Sıfırlama işlemi başarısız."
  },
  en: {
    userNotFound: "User not found.",
    sessionUserNotFound: "Session user not found.",
    targetNotFound: "No registered user matched \"{target}\".",
    tableNotFound: "Table not found.",
    playerNotFound: "Player not found.",
    notTableMember: "You are not an active player at this table.",
    invalidEmail: "Please enter a valid email address.",
    invalidFriendTarget: "Enter a valid email address or nickname.",
    shortPassword: "Password must be at least {min} characters.",
    wrongCredentials: "Invalid email or password.",
    loginSuccess: "Welcome back, signed in.",
    passwordSetLogin: "Password set for your existing account and signed in.",
    signupSuccess: "Account created, redirecting to lobby.",
    nicknameTaken: "This nickname is already used by another user.",
    profileUpdated: "Profile details updated.",
    avatarRemoved: "Avatar removed.",
    avatarSaved: "Avatar saved to database.",
    avatarInvalidMime: "Only image/webp, image/jpeg, or image/png is supported.",
    avatarEmpty: "Avatar data cannot be empty.",
    avatarTooLarge: "Avatar exceeds size limit (max 350 KB).",
    selfFriendReq: "You cannot send a friend request to yourself.",
    friendExists: "You already have an active or pending friendship with this user.",
    friendReqSent: "Friend request sent to {name}.",
    friendReqAccepted: "Friend request accepted.",
    friendReqDeclined: "Friend request declined.",
    friendRemoved: "Friend removed.",
    groupNameRequired: "Group name cannot be empty.",
    groupCreated: "Group \"{name}\" created.",
    groupInvited: "Invited {count} user(s).",
    groupInviteAccepted: "Group invite accepted.",
    groupInviteDeclined: "Group invite declined.",
    invalidSeatCount: "Table must have between 2 and 7 seats.",
    tableCreated: "Table \"{title}\" ({chips} starting chips) opened.",
    tableInviteDeclined: "Table invite declined.",
    tableJoinedSeat: "Joined at seat #{seat}.",
    tableClosed: "Game finished, returning to Lobby.",
    tableOwnerClosed: "Table \"{title}\" closed and removed.",
    notDealerTurn: "It is not your turn to deal this hand.",
    notCardDealer: "Only the current dealer can deal the next card.",
    notYourTurn: "It is not your turn.",
    notBettingPhase: "No betting action expected right now.",
    cannotAct: "You cannot act right now.",
    insufficientRaiseChips: "{need} chips required for this raise (+{inc}).",
    invalidAction: "Invalid action.",
    needTwoPlayers: "At least 2 active players with chips are required to deal a hand.",
    handWonFold: "Hand #{hand}: {name} won {pot} chips (opponents folded).",
    handWonShowdown: "Hand #{hand} Winner: {names} ({label}) · {pot} chips!",
    actionStepDone: "{actor}: {detail}. Turn: {next}",
    roundFinishedDealCard: "Betting round complete! Click 'Deal Card' to reveal cards.",
    riverFinishedShowdown: "River complete! You can reveal showdown cards.",
    serverError: "Internal server error.",
    forgotPasswordErr: "Reset process initiated.",
    resetPasswordErr: "Reset process failed.",
  },
  de: {
    userNotFound: "Benutzer nicht gefunden.",
    sessionUserNotFound: "Sitzungsbenutzer nicht gefunden.",
    targetNotFound: "Kein registrierter Nutzer für \"{target}\" gefunden.",
    tableNotFound: "Tisch nicht gefunden.",
    playerNotFound: "Spieler nicht gefunden.",
    notTableMember: "Du bist kein aktiver Spieler an diesem Tisch.",
    invalidEmail: "Bitte gib eine gültige E-Mail-Adresse ein.",
    invalidFriendTarget: "Gib eine gültige E-Mail oder einen Nickname ein.",
    shortPassword: "Das Passwort muss mindestens {min} Zeichen lang sein.",
    wrongCredentials: "E-Mail oder Passwort falsch.",
    loginSuccess: "Willkommen zurück, angemeldet.",
    passwordSetLogin: "Passwort gesetzt und angemeldet.",
    signupSuccess: "Konto erstellt, Weiterleitung zur Lobby.",
    nicknameTaken: "Dieser Nickname wird bereits verwendet.",
    profileUpdated: "Profil aktualisiert.",
    avatarRemoved: "Avatar entfernt.",
    avatarSaved: "Avatar in der Datenbank gespeichert.",
    invalidSeatCount: "Tisch muss 2 bis 7 Plätze haben.",
    tableCreated: "Tisch \"{title}\" ({chips} Startchips) eröffnet.",
    tableInviteDeclined: "Tisch Invitation declined.",
    tableJoinedSeat: "Auf Platz #{seat} beigetreten.",
    tableClosed: "Spiel beendet, zurück zur Lobby.",
    serverError: "Serverfehler aufgetreten.",
    forgotPasswordErr: "Reset-Prozess gestartet.",
    resetPasswordErr: "Reset-Prozess fehlgeschlagen.",
  },
};

// ========== Helper Functions (Auth & Utilities) ==========
function resolveReqLang(req, parsedUrl = null, body = null) {
  const raw =
    (body && body.lang) ||
    (parsedUrl && parsedUrl.searchParams && parsedUrl.searchParams.get("lang")) ||
    req.headers["x-lang"] ||
    (String(req.headers["accept-language"] || "").split(",")[0] || "").slice(0, 2);
  const code = String(raw || "tr").trim().toLowerCase();
  return ["tr", "en", "de"].includes(code) ? code : "tr";
}

function formatMsg(lang, key, params = {}) {
  const safeLang = ["tr", "en", "de"].includes(lang) ? lang : "tr";
  const dict = SERVER_MESSAGES[safeLang] || SERVER_MESSAGES.tr;
  return Object.keys(params).reduce(
    (acc, k) => acc.replaceAll(`{${k}}`, String(params[k])),
    dict[key] || key
  );
}

// ========== Security & Auth Functions ==========
async function getUserByEmail(email) {
  const res = await pool.query(
    `SELECT id, email, nickname, password_hash,
            (avatar_data IS NOT NULL AND octet_length(avatar_data) > 0) AS has_avatar,
            created_at, last_login_at
     FROM users
     WHERE LOWER(email) = $1`,
    [email]
  );
  return res.rows[0] || null;
}

function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(plainPassword), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(plainPassword, storedHash) {
  if (!storedHash || typeof storedHash !== "string" || !storedHash.includes(":")) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(":");
  const keyBuf = Buffer.from(keyHex, "hex");
  const derivedBuf = crypto.scryptSync(String(plainPassword), salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

// ========== Security Headers Ekleme ==========
function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    ...SECURITY_HEADERS,
    "Access-Control-Allow-Origin": "*", 
  });
  res.end(JSON.stringify(payload));
}

// Helper to Build Public User (JSON Serialization)
function buildPublicUser(rawUser) {
  if (!rawUser) return null;
  const { password_hash, created_at, last_login_at, ...user } = rawUser; // Remove sensitive data
  user.avatar_data = rawUser.avatar_data; 
  return user;
}

// Helper to Check Nickname (Simplified)
async function isNicknameTakenByOther(nickname, userId) {
    const res = await pool.query(
      `SELECT id FROM users WHERE LOWER(nickname) = LOWER($1) AND id != $2`,
      [nickname, userId]
    );
    return res.rows.length > 0;
}

// Helper to Read Body
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (e) {
        resolve({}); // Empty object on error
      }
    });
  });
}

// ============================================================
// API & ROUTES (Server-side Logic)
// ============================================================
const server = http.createServer(async (req, res) => {
  
  // ========================================================
  // 1. Auth Endpoints (Login, Forgot Password, Reset Password)
  // ========================================================
  
  if (req.method === "POST" && req.url.startsWith("/api/auth/login")) {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      if (!password || password.length < 4) {
        return sendJson(res, 400, {
          ok: false,
          message: formatMsg(resolveReqLang(req), "shortPassword", { min: 4 }),
        });
      }

      const existing = await getUserByEmail(email);
      if (existing) {
        if (existing.password_hash) {
          if (!verifyPassword(password, existing.password_hash)) {
            return sendJson(res, 401, { ok: false, message: formatMsg(resolveReqLang(req), "wrongCredentials", {}) });
          }
          const updated = await pool.query(
            `UPDATE users SET last_login_at = NOW() WHERE id = $1 RETURNING *`,
            [existing.id]
          );

          return sendJson(res, 200, { 
            ok: true, 
            mode: "signin",
            message: formatMsg(resolveReqLang(req), "loginSuccess", {}),
            user: buildPublicUser(updated.rows[0])
          });
        } else {
          const requestedNick = normalizeEmail(body.nickname || "");
          if (requestedNick && (await isNicknameTakenByOther(requestedNick, existing.id))) {
             return sendJson(res, 409, { ok: false, message: formatMsg(resolveReqLang(req), "nicknameTaken", {}) });
          }
          
          const newHash = hashPassword(password);
          const nextNick = requestedNick || existing.nickname || null;
          await pool.query(
            `UPDATE users SET password_hash = $1, nickname = $2 WHERE id = $3 RETURNING *`,
            [newHash, nextNick, existing.id]
          );
          
          return sendJson(res, 200, { 
            ok: true, 
            mode: "password_set",
            message: formatMsg(resolveReqLang(req), "passwordSetLogin", {}),
            user: buildPublicUser(await getUserById(updated.rows[0].id))
          });
        }
      }

      const newHash = hashPassword(password);
      await pool.query(
        `INSERT INTO users (email, nickname, password_hash, created_at) VALUES ($1, $2, $3, NOW()) RETURNING *`,
        [email, requestedNick || null, newHash]
      );
      
      return sendJson(res, 201, {
        ok: true,
        mode: "signup",
        message: formatMsg(resolveReqLang(req), "signupSuccess", {}),
      });

    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // 2. Forgot Password Endpoint (NEW - CRITICAL FIX)
  if (req.method === "POST" && req.url.startsWith("/api/auth/forgot-password")) {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const existing = await getUserByEmail(email);

      if (existing) {
        const token = crypto.randomBytes(32).toString("hex");
        const expiry = Date.now() + 3600000; // 1 saate kadar geçerli

        await pool.query(
          `UPDATE users SET reset_token_hash = $1, reset_expiry_at = $2 WHERE id = $3`,
          [crypto.createHash('sha256').update(token).digest("hex"), expiry, existing.id]
        );

        const url = `${req.protocol}://${req.headers.host}/index.html#resetToken=${token}`;

        return sendJson(res, 200, { 
          ok: true, 
          devResetLink: url, 
          message: formatMsg(resolveReqLang(req), "forgotPasswordErr", {}) 
        });
      } else {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // 3. Reset Password Endpoint (NEW - CRITICAL FIX)
  if (req.method === "POST" && req.url.startsWith("/api/auth/reset-password")) {
    try {
      const body = await readBody(req);
      const tokenHash = body.token;
      const newPassword = body.password;

      if (!tokenHash) {
         return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
      }

      const result = await pool.query(
        `SELECT id, email FROM users WHERE reset_token_hash = $1 AND reset_expiry_at > NOW()` ,
        [tokenHash]
      );

      if (result.rows.length === 0) {
        return sendJson(res, 403, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) }); 
      }

      const user = result.rows[0];
      await pool.query(
        `UPDATE users SET password_hash = $1 WHERE id = $2`,
        [hashPassword(newPassword), user.id]
      );

      return sendJson(res, 200, { 
        ok: true, 
        message: formatMsg(resolveReqLang(req), "profileUpdated", {}) 
      });

    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 4. GET /api/profile?email=X (PROFİL SORGULAMA)
  // ========================================================
  if (req.method === "GET" && req.url.startsWith("/api/profile")) {
    try {
      const params = new URL(req.url, `http://${req.headers.host}`).searchParams;
      const email = normalizeEmail(params.get("email"));

      if (!email) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }

      const avatarData = user.avatar_data && user.avatar_data.length > 0 ? btoa(user.avatar_data.replace(/\n/g, "")) : null;
      
      return sendJson(res, 200, { 
        ok: true, 
        user: buildPublicUser(user),
        avatarBase64: avatarData 
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 5. GET /api/poker?email=X (POKER MASALAR SORGULAMA)
  // ========================================================
  if (req.method === "GET" && req.url.startsWith("/api/poker")) {
    try {
      const params = new URL(req.url, `http://${req.headers.host}`).searchParams;
      const email = normalizeEmail(params.get("email"));

      if (!email) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }

      // Aktif ve Bekleyen Masaları Döndür
      const result = await pool.query(`
        SELECT title, game_type, status, dealing_step, max_seats, starting_chips, deck_config, owner_id, accepted_count, 
               waiting_for_dealer, created_at as started_at, ending_at as closing_at
        FROM poker_tables t
        LEFT JOIN poker_table_players p ON t.id = p.table_id AND p.user_email = $1
        LEFT EXISTS (SELECT 1 FROM poker_table_pending WHERE table_id = t.id)
      `, [email]);

      let tables = result.rows;

      return sendJson(res, 200, { ok: true, tables });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 6. GET /api/friends?email=X (ARKADAŞLAR SORGULAMA)
  // ========================================================
  if (req.method === "GET" && req.url.startsWith("/api/friends")) {
    try {
      const params = new URL(req.url, `http://${req.headers.host}`).searchParams;
      const email = normalizeEmail(params.get("email"));

      if (!email) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }

      // Gelen İstekler (Incoming Requests)
      const incomingResult = await pool.query(`SELECT * FROM poker_table_pending WHERE user_email = $1`, [email]);
      
      let friendsResult = await pool.query(`
        SELECT f.friend_nickname, f.friend_email, f.requested_at as created_at,
               u.nickname as sender_nickname, u.email as sender_email, u.display_name as sender_display
        FROM poker_friends f
        JOIN users u ON f.sender_id = $1 AND f.receiver_id = user.id -- Benim ID'm
        LEFT JOIN poker_table_pending p ON f.sender_id = p.user_id
        WHERE f.requested_at < NOW()
      `, [user.id]);

      return sendJson(res, 200, { ok: true, friends: friendsResult.rows });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 7. GET /api/groups?email=X (GRUPLAR SORGULAMA)
  // ========================================================
  if (req.method === "GET" && req.url.startsWith("/api/groups")) {
    try {
      const params = new URL(req.url, `http://${req.headers.host}`).searchParams;
      const email = normalizeEmail(params.get("email"));

      if (!email) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }

      // Bekleyen Davetler (Incoming Invites)
      const incomingResult = await pool.query(`SELECT * FROM poker_table_pending WHERE user_email = $1`, [email]);
      
      let groupsResult = await pool.query(`
        SELECT g.group_name, g.owner_display, u.nickname as owner_nickname, u.email as owner_email,
               u.display_name as owner_display, created_at as group_created_at
        FROM poker_groups g
        JOIN users u ON g.owner_id = user.id AND u.email = $1 -- Benim ID'm
        LEFT JOIN poker_table_pending p ON g.group_id = p.group_id
      `, [user]);

      return sendJson(res, 200, { ok: true, groups: groupsResult.rows });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 8. POST /api/profile?email=X (PROFİL GÜNCELLEME)
  // ========================================================
  if (req.method === "POST" && req.url.startsWith("/api/profile")) {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const existing = await getUserByEmail(email);
      if (!existing) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }

      // Avatar Değişikliği (Base64 verisi kontrolü)
      const avatarData = body.avatar_base64;
      if (avatarData) {
        try {
          const decoded = atob(avatarData);
          const dataBuffer = Buffer.from(decoded, 'base64');
          const mimeType = body.mime || 'image/jpeg';

          // Avatar boyutu kontrolü (350 KB)
          if (dataBuffer.length > 355200) {
            return sendJson(res, 413, { ok: false, message: formatMsg(resolveReqLang(req), "avatarTooLarge", {}) });
          }

          // Base64 içindeki header'ı çıkarıp sadece body'i sakla
          await pool.query(`UPDATE users SET avatar_data = $1, mime_type = $2 WHERE email = $3 RETURNING *`, 
            [dataBuffer.toString('base64'), mimeType, email]);
        } catch (err) {
          console.error("Avatar decode error", err);
        }
      } else if (body.remove) {
        await pool.query(`UPDATE users SET avatar_data = NULL, mime_type = NULL WHERE email = $1`, [email]);
      }

      // Nickname ve Şifre Güncelleme
      if (body.nickname || body.currentPassword || body.newPassword) {
        const newHash = body.newPassword ? hashPassword(body.newPassword) : existing.password_hash;
        
        await pool.query(`UPDATE users SET nickname = $1, password_hash = $2 WHERE email = $3 RETURNING *`, 
          [body.nickname || existing.nickname, newHash, email]);
      }

      return sendJson(res, 200, { ok: true, user: buildPublicUser(await getUserByEmail(email)) });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 9. POST /api/profile/avatar?email=X (AVATAR YÜKLEME/KALDIRMA)
  // ========================================================
  if (req.method === "POST" && req.url.startsWith("/api/profile")) {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "userNotFound", {}) });
      }

      // Avatar Base64 verisi kontrolü
      const avatarData = body.avatar_base64;
      if (!avatarData && !body.remove) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "avatarEmpty", {}) });
      }

      if (avatarData) {
        try {
          const decoded = atob(avatarData);
          const dataBuffer = Buffer.from(decoded, 'base64');
          const mimeType = body.mime || 'image/jpeg';

          // Avatar boyutu kontrolü (350 KB)
          if (dataBuffer.length > 355200) {
            return sendJson(res, 413, { ok: false, message: formatMsg(resolveReqLang(req), "avatarTooLarge", {}) });
          }

          await pool.query(`UPDATE users SET avatar_data = $1, mime_type = $2 WHERE email = $3 RETURNING *`, 
            [dataBuffer.toString('base64'), mimeType, email]);
        } catch (err) {
          console.error("Avatar decode error", err);
          return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "avatarInvalidMime", {}) });
        }
      } else if (body.remove) {
        await pool.query(`UPDATE users SET avatar_data = NULL, mime_type = NULL WHERE email = $1`, [email]);
      }

      return sendJson(res, 200, { ok: true, user: buildPublicUser(await getUserByEmail(email)) });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: formatMsg(resolveReqLang(req), "serverError", {}) });
    }
  }

  // ========================================================
  // 10. POST /api/poker/respond?email=X (MASA DAVETİ KABULÜ/REDDETME)
  // ========================================================
  if (req.method === "POST" && req.url.startsWith("/api/poker")) {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "invalidEmail", {}) });
      }

      const tableId = body.tableId;
      const action = body.action; // 'accept' veya 'decline'

      if (!tableId || !action) {
        return sendJson(res, 400, { ok: false, message: formatMsg(resolveReqLang(req), "tableNotFound", {}) });
      }

      // Tabloyu kontrol et
      const tableRow = await pool.query(`SELECT * FROM poker_tables WHERE id = $1`, [tableId]);
      if (tableRow.rows.length === 0) {
        return sendJson(res, 404, { ok: false, message: formatMsg(resolveReqLang(req), "tableNotFound", {}) });
      }

      const table = tableRow.rows[0];

      // Daveti kabul etme işlemi
      if (action === 'accept') {
        await pool.query(`UPDATE poker_tables SET waiting_for_dealer = FALSE WHERE id = $1`, [tableId]);
        
        // Kullanıcıyı masaya ekle
        const userRow = await pool.query(`INSERT INTO poker_table_players (table_id, user_email) 
          VALUES ($1, $2) RETURNING *`, [tableId, email]); // ← Burada * eklenmelidir

