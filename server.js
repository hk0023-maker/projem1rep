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

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const hasHeaderUser = Boolean(req.headers["x-user-id"]);
  const allowDevFallback = process.env.SKIP_PASSWORD === "true";

  if (!token && !hasHeaderUser && !allowDevFallback) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const userId = Number(req.headers["x-user-id"] || 1);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(401).json({ error: "Invalid user context" });
  }

  req.user = { id: userId };
  return next();
}
// açık kalan masaları kapa
async function closeExpiredPokerTables(db) {
  const { rowCount } = await db.query(`
    UPDATE public.poker_tables
    SET status = 'closed',
        closed_at = NOW()
    WHERE status = 'open'
      AND COALESCE(last_activity_at, created_at) < NOW() - INTERVAL '24 hours'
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
