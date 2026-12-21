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
    tableNotFound: "Oyun oturumu bulunamadı.",
    notTableMember: "Bu oyunun üyesi değilsiniz.",
    cannotAct: "Bu işlemi yapma yetkiniz yok.",
    invalidAction: "Geçersiz işlem.",
    notBettingPhase: "Oyun şu an aktif değil.",
    notYourTurn: "Sıra sizde değil.",
    tableCreated: `${params.title || "Oyun"} başlatıldı.`,
    tableInviteDeclined: "Davet reddedildi.",
    tableJoinedSeat: "Oyuna katıldınız.",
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

/* ==================== ARKADAŞLIK UÇLARI ==================== */

app.get("/api/friends", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email) return res.status(400).json({ ok: false, message: "E-posta gerekli." });

    const meRes = await pool.query("SELECT id, email, nickname FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const friendsRes = await pool.query(
      `SELECT u.id AS friend_id, u.email, u.email AS friend_email, u.nickname,
              COALESCE(NULLIF(u.nickname, ''), u.email) AS friend_display,
              COALESCE(NULLIF(u.nickname, ''), split_part(u.email, '@', 1)) AS friend_short,
              (u.avatar IS NOT NULL AND u.avatar <> '') AS friend_has_avatar
       FROM user_friends uf JOIN users u ON u.id = uf.friend_id
       WHERE uf.user_id = $1 ORDER BY friend_display ASC`,
      [me.id]
    );
    const incomingRes = await pool.query(
      `SELECT fr.id AS request_id, u.id AS sender_id, u.email AS sender_email, u.nickname AS sender_nickname,
              COALESCE(NULLIF(u.nickname, ''), u.email) AS sender_display
       FROM friend_requests fr JOIN users u ON u.id = fr.sender_id
       WHERE fr.receiver_id = $1 AND fr.status = 'pending' ORDER BY fr.created_at DESC`,
      [me.id]
    );
    const outgoingRes = await pool.query(
      `SELECT fr.id AS request_id, u.id AS target_id, u.email AS target_email, u.nickname AS target_nickname,
              COALESCE(NULLIF(u.nickname, ''), u.email) AS target_display
       FROM friend_requests fr JOIN users u ON u.id = fr.receiver_id
       WHERE fr.sender_id = $1 AND fr.status = 'pending' ORDER BY fr.created_at DESC`,
      [me.id]
    );

    return res.json({ ok: true, friends: friendsRes.rows, incoming: incomingRes.rows, outgoing: outgoingRes.rows });
  } catch (err) {
    console.error("GET /api/friends error:", err);
    return res.status(500).json({ ok: false, message: "Arkadaş listesi alınamadı." });
  }
});

async function handleCreateFriendRequest(req, res) {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const rawTarget = String(req.body.target || req.body.targetEmail || "").trim();
    if (!email || !rawTarget) return res.status(400).json({ ok: false, message: "E-posta ve hedef kullanıcı gerekli." });

    const meRes = await pool.query("SELECT id, email FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Oturum kullanıcısı bulunamadı." });

    const target = await findUserByIdentifier(pool, rawTarget);
    if (!target) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });
    if (target.id === me.id) return res.status(400).json({ ok: false, message: "Kendinize istek gönderemezsiniz." });

    await pool.query("INSERT INTO friend_requests (sender_id, receiver_id, status) VALUES ($1, $2, 'pending')", [me.id, target.id]);
    return res.json({ ok: true, message: "Arkadaşlık isteği gönderildi." });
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
    if (!me || !requestId) return res.status(400).json({ ok: false, message: "Geçersiz istek." });

    await client.query("BEGIN");
    const reqRes = await client.query(
      "SELECT id, sender_id, receiver_id FROM friend_requests WHERE id = $1 AND receiver_id = $2 AND status = 'pending' FOR UPDATE",
      [requestId, me.id]
    );
    const fr = reqRes.rows[0];
    if (!fr) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, message: "Bekleyen arkadaşlık isteği bulunamadı." });
    }
    if (action === "accept") {
      await client.query("UPDATE friend_requests SET status = 'accepted' WHERE id = $1", [fr.id]);
      await client.query("INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING", [fr.sender_id, fr.receiver_id]);
    } else {
      await client.query("UPDATE friend_requests SET status = 'declined' WHERE id = $1", [fr.id]);
    }
    await client.query("COMMIT");
    return res.json({ ok: true, message: "İstek yanıtlandı." });
  } catch (err) {
    await client.query("ROLLBACK");
    return res.status(500).json({ ok: false, message: "İstek yanıtlanamadı." });
  } finally {
    client.release();
  }
});

/* ==================== GRUP UÇLARI ==================== */

app.get("/api/groups", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const groupsRes = await pool.query(
      `SELECT g.id AS group_id, g.id, g.name, g.name AS group_name, gm.role AS my_role
       FROM group_members gm JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = $1 AND gm.status = 'accepted' ORDER BY g.created_at DESC`,
      [me.id]
    );
    const invitesRes = await pool.query(
      `SELECT g.id AS group_id, g.name AS group_name
       FROM group_members gm JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = $1 AND gm.status = 'invited' ORDER BY gm.created_at DESC`,
      [me.id]
    );
    return res.json({ ok: true, groups: groupsRes.rows, invites: invitesRes.rows });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Gruplar alınamadı." });
  }
});

app.post("/api/groups", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const name = String(req.body.name || "").trim().slice(0, 60);
    const membersInput = Array.isArray(req.body.members) ? req.body.members : [];
    const meRes = await client.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me || !name) return res.status(400).json({ ok: false, message: "Grup adı gerekli." });

    await client.query("BEGIN");
    const grpRes = await client.query("INSERT INTO groups (name, owner_id) VALUES ($1, $2) RETURNING id, name", [name, me.id]);
    const group = grpRes.rows[0];
    await client.query("INSERT INTO group_members (group_id, user_id, role, status, invited_by) VALUES ($1, $2, 'owner', 'accepted', $2)", [group.id, me.id]);
    for (const rawM of membersInput) {
      const target = await findUserByIdentifier(client, rawM);
      if (target && target.id !== me.id) {
        await client.query(
          "INSERT INTO group_members (group_id, user_id, role, status, invited_by) VALUES ($1, $2, 'member', 'invited', $3) ON CONFLICT DO NOTHING",
          [group.id, target.id, me.id]
        );
      }
    }
    await client.query("COMMIT");
    return res.json({ ok: true, group });
  } catch (err) {
    await client.query("ROLLBACK");
    return res.status(500).json({ ok: false, message: "Grup oluşturulamadı." });
  } finally {
    client.release();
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
      await pool.query("UPDATE group_members SET status = 'accepted' WHERE group_id = $1 AND user_id = $2 AND status = 'invited'", [groupId, me.id]);
    } else {
      await pool.query("DELETE FROM group_members WHERE group_id = $1 AND user_id = $2 AND status = 'invited'", [groupId, me.id]);
    }
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Grup daveti yanıtlanamadı." });
  }
});

/* ==================== POKER UÇLARI ==================== */

app.get("/api/poker", async (req, res) => {
  try {
    const email = String(req.query.email || "").trim().toLowerCase();
    const meRes = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    const me = meRes.rows[0];
    if (!me) return res.status(404).json({ ok: false, message: "Kullanıcı bulunamadı." });

    const tablesRes = await pool.query(
      `SELECT DISTINCT t.* FROM poker_tables t LEFT JOIN poker_table_players p ON p.table_id = t.id
       WHERE t.status <> 'finished' AND (t.owner_id = $1 OR (p.user_id = $1 AND p.status = 'joined'))
       ORDER BY t.created_at DESC`,
      [me.id]
    );
    const invitesRes = await pool.query(
      `SELECT t.id AS table_id, t.id, t.title AS table_name, t.title AS name
       FROM poker_table_players p JOIN poker_tables t ON t.id = p.table_id
       WHERE p.user_id = $1 AND p.status = 'invited' AND t.status <> 'finished'`,
      [me.id]
    );
    return res.json({ ok: true, tables: tablesRes.rows.map((t) => ({ ...t, name: t.title })), invites: invitesRes.rows });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Masalar alınamadı." });
  }
});

app.post("/api/poker/tables", async (req, res) => {
  const client = await pool.connect();
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const title = String(req.body.name || req.body.title || "Poker").trim().slice(0, 60);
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
      `INSERT INTO poker_tables (title, owner_id, game_type, variant, max_seats, starting_chips, min_raise, deck_config, dealer_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $2) RETURNING *`,
      [title, me.id, gameType, variant, maxSeats, startingChips, Math.max(10, Math.floor(startingChips / 50)), JSON.stringify(deckConfig)]
    );
    const tbl = tblRes.rows[0];
    await client.query(
      "INSERT INTO poker_table_players (table_id, user_id, seat_number, status, chips, total_granted_chips) VALUES ($1, $2, 1, 'joined', $3, $3)",
      [tbl.id, me.id, startingChips]
    );
    let seatNo = 2;
    for (const inv of invites) {
      if (seatNo > maxSeats) break;
      const u = await findUserByIdentifier(client, inv);
      if (u && u.id !== me.id) {
        await client.query(
          "INSERT INTO poker_table_players (table_id, user_id, seat_number, status, chips, total_granted_chips) VALUES ($1, $2, $3, 'invited', $4, $4) ON CONFLICT DO NOTHING",
          [tbl.id, u.id, seatNo++, startingChips]
        );
      }
    }
    await client.query("COMMIT");
    return res.json({ ok: true, id: tbl.id, table: { ...tbl, name: tbl.title } });
  } catch (err) {
    await client.query("ROLLBACK");
    return res.status(500).json({ ok: false, message: "Masa oluşturulamadı." });
  } finally {
    client.release();
  }
});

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
