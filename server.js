const http = require("http");
const fs = require("fs");
const pathModule = require("path");
const crypto = require("crypto");
const { URL } = require("url");
const { Pool } = require("pg");
const { handleGamesApi } = require("./gamesEngine");

const PORT = Number(process.env.PORT || 4000);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : false,
});

const STATIC_FILES = {
  "/games.html": { file: "games.html", mime: "text/html; charset=utf-8" },
  "/lobby.html": { file: "lobby.html", mime: "text/html; charset=utf-8" },
  "/social.html": { file: "social.html", mime: "text/html; charset=utf-8" },
  "/table.html": { file: "table.html", mime: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", mime: "text/html; charset=utf-8" },
  "/i18n.js": { file: "i18n.js", mime: "application/javascript; charset=utf-8" },
};

async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      nickname VARCHAR(64),
      avatar TEXT,
      avatar_url TEXT,
      avatar_data BYTEA,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      last_login_at TIMESTAMP DEFAULT NOW()
    )
  `);

  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT").catch(() => {});
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT").catch(() => {});
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data BYTEA").catch(() => {});

  await pool.query(`
    CREATE TABLE IF NOT EXISTS poker_tables (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      variant TEXT NOT NULL DEFAULT 'texas',
      max_seats INTEGER NOT NULL DEFAULT 6,
      starting_chips INTEGER NOT NULL DEFAULT 1000,
      excluded_ranks JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'lobby',
      current_round TEXT NOT NULL DEFAULT 'preflop',
      dealing_step TEXT NOT NULL DEFAULT 'betting',
      pot INTEGER NOT NULL DEFAULT 0,
      current_bet INTEGER NOT NULL DEFAULT 0,
      min_raise INTEGER NOT NULL DEFAULT 20,
      hand_number INTEGER NOT NULL DEFAULT 0,
      current_turn_user_id INTEGER,
      current_dealer_user_id INTEGER,
      community_cards JSONB NOT NULL DEFAULT '[]'::jsonb,
      shared_card TEXT,
      last_hand_summary TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS poker_table_players (
      id SERIAL PRIMARY KEY,
      table_id INTEGER NOT NULL REFERENCES poker_tables(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seat_number INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'joined',
      chips INTEGER NOT NULL DEFAULT 1000,
      total_granted_chips INTEGER NOT NULL DEFAULT 1000,
      current_bet INTEGER NOT NULL DEFAULT 0,
      folded BOOLEAN NOT NULL DEFAULT FALSE,
      all_in BOOLEAN NOT NULL DEFAULT FALSE,
      is_dealer BOOLEAN NOT NULL DEFAULT FALSE,
      is_sb BOOLEAN NOT NULL DEFAULT FALSE,
      is_bb BOOLEAN NOT NULL DEFAULT FALSE,
      rebuy_requested BOOLEAN NOT NULL DEFAULT FALSE,
      rebuy_amount INTEGER NOT NULL DEFAULT 0,
      hand_rank_label TEXT DEFAULT '',
      hole_cards JSONB NOT NULL DEFAULT '[]'::jsonb,
      hidden_cards_count INTEGER NOT NULL DEFAULT 0,
      UNIQUE(table_id, user_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS friend_requests (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(sender_id, target_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_friends (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (user_id, friend_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS groups (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS group_members (
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'joined',
      invited_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (group_id, user_id)
    )
  `);
}

function normalizeEmail(val) {
  return String(val || "").trim().toLowerCase();
}

function getPublicName(user) {
  if (!user) return "Player";
  return String(user.nickname || "").trim() || String(user.email || "").split("@")[0] || "Player";
}

function parseIdentifierList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((x) => String(x || "").trim()).filter(Boolean);
  return String(raw)
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const raw = String(storedHash || "");
  if (!raw) return false;
  if (raw.startsWith("scrypt:")) {
    const parts = raw.split(":");
    if (parts.length !== 3) return false;
    const [, salt, keyHex] = parts;
    const derived = crypto.scryptSync(String(password), salt, 64);
    const keyBuf = Buffer.from(keyHex, "hex");
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  }
  const passBuf = Buffer.from(String(password), "utf8");
  const rawBuf = Buffer.from(raw, "utf8");
  if (passBuf.length !== rawBuf.length) return false;
  return crypto.timingSafeEqual(passBuf, rawBuf);
}

async function getUserByEmail(email) {
  if (!email) return null;
  const { rows } = await pool.query("SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1", [email]);
  return rows[0] || null;
}

async function findUserByEmailOrNickname(ident) {
  const clean = String(ident || "").trim();
  if (!clean) return null;
  const { rows } = await pool.query(
    "SELECT * FROM users WHERE LOWER(email) = LOWER($1) OR LOWER(nickname) = LOWER($1) LIMIT 1",
    [clean]
  );
  return rows[0] || null;
}

function trMsg(req, key, params = {}, parsedUrl = null, body = null) {
  const lang = String(
    (body && body.lang) ||
      (parsedUrl && parsedUrl.searchParams && parsedUrl.searchParams.get("lang")) ||
      req.headers["x-lang"] ||
      "tr"
  ).toLowerCase();

  const dict = {
    tr: {
      userNotFound: "Kullanici bulunamadi.",
      tableNotFound: "Masa bulunamadi.",
      notTableMember: "Bu masanin uyesi degilsiniz.",
      cannotAct: "Bu islemi yapmaya yetkiniz yok.",
      notBettingPhase: "Oyun su anda aktif degil.",
      notYourTurn: "Sira sizde degil.",
      invalidAction: "Gecersiz istek veya aksiyon.",
      serverError: "Sunucu hatasi olustu.",
      tableCreated: `${params.title || "Masa"} olusturuldu.`,
      tableInviteDeclined: "Davet reddedildi.",
      tableJoinedSeat: "Masaya katildiniz.",
      missingCredentials: "E-posta ve sifre zorunludur.",
      invalidCredentials: "Gecersiz e-posta veya sifre.",
      emailExists: "Bu e-posta adresi zaten kayitli.",
      nicknameExists: "Bu kullanici adi zaten kullanimda.",
      weakPassword: "Sifre en az 6 karakter olmalidir.",
      registered: "Kayit basarili.",
      profileSaved: "Profil guncellendi.",
      friendAdded: "Arkadas eklendi.",
      groupCreated: "Grup olusturuldu.",
    },
    en: {
      userNotFound: "User not found.",
      tableNotFound: "Table not found.",
      notTableMember: "You are not a member of this table.",
      cannotAct: "You are not allowed to perform this action.",
      notBettingPhase: "Game is not currently active.",
      notYourTurn: "It is not your turn.",
      invalidAction: "Invalid request or action.",
      serverError: "Internal server error.",
      tableCreated: `${params.title || "Table"} created.`,
      tableInviteDeclined: "Invite declined.",
      tableJoinedSeat: "Joined table.",
      missingCredentials: "Email and password are required.",
      invalidCredentials: "Invalid email or password.",
      emailExists: "Email is already registered.",
      nicknameExists: "Nickname is already in use.",
      weakPassword: "Password must be at least 6 characters.",
      registered: "Registration successful.",
      profileSaved: "Profile updated.",
      friendAdded: "Friend added.",
      groupCreated: "Group created.",
    },
  };

  const pack = dict[lang] || dict.en;
  return pack[key] || dict.tr[key] || key;
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
      if (raw.length > 2_000_000) {
        reject(new Error("Payload too large"));
      }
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

function serveStaticFile(res, fileEntry) {
  const fullPath = pathModule.join(__dirname, fileEntry.file);
  if (!fs.existsSync(fullPath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  res.writeHead(200, { "Content-Type": fileEntry.mime });
  fs.createReadStream(fullPath).pipe(res);
}

function serializeUser(user) {
  const avatarVal = user.avatar || user.avatar_url || "";
  return {
    id: user.id,
    email: user.email,
    nickname: user.nickname || null,
    name: getPublicName(user),
    avatar: avatarVal,
    avatar_url: avatarVal,
    has_avatar: Boolean(avatarVal || user.avatar_data),
  };
}

function buildDeckConfig(excludedRanksRaw) {
  const excluded = new Set(
    (Array.isArray(excludedRanksRaw) ? excludedRanksRaw : []).map((x) => Number(x))
  );
  return {
    allow2: !excluded.has(2),
    allow3: !excluded.has(3),
    allow4: !excluded.has(4),
    allow5: !excluded.has(5),
  };
}

async function getPokerOverviewForUser(user) {
  const userId = Number(user.id);
  const { rows: tableRows } = await pool.query(
    `SELECT DISTINCT t.*, u.email AS owner_email, u.nickname AS owner_nickname
     FROM poker_tables t
     LEFT JOIN users u ON u.id = t.owner_id
     LEFT JOIN poker_table_players ptp ON ptp.table_id = t.id
     WHERE t.status <> 'closed'
       AND (
         t.owner_id = $1
         OR (ptp.user_id = $1 AND ptp.status = 'joined')
       )
     ORDER BY t.id DESC`,
    [userId]
  );

  const { rows: inviteRows } = await pool.query(
    `SELECT t.id AS table_id, t.title AS table_name, t.variant, t.starting_chips,
            u.email AS from_email, u.nickname AS from_nickname
     FROM poker_table_players ptp
     JOIN poker_tables t ON t.id = ptp.table_id
     LEFT JOIN users u ON u.id = t.owner_id
     WHERE ptp.user_id = $1 AND ptp.status = 'invited' AND t.status <> 'closed'
     ORDER BY t.id DESC`,
    [userId]
  );

  return {
    invites: inviteRows.map((inv) => ({
      table_id: inv.table_id,
      table_name: inv.table_name,
      from_email: inv.from_email || "",
      inviter: inv.from_nickname || inv.from_email || "",
      variant: inv.variant,
      starting_chips: inv.starting_chips,
    })),
    tables: tableRows.map((t) => ({
      id: t.id,
      name: t.title,
      title: t.title,
      variant: t.variant,
      max_seats: t.max_seats,
      starting_chips: t.starting_chips,
      status: t.status,
      pot: t.pot,
      hand_number: t.hand_number,
    })),
  };
}

async function getFullTablePayload(tableId, viewerUserId) {
  const { rows: tRows } = await pool.query(
    `SELECT t.*, u.email AS owner_email, u.nickname AS owner_nickname,
            d.email AS dealer_email, d.nickname AS dealer_nickname
     FROM poker_tables t
     LEFT JOIN users u ON u.id = t.owner_id
     LEFT JOIN users d ON d.id = t.current_dealer_user_id
     WHERE t.id = $1
     LIMIT 1`,
    [tableId]
  );
  const tbl = tRows[0];
  if (!tbl) return null;

  const { rows: pRows } = await pool.query(
    `SELECT ptp.*, u.email, u.nickname, u.avatar, u.avatar_url, u.avatar_data
     FROM poker_table_players ptp
     JOIN users u ON u.id = ptp.user_id
     WHERE ptp.table_id = $1
     ORDER BY ptp.seat_number ASC, ptp.id ASC`,
    [tableId]
  );

  const acceptedCount = pRows.filter((p) => p.status === "joined").length;
  const isZpoker = String(tbl.variant || "").startsWith("zpoker");
  const dealerId = Number(tbl.current_dealer_user_id || tbl.owner_id || 0);

  return {
    id: tbl.id,
    title: tbl.title,
    variant: tbl.variant,
    game_type: isZpoker ? "zpoker" : "texas",
    max_seats: tbl.max_seats,
    starting_chips: tbl.starting_chips,
    excluded_ranks: Array.isArray(tbl.excluded_ranks) ? tbl.excluded_ranks : [],
    deck_config: buildDeckConfig(tbl.excluded_ranks),
    status: tbl.status,
    current_round: tbl.current_round || "preflop",
    dealing_step: tbl.dealing_step || "betting",
    pot: Number(tbl.pot || 0),
    current_bet: Number(tbl.current_bet || 0),
    min_raise: Number(tbl.min_raise || 20),
    hand_number: Number(tbl.hand_number || 0),
    current_turn_user_id: tbl.current_turn_user_id ? Number(tbl.current_turn_user_id) : null,
    current_dealer_user_id: dealerId || null,
    current_dealer_display:
      String(tbl.dealer_nickname || "").trim() ||
      String(tbl.dealer_email || "").trim() ||
      String(tbl.owner_nickname || "").trim() ||
      String(tbl.owner_email || "").trim() ||
      "-",
    current_dealer_email: tbl.dealer_email || tbl.owner_email || "",
    owner_id: tbl.owner_id ? Number(tbl.owner_id) : null,
    owner_email: tbl.owner_email || "",
    is_owner: Number(tbl.owner_id) === Number(viewerUserId),
    is_current_dealer: dealerId > 0 && dealerId === Number(viewerUserId),
    accepted_count: acceptedCount,
    community_cards: Array.isArray(tbl.community_cards) ? tbl.community_cards : [],
    shared_card: tbl.shared_card || null,
    last_hand_summary: tbl.last_hand_summary || "",
    players: pRows.map((p) => {
      const startChips = Number(tbl.starting_chips || 1000);
      const granted = Number(p.total_granted_chips || startChips);
      const chips = Number(p.chips || 0);
      const lostOver80 = granted > 0 && chips <= granted * 0.2;
      const holeCards = Array.isArray(p.hole_cards) ? p.hole_cards : [];
      return {
        user_id: Number(p.user_id),
        email: p.email,
        nickname: p.nickname || null,
        display_name: getPublicName(p),
        has_avatar: Boolean(p.avatar || p.avatar_url || p.avatar_data),
        seat_number: Number(p.seat_number || 1),
        status: p.status,
        chips,
        total_granted_chips: granted,
        current_bet: Number(p.current_bet || 0),
        folded: Boolean(p.folded),
        all_in: Boolean(p.all_in),
        is_dealer: Boolean(p.is_dealer),
        is_sb: Boolean(p.is_sb),
        is_bb: Boolean(p.is_bb),
        lost_over_80: lostOver80,
        rebuy_requested: Boolean(p.rebuy_requested),
        rebuy_amount: Number(p.rebuy_amount || startChips),
        hand_rank_label: p.hand_rank_label || "",
        hole_cards: Number(p.user_id) === Number(viewerUserId) ? holeCards : [],
        hidden_cards_count:
          Number(p.user_id) === Number(viewerUserId) ? 0 : Number(p.hidden_cards_count || 0),
      };
    }),
  };
}

async function getFriendsPayloadForUser(userId) {
  const uid = Number(userId);
  const { rows: friendsRows } = await pool.query(
    `SELECT u.id AS friend_id, u.email AS friend_email, u.nickname AS friend_nickname,
            u.avatar, u.avatar_url, u.avatar_data
     FROM user_friends uf
     JOIN users u ON u.id = uf.friend_id
     WHERE uf.user_id = $1
     ORDER BY LOWER(COALESCE(u.nickname, u.email)) ASC`,
    [uid]
  );

  const { rows: incomingRows } = await pool.query(
    `SELECT fr.id AS request_id, u.id AS sender_id, u.email AS sender_email, u.nickname AS sender_nickname,
            u.avatar, u.avatar_url, u.avatar_data
     FROM friend_requests fr
     JOIN users u ON u.id = fr.sender_id
     WHERE fr.target_id = $1 AND fr.status = 'pending'
     ORDER BY fr.id DESC`,
    [uid]
  );

  const { rows: outgoingRows } = await pool.query(
    `SELECT fr.id AS request_id, u.id AS target_id, u.email AS target_email, u.nickname AS target_nickname,
            u.avatar, u.avatar_url, u.avatar_data
     FROM friend_requests fr
     JOIN users u ON u.id = fr.target_id
     WHERE fr.sender_id = $1 AND fr.status = 'pending'
     ORDER BY fr.id DESC`,
    [uid]
  );

  return {
    friends: friendsRows.map((f) => ({
      friend_id: Number(f.friend_id),
      email: f.friend_email,
      nickname: f.friend_nickname || null,
      friend_email: f.friend_email,
      friend_display: getPublicName({ email: f.friend_email, nickname: f.friend_nickname }),
      friend_short: getPublicName({ email: f.friend_email, nickname: f.friend_nickname }),
      friend_has_avatar: Boolean(f.avatar || f.avatar_url || f.avatar_data),
    })),
    incoming: incomingRows.map((r) => ({
      request_id: Number(r.request_id),
      sender_id: Number(r.sender_id),
      sender_email: r.sender_email,
      sender_display: getPublicName({ email: r.sender_email, nickname: r.sender_nickname }),
      sender_short: getPublicName({ email: r.sender_email, nickname: r.sender_nickname }),
      sender_has_avatar: Boolean(r.avatar || r.avatar_url || r.avatar_data),
    })),
    outgoing: outgoingRows.map((r) => ({
      request_id: Number(r.request_id),
      target_id: Number(r.target_id),
      target_email: r.target_email,
      target_display: getPublicName({ email: r.target_email, nickname: r.target_nickname }),
      target_short: getPublicName({ email: r.target_email, nickname: r.target_nickname }),
      target_has_avatar: Boolean(r.avatar || r.avatar_url || r.avatar_data),
    })),
  };
}

async function getGroupsPayloadForUser(userId) {
  const uid = Number(userId);
  const { rows: myGroupRows } = await pool.query(
    `SELECT g.id AS group_id, g.name AS group_name, g.owner_id, gm.role AS my_role,
            u.email AS owner_email, u.nickname AS owner_nickname
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id
     LEFT JOIN users u ON u.id = g.owner_id
     WHERE gm.user_id = $1 AND gm.status = 'joined' AND g.status = 'active'
     ORDER BY g.id DESC`,
    [uid]
  );

  const groupIds = myGroupRows.map((g) => Number(g.group_id));
  const membersByGroup = new Map();

  if (groupIds.length > 0) {
    const { rows: mRows } = await pool.query(
      `SELECT gm.group_id, gm.user_id, gm.role, gm.status, u.email, u.nickname
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ANY($1::int[]) AND gm.status = 'joined'
       ORDER BY gm.created_at ASC`,
      [groupIds]
    );
    for (const m of mRows) {
      const gid = Number(m.group_id);
      if (!membersByGroup.has(gid)) membersByGroup.set(gid, []);
      membersByGroup.get(gid).push({
        user_id: Number(m.user_id),
        email: m.email,
        nickname: m.nickname || null,
        short_name: getPublicName(m),
        role: m.role,
      });
    }
  }

  const { rows: inviteRows } = await pool.query(
    `SELECT g.id AS group_id, g.name AS group_name, g.owner_id,
            u.email AS owner_email, u.nickname AS owner_nickname,
            inv.email AS invited_by_email, inv.nickname AS invited_by_nickname
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id
     LEFT JOIN users u ON u.id = g.owner_id
     LEFT JOIN users inv ON inv.id = gm.invited_by_user_id
     WHERE gm.user_id = $1 AND gm.status = 'invited' AND g.status = 'active'
     ORDER BY g.id DESC`,
    [uid]
  );

  return {
    groups: myGroupRows.map((g) => {
      const gid = Number(g.group_id);
      const members = membersByGroup.get(gid) || [];
      return {
        id: gid,
        group_id: gid,
        name: g.group_name,
        group_name: g.group_name,
        my_role: g.my_role || (Number(g.owner_id) === uid ? "owner" : "member"),
        members: members.map((m) => m.short_name || m.email),
        member_details: members,
      };
    }),
    invites: inviteRows.map((inv) => ({
      group_id: Number(inv.group_id),
      group_name: inv.group_name,
      owner_email: inv.owner_email || "",
      invited_by_email: inv.invited_by_email || inv.owner_email || "",
      invited_by_display: getPublicName({
        email: inv.invited_by_email || inv.owner_email,
        nickname: inv.invited_by_nickname || inv.owner_nickname,
      }),
    })),
  };
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const path = parsedUrl.pathname;

  if (req.method === "GET" && path === "/api/health") {
    return sendJson(res, 200, { ok: true, service: "games-server" });
  }

  if (req.method === "GET" && STATIC_FILES[path]) {
    return serveStaticFile(res, STATIC_FILES[path]);
  }

  if (req.method === "POST" && path === "/api/auth/register") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const nicknameRaw = String(body.nickname || "").trim();
      const nickname = nicknameRaw ? nicknameRaw.slice(0, 32) : null;

      if (!email || !password) {
        return sendJson(res, 400, {
          ok: false,
          message: trMsg(req, "missingCredentials", {}, parsedUrl, body),
        });
      }

      if (password.length < 6) {
        return sendJson(res, 400, {
          ok: false,
          message: trMsg(req, "weakPassword", {}, parsedUrl, body),
        });
      }

      const existing = await getUserByEmail(email);
      if (existing) {
        return sendJson(res, 409, {
          ok: false,
          message: trMsg(req, "emailExists", {}, parsedUrl, body),
        });
      }

      const passwordHash = hashPassword(password);
      const { rows } = await pool.query(
        `INSERT INTO users (email, password_hash, nickname)
         VALUES ($1, $2, $3)
         RETURNING id, email, nickname, avatar, avatar_url`,
        [email, passwordHash, nickname]
      );

      return sendJson(res, 201, {
        ok: true,
        message: trMsg(req, "registered", {}, parsedUrl, body),
        user: serializeUser(rows[0]),
      });
    } catch (err) {
      if (err && err.code === "23505") {
        const msgKey = String(err.constraint || "").includes("nickname") ? "nicknameExists" : "emailExists";
        return sendJson(res, 409, {
          ok: false,
          message: trMsg(req, msgKey, {}, parsedUrl),
        });
      }
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (req.method === "POST" && path === "/api/auth/login") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      if (!email || !password) {
        return sendJson(res, 400, {
          ok: false,
          message: trMsg(req, "missingCredentials", {}, parsedUrl, body),
        });
      }
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 401, {
          ok: false,
          message: trMsg(req, "invalidCredentials", {}, parsedUrl, body),
        });
      }
      const storedPass = String(user.password_hash || user.password || "");
      if (!verifyPassword(password, storedPass)) {
        return sendJson(res, 401, {
          ok: false,
          message: trMsg(req, "invalidCredentials", {}, parsedUrl, body),
        });
      }
      await pool.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]).catch(() => {});
      return sendJson(res, 200, {
        ok: true,
        user: serializeUser(user),
      });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/profile" && (req.method === "GET" || req.method === "PUT")) {
    try {
      if (req.method === "GET") {
        const email = normalizeEmail(parsedUrl.searchParams.get("email"));
        if (!email) {
          return sendJson(res, 400, { ok: false, message: trMsg(req, "missingCredentials", {}, parsedUrl) });
        }
        const user = await getUserByEmail(email);
        if (!user) {
          return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
        }
        return sendJson(res, 200, { ok: true, user: serializeUser(user) });
      }

      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      if (!email) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "missingCredentials", {}, parsedUrl, body) });
      }
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }

      const nickname =
        body.nickname !== undefined
          ? String(body.nickname || "").trim().slice(0, 32) || null
          : user.nickname || null;
      const avatar =
        body.avatar !== undefined ? String(body.avatar || "").trim() : user.avatar || user.avatar_url || "";

      const { rows } = await pool.query(
        `UPDATE users SET nickname = $1, avatar = $2, avatar_url = $2, updated_at = NOW()
         WHERE id = $3 RETURNING *`,
        [nickname, avatar, user.id]
      );
      const updated = rows[0] || { ...user, nickname, avatar };

      return sendJson(res, 200, {
        ok: true,
        message: trMsg(req, "profileSaved", {}, parsedUrl, body),
        user: serializeUser(updated),
      });
    } catch (err) {
      if (err && err.code === "23505") {
        return sendJson(res, 409, { ok: false, message: trMsg(req, "nicknameExists", {}, parsedUrl) });
      }
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  // --- POKER ENDPOINTS (POSTGRESQL) ---
  if (req.method === "GET" && path === "/api/poker") {
    try {
      const email = normalizeEmail(parsedUrl.searchParams.get("email"));
      if (!email) {
        return sendJson(res, 200, { ok: true, invites: [], tables: [] });
      }
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
      }
      const overview = await getPokerOverviewForUser(user);
      return sendJson(res, 200, { ok: true, ...overview });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (req.method === "POST" && path === "/api/poker/tables") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const owner = await getUserByEmail(email);
      if (!owner) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }

      const title = String(body.name || body.title || "Salomanje Masası").trim().slice(0, 60) || "Salomanje Masası";
      const variant = String(body.variant || "texas").trim();
      const maxSeats = Math.max(2, Math.min(9, Number(body.max_seats) || 6));
      const startingChips = Math.max(100, Number(body.starting_chips) || 1000);
      const excludedRanks = Array.isArray(body.excluded_ranks)
        ? body.excluded_ranks.map((n) => Number(n)).filter((n) => [2, 3, 4, 5].includes(n))
        : [];

      const { rows } = await pool.query(
        `INSERT INTO poker_tables (
          owner_id, title, variant, max_seats, starting_chips, excluded_ranks,
          status, current_dealer_user_id, current_turn_user_id
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'lobby', $1, $1)
        RETURNING *`,
        [owner.id, title, variant, maxSeats, startingChips, JSON.stringify(excludedRanks)]
      );
      const createdTable = rows[0];

      await pool.query(
        `INSERT INTO poker_table_players (
          table_id, user_id, seat_number, status, chips, total_granted_chips, is_dealer
        ) VALUES ($1, $2, 1, 'joined', $3, $3, TRUE)
        ON CONFLICT (table_id, user_id) DO NOTHING`,
        [createdTable.id, owner.id, startingChips]
      );

      const inviteList = Array.isArray(body.invites) ? body.invites : parseIdentifierList(body.invites);
      let nextSeat = 2;
      for (const ident of inviteList) {
        if (nextSeat > maxSeats) break;
        const targetUser = await findUserByEmailOrNickname(ident);
        if (!targetUser || Number(targetUser.id) === Number(owner.id)) continue;
        await pool.query(
          `INSERT INTO poker_table_players (
            table_id, user_id, seat_number, status, chips, total_granted_chips
          ) VALUES ($1, $2, $3, 'invited', $4, $4)
          ON CONFLICT (table_id, user_id) DO NOTHING`,
          [createdTable.id, targetUser.id, nextSeat, startingChips]
        );
        nextSeat += 1;
      }

      const fullTable = await getFullTablePayload(createdTable.id, owner.id);
      return sendJson(res, 201, {
        ok: true,
        id: createdTable.id,
        table: fullTable,
        message: trMsg(req, "tableCreated", { title }, parsedUrl, body),
      });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (req.method === "GET" && path === "/api/poker/table") {
    try {
      const email = normalizeEmail(parsedUrl.searchParams.get("email"));
      const tableId = Number(parsedUrl.searchParams.get("tableId"));
      if (!Number.isInteger(tableId) || tableId <= 0) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl) });
      }
      const user = email ? await getUserByEmail(email) : null;
      if (email && !user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
      }
      const payload = await getFullTablePayload(tableId, user ? user.id : 0);
      if (!payload) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl) });
      }
      return sendJson(res, 200, { ok: true, table: payload });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (req.method === "POST" && path === "/api/poker/start") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const tableId = Number(body.tableId);
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }
      const { rows } = await pool.query("SELECT * FROM poker_tables WHERE id = $1 LIMIT 1", [tableId]);
      const tbl = rows[0];
      if (!tbl) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
      }
      if (Number(tbl.owner_id) !== Number(user.id) && Number(tbl.current_dealer_user_id) !== Number(user.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "cannotAct", {}, parsedUrl, body) });
      }

      const nextHand = Number(tbl.hand_number || 0) + 1;
      await pool.query(
        `UPDATE poker_tables
         SET status = 'in_progress', current_round = 'preflop', dealing_step = 'betting',
             hand_number = $1, current_turn_user_id = $2
         WHERE id = $3`,
        [nextHand, user.id, tableId]
      );
      await pool.query(
        `UPDATE poker_table_players
         SET current_bet = 0, folded = FALSE, all_in = FALSE
         WHERE table_id = $1 AND status = 'joined'`,
        [tableId]
      );

      const fullTable = await getFullTablePayload(tableId, user.id);
      return sendJson(res, 200, { ok: true, table: fullTable });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (req.method === "POST" && path === "/api/poker/action") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const tableId = Number(body.tableId);
      const act = String(body.action || "").trim().toLowerCase();
      const raiseAmt = Math.max(0, Number(body.raiseAmount || 0));

      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }
      const { rows: tRows } = await pool.query("SELECT * FROM poker_tables WHERE id = $1 LIMIT 1", [tableId]);
      const tbl = tRows[0];
      if (!tbl) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
      }

      const { rows: pRows } = await pool.query(
        "SELECT * FROM poker_table_players WHERE table_id = $1 AND user_id = $2 LIMIT 1",
        [tableId, user.id]
      );
      const player = pRows[0];
      if (!player || player.status !== "joined") {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "notTableMember", {}, parsedUrl, body) });
      }

      if (act === "fold") {
        await pool.query("UPDATE poker_table_players SET folded = TRUE WHERE id = $1", [player.id]);
      } else if (act === "raise" && raiseAmt > 0) {
        const pay = Math.min(Number(player.chips || 0), raiseAmt);
        const newBet = Number(tbl.current_bet || 0) + pay;
        await pool.query(
          "UPDATE poker_table_players SET chips = chips - $1, current_bet = current_bet + $1 WHERE id = $2",
          [pay, player.id]
        );
        await pool.query(
          "UPDATE poker_tables SET pot = pot + $1, current_bet = $2 WHERE id = $3",
          [pay, newBet, tableId]
        );
      } else if (act === "call") {
        const diff = Math.max(0, Number(tbl.current_bet || 0) - Number(player.current_bet || 0));
        const pay = Math.min(Number(player.chips || 0), diff);
        await pool.query(
          "UPDATE poker_table_players SET chips = chips - $1, current_bet = current_bet + $1 WHERE id = $2",
          [pay, player.id]
        );
        await pool.query("UPDATE poker_tables SET pot = pot + $1 WHERE id = $2", [pay, tableId]);
      } else if (act === "allin") {
        const pay = Math.max(0, Number(player.chips || 0));
        await pool.query(
          "UPDATE poker_table_players SET chips = 0, current_bet = current_bet + $1, all_in = TRUE WHERE id = $2",
          [pay, player.id]
        );
        await pool.query(
          "UPDATE poker_tables SET pot = pot + $1, current_bet = GREATEST(current_bet, $2) WHERE id = $3",
          [pay, Number(player.current_bet || 0) + pay, tableId]
        );
      }

      const fullTable = await getFullTablePayload(tableId, user.id);
      return sendJson(res, 200, { ok: true, table: fullTable });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (req.method === "POST" && path === "/api/poker/leave") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const tableId = Number(body.tableId);
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }
      await pool.query(
        "UPDATE poker_table_players SET status = 'left' WHERE table_id = $1 AND user_id = $2",
        [tableId, user.id]
      );
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  // --- FRIENDS ENDPOINTS (POSTGRESQL) ---
  if (path === "/api/friends" && req.method === "GET") {
    try {
      const email = normalizeEmail(parsedUrl.searchParams.get("email"));
      if (!email) {
        return sendJson(res, 200, { ok: true, friends: [], incoming: [], outgoing: [] });
      }
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
      }
      const payload = await getFriendsPayloadForUser(user.id);
      return sendJson(res, 200, { ok: true, ...payload });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/friends" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const targetIdent = String(body.target || body.targetEmail || "").trim();
      const me = await getUserByEmail(email);
      if (!me) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }
      if (!targetIdent) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const targetUser = await findUserByEmailOrNickname(targetIdent);
      if (!targetUser) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }
      if (Number(targetUser.id) !== Number(me.id)) {
        await pool.query(
          `INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [me.id, targetUser.id]
        );
        await pool.query(
          `INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [targetUser.id, me.id]
        );
      }
      const payload = await getFriendsPayloadForUser(me.id);
      return sendJson(res, 200, {
        ok: true,
        message: trMsg(req, "friendAdded", {}, parsedUrl, body),
        ...payload,
      });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/friends/request" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const targetIdent = String(body.targetEmail || body.target || "").trim();
      const me = await getUserByEmail(email);
      if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      const target = await findUserByEmailOrNickname(targetIdent);
      if (!target) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      if (Number(target.id) === Number(me.id)) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }

      await pool.query(
        `INSERT INTO friend_requests (sender_id, target_id, status)
         VALUES ($1, $2, 'pending')
         ON CONFLICT (sender_id, target_id) DO UPDATE SET status = 'pending'`,
        [me.id, target.id]
      );
      return sendJson(res, 200, { ok: true, message: trMsg(req, "friendAdded", {}, parsedUrl, body) });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/friends/respond" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const requestId = Number(body.requestId);
      const action = String(body.action || "").trim().toLowerCase();
      const me = await getUserByEmail(email);
      if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });

      const { rows } = await pool.query(
        "SELECT * FROM friend_requests WHERE id = $1 AND target_id = $2 LIMIT 1",
        [requestId, me.id]
      );
      const reqRow = rows[0];
      if (!reqRow) return sendJson(res, 404, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });

      if (action === "accept") {
        await pool.query("UPDATE friend_requests SET status = 'accepted' WHERE id = $1", [requestId]);
        await pool.query("INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
          me.id,
          reqRow.sender_id,
        ]);
        await pool.query("INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
          reqRow.sender_id,
          me.id,
        ]);
      } else {
        await pool.query("UPDATE friend_requests SET status = 'declined' WHERE id = $1", [requestId]);
      }
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/friends/remove" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const friendId = Number(body.friendId);
      const me = await getUserByEmail(email);
      if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      await pool.query(
        "DELETE FROM user_friends WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)",
        [me.id, friendId]
      );
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  // --- GROUPS ENDPOINTS (POSTGRESQL) ---
  if (path === "/api/groups" && req.method === "GET") {
    try {
      const email = normalizeEmail(parsedUrl.searchParams.get("email"));
      if (!email) {
        return sendJson(res, 200, { ok: true, groups: [], invites: [] });
      }
      const user = await getUserByEmail(email);
      if (!user) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
      }
      const payload = await getGroupsPayloadForUser(user.id);
      return sendJson(res, 200, { ok: true, ...payload });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/groups" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const name = String(body.name || "").trim().slice(0, 80);
      const me = await getUserByEmail(email);
      if (!me) {
        return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
      }
      if (!name) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }

      const { rows } = await pool.query(
        "INSERT INTO groups (owner_id, name, status) VALUES ($1, $2, 'active') RETURNING *",
        [me.id, name]
      );
      const groupRow = rows[0];

      await pool.query(
        `INSERT INTO group_members (group_id, user_id, role, status, invited_by_user_id)
         VALUES ($1, $2, 'owner', 'joined', $2)
         ON CONFLICT (group_id, user_id) DO UPDATE SET status = 'joined', role = 'owner'`,
        [groupRow.id, me.id]
      );

      const memberIdents = Array.isArray(body.members) ? body.members : parseIdentifierList(body.members);
      for (const ident of memberIdents) {
        const target = await findUserByEmailOrNickname(ident);
        if (!target || Number(target.id) === Number(me.id)) continue;
        await pool.query(
          `INSERT INTO group_members (group_id, user_id, role, status, invited_by_user_id)
           VALUES ($1, $2, 'member', 'joined', $3)
           ON CONFLICT (group_id, user_id) DO NOTHING`,
          [groupRow.id, target.id, me.id]
        );
      }

      const payload = await getGroupsPayloadForUser(me.id);
      return sendJson(res, 201, {
        ok: true,
        group: { id: groupRow.id, name: groupRow.name },
        message: trMsg(req, "groupCreated", {}, parsedUrl, body),
        ...payload,
      });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/groups/invite" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const groupId = Number(body.groupId);
      const me = await getUserByEmail(email);
      if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });

      const idents = Array.isArray(body.emails) ? body.emails : parseIdentifierList(body.emails);
      for (const ident of idents) {
        const target = await findUserByEmailOrNickname(ident);
        if (!target) continue;
        await pool.query(
          `INSERT INTO group_members (group_id, user_id, role, status, invited_by_user_id)
           VALUES ($1, $2, 'member', 'invited', $3)
           ON CONFLICT (group_id, user_id) DO NOTHING`,
          [groupId, target.id, me.id]
        );
      }
      return sendJson(res, 200, { ok: true, message: trMsg(req, "groupCreated", {}, parsedUrl, body) });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/groups/respond" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const groupId = Number(body.groupId);
      const action = String(body.action || "").trim().toLowerCase();
      const me = await getUserByEmail(email);
      if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });

      const nextStatus = action === "accept" ? "joined" : "declined";
      await pool.query(
        "UPDATE group_members SET status = $1 WHERE group_id = $2 AND user_id = $3",
        [nextStatus, groupId, me.id]
      );
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path.startsWith("/api/games/")) {
    try {
      const handled = await handleGamesApi({
        req,
        res,
        path,
        parsedUrl,
        readBody,
        sendJson,
        trMsg,
        helpers: {
          normalizeEmail,
          getUserByEmail,
          getPublicName,
          parseIdentifierList,
          findUserByEmailOrNickname,
        },
      });
      if (handled !== false) return;
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  return sendJson(res, 404, { ok: false, message: "Not found" });
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use.`);
    process.exit(1);
  }
  console.error("Server error:", err);
  process.exit(1);
});

ensureTables()
  .then(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`Server listening on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Database schema initialization failed:", err);
    process.exit(1);
  });