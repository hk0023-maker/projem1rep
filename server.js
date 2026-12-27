"use strict";

const path = require("path");
const http = require("http");
const express = require("express");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT || 4000);
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error("DATABASE_URL ortam değişkeni tanımlı değil.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : false,
});

const ALLOWED_POKER_VARIANTS = new Set(["texas", "zpoker", "zpoker_open"]);

const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

const AUTH_COOKIE_NAME = "salomanje_auth";
const AUTH_TOKEN_TTL_SEC = 60 * 60 * 24 * 7; // 7 gün
const AUTH_SECRET =
  process.env.AUTH_SECRET ||
  process.env.JWT_SECRET ||
  crypto.createHash("sha256").update(process.env.DATABASE_URL || "dev-secret").digest("hex");

function parseCookies(cookieHeader = "") {
  const out = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function signAuthToken(userId) {
  const payload = Buffer.from(
    JSON.stringify({ sub: Number(userId), exp: Math.floor(Date.now() / 1000) + AUTH_TOKEN_TTL_SEC })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", AUTH_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAuthToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", AUTH_SECRET).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    const uid = Number(data.sub);
    return Number.isInteger(uid) && uid > 0 ? uid : null;
  } catch {
    return null;
  }
}

function setAuthCookie(res, token) {
  const isProd = process.env.NODE_ENV === "production" || process.env.COOKIE_SECURE === "true";
  const attrs = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${AUTH_TOKEN_TTL_SEC}`,
  ];
  if (isProd) attrs.push("Secure");
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function clearAuthCookie(res) {
  const isProd = process.env.NODE_ENV === "production" || process.env.COOKIE_SECURE === "true";
  const attrs = [
    `${AUTH_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isProd) attrs.push("Secure");
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string" || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  const keyBuf = Buffer.from(keyHex, "hex");
  const derived = crypto.scryptSync(password, salt, 64);
  return keyBuf.length === derived.length && crypto.timingSafeEqual(keyBuf, derived);
}

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const cookies = parseCookies(req.headers.cookie || "");
  const token = bearerToken || cookies[AUTH_COOKIE_NAME] || null;

  const tokenUserId = verifyAuthToken(token);
  if (tokenUserId) {
    req.user = { id: tokenUserId };
    return next();
  }

  const allowDevFallback =
    process.env.NODE_ENV !== "production" && process.env.SKIP_PASSWORD === "true";
  if (allowDevFallback && req.headers["x-user-id"]) {
    const devId = Number(req.headers["x-user-id"]);
    if (Number.isInteger(devId) && devId > 0) {
      req.user = { id: devId };
      return next();
    }
  }

  return res.status(401).json({ error: "Unauthorized" });
}

// açık kalan masaları kapa
async function closeExpiredPokerTables(db) {
  const { rowCount } = await db.query(`
    UPDATE public.poker_tables
    SET status = 'finished'
    WHERE status IN ('lobby', 'open')
      AND created_at < NOW() - INTERVAL '24 hours'
    RETURNING id
  `);
  return rowCount;
}



// Sağlık kontrolü
app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    return res.json({ ok: true, variants: Array.from(ALLOWED_POKER_VARIANTS) });
  } catch (err) {
    console.error("Healthcheck error:", err);
    return res.status(500).json({ ok: false });
  }
});

const SUPPORTED_LANGS = ["tr", "en", "de", "it", "pt", "fr", "es"];

//
const USER_SELECT_FIELDS =
  "id, COALESCE(NULLIF(nickname, ''), email) AS username, email, nickname, lang, chips";

app.post("/api/auth/register", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const nicknameRaw = String(req.body?.nickname || req.body?.username || "").trim();
    const lang = ["tr", "en", "de", "fr", "es"].includes(req.body?.lang) ? req.body.lang : "tr";

    if (!email || !email.includes("@")) {
      return res.status(400).json({ ok: false, error: "Valid email is required" });
    }
    if (process.env.SKIP_PASSWORD !== "true" && password.length < 6) {
      return res.status(400).json({ ok: false, error: "Password must be at least 6 characters" });
    }

    const existing = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    if (existing.rowCount > 0) {
      return res.status(409).json({ ok: false, error: "Email already registered" });
    }

    const passwordHash = password ? hashPassword(password) : null;
    const nickname = nicknameRaw || email.split("@")[0];

    const inserted = await pool.query(
      `INSERT INTO users (email, password_hash, nickname, lang, chips)
       VALUES ($1, $2, $3, $4, 10000)
       RETURNING ${USER_SELECT_FIELDS}`,
      [email, passwordHash, nickname, lang]
    );

    const user = inserted.rows[0];
    setAuthCookie(res, signAuthToken(user.id));
    return res.status(201).json({ ok: true, user });
  } catch (err) {
    console.error("POST /api/auth/register error:", err);
    return res.status(500).json({ ok: false, error: "Registration failed" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!email) {
      return res.status(400).json({ ok: false, error: "Email is required" });
    }

    const found = await pool.query(
      `SELECT id, password_hash, ${USER_SELECT_FIELDS}
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email]
    );

    if (found.rowCount === 0) {
      return res.status(401).json({ ok: false, error: "Invalid credentials" });
    }

    const row = found.rows[0];
    if (process.env.SKIP_PASSWORD !== "true" && !verifyPassword(password, row.password_hash)) {
      return res.status(401).json({ ok: false, error: "Invalid credentials" });
    }

    const { password_hash: _ignored, ...user } = row;
    setAuthCookie(res, signAuthToken(user.id));
    return res.json({ ok: true, user });
  } catch (err) {
    console.error("POST /api/auth/login error:", err);
    return res.status(500).json({ ok: false, error: "Login failed" });
  }
});

app.post("/api/auth/logout", (_req, res) => {
  clearAuthCookie(res);
  return res.json({ ok: true });
});

// Aktif kullanıcı bilgisi
app.get("/api/auth/me", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, COALESCE(nickname, email) AS username, email, nickname, lang, chips FROM users WHERE id = $1",
      [req.user.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "User not found" });
    }
    return res.json({ user: result.rows[0] });
  } catch (err) {
    console.error("GET /api/auth/me error:", err);
    return res.status(500).json({ error: "Failed to fetch user" });
  }
});


// Sadece Texas Hold'em ve zPoker masalarını listele
app.get("/api/poker/tables", requireAuth, async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id,
              title,
              owner_id,
              game_type AS variant,
              starting_chips AS buy_in,
              max_seats,
              status,
              stage_status,
              pot,
              created_at
       FROM poker_tables
       WHERE game_type = ANY($1::text[])
         AND status <> 'closed'
       ORDER BY id DESC`,
      [Array.from(ALLOWED_POKER_VARIANTS)]
    );
    return res.json({ tables: result.rows });
  } catch (err) {
    console.error("GET /api/poker/tables error:", err);
    return res.status(500).json({ error: "Failed to load poker tables" });
  }
});

// Sadece Texas Hold'em ve zPoker masası oluştur
app.post("/api/poker/tables", requireAuth, async (req, res) => {
  try {
    const rawVariant = String(req.body?.variant || req.body?.game_type || "texas")
      .trim()
      .toLowerCase();
    if (!ALLOWED_POKER_VARIANTS.has(rawVariant)) {
      return res.status(400).json({
        error: "Unsupported poker variant. Only 'texas', 'zpoker', and 'zpoker_open' are enabled.",
      });
    }

    const buyIn = Number(req.body?.buyIn ?? req.body?.starting_chips ?? 1000);
    const maxSeats = Number(req.body?.maxSeats ?? req.body?.max_seats ?? 6);
    const title = String(req.body?.title || `${rawVariant.toUpperCase()} Masa`).trim().slice(0, 120);

    if (!Number.isFinite(buyIn) || buyIn < 100 || buyIn > 10000000) {
      return res.status(400).json({ error: "Invalid buyIn amount." });
    }
    if (!Number.isInteger(maxSeats) || maxSeats < 2 || maxSeats > 9) {
      return res.status(400).json({ error: "maxSeats must be between 2 and 9." });
    }

    const insert = await pool.query(
      `INSERT INTO poker_tables (title, owner_id, game_type, starting_chips, max_seats, status, stage_status)
       VALUES ($1, $2, $3, $4, $5, 'lobby', 'open')
       RETURNING id,
                 title,
                 owner_id,
                 game_type AS variant,
                 starting_chips AS buy_in,
                 max_seats,
                 status,
                 stage_status,
                 pot,
                 created_at`,
      [title, req.user.id, rawVariant, Math.round(buyIn), maxSeats]
    );

    return res.status(201).json({ table: insert.rows[0] });
  } catch (err) {
    console.error("POST /api/poker/tables error:", err);
    return res.status(500).json({ error: "Failed to create poker table" });
  }
});

// Tek masa detayı
app.get("/api/poker/tables/:id", requireAuth, async (req, res) => {
  try {
    const tableId = Number(req.params.id);
    if (!Number.isInteger(tableId) || tableId <= 0) {
      return res.status(400).json({ error: "Invalid table id" });
    }

    const result = await pool.query(
      `SELECT id,
              title,
              owner_id,
              game_type AS variant,
              starting_chips AS buy_in,
              max_seats,
              status,
              stage_status,
              pot,
              created_at
       FROM poker_tables
       WHERE id = $1 AND game_type = ANY($2::text[])`,
      [tableId, Array.from(ALLOWED_POKER_VARIANTS)]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Table not found" });
    }

    return res.json({ table: result.rows[0] });
  } catch (err) {
    console.error("GET /api/poker/tables/:id error:", err);
    return res.status(500).json({ error: "Failed to fetch table" });
  }
});

app.delete("/api/poker/tables/:id", requireAuth, async (req, res) => {
  const tableId = Number(req.params.id);
  if (!Number.isInteger(tableId) || tableId <= 0) {
    return res.status(400).json({ error: "Invalid table id." });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, owner_id, status, stage_status, hand_number
       FROM public.poker_tables
       WHERE id = $1`,
      [tableId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Table not found." });
    }

    const table = rows[0];
    const userId = req.user?.id ?? req.user?.userId;
    if (!userId || String(table.owner_id) !== String(userId)) {
      return res.status(403).json({ error: "Only the table owner can close this table." });
    }

    const status = String(table.status || "").toLowerCase();
    const stage = String(table.stage_status || "").toLowerCase();
    const handNo = Number(table.hand_number || 0);
    const notStarted =
      ["lobby", "open", "waiting", "pending"].includes(status) &&
      !["playing", "active", "in_progress", "started"].includes(stage) &&
      handNo === 0;

    if (!notStarted) {
      return res.status(409).json({ error: "Cannot close a table after the game has started." });
    }

    await pool.query(
      `UPDATE public.poker_tables
       SET status = 'finished', ended_at = NOW()
       WHERE id = $1`,
      [tableId]
    );

    return res.json({ ok: true, id: tableId, status: "finished" });
  } catch (err) {
    console.error("DELETE /api/poker/tables/:id error:", err);
    return res.status(500).json({ error: "Failed to close table." });
  }  
});
// Yardımcı: Opsiyonel oyuncu/davet tablosunu güvenli tespit et
let pokerRosterTableCache = null;
async function detectPokerRosterTable(db) {
  if (pokerRosterTableCache !== null) return pokerRosterTableCache;
  for (const tbl of ["public.poker_players", "public.poker_table_players", "public.poker_invites"]) {
    const r = await db.query("SELECT to_regclass($1) AS reg", [tbl]);
    if (r.rows[0]?.reg) {
      pokerRosterTableCache = tbl;
      return tbl;
    }
  }
  pokerRosterTableCache = "";
  return "";
}

async function buildTablePayload(db, tableId, requesterId) {
  const tRes = await db.query(
    `SELECT t.id,
            t.title,
            t.owner_id,
            u.email AS owner_email,
            COALESCE(NULLIF(u.nickname, ''), u.email) AS owner_display,
            t.game_type,
            t.game_type AS variant,
            t.starting_chips,
            t.starting_chips AS buy_in,
            t.max_seats,
            t.status,
            t.stage_status,
            t.hand_number,
            t.pot,
            t.created_at,
            t.ended_at
     FROM public.poker_tables t
     LEFT JOIN public.users u ON u.id = t.owner_id
     WHERE t.id = $1 AND t.game_type = ANY($2::text[])`,
    [tableId, Array.from(ALLOWED_POKER_VARIANTS)]
  );
  if (tRes.rowCount === 0) return null;

  const t = tRes.rows[0];
  const isZ = String(t.game_type || "").toLowerCase().startsWith("zpoker");
  const rosterTable = await detectPokerRosterTable(db);

  let players = [];
  if (rosterTable) {
    try {
      const pRes = await db.query(
        `SELECT r.*,
                u.email,
                u.nickname,
                COALESCE(NULLIF(u.nickname, ''), u.email) AS display_name
         FROM ${rosterTable} r
         LEFT JOIN public.users u ON u.id = r.user_id
         WHERE r.table_id = $1
         ORDER BY COALESCE(r.seat_number, 999), r.id ASC`,
        [tableId]
      );
      players = pRes.rows.map((row, idx) => ({
        user_id: Number(row.user_id || 0),
        email: row.email || "",
        nickname: row.nickname || "",
        display_name: row.display_name || row.email || "-",
        seat_number: Number(row.seat_number || idx + 1),
        status: row.status || (rosterTable.endsWith("invites") ? "invited" : "joined"),
        chips: Number(row.chips ?? t.starting_chips ?? 1000),
        total_granted_chips: Number(row.total_granted_chips ?? t.starting_chips ?? 1000),
        current_bet: Number(row.current_bet ?? 0),
        folded: Boolean(row.folded),
        all_in: Boolean(row.all_in),
        is_dealer: Boolean(row.is_dealer),
        is_sb: Boolean(row.is_sb),
        is_bb: Boolean(row.is_bb),
        hole_cards: Array.isArray(row.hole_cards) ? row.hole_cards : [],
        hidden_cards_count: Number(row.hidden_cards_count || 0),
        hand_rank_label: row.hand_rank_label || "",
        has_avatar: false,
      }));
    } catch (rosterErr) {
      console.warn("Roster query fallback:", rosterErr.message);
    }
  }

  if (!players.some((p) => Number(p.user_id) === Number(t.owner_id))) {
    players.unshift({
      user_id: Number(t.owner_id),
      email: t.owner_email || "",
      nickname: t.owner_display || "",
      display_name: t.owner_display || t.owner_email || "Masa Sahibi",
      seat_number: 1,
      status: "joined",
      chips: Number(t.starting_chips || 1000),
      total_granted_chips: Number(t.starting_chips || 1000),
      current_bet: 0,
      folded: false,
      all_in: false,
      is_dealer: true,
      is_sb: false,
      is_bb: false,
      hole_cards: [],
      hidden_cards_count: 0,
      hand_rank_label: "",
      has_avatar: false,
    });
  }

  const acceptedCount = players.filter((p) => p.status === "joined").length;
  const isOwner = Number(t.owner_id) === Number(requesterId);
  const stage = String(t.stage_status || "open").toLowerCase();
  const handNumber = Number(t.hand_number || 0);

  return {
    ...t,
    hand_number: handNumber,
    current_round: t.status === "in_progress" ? (stage === "drawing_closed" ? "draw" : "preflop") : "waiting",
    dealing_step: stage === "drawing_closed" ? "drawing_closed" : "betting",
    current_bet: 0,
    min_raise: isZ ? 10 : 20,
    current_turn_user_id: null,
    current_dealer_email: t.owner_email || "",
    current_dealer_display: t.owner_display || t.owner_email || "-",
    is_owner: isOwner,
    is_current_dealer: isOwner,
    accepted_count: acceptedCount,
    community_cards: [],
    shared_card: null,
    deck_config: null,
    last_hand_summary: "",
    players,
  };
}

// table.html uyumlu masa okuma ucu
app.get("/api/poker/table", requireAuth, async (req, res) => {
  try {
    const tableId = Number(req.query.tableId || req.query.id || 0);
    if (!Number.isInteger(tableId) || tableId <= 0) {
      return res.status(400).json({ ok: false, message: "Geçersiz masa ID." });
    }
    const table = await buildTablePayload(pool, tableId, req.user.id);
    if (!table) {
      return res.status(404).json({ ok: false, message: "Masa bulunamadı." });
    }
    return res.json({ ok: true, table });
  } catch (err) {
    console.error("GET /api/poker/table error:", err);
    return res.status(500).json({ ok: false, message: "Masa yüklenemedi." });
  }
});

// Oyun başlatma (Texas: open, zPoker: open | closed)
app.post("/api/poker/start", requireAuth, async (req, res) => {
  try {
    const tableId = Number(req.body?.tableId || 0);
    const mode = String(req.body?.mode || "open").toLowerCase() === "closed" ? "closed" : "open";
    if (!Number.isInteger(tableId) || tableId <= 0) {
      return res.status(400).json({ ok: false, message: "Geçersiz masa ID." });
    }

    const found = await pool.query(
      "SELECT id, owner_id, game_type, status, hand_number FROM public.poker_tables WHERE id = $1",
      [tableId]
    );
    if (found.rowCount === 0) {
      return res.status(404).json({ ok: false, message: "Masa bulunamadı." });
    }

    const row = found.rows[0];
    if (Number(row.owner_id) !== Number(req.user.id)) {
      return res.status(403).json({ ok: false, message: "Oyunu yalnızca masa sahibi başlatabilir." });
    }
    if (row.status === "finished") {
      return res.status(409).json({ ok: false, message: "Kapalı masa başlatılamaz." });
    }

    const isZ = String(row.game_type || "").toLowerCase().startsWith("zpoker");
    const nextStage = isZ && mode === "closed" ? "drawing_closed" : "playing";
    const nextHand = Number(row.hand_number || 0) + 1;

    await pool.query(
      `UPDATE public.poker_tables
       SET status = 'in_progress', stage_status = $2, hand_number = $3
       WHERE id = $1`,
      [tableId, nextStage, nextHand]
    );

    return res.json({ ok: true, message: isZ ? `zPoker (${mode}) başlatıldı.` : "El başlatıldı." });
  } catch (err) {
    console.error("POST /api/poker/start error:", err);
    return res.status(500).json({ ok: false, message: "Oyun başlatılamadı." });
  }
});

// Aksiyon ucu (Texas & zPoker ortak sözleşme)
app.post("/api/poker/action", requireAuth, async (req, res) => {
  try {
    const tableId = Number(req.body?.tableId || 0);
    const action = String(req.body?.action || "").toLowerCase();
    if (!Number.isInteger(tableId) || tableId <= 0 || !action) {
      return res.status(400).json({ ok: false, message: "Geçersiz aksiyon isteği." });
    }

    const found = await pool.query(
      "SELECT id, status, game_type FROM public.poker_tables WHERE id = $1",
      [tableId]
    );
    if (found.rowCount === 0) {
      return res.status(404).json({ ok: false, message: "Masa bulunamadı." });
    }
    if (found.rows[0].status === "finished") {
      return res.status(409).json({ ok: false, message: "Masa kapalı." });
    }

    if (action === "draw" && !String(found.rows[0].game_type || "").toLowerCase().startsWith("zpoker")) {
      return res.status(400).json({ ok: false, message: "Kart değiştirme yalnızca zPoker'de geçerlidir." });
    }

    return res.json({ ok: true, message: `${action.toUpperCase()} kaydedildi.` });
  } catch (err) {
    console.error("POST /api/poker/action error:", err);
    return res.status(500).json({ ok: false, message: "Aksiyon işlenemedi." });
  }
});

// Masadan ayrılma
app.post("/api/poker/leave", requireAuth, async (req, res) => {
  try {
    const tableId = Number(req.body?.tableId || 0);
    if (!Number.isInteger(tableId) || tableId <= 0) {
      return res.status(400).json({ ok: false, message: "Geçersiz masa ID." });
    }

    const rosterTable = await detectPokerRosterTable(pool);
    if (rosterTable) {
      try {
        await pool.query(
          `UPDATE ${rosterTable} SET status = 'left' WHERE table_id = $1 AND user_id = $2`,
          [tableId, req.user.id]
        );
      } catch {
        // Tablo şeması farklıysa sessizce geç
      }
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error("POST /api/poker/leave error:", err);
    return res.status(500).json({ ok: false, message: "Masadan ayrılınamadı." });
  }
});

// Kaldırılan mini oyun API'si için açık 404
app.use("/api/games", (_req, res) => {
  return res.status(404).json({ error: "Mini games have been removed." });
});

// Varsayılan sayfa
app.get("/", (_req, res) => {
  return res.sendFile(path.join(__dirname, "index.html"));
});

const server = http.createServer(app);

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
  
  // Sonrasında her 10 dakikada bir (600.000 ms) otomatik tekrarla
  setInterval(async () => {
    try {
      const count = await closeExpiredPokerTables(pool);
      if (count > 0) console.log(`Auto-closed ${count} expired poker tables`);
    } catch (err) {
    console.error("Scheduled cleanup error:", err);
    }
  }, 10 * 60 * 1000);
});
