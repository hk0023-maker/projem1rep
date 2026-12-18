const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();
const PORT = Number(process.env.PORT || 4000);

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    (process.env.PGDATABASE && process.env.PGUSER
      ? `postgres://${encodeURIComponent(process.env.PGUSER)}:${encodeURIComponent(
          process.env.PGPASSWORD || ""
        )}@${process.env.PGHOST || "127.0.0.1"}:${process.env.PGPORT || 5432}/${
          process.env.PGDATABASE
        }`
      : undefined),
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : false,
});

app.use(express.json({ limit: "5mb" }));
app.use(express.static(__dirname));

const { handleGamesApi } = require("./gamesEngine");

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body && typeof req.body === "object") {
      return resolve(req.body);
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.status(statusCode).json(payload);
}

function trMsg(_req, key, params = {}) {
  const map = {
    userNotFound: "Kullanıcı bulunamadı.",
    tableNotFound: "Oda bulunamadı.",
    notTableMember: "Bu odanın üyesi değilsiniz.",
    cannotAct: "Bu işlemi yapma yetkiniz yok.",
    invalidAction: "Geçersiz işlem.",
    notBettingPhase: "Oda şu an aktif değil.",
    notYourTurn: "Sıra sizde değil.",
    tableCreated: `${params.title || "Oda"} oluşturuldu.`,
    tableInviteDeclined: "Davet reddedildi.",
    tableJoinedSeat: "Odaya katıldınız.",
  };
  return map[key] || "İşlem başarısız oldu.";
}

const gamesHelpers = {
  normalizeEmail: (v) => String(v || "").trim().toLowerCase(),
  getUserByEmail: async (email) => {
    if (!email) return null;
    const r = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    return r.rows[0] || null;
  },
  getPublicName: (u) => (u && (u.nickname || u.email)) || "Oyuncu",
  parseIdentifierList: (val) => {
    if (Array.isArray(val)) return val.map((x) => String(x || "").trim()).filter(Boolean);
    return String(val || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  },
  findUserByEmailOrNickname: (ident) => findUserByIdentifier(pool, ident),
};

app.use("/api/games", async (req, res, next) => {
  try {
    const parsedUrl = new URL(req.originalUrl, `http://${req.headers.host || "localhost"}`);
    const handled = await handleGamesApi({
      req,
      res,
      path: parsedUrl.pathname,
      parsedUrl,
      readBody: readRawBody,
      sendJson,
      trMsg,
      helpers: gamesHelpers,
    });
    if (handled === false) return next();
  } catch (err) {
    console.error("/api/games error:", err);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, message: "Oyun servisi hatası." });
    }
  }
});


/* ==================== YARDIMCI FONKSİYONLAR ==================== */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  if (!stored.includes(":")) {
    return String(password) === String(stored);
  }
  const [salt, key] = stored.split(":");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(key, "hex"), Buffer.from(derived, "hex"));
}

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    nickname: row.nickname || "",
    avatar: row.avatar || "",
    avatar_url: row.avatar || "",
    lang: row.lang || "tr",
    chips: Number(row.chips ?? 10000),
  };
}

async function findUserByIdentifier(client, identifier) {
  const clean = String(identifier || "").trim();
  if (!clean) return null;
  const res = await client.query(
    `SELECT * FROM users
     WHERE LOWER(email) = LOWER($1)
        OR (nickname IS NOT NULL AND nickname <> '' AND LOWER(nickname) = LOWER($1))
     LIMIT 1`,
    [clean]
  );
  return res.rows[0] || null;
}

/* ==================== VERİTABANI ŞEMASI ==================== */

async function initSchema() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        nickname TEXT DEFAULT '',
        avatar TEXT DEFAULT '',
        lang TEXT DEFAULT 'tr',
        chips BIGINT DEFAULT 10000,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE users ADD COLUMN IF NOT EXISTS nickname TEXT DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT '';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS lang TEXT DEFAULT 'tr';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS chips BIGINT DEFAULT 10000;

      CREATE TABLE IF NOT EXISTS friend_requests (
        id SERIAL PRIMARY KEY,
        sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS user_friends (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (user_id, friend_id)
      );

      CREATE TABLE IF NOT EXISTS groups (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS group_members (
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        status TEXT NOT NULL DEFAULT 'accepted',
        invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (group_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS poker_tables (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        game_type TEXT NOT NULL DEFAULT 'texas',
        variant TEXT NOT NULL DEFAULT 'texas',
        max_seats INTEGER NOT NULL DEFAULT 6,
        starting_chips INTEGER NOT NULL DEFAULT 1000,
        min_raise INTEGER NOT NULL DEFAULT 20,
        deck_config JSONB NOT NULL DEFAULT '{"allow2":true,"allow3":true,"allow4":true,"allow5":true}'::jsonb,
        status TEXT NOT NULL DEFAULT 'lobby',
        current_round TEXT NOT NULL DEFAULT 'preflop',
        dealing_step TEXT NOT NULL DEFAULT 'betting',
        hand_number INTEGER NOT NULL DEFAULT 0,
        pot INTEGER NOT NULL DEFAULT 0,
        current_bet INTEGER NOT NULL DEFAULT 0,
        dealer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        current_turn_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        deck JSONB NOT NULL DEFAULT '[]'::jsonb,
        community_cards JSONB NOT NULL DEFAULT '[]'::jsonb,
        shared_card TEXT DEFAULT '',
        last_hand_summary TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE poker_tables ADD COLUMN IF NOT EXISTS deck JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE poker_tables ADD COLUMN IF NOT EXISTS shared_card TEXT DEFAULT '';

      CREATE TABLE IF NOT EXISTS poker_table_players (
        id SERIAL PRIMARY KEY,
        table_id INTEGER NOT NULL REFERENCES poker_tables(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        seat_number INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'joined',
        chips INTEGER NOT NULL DEFAULT 1000,
        total_granted_chips INTEGER NOT NULL DEFAULT 1000,
        current_bet INTEGER NOT NULL DEFAULT 0,
        folded BOOLEAN NOT NULL DEFAULT FALSE,
        all_in BOOLEAN NOT NULL DEFAULT FALSE,
        acted_this_round BOOLEAN NOT NULL DEFAULT FALSE,
        hole_cards JSONB NOT NULL DEFAULT '[]'::jsonb,
        hand_rank_label TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (table_id, user_id)
      );

      ALTER TABLE poker_table_players ADD COLUMN IF NOT EXISTS current_bet INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE poker_table_players ADD COLUMN IF NOT EXISTS folded BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE poker_table_players ADD COLUMN IF NOT EXISTS all_in BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE poker_table_players ADD COLUMN IF NOT EXISTS acted_this_round BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE poker_table_players ADD COLUMN IF NOT EXISTS hole_cards JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE poker_table_players ADD COLUMN IF NOT EXISTS hand_rank_label TEXT DEFAULT '';
    `);
  } finally {
    client.release();
  }
}

/* ==================== AUTH & PROFİL UÇLARI ==================== */

app.post("/api/auth/register", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const nickname = String(req.body.nickname || "").trim().slice(0, 32);
    const lang = String(req.body.lang || req.headers["x-lang"] || "tr").slice(0, 5);

    if (!email || !email.includes("@")) {
      return res.status(400).json({ ok: false, message: "Geçerli bir e-posta girin." });
    }
    if (password.length < 6) {
      return res.status(400).json({ ok: false, message: "Şifre en az 6 karakter olmalıdır." });
    }

    const exists = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    if (exists.rowCount > 0) {
      return res.status(409).json({ ok: false, message: "Bu e-posta zaten kayıtlı." });
    }

    if (nickname) {
      const nickExists = await pool.query(
        "SELECT id FROM users WHERE nickname <> '' AND LOWER(nickname) = LOWER($1)",
        [nickname]
      );
      if (nickExists.rowCount > 0) {
        return res.status(409).json({ ok: false, message: "Bu kullanıcı adı zaten alınmış." });
      }
    }

    const pwHash = hashPassword(password);
    const ins = await pool.query(
      `INSERT INTO users (email, password_hash, nickname, lang)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [email, pwHash, nickname, lang]
    );

    return res.json({
      ok: true,
      message: "Kayıt başarılı.",
      user: sanitizeUser(ins.rows[0]),
    });
  } catch (err) {
    console.error("POST /api/auth/register error:", err);
    return res.status(500).json({ ok: false, message: "Kayıt sırasında hata oluştu." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const skipPassword = process.env.SKIP_PASSWORD === "true";

    if (!email || (!skipPassword && !password)) {
      return res.status(400).json({ ok: false, message: "E-posta ve şifre gerekli." });
    }

    const found = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    const user = found.rows[0];
    if (!user || (!skipPassword && !verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ ok: false, message: "E-posta veya şifre hatalı." });
    }

    return res.json({
      ok: true,
      user: sanitizeUser(user),
    });
  } catch (err) {
    console.error("POST /api/auth/login error:", err);
    return res.status(500).json({ ok: false, message: "Giriş sırasında hata oluştu." });
  }
});

app.get("/api/profile", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ ok: false, message: "E-posta gerekli." });

    const found = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    if (!found.rows[0]) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    return res.json({ ok: true, user: sanitizeUser(found.rows[0]) });
  } catch (err) {
    console.error("GET /api/profile error:", err);
    return res.status(500).json({ ok: false, message: "Profil alınamadı." });
  }
});

app.put("/api/profile", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const nickname = req.body.nickname !== undefined ? String(req.body.nickname).trim().slice(0, 32) : undefined;
    const avatar = req.body.avatar !== undefined ? String(req.body.avatar).trim() : undefined;
    const lang = req.body.lang !== undefined ? String(req.body.lang).trim().slice(0, 5) : undefined;

    if (!email) return res.status(400).json({ ok: false, message: "E-posta gerekli." });

    const currentRes = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    const current = currentRes.rows[0];
    if (!current) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const nextNick = nickname !== undefined ? nickname : current.nickname;
    if (nextNick) {
      const dup = await pool.query(
        "SELECT id FROM users WHERE id <> $1 AND nickname <> '' AND LOWER(nickname) = LOWER($2)",
        [current.id, nextNick]
      );
      if (dup.rowCount > 0) {
        return res.status(409).json({ ok: false, message: "Bu kullanıcı adı başkası tarafından kullanılıyor." });
      }
    }

    const nextAvatar = avatar !== undefined ? avatar : current.avatar;
    const nextLang = lang !== undefined ? lang : current.lang;

    const upd = await pool.query(
      `UPDATE users
       SET nickname = $1, avatar = $2, lang = $3
       WHERE id = $4
       RETURNING *`,
      [nextNick, nextAvatar, nextLang, current.id]
    );

    return res.json({
      ok: true,
      message: "Profil güncellendi.",
      user: sanitizeUser(upd.rows[0]),
    });
  } catch (err) {
    console.error("PUT /api/profile error:", err);
    return res.status(500).json({ ok: false, message: "Profil güncellenemedi." });
  }
});

app.get("/api/users/:id/avatar", async (req, res) => {
  try {
    const uid = Number(req.params.id || 0);
    if (!uid) return res.status(404).end();
    const r = await pool.query("SELECT avatar FROM users WHERE id = $1", [uid]);
    const av = r.rows[0]?.avatar || "";
    if (!av) return res.status(404).end();

    if (av.startsWith("data:image/")) {
      const match = av.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        res.setHeader("Content-Type", match[1]);
        return res.send(Buffer.from(match[2], "base64"));
      }
    }
    return res.redirect(av);
  } catch {
    return res.status(404).end();
  }
});

/* ==================== ARKADAŞLIK UÇLARI (ONAYLI & ÇIKARMALI) ==================== */

app.get("/api/friends", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ ok: false, message: "E-posta gerekli." });

    const meRes = await pool.query("SELECT id, email, nickname FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const friendsRes = await pool.query(
      `SELECT u.id AS friend_id,
              u.email,
              u.email AS friend_email,
              u.nickname,
              COALESCE(NULLIF(u.nickname, ''), u.email) AS friend_display,
              COALESCE(NULLIF(u.nickname, ''), split_part(u.email, '@', 1)) AS friend_short,
              (u.avatar IS NOT NULL AND u.avatar <> '') AS friend_has_avatar
       FROM user_friends uf
       JOIN users u ON u.id = uf.friend_id
       WHERE uf.user_id = $1
       ORDER BY friend_display ASC`,
      [me.id]
    );

    const incomingRes = await pool.query(
      `SELECT fr.id AS request_id,
              u.id AS sender_id,
              u.email AS sender_email,
              u.nickname AS sender_nickname,
              COALESCE(NULLIF(u.nickname, ''), u.email) AS sender_display,
              COALESCE(NULLIF(u.nickname, ''), split_part(u.email, '@', 1)) AS sender_short,
              (u.avatar IS NOT NULL AND u.avatar <> '') AS sender_has_avatar
       FROM friend_requests fr
       JOIN users u ON u.id = fr.sender_id
       WHERE fr.receiver_id = $1 AND fr.status = 'pending'
       ORDER BY fr.created_at DESC`,
      [me.id]
    );

    const outgoingRes = await pool.query(
      `SELECT fr.id AS request_id,
              u.id AS target_id,
              u.email AS target_email,
              u.nickname AS target_nickname,
              COALESCE(NULLIF(u.nickname, ''), u.email) AS target_display,
              COALESCE(NULLIF(u.nickname, ''), split_part(u.email, '@', 1)) AS target_short,
              (u.avatar IS NOT NULL AND u.avatar <> '') AS target_has_avatar
       FROM friend_requests fr
       JOIN users u ON u.id = fr.receiver_id
       WHERE fr.sender_id = $1 AND fr.status = 'pending'
       ORDER BY fr.created_at DESC`,
      [me.id]
    );

    return res.json({
      ok: true,
      friends: friendsRes.rows,
      incoming: incomingRes.rows,
      outgoing: outgoingRes.rows,
    });
  } catch (err) {
    console.error("GET /api/friends error:", err);
    return res.status(500).json({ ok: false, message: "Arkadaş listesi alınamadı." });
  }
});

async function handleCreateFriendRequest(req, res) {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const rawTarget = String(req.body.target || req.body.targetEmail || "").trim();
    if (!email || !rawTarget) {
      return res.status(400).json({ ok: false, message: "E-posta ve hedef kullanıcı gerekli." });
    }

    const meRes = await pool.query("SELECT id, email FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Oturum kullanıcısı bulunamadı." });

    const target = await findUserByIdentifier(pool, rawTarget);
    if (!target) {
      return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });
    }
    if (target.id === me.id) {
      return res.status(400).json({ ok: false, message: "Kendinize arkadaşlık isteği gönderemezsiniz." });
    }

    const alreadyFriend = await pool.query(
      "SELECT 1 FROM user_friends WHERE user_id = $1 AND friend_id = $2",
      [me.id, target.id]
    );
    if (alreadyFriend.rowCount > 0) {
      return res.status(400).json({ ok: false, message: "Bu kullanıcı zaten arkadaş listenizde." });
    }

    const pendingCheck = await pool.query(
      `SELECT id, sender_id FROM friend_requests
       WHERE status = 'pending'
         AND ((sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1))`,
      [me.id, target.id]
    );
    if (pendingCheck.rowCount > 0) {
      const msg =
        pendingCheck.rows[0].sender_id === me.id
          ? "Bu kullanıcıya zaten bekleyen bir arkadaşlık isteği gönderdiniz."
          : "Bu kullanıcı size zaten istek göndermiş; Gelen İstekler bölümünden onaylayabilirsiniz.";
      return res.status(400).json({ ok: false, message: msg });
    }

    await pool.query(
      `INSERT INTO friend_requests (sender_id, receiver_id, status)
       VALUES ($1, $2, 'pending')`,
      [me.id, target.id]
    );

    return res.json({
      ok: true,
      message: "Arkadaşlık isteği gönderildi. Karşı taraf onayladığında listenize eklenecek.",
    });
  } catch (err) {
    console.error("POST /api/friends error:", err);
    return res.status(500).json({ ok: false, message: "Arkadaşlık isteği gönderilemedi." });
  }
}

app.post("/api/friends", handleCreateFriendRequest);
app.post("/api/friends/request", handleCreateFriendRequest);

app.post("/api/friends/respond", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const requestId = Number(req.body.requestId || 0);
    const action = String(req.body.action || "").trim().toLowerCase();

    const meRes = await client.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me || !requestId) {
      return res.status(400).json({ ok: false, message: "Geçersiz istek." });
    }

    await client.query("BEGIN");
    const reqRes = await client.query(
      `SELECT id, sender_id, receiver_id FROM friend_requests
       WHERE id = $1 AND receiver_id = $2 AND status = 'pending'
       FOR UPDATE`,
      [requestId, me.id]
    );
    const fr = reqRes.rows[0];
    if (!fr) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, message: "Bekleyen arkadaşlık isteği bulunamadı." });
    }

    if (action === "accept") {
      await client.query("UPDATE friend_requests SET status = 'accepted' WHERE id = $1", [fr.id]);
      await client.query(
        `INSERT INTO user_friends (user_id, friend_id)
         VALUES ($1, $2), ($2, $1)
         ON CONFLICT DO NOTHING`,
        [fr.sender_id, fr.receiver_id]
      );
      await client.query("COMMIT");
      return res.json({ ok: true, message: "Arkadaşlık isteği kabul edildi." });
    }

    await client.query("UPDATE friend_requests SET status = 'declined' WHERE id = $1", [fr.id]);
    await client.query("COMMIT");
    return res.json({ ok: true, message: "Arkadaşlık isteği reddedildi." });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("POST /api/friends/respond error:", err);
    return res.status(500).json({ ok: false, message: "İstek yanıtlanamadı." });
  } finally {
    client.release();
  }
});

app.post("/api/friends/cancel", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const requestId = Number(req.body.requestId || 0);
    if (!email || !requestId) {
      return res.status(400).json({ ok: false, message: "Geçersiz parametre." });
    }

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const del = await pool.query(
      `DELETE FROM friend_requests
       WHERE id = $1 AND sender_id = $2 AND status = 'pending'`,
      [requestId, me.id]
    );
    if (del.rowCount === 0) {
      return res.status(404).json({ ok: false, message: "İptal edilecek bekleyen istek bulunamadı." });
    }

    return res.json({ ok: true, message: "Arkadaşlık isteği iptal edildi." });
  } catch (err) {
    console.error("POST /api/friends/cancel error:", err);
    return res.status(500).json({ ok: false, message: "İstek iptal edilemedi." });
  }
});

app.post("/api/friends/remove", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const friendId = Number(req.body.friendId || 0);
    if (!email || !friendId) {
      return res.status(400).json({ ok: false, message: "Geçersiz parametre." });
    }

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    await pool.query(
      `DELETE FROM user_friends
       WHERE (user_id = $1 AND friend_id = $2)
          OR (user_id = $2 AND friend_id = $1)`,
      [me.id, friendId]
    );

    return res.json({ ok: true, message: "Kullanıcı arkadaş listesinden çıkarıldı." });
  } catch (err) {
    console.error("POST /api/friends/remove error:", err);
    return res.status(500).json({ ok: false, message: "Arkadaş çıkarılamadı." });
  }
});

/* ==================== GRUP UÇLARI ==================== */

app.get("/api/groups", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ ok: false, message: "E-posta gerekli." });

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const groupsRes = await pool.query(
      `SELECT g.id AS group_id, g.id, g.name, g.name AS group_name, gm.role AS my_role
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = $1 AND gm.status = 'accepted'
       ORDER BY g.created_at DESC`,
      [me.id]
    );

    const groups = [];
    for (const g of groupsRes.rows) {
      const memRes = await pool.query(
        `SELECT u.id, u.email, u.nickname,
                COALESCE(NULLIF(u.nickname, ''), split_part(u.email, '@', 1)) AS short_name
         FROM group_members gm
         JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = $1 AND gm.status = 'accepted'
         ORDER BY gm.created_at ASC`,
        [g.group_id]
      );
      groups.push({
        ...g,
        members: memRes.rows.map((m) => m.short_name),
        member_details: memRes.rows,
      });
    }

    const invitesRes = await pool.query(
      `SELECT g.id AS group_id, g.name AS group_name,
              inv.email AS invited_by_email,
              COALESCE(NULLIF(inv.nickname, ''), inv.email) AS invited_by_display,
              own.email AS owner_email
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       JOIN users own ON own.id = g.owner_id
       LEFT JOIN users inv ON inv.id = gm.invited_by
       WHERE gm.user_id = $1 AND gm.status = 'invited'
       ORDER BY gm.created_at DESC`,
      [me.id]
    );

    return res.json({
      ok: true,
      groups,
      invites: invitesRes.rows,
    });
  } catch (err) {
    console.error("GET /api/groups error:", err);
    return res.status(500).json({ ok: false, message: "Gruplar alınamadı." });
  }
});

app.post("/api/groups", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const name = String(req.body.name || "").trim().slice(0, 60);
    const membersInput = Array.isArray(req.body.members) ? req.body.members : [];

    if (!email || !name) {
      return res.status(400).json({ ok: false, message: "Grup adı gerekli." });
    }

    const meRes = await client.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    await client.query("BEGIN");
    const grpRes = await client.query(
      "INSERT INTO groups (name, owner_id) VALUES ($1, $2) RETURNING id, name",
      [name, me.id]
    );
    const group = grpRes.rows[0];

    await client.query(
      `INSERT INTO group_members (group_id, user_id, role, status, invited_by)
       VALUES ($1, $2, 'owner', 'accepted', $2)`,
      [group.id, me.id]
    );

    for (const rawM of membersInput) {
      const target = await findUserByIdentifier(client, rawM);
      if (target && target.id !== me.id) {
        await client.query(
          `INSERT INTO group_members (group_id, user_id, role, status, invited_by)
           VALUES ($1, $2, 'member', 'invited', $3)
           ON CONFLICT (group_id, user_id) DO NOTHING`,
          [group.id, target.id, me.id]
        );
      }
    }

    await client.query("COMMIT");
    return res.json({ ok: true, message: "Grup oluşturuldu.", group });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("POST /api/groups error:", err);
    return res.status(500).json({ ok: false, message: "Grup oluşturulamadı." });
  } finally {
    client.release();
  }
});

app.post("/api/groups/invite", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const groupId = Number(req.body.groupId || 0);
    const targets = Array.isArray(req.body.emails) ? req.body.emails : [];

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me || !groupId) return res.status(400).json({ ok: false, message: "Geçersiz parametre." });

    let invitedCount = 0;
    for (const t of targets) {
      const targetUser = await findUserByIdentifier(pool, t);
      if (targetUser && targetUser.id !== me.id) {
        const ins = await pool.query(
          `INSERT INTO group_members (group_id, user_id, role, status, invited_by)
           VALUES ($1, $2, 'member', 'invited', $3)
           ON CONFLICT (group_id, user_id) DO NOTHING`,
          [groupId, targetUser.id, me.id]
        );
        if (ins.rowCount > 0) invitedCount++;
      }
    }

    if (invitedCount === 0) {
      return res.status(400).json({ ok: false, message: "Davet edilecek geçerli veya yeni kullanıcı bulunamadı." });
    }
    return res.json({ ok: true, message: "Grup daveti gönderildi." });
  } catch (err) {
    console.error("POST /api/groups/invite error:", err);
    return res.status(500).json({ ok: false, message: "Davet gönderilemedi." });
  }
});

app.post("/api/groups/respond", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const groupId = Number(req.body.groupId || 0);
    const action = String(req.body.action || "").trim().toLowerCase();

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me || !groupId) return res.status(400).json({ ok: false, message: "Geçersiz parametre." });

    if (action === "accept") {
      await pool.query(
        `UPDATE group_members
         SET status = 'accepted'
         WHERE group_id = $1 AND user_id = $2 AND status = 'invited'`,
        [groupId, me.id]
      );
      return res.json({ ok: true, message: "Gruba katıldınız." });
    }

    await pool.query(
      `DELETE FROM group_members
       WHERE group_id = $1 AND user_id = $2 AND status = 'invited'`,
      [groupId, me.id]
    );
    return res.json({ ok: true, message: "Grup daveti reddedildi." });
  } catch (err) {
    console.error("POST /api/groups/respond error:", err);
    return res.status(500).json({ ok: false, message: "Grup daveti yanıtlanamadı." });
  }
});

/* ==================== POKER MOTORU VE MASA UÇLARI ==================== */

const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const RANK_VAL = {
  "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8,
  "9": 9, "10": 10, J: 11, Q: 12, K: 13, A: 14,
};

function buildDeck(deckConfig = {}) {
  const excluded = new Set();
  if (deckConfig.allow2 === false) excluded.add("2");
  if (deckConfig.allow3 === false) excluded.add("3");
  if (deckConfig.allow4 === false) excluded.add("4");
  if (deckConfig.allow5 === false) excluded.add("5");

  const deck = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      if (!excluded.has(r)) deck.push(`${r}${s}`);
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function parseCard(cardStr) {
  const suit = cardStr.slice(-1);
  const rank = cardStr.slice(0, -1);
  return { rank, suit, val: RANK_VAL[rank] || 0 };
}

function evaluateFive(cards) {
  const parsed = cards.map(parseCard).sort((a, b) => b.val - a.val);
  const vals = parsed.map((c) => c.val);
  const isFlush = parsed.every((c) => c.suit === parsed[0].suit);

  let isStraight = false;
  let straightHigh = vals[0];
  const uniqueVals = [...new Set(vals)];
  if (uniqueVals.length === 5) {
    if (uniqueVals[0] - uniqueVals[4] === 4) {
      isStraight = true;
      straightHigh = uniqueVals[0];
    } else if (
      uniqueVals[0] === 14 &&
      uniqueVals[1] === 5 &&
      uniqueVals[2] === 4 &&
      uniqueVals[3] === 3 &&
      uniqueVals[4] === 2
    ) {
      isStraight = true;
      straightHigh = 5;
    }
  }

  const counts = {};
  for (const v of vals) counts[v] = (counts[v] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([v, cnt]) => ({ val: Number(v), cnt }))
    .sort((a, b) => b.cnt - a.cnt || b.val - a.val);

  if (isStraight && isFlush) return { score: 8e10 + straightHigh, label: "Straight Flush" };
  if (groups[0].cnt === 4) return { score: 7e10 + groups[0].val * 100 + groups[1].val, label: "Four of a Kind" };
  if (groups[0].cnt === 3 && groups[1]?.cnt === 2) {
    return { score: 6e10 + groups[0].val * 100 + groups[1].val, label: "Full House" };
  }
  if (isFlush) {
    return {
      score: 5e10 + vals[0] * 1e6 + vals[1] * 1e4 + vals[2] * 100 + vals[3] * 10 + vals[4],
      label: "Flush",
    };
  }
  if (isStraight) return { score: 4e10 + straightHigh, label: "Straight" };
  if (groups[0].cnt === 3) {
    return { score: 3e10 + groups[0].val * 1e4 + (groups[1]?.val || 0) * 100 + (groups[2]?.val || 0), label: "Three of a Kind" };
  }
  if (groups[0].cnt === 2 && groups[1]?.cnt === 2) {
    return { score: 2e10 + groups[0].val * 1e4 + groups[1].val * 100 + (groups[2]?.val || 0), label: "Two Pair" };
  }
  if (groups[0].cnt === 2) {
    return {
      score: 1e10 + groups[0].val * 1e6 + (groups[1]?.val || 0) * 1e4 + (groups[2]?.val || 0) * 100 + (groups[3]?.val || 0),
      label: "One Pair",
    };
  }
  return {
    score: vals[0] * 1e6 + vals[1] * 1e4 + vals[2] * 100 + vals[3] * 10 + vals[4],
    label: "High Card",
  };
}

function evaluateBestHand(cards) {
  if (!Array.isArray(cards) || cards.length < 5) {
    return { score: 0, label: "" };
  }
  let best = { score: -1, label: "" };
  const n = cards.length;
  for (let a = 0; a < n - 4; a++) {
    for (let b = a + 1; b < n - 3; b++) {
      for (let c = b + 1; c < n - 2; c++) {
        for (let d = c + 1; d < n - 1; d++) {
          for (let e = d + 1; e < n; e++) {
            const ev = evaluateFive([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (ev.score > best.score) best = ev;
          }
        }
      }
    }
  }
  return best;
}

function nextActiveSeatUserId(players, currentUserId) {
  const active = players
    .filter((p) => p.status === "joined" && !p.folded && !p.all_in && p.chips > 0)
    .sort((a, b) => a.seat_number - b.seat_number);
  if (!active.length) return null;
  const idx = active.findIndex((p) => p.user_id === currentUserId);
  if (idx === -1) return active[0].user_id;
  return active[(idx + 1) % active.length].user_id;
}

async function formatTablePayload(client, tableId, viewerUserId) {
  const tRes = await client.query(
    `SELECT t.*,
            own.email AS owner_email,
            COALESCE(NULLIF(own.nickname, ''), own.email) AS owner_display,
            dl.email AS current_dealer_email,
            COALESCE(NULLIF(dl.nickname, ''), dl.email) AS current_dealer_display
     FROM poker_tables t
     JOIN users own ON own.id = t.owner_id
     LEFT JOIN users dl ON dl.id = t.dealer_user_id
     WHERE t.id = $1`,
    [tableId]
  );
  const tbl = tRes.rows[0];
  if (!tbl) return null;

  const pRes = await client.query(
    `SELECT p.*, u.email, u.nickname,
            COALESCE(NULLIF(u.nickname, ''), u.email) AS display_name,
            (u.avatar IS NOT NULL AND u.avatar <> '') AS has_avatar
     FROM poker_table_players p
     JOIN users u ON u.id = p.user_id
     WHERE p.table_id = $1
     ORDER BY p.seat_number ASC`,
    [tableId]
  );

  const joinedPlayers = pRes.rows.filter((p) => p.status === "joined").sort((a, b) => a.seat_number - b.seat_number);
  const dealerId = tbl.dealer_user_id || tbl.owner_id;
  const dealerIdx = joinedPlayers.findIndex((p) => p.user_id === dealerId);
  const sbUserId =
    joinedPlayers.length >= 2
      ? joinedPlayers[(Math.max(0, dealerIdx) + 1) % joinedPlayers.length].user_id
      : null;
  const bbUserId =
    joinedPlayers.length >= 2
      ? joinedPlayers[(Math.max(0, dealerIdx) + 2) % joinedPlayers.length].user_id
      : null;

  const isShowdown = tbl.current_round === "showdown";
  const players = pRes.rows.map((p) => {
    const rawCards = Array.isArray(p.hole_cards) ? p.hole_cards : [];
    const showCards = p.user_id === viewerUserId || isShowdown;
    return {
      id: p.id,
      user_id: p.user_id,
      email: p.email,
      nickname: p.nickname,
      display_name: p.display_name,
      has_avatar: p.has_avatar,
      seat_number: p.seat_number,
      status: p.status,
      chips: p.chips,
      total_granted_chips: p.total_granted_chips,
      current_bet: p.current_bet,
      folded: p.folded,
      all_in: p.all_in,
      is_dealer: p.user_id === dealerId,
      is_sb: p.user_id === sbUserId,
      is_bb: p.user_id === bbUserId,
      hole_cards: showCards ? rawCards : [],
      hidden_cards_count: showCards ? 0 : rawCards.length,
      hand_rank_label: showCards ? p.hand_rank_label : "",
    };
  });

  return {
    id: tbl.id,
    title: tbl.title,
    name: tbl.title,
    owner_id: tbl.owner_id,
    owner_email: tbl.owner_email,
    is_owner: tbl.owner_id === viewerUserId,
    is_current_dealer: dealerId === viewerUserId,
    current_dealer_email: tbl.current_dealer_email || tbl.owner_email,
    current_dealer_display: tbl.current_dealer_display || tbl.owner_display,
    game_type: tbl.game_type,
    variant: tbl.variant,
    max_seats: tbl.max_seats,
    accepted_count: joinedPlayers.length,
    starting_chips: tbl.starting_chips,
    min_raise: tbl.min_raise,
    deck_config: tbl.deck_config,
    status: tbl.status,
    current_round: tbl.current_round,
    dealing_step: tbl.dealing_step,
    hand_number: tbl.hand_number,
    pot: tbl.pot,
    current_bet: tbl.current_bet,
    current_turn_user_id: tbl.current_turn_user_id,
    community_cards: Array.isArray(tbl.community_cards) ? tbl.community_cards : [],
    shared_card: tbl.shared_card || "",
    last_hand_summary: tbl.last_hand_summary || "",
    players,
  };
}

app.get("/api/poker", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ ok: false, message: "E-posta gerekli." });

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const tablesRes = await pool.query(
      `SELECT DISTINCT t.*
       FROM poker_tables t
       LEFT JOIN poker_table_players p ON p.table_id = t.id
       WHERE t.status <> 'finished'
         AND (t.owner_id = $1 OR (p.user_id = $1 AND p.status = 'joined'))
       ORDER BY t.created_at DESC`,
      [me.id]
    );

    const invitesRes = await pool.query(
      `SELECT t.id AS table_id, t.id, t.title AS table_name, t.title AS name,
              COALESCE(NULLIF(own.nickname, ''), own.email) AS inviter
       FROM poker_table_players p
       JOIN poker_tables t ON t.id = p.table_id
       JOIN users own ON own.id = t.owner_id
       WHERE p.user_id = $1 AND p.status = 'invited' AND t.status <> 'finished'
       ORDER BY p.created_at DESC`,
      [me.id]
    );

    return res.json({
      ok: true,
      tables: tablesRes.rows.map((t) => ({ ...t, name: t.title })),
      invites: invitesRes.rows,
    });
  } catch (err) {
    console.error("GET /api/poker error:", err);
    return res.status(500).json({ ok: false, message: "Masalar alınamadı." });
  }
});

app.post("/api/poker/tables", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const title = String(req.body.name || req.body.title || "Salomanje Masası").trim().slice(0, 60);
    const variant = String(req.body.variant || "texas").trim();
    const gameType = variant.startsWith("zpoker") ? "zpoker" : "texas";
    const maxSeats = Math.min(9, Math.max(2, Number(req.body.max_seats || 6)));
    const startingChips = Math.max(100, Number(req.body.starting_chips || 1000));
    const excluded = Array.isArray(req.body.excluded_ranks) ? req.body.excluded_ranks.map(Number) : [];
    const invites = Array.isArray(req.body.invites) ? req.body.invites : [];

    const meRes = await client.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const deckConfig = {
      allow2: !excluded.includes(2),
      allow3: !excluded.includes(3),
      allow4: !excluded.includes(4),
      allow5: !excluded.includes(5),
    };

    await client.query("BEGIN");
    const tblRes = await client.query(
      `INSERT INTO poker_tables
       (title, owner_id, game_type, variant, max_seats, starting_chips, min_raise, deck_config, dealer_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $2)
       RETURNING *`,
      [title, me.id, gameType, variant, maxSeats, startingChips, Math.max(10, Math.floor(startingChips / 50)), JSON.stringify(deckConfig)]
    );
    const tbl = tblRes.rows[0];

    await client.query(
      `INSERT INTO poker_table_players
       (table_id, user_id, seat_number, status, chips, total_granted_chips)
       VALUES ($1, $2, 1, 'joined', $3, $3)`,
      [tbl.id, me.id, startingChips]
    );

    let seatNo = 2;
    for (const inv of invites) {
      if (seatNo > maxSeats) break;
      const u = await findUserByIdentifier(client, inv);
      if (u && u.id !== me.id) {
        await client.query(
          `INSERT INTO poker_table_players
           (table_id, user_id, seat_number, status, chips, total_granted_chips)
           VALUES ($1, $2, $3, 'invited', $4, $4)
           ON CONFLICT (table_id, user_id) DO NOTHING`,
          [tbl.id, u.id, seatNo++, startingChips]
        );
      }
    }

    await client.query("COMMIT");
    return res.json({ ok: true, id: tbl.id, table: { ...tbl, name: tbl.title } });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("POST /api/poker/tables error:", err);
    return res.status(500).json({ ok: false, message: "Masa oluşturulamadı." });
  } finally {
    client.release();
  }
});

app.get("/api/poker/table", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    const tableId = Number(req.query.tableId || 0);
    if (!email || !tableId) return res.status(400).json({ ok: false, message: "Geçersiz masa isteği." });

    const meRes = await client.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    // Davetli oyuncu masayı açtığında otomatik olarak masaya katılmış sayılır
    await client.query(
      `UPDATE poker_table_players
       SET status = 'joined'
       WHERE table_id = $1 AND user_id = $2 AND status = 'invited'`,
      [tableId, me.id]
    );

    const payload = await formatTablePayload(client, tableId, me.id);
    if (!payload) return res.status(404).json({ ok: false, message: "Masa bulunamadı." });

    return res.json({ ok: true, table: payload });
  } catch (err) {
    console.error("GET /api/poker/table error:", err);
    return res.status(500).json({ ok: false, message: "Masa bilgisi alınamadı." });
  } finally {
    client.release();
  }
});

app.post("/api/poker/start", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const tableId = Number(req.body.tableId || 0);
    const reqMode = String(req.body.mode || "open").trim().toLowerCase() === "closed" ? "closed" : "open";

    const meRes = await client.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me || !tableId) return res.status(400).json({ ok: false, message: "Geçersiz istek." });

    await client.query("BEGIN");
    const tRes = await client.query("SELECT * FROM poker_tables WHERE id = $1 FOR UPDATE", [tableId]);
    const tbl = tRes.rows[0];
    if (!tbl) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, message: "Masa bulunamadı." });
    }

    const pRes = await client.query(
      `SELECT * FROM poker_table_players
       WHERE table_id = $1 AND status = 'joined' AND chips > 0
       ORDER BY seat_number ASC
       FOR UPDATE`,
      [tableId]
    );
    const activePlayers = pRes.rows;
    if (activePlayers.length < 2) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, message: "Eli başlatmak için masada en az 2 oyuncu olmalıdır." });
    }

    const deck = buildDeck(tbl.deck_config || {});
    const isZ = tbl.game_type === "zpoker";
    const holeCount = isZ ? 5 : 2;
    const sharedCard = isZ ? deck.pop() : "";
    const isClosedZ = isZ && reqMode === "closed";

    const nextHandNo = Number(tbl.hand_number || 0) + 1;
    const prevDealerId = tbl.dealer_user_id || tbl.owner_id;
    const prevIdx = activePlayers.findIndex((p) => p.user_id === prevDealerId);
    const dealerPlayer =
      nextHandNo === 1
        ? activePlayers.find((p) => p.user_id === tbl.owner_id) || activePlayers[0]
        : activePlayers[(Math.max(0, prevIdx) + 1) % activePlayers.length];

    const sbIdx = (activePlayers.findIndex((p) => p.user_id === dealerPlayer.user_id) + 1) % activePlayers.length;
    const bbIdx = (sbIdx + 1) % activePlayers.length;
    const utgIdx = (bbIdx + 1) % activePlayers.length;

    const sbAmount = Math.max(5, Math.floor(Number(tbl.min_raise || 20) / 2));
    const bbAmount = Math.max(10, Number(tbl.min_raise || 20));
    let pot = 0;

    for (let i = 0; i < activePlayers.length; i++) {
      const p = activePlayers[i];
      const hole = [];
      for (let c = 0; c < holeCount; c++) {
        if (deck.length) hole.push(deck.pop());
      }

      let bet = 0;
      if (!isClosedZ) {
        if (i === sbIdx) bet = Math.min(p.chips, sbAmount);
        if (i === bbIdx) bet = Math.min(p.chips, bbAmount);
      }
      const remChips = p.chips - bet;
      pot += bet;

      const evalCards = isZ && sharedCard ? [...hole, sharedCard] : hole;
      const evalRes = evaluateBestHand(evalCards);
      await client.query(
        `UPDATE poker_table_players
         SET chips = $1,
             current_bet = $2,
             folded = FALSE,
             all_in = $3,
             acted_this_round = FALSE,
             hole_cards = $4::jsonb,
             hand_rank_label = $5
         WHERE id = $6`,
        [remChips, bet, remChips === 0, JSON.stringify(hole), evalRes.label, p.id]
      );
    }

    const initialRound = isClosedZ ? "draw" : "preflop";
    const initialStep = isClosedZ ? "drawing_closed" : "betting";
    const initialBet = isClosedZ ? 0 : bbAmount;
    const firstActorId = isClosedZ
      ? activePlayers[(activePlayers.findIndex((p) => p.user_id === dealerPlayer.user_id) + 1) % activePlayers.length].user_id
      : activePlayers[utgIdx].user_id;

    await client.query(
      `UPDATE poker_tables
       SET status = 'in_progress',
           current_round = $1,
           dealing_step = $2,
           hand_number = $3,
           pot = $4,
           current_bet = $5,
           dealer_user_id = $6,
           current_turn_user_id = $7,
           deck = $8::jsonb,
           community_cards = '[]'::jsonb,
           shared_card = $9,
           last_hand_summary = ''
       WHERE id = $10`,
      [
        initialRound,
        initialStep,
        nextHandNo,
        pot,
        initialBet,
        dealerPlayer.user_id,
        firstActorId,
        JSON.stringify(deck),
        sharedCard,
        tableId,
      ]
    );

    await client.query("COMMIT");
    const modeLabel = isZ ? (isClosedZ ? " (Kapalı)" : " (Açık)") : "";
    return res.json({ ok: true, message: `El #${nextHandNo}${modeLabel} başladı.` });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("POST /api/poker/start error:", err);
    return res.status(500).json({ ok: false, message: "El başlatılamadı." });
  } finally {
    client.release();
  }
});

app.post("/api/poker/action", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const tableId = Number(req.body.tableId || 0);
    const action = String(req.body.action || "").trim().toLowerCase();
    const raiseAmount = Math.max(0, Number(req.body.raiseAmount || 0));

    const meRes = await client.query("SELECT id, email, nickname FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me || !tableId) return res.status(400).json({ ok: false, message: "Geçersiz hamle." });

    await client.query("BEGIN");
    const tRes = await client.query("SELECT * FROM poker_tables WHERE id = $1 FOR UPDATE", [tableId]);
    const tbl = tRes.rows[0];
    if (!tbl || tbl.status !== "in_progress") {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, message: "Aktif bir el bulunmuyor." });
    }
    if (tbl.current_turn_user_id !== me.id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, message: "Sıra sizde değil." });
    }

    const pRes = await client.query(
      `SELECT p.*, u.email, u.nickname
       FROM poker_table_players p
       JOIN users u ON u.id = p.user_id
       WHERE p.table_id = $1 AND p.status = 'joined'
       ORDER BY p.seat_number ASC
       FOR UPDATE`,
      [tableId]
    );
    const players = pRes.rows;
    const actor = players.find((p) => p.user_id === me.id);
    if (!actor || actor.folded || (actor.all_in && action !== "draw")) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, message: "Hamle yapamazsınız." });
    }

    let pot = Number(tbl.pot || 0);
    let currentBet = Number(tbl.current_bet || 0);
    let deck = Array.isArray(tbl.deck) ? [...tbl.deck] : [];
    const community = Array.isArray(tbl.community_cards) ? [...tbl.community_cards] : [];

    if (action === "fold") {
      actor.folded = true;
      actor.acted_this_round = true;
    } else if (action === "draw") {
      if (tbl.dealing_step !== "drawing_closed" && tbl.current_round !== "draw") {
        await client.query("ROLLBACK");
        return res.status(400).json({ ok: false, message: "Şu an kart değiştirme aşamasında değil." });
      }
      const drops = Array.isArray(req.body.dropIndices)
        ? [...new Set(req.body.dropIndices.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n < 5))]
        : [];
      const hand = Array.isArray(actor.hole_cards) ? [...actor.hole_cards] : [];
      const kept = hand.filter((_, idx) => !drops.includes(idx));
      while (kept.length < hand.length && deck.length > 0) {
        kept.push(deck.pop());
      }
      actor.hole_cards = kept;
      const evalCards = tbl.game_type === "zpoker" && tbl.shared_card ? [...kept, tbl.shared_card] : [...kept, ...community];
      actor.hand_rank_label = evaluateBestHand(evalCards).label;
      actor.acted_this_round = true;
    } else if (action === "check") {
      if (Number(actor.current_bet) < currentBet) {
        await client.query("ROLLBACK");
        return res.status(400).json({ ok: false, message: "Check yapamazsınız, bahis görmelisiniz." });
      }
      actor.acted_this_round = true;
    } else if (action === "call") {
      const toCall = Math.max(0, currentBet - Number(actor.current_bet));
      const pay = Math.min(actor.chips, toCall);
      actor.chips -= pay;
      actor.current_bet += pay;
      pot += pay;
      if (actor.chips === 0) actor.all_in = true;
      actor.acted_this_round = true;
    } else if (action === "raise") {
      const toCall = Math.max(0, currentBet - Number(actor.current_bet));
      const totalAdd = Math.min(actor.chips, toCall + Math.max(1, raiseAmount));
      actor.chips -= totalAdd;
      actor.current_bet += totalAdd;
      pot += totalAdd;
      if (actor.current_bet > currentBet) {
        currentBet = actor.current_bet;
        for (const pl of players) {
          if (pl.user_id !== actor.user_id && !pl.folded && !pl.all_in) {
            pl.acted_this_round = false;
          }
        }
      }
      if (actor.chips === 0) actor.all_in = true;
      actor.acted_this_round = true;
    } else if (action === "allin") {
      const pay = actor.chips;
      actor.chips = 0;
      actor.current_bet += pay;
      pot += pay;
      actor.all_in = true;
      if (actor.current_bet > currentBet) {
        currentBet = actor.current_bet;
        for (const pl of players) {
          if (pl.user_id !== actor.user_id && !pl.folded && !pl.all_in) {
            pl.acted_this_round = false;
          }
        }
      }
      actor.acted_this_round = true;
    } else {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, message: "Bilinmeyen aksiyon." });
    }

    const alive = players.filter((p) => !p.folded);
    if (alive.length === 1) {
      const winner = alive[0];
      winner.chips += pot;
      const winName = winner.nickname || winner.email;
      const summary = `Kazanan: ${winName} (+${pot} çip)`;

      for (const pl of players) {
        await client.query(
          `UPDATE poker_table_players
           SET chips = $1, current_bet = 0, folded = $2, all_in = $3, acted_this_round = FALSE, hole_cards = $4::jsonb
           WHERE id = $5`,
          [pl.chips, pl.folded, pl.all_in, JSON.stringify(Array.isArray(pl.hole_cards) ? pl.hole_cards : []), pl.id]
        );
      }

      await client.query(
        `UPDATE poker_tables
         SET current_round = 'showdown',
             dealing_step = 'betting',
             pot = 0,
             current_bet = 0,
             current_turn_user_id = NULL,
             deck = $1::jsonb,
             last_hand_summary = $2
         WHERE id = $3`,
        [JSON.stringify(deck), summary, tableId]
      );

      await client.query("COMMIT");
      return res.json({ ok: true, message: summary });
    }

    const isDrawStep = tbl.dealing_step === "drawing_closed" || tbl.current_round === "draw";
    const canAct = isDrawStep
      ? alive
      : alive.filter((p) => !p.all_in && p.chips > 0);
    const roundComplete =
      canAct.length === 0 ||
      (isDrawStep
        ? canAct.every((p) => p.acted_this_round)
        : canAct.every((p) => p.acted_this_round && Number(p.current_bet) === currentBet));

    let nextRound = tbl.current_round;
    let nextStep = tbl.dealing_step;
    let summary = tbl.last_hand_summary || "";
    let nextTurnUserId = isDrawStep
      ? (() => {
          const ordered = alive.sort((a, b) => a.seat_number - b.seat_number);
          const idx = ordered.findIndex((p) => p.user_id === actor.user_id);
          return ordered[(idx + 1) % ordered.length].user_id;
        })()
      : nextActiveSeatUserId(players, actor.user_id);

    if (roundComplete) {
      for (const pl of players) {
        pl.current_bet = 0;
        pl.acted_this_round = false;
      }
      currentBet = 0;

      if (tbl.game_type === "texas") {
        if (nextRound === "preflop") {
          nextRound = "flop";
          community.push(deck.pop(), deck.pop(), deck.pop());
        } else if (nextRound === "flop") {
          nextRound = "turn";
          community.push(deck.pop());
        } else if (nextRound === "turn") {
          nextRound = "river";
          community.push(deck.pop());
        } else {
          nextRound = "showdown";
        }
        nextStep = "betting";
      } else {
        if (nextRound === "draw") {
          nextRound = "final_bet";
          nextStep = "betting";
        } else if (nextRound === "preflop") {
          nextRound = "final_bet";
          nextStep = "betting";
        } else {
          nextRound = "showdown";
          nextStep = "betting";
        }
      }

      for (const pl of players) {
        const fullCards = [
          ...(Array.isArray(pl.hole_cards) ? pl.hole_cards : []),
          ...community,
          ...(tbl.shared_card ? [tbl.shared_card] : []),
        ];
        const ev = evaluateBestHand(fullCards);
        pl.hand_rank_label = ev.label;
        pl._score = ev.score;
      }

      if (nextRound === "showdown") {
        alive.sort((a, b) => (b._score || 0) - (a._score || 0));
        const winner = alive[0];
        winner.chips += pot;
        const winName = winner.nickname || winner.email;
        summary = `Showdown Kazananı: ${winName} (${winner.hand_rank_label || "En İyi El"}) +${pot} çip`;
        pot = 0;
        nextTurnUserId = null;
      } else {
        const dealerId = tbl.dealer_user_id || tbl.owner_id;
        nextTurnUserId = nextActiveSeatUserId(players, dealerId);
      }
    }

    for (const pl of players) {
      await client.query(
        `UPDATE poker_table_players
         SET chips = $1,
             current_bet = $2,
             folded = $3,
             all_in = $4,
             acted_this_round = $5,
             hole_cards = $6::jsonb,
             hand_rank_label = $7
         WHERE id = $8`,
        [
          pl.chips,
          pl.current_bet,
          pl.folded,
          pl.all_in,
          pl.acted_this_round,
          JSON.stringify(Array.isArray(pl.hole_cards) ? pl.hole_cards : []),
          pl.hand_rank_label || "",
          pl.id,
        ]
      );
    }

    await client.query(
      `UPDATE poker_tables
       SET current_round = $1,
           dealing_step = $2,
           pot = $3,
           current_bet = $4,
           current_turn_user_id = $5,
           deck = $6::jsonb,
           community_cards = $7::jsonb,
           last_hand_summary = $8
       WHERE id = $9`,
      [
        nextRound,
        nextStep,
        pot,
        currentBet,
        nextTurnUserId,
        JSON.stringify(deck),
        JSON.stringify(community),
        summary,
        tableId,
      ]
    );

    await client.query("COMMIT");
    return res.json({ ok: true, message: summary || "Hamle kaydedildi." });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("POST /api/poker/action error:", err);
    return res.status(500).json({ ok: false, message: "Hamle işlenemedi." });
  } finally {
    client.release();
  }
});

app.post("/api/poker/leave", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const tableId = Number(req.body.tableId || 0);
    if (!email || !tableId) return res.status(400).json({ ok: false, message: "Geçersiz parametre." });

    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    await pool.query(
      `UPDATE poker_table_players
       SET status = 'left', folded = TRUE
       WHERE table_id = $1 AND user_id = $2`,
      [tableId, me.id]
    );

    const activeRem = await pool.query(
      "SELECT COUNT(*)::int AS cnt FROM poker_table_players WHERE table_id = $1 AND status = 'joined'",
      [tableId]
    );
    if ((activeRem.rows[0]?.cnt ?? 0) === 0) {
      await pool.query("UPDATE poker_tables SET status = 'finished' WHERE id = $1", [tableId]);
    }

    return res.json({ ok: true, message: "Masadan ayrıldınız." });
  } catch (err) {
    console.error("POST /api/poker/leave error:", err);
    return res.status(500).json({ ok: false, message: "Masadan çıkılamadı." });
  }
});

/* ==================== SUNUCU BAŞLATMA ==================== */

initSchema()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Salomanje API listening on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Veritabanı başlatma hatası:", err);
    process.exit(1);
  });