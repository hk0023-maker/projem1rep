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
