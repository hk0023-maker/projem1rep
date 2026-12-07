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
      tableNotFound: "Oda bulunamadi.",
      notTableMember: "Bu odanin uyesi degilsiniz.",
      cannotAct: "Bu islemi yapmaya yetkiniz yok.",
      notBettingPhase: "Oyun su anda aktif degil.",
      notYourTurn: "Sira sizde degil.",
      invalidAction: "Gecersiz istek veya aksiyon.",
      serverError: "Sunucu hatasi olustu.",
      tableCreated: `${params.title || "Oda"} olusturuldu.`,
      tableInviteDeclined: "Davet reddedildi.",
      tableJoinedSeat: "Odaya katildiniz.",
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
      tableNotFound: "Room not found.",
      notTableMember: "You are not a member of this room.",
      cannotAct: "You are not allowed to perform this action.",
      notBettingPhase: "Game is not currently active.",
      notYourTurn: "It is not your turn.",
      invalidAction: "Invalid request or action.",
      serverError: "Internal server error.",
      tableCreated: `${params.title || "Room"} created.`,
      tableInviteDeclined: "Invite declined.",
      tableJoinedSeat: "Joined room.",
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
    de: {
      userNotFound: "Benutzer nicht gefunden.",
      tableNotFound: "Raum nicht gefunden.",
      notTableMember: "Sie sind kein Mitglied dieses Raums.",
      cannotAct: "Sie sind nicht berechtigt, diese Aktion auszufuhren.",
      notBettingPhase: "Das Spiel ist derzeit nicht aktiv.",
      notYourTurn: "Sie sind nicht an der Reihe.",
      invalidAction: "Ungultige Anfrage oder Aktion.",
      serverError: "Interner Serverfehler.",
      tableCreated: `${params.title || "Raum"} erstellt.`,
      tableInviteDeclined: "Einladung abgelehnt.",
      tableJoinedSeat: "Raum beigetreten.",
      missingCredentials: "E-Mail und Passwort sind erforderlich.",
      invalidCredentials: "Ungultige E-Mail oder falsches Passwort.",
      emailExists: "Diese E-Mail-Adresse ist bereits registriert.",
      nicknameExists: "Dieser Spitzname ist bereits vergeben.",
      weakPassword: "Das Passwort muss mindestens 6 Zeichen lang sein.",
      registered: "Registrierung erfolgreich.",
      profileSaved: "Profil gespeichert.",
      friendAdded: "Freund hinzugefugt.",
      groupCreated: "Gruppe erstellt.",
    },
    fr: {
      userNotFound: "Utilisateur introuvable.",
      tableNotFound: "Salon introuvable.",
      notTableMember: "Vous n'etes pas membre de ce salon.",
      cannotAct: "Vous n'etes pas autorise a effectuer cette action.",
      notBettingPhase: "La partie n'est pas active pour le moment.",
      notYourTurn: "Ce n'est pas votre tour.",
      invalidAction: "Requete ou action invalide.",
      serverError: "Erreur interne du serveur.",
      tableCreated: `${params.title || "Salon"} cree.`,
      tableInviteDeclined: "Invitation refusee.",
      tableJoinedSeat: "Salon rejoint.",
      missingCredentials: "L'e-mail et le mot de passe sont requis.",
      invalidCredentials: "E-mail ou mot de passe invalide.",
      emailExists: "Cet e-mail est deja enregistre.",
      nicknameExists: "Ce pseudo est deja utilise.",
      weakPassword: "Le mot de passe doit contenir au moins 6 caracteres.",
      registered: "Inscription reussie.",
      profileSaved: "Profil mis a jour.",
      friendAdded: "Ami ajoute.",
      groupCreated: "Groupe cree.",
    },
    es: {
      userNotFound: "Usuario no encontrado.",
      tableNotFound: "Sala no encontrada.",
      notTableMember: "No eres miembro de esta sala.",
      cannotAct: "No tienes permiso para realizar esta accion.",
      notBettingPhase: "La partida no esta activa en este momento.",
      notYourTurn: "No es tu turno.",
      invalidAction: "Solicitud o accion no valida.",
      serverError: "Error interno del servidor.",
      tableCreated: `${params.title || "Sala"} creada.`,
      tableInviteDeclined: "Invitacion rechazada.",
      tableJoinedSeat: "Te uniste a la sala.",
      missingCredentials: "Se requieren correo electronico y contrasena.",
      invalidCredentials: "Correo electronico o contrasena no validos.",
      emailExists: "El correo electronico ya esta registrado.",
      nicknameExists: "El apodo ya esta en uso.",
      weakPassword: "La contrasena debe tener al menos 6 caracteres.",
      registered: "Registro completado.",
      profileSaved: "Perfil actualizado.",
      friendAdded: "Amigo agregado.",
      groupCreated: "Grupo creado.",
    },
  };

  const pack = dict[lang] || dict.en;
  return pack[key] || key;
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
      if (raw.length > 1_000_000) {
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
    has_avatar: Boolean(user.has_avatar || user.avatar_data || avatarVal),
    avatar: avatarVal,
    avatar_url: avatarVal,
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
         RETURNING id, email, nickname`,
        [email, passwordHash, nickname]
      );
      const created = rows[0];

      return sendJson(res, 201, {
        ok: true,
        message: trMsg(req, "registered", {}, parsedUrl, body),
        user: serializeUser(created),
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

      await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT").catch(() => {});
      const { rows } = await pool.query(
        `UPDATE users SET nickname = $1, avatar = $2 WHERE id = $3 RETURNING *`,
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

  if (path === "/api/poker" && req.method === "GET") {
    return sendJson(res, 200, { ok: true, invites: [], tables: [] });
  }

  if (path === "/api/poker/tables" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const title = String(body.name || "Salomanje Masası").trim().slice(0, 60) || "Salomanje Masası";
      const id = `tbl_${crypto.randomBytes(6).toString("hex")}`;
      return sendJson(res, 201, {
        ok: true,
        id,
        table: {
          id,
          name: title,
          variant: String(body.variant || "texas"),
          max_seats: Number(body.max_seats) || 6,
          starting_chips: Number(body.starting_chips) || 1000,
          excluded_ranks: Array.isArray(body.excluded_ranks) ? body.excluded_ranks : [],
        },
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

async function ensureFriendsTables() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS friend_requests (
        id SERIAL PRIMARY KEY,
        sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (sender_id, target_id)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_friends (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, friend_id)
      )
    `);
  }

  if (
    path === "/api/friends" ||
    path === "/api/friends/request" ||
    path === "/api/friends/respond" ||
    path === "/api/friends/remove"
  ) {
    try {
      await ensureFriendsTables();

      if (req.method === "GET" && path === "/api/friends") {
        const email = normalizeEmail(parsedUrl.searchParams.get("email"));
        const me = await getUserByEmail(email);
        if (!me) {
          return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
        }

        const [friendsRes, incomingRes, outgoingRes] = await Promise.all([
          pool.query(
            `SELECT u.id AS friend_id, u.email AS friend_email, u.nickname,
                    (u.avatar_data IS NOT NULL) AS friend_has_avatar
             FROM user_friends uf
             JOIN users u ON u.id = uf.friend_id
             WHERE uf.user_id = $1
             ORDER BY u.nickname NULLS LAST, u.email ASC`,
            [me.id]
          ),
          pool.query(
            `SELECT fr.id AS request_id, u.id AS sender_id, u.email AS sender_email, u.nickname,
                    (u.avatar_data IS NOT NULL) AS sender_has_avatar
             FROM friend_requests fr
             JOIN users u ON u.id = fr.sender_id
             WHERE fr.target_id = $1 AND fr.status = 'pending'
             ORDER BY fr.created_at DESC`,
            [me.id]
          ),
          pool.query(
            `SELECT fr.id AS request_id, u.id AS target_id, u.email AS target_email, u.nickname,
                    (u.avatar_data IS NOT NULL) AS target_has_avatar
             FROM friend_requests fr
             JOIN users u ON u.id = fr.target_id
             WHERE fr.sender_id = $1 AND fr.status = 'pending'
             ORDER BY fr.created_at DESC`,
            [me.id]
          ),
        ]);

        const friends = friendsRes.rows.map((r) => {
          const disp = getPublicName({ email: r.friend_email, nickname: r.nickname });
          return {
            friend_id: r.friend_id,
            friend_email: r.friend_email,
            email: r.friend_email,
            nickname: r.nickname,
            friend_display: disp,
            friend_short: disp.slice(0, 1).toUpperCase(),
            friend_has_avatar: Boolean(r.friend_has_avatar),
          };
        });

        const incoming = incomingRes.rows.map((r) => {
          const disp = getPublicName({ email: r.sender_email, nickname: r.nickname });
          return {
            request_id: r.request_id,
            sender_id: r.sender_id,
            sender_email: r.sender_email,
            sender_display: disp,
            sender_short: disp.slice(0, 1).toUpperCase(),
            sender_has_avatar: Boolean(r.sender_has_avatar),
          };
        });

        const outgoing = outgoingRes.rows.map((r) => {
          const disp = getPublicName({ email: r.target_email, nickname: r.nickname });
          return {
            request_id: r.request_id,
            target_id: r.target_id,
            target_email: r.target_email,
            target_display: disp,
            target_short: disp.slice(0, 1).toUpperCase(),
            target_has_avatar: Boolean(r.target_has_avatar),
          };
        });

        return sendJson(res, 200, { ok: true, friends, incoming, outgoing });
      }

      if (req.method === "POST") {
        const body = await readBody(req);
        const me = await getUserByEmail(normalizeEmail(body.email));
        if (!me) {
          return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
        }

        if (path === "/api/friends/respond") {
          const reqId = Number(body.requestId);
          const action = String(body.action || "").toLowerCase();
          const { rows } = await pool.query(
            `SELECT * FROM friend_requests WHERE id = $1 AND target_id = $2 AND status = 'pending' LIMIT 1`,
            [reqId, me.id]
          );
          const reqRow = rows[0];
          if (!reqRow) {
            return sendJson(res, 404, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
          }

          if (action === "accept") {
            await pool.query(`UPDATE friend_requests SET status = 'accepted' WHERE id = $1`, [reqId]);
            await pool.query(
              `INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING`,
              [me.id, reqRow.sender_id]
            );
          } else {
            await pool.query(`DELETE FROM friend_requests WHERE id = $1`, [reqId]);
          }
          return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
        }

        if (path === "/api/friends/remove") {
          const friendId = Number(body.friendId);
          await pool.query(
            `DELETE FROM user_friends WHERE (user_id = $1 AND friend_id = $2) OR (user_id = $2 AND friend_id = $1)`,
            [me.id, friendId]
          );
          return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
        }

        const rawTarget = String(body.targetEmail || body.target || "").trim();
        if (!rawTarget) {
          return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
        }
        const target = await findUserByEmailOrNickname(rawTarget);
        if (!target) {
          return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
        }
        if (Number(target.id) === Number(me.id)) {
          return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
        }

        const alreadyRes = await pool.query(
          `SELECT 1 FROM user_friends WHERE user_id = $1 AND friend_id = $2 LIMIT 1`,
          [me.id, target.id]
        );
        if (alreadyRes.rows[0]) {
          return sendJson(res, 200, {
            ok: true,
            message: trMsg(req, "friendAdded", {}, parsedUrl, body),
          });
        }
        // Eğer karşı taraf zaten bize istek göndermişse otomatik arkadaş yap
        const reverseRes = await pool.query(
          `SELECT id FROM friend_requests WHERE sender_id = $1 AND target_id = $2 AND status = 'pending' LIMIT 1`,
          [target.id, me.id]
        );
        if (reverseRes.rows[0]) {
          await pool.query(`UPDATE friend_requests SET status = 'accepted' WHERE id = $1`, [reverseRes.rows[0].id]);
          await pool.query(
            `INSERT INTO user_friends (user_id, friend_id) VALUES ($1, $2), ($2, $1) ON CONFLICT DO NOTHING`,
            [me.id, target.id]
          );
          return sendJson(res, 200, { ok: true, message: trMsg(req, "friendAdded", {}, parsedUrl, body) });
        }

        await pool.query(
          `INSERT INTO friend_requests (sender_id, target_id, status)
           VALUES ($1, $2, 'pending')
           ON CONFLICT (sender_id, target_id) DO UPDATE SET status = 'pending', created_at = NOW()`,
          [me.id, target.id]
        );

        return sendJson(res, 200, { ok: true, message: trMsg(req, "friendAdded", {}, parsedUrl, body) });
      }
    } catch (err) {
      return sendJson(res, 500, {
        ok: false,
        message: trMsg(req, "serverError", {}, parsedUrl),
        detail: err.message,
      });
    }
  }

  if (path === "/api/groups" && (req.method === "GET" || req.method === "POST")) {
    if (req.method === "GET") {
      return sendJson(res, 200, { ok: true, groups: [] });
    }
    const body = await readBody(req);
    const name = String(body.name || "").trim();
    if (!name) {
      return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
    }
    const members = parseIdentifierList(body.members);
    return sendJson(res, 201, {
      ok: true,
      group: { id: `grp_${crypto.randomBytes(4).toString("hex")}`, name, members },
      message: trMsg(req, "groupCreated", {}, parsedUrl, body),
    });
  }
  const pokerTablesStore = global.__salomanjePokerTables || new Map();
  global.__salomanjePokerTables = pokerTablesStore;
  let nextPokerTableNum = global.__salomanjePokerTableNum || 1001;

  const socialStore = global.__salomanjeSocialStore || {
    friendsByEmail: new Map(),
    incomingByEmail: new Map(),
    outgoingByEmail: new Map(),
    groups: new Map(),
    nextGroupId: 1,
    nextReqId: 1,
  };
  global.__salomanjeSocialStore = socialStore;

  function ensureSocialUser(email) {
    const k = normalizeEmail(email);
    if (!socialStore.friendsByEmail.has(k)) socialStore.friendsByEmail.set(k, []);
    if (!socialStore.incomingByEmail.has(k)) socialStore.incomingByEmail.set(k, []);
    if (!socialStore.outgoingByEmail.has(k)) socialStore.outgoingByEmail.set(k, []);
    return k;
  }

  function buildPokerDeck(deckConfig = {}) {
    const suits = ["♠", "♥", "♦", "♣"];
    const excluded = new Set();
    if (deckConfig.allow2 === false) excluded.add("2");
    if (deckConfig.allow3 === false) excluded.add("3");
    if (deckConfig.allow4 === false) excluded.add("4");
    if (deckConfig.allow5 === false) excluded.add("5");
    if (Array.isArray(deckConfig.excluded_ranks)) {
      for (const r of deckConfig.excluded_ranks) excluded.add(String(r));
    }
    const ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"].filter(
      (r) => !excluded.has(r)
    );
    const deck = [];
    for (const s of suits) {
      for (const r of ranks) deck.push(`${r}${s}`);
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  function serializePokerTable(tbl, requesterEmail) {
    const reqKey = normalizeEmail(requesterEmail);
    const dealerPlayer = tbl.players.find((p) => p.is_dealer) || tbl.players[0] || null;
    const acceptedPlayers = tbl.players.filter((p) => p.status === "joined");
    return {
      id: tbl.id,
      title: tbl.title,
      game_type: tbl.game_type,
      starting_chips: tbl.starting_chips,
      min_raise: tbl.min_raise,
      max_seats: tbl.max_seats,
      accepted_count: acceptedPlayers.length,
      deck_config: tbl.deck_config,
      status: tbl.status,
      hand_number: tbl.hand_number,
      current_round: tbl.current_round,
      dealing_step: tbl.dealing_step,
      current_bet: tbl.current_bet,
      pot: tbl.pot,
      current_turn_user_id: tbl.current_turn_user_id,
      owner_email: tbl.owner_email,
      is_owner: normalizeEmail(tbl.owner_email) === reqKey,
      is_current_dealer: dealerPlayer ? normalizeEmail(dealerPlayer.email) === reqKey : false,
      current_dealer_email: dealerPlayer ? dealerPlayer.email : tbl.owner_email,
      current_dealer_display: dealerPlayer ? dealerPlayer.display_name : tbl.owner_email,
      last_hand_summary: tbl.last_hand_summary || "",
      shared_card: tbl.shared_card || null,
      community_cards: tbl.community_cards || [],
      players: tbl.players.map((p) => ({
        user_id: p.user_id,
        seat_number: p.seat_number,
        email: p.email,
        nickname: p.nickname || null,
        display_name: p.display_name,
        has_avatar: Boolean(p.has_avatar),
        status: p.status,
        chips: p.chips,
        total_granted_chips: p.total_granted_chips || tbl.starting_chips,
        current_bet: p.current_bet || 0,
        folded: Boolean(p.folded),
        all_in: Boolean(p.all_in),
        is_dealer: Boolean(p.is_dealer),
        is_sb: Boolean(p.is_sb),
        is_bb: Boolean(p.is_bb),
        hand_rank_label: p.hand_rank_label || "",
        hidden_cards_count: p.hidden_cards_count || 0,
        hole_cards: p.hole_cards || [],
        lost_over_80: Boolean(p.lost_over_80),
        rebuy_requested: Boolean(p.rebuy_requested),
        rebuy_amount: p.rebuy_amount || tbl.starting_chips,
      })),
    };
  }

  if (path === "/api/poker" && req.method === "GET") {
    const email = normalizeEmail(parsedUrl.searchParams.get("email"));
    const tables = [];
    const invites = [];
    for (const tbl of pokerTablesStore.values()) {
      const member = tbl.players.find((p) => normalizeEmail(p.email) === email);
      if (!member) continue;
      if (member.status === "invited" && tbl.status === "lobby") {
        invites.push({
          table_id: tbl.id,
          table_name: tbl.title,
          from_email: tbl.owner_email,
        });
      } else if (member.status === "joined" && tbl.status !== "finished") {
        tables.push({
          id: tbl.id,
          name: tbl.title,
          variant: tbl.game_type,
          max_seats: tbl.max_seats,
        });
      }
    }
    return sendJson(res, 200, { ok: true, invites, tables });
  }

  if (path === "/api/poker/tables" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const email = normalizeEmail(body.email);
      const ownerUser = (email && (await getUserByEmail(email))) || {
        id: 1,
        email: email || "player@salomanje.local",
        nickname: null,
      };
      const title = String(body.name || "Salomanje Masası").trim().slice(0, 60) || "Salomanje Masası";
      const rawGame = String(body.game ?? body.variant ?? body.game_mode ?? "texas").trim().toLowerCase();
      const gameType = rawGame === "zzpoker" || rawGame.startsWith("zpoker") ? "zpoker" : "texas";
      const rawDealMode = String(body.deal_mode ?? body.dealMode ?? "").trim().toLowerCase();
      const dealMode = gameType === "zpoker" ? (rawDealMode === "closed" || rawGame.includes("closed") ? "closed" : "open") : null;
      const rawVariant = gameType === "zpoker" ? (rawDealMode === "closed" || rawDealMode === "open" ? rawDealMode : rawGame) : rawGame;
      const maxSeats = Math.min(9, Math.max(2, Number(body.max_seats) || 6));
      const startingChips = Math.max(100, Number(body.starting_chips) || 1000);
      const excludedRanks = Array.isArray(body.excluded_ranks) ? body.excluded_ranks.map(Number) : [];
      const deckConfig = {
        allow2: !excludedRanks.includes(2),
        allow3: !excludedRanks.includes(3),
        allow4: !excludedRanks.includes(4),
        allow5: !excludedRanks.includes(5),
        excluded_ranks: excludedRanks,
      };

      const id = nextPokerTableNum++;
      global.__salomanjePokerTableNum = nextPokerTableNum;

      const players = [
        {
          user_id: Number(ownerUser.id || 1),
          seat_number: 1,
          email: ownerUser.email,
          nickname: ownerUser.nickname || null,
          display_name: getPublicName(ownerUser),
          has_avatar: Boolean(ownerUser.has_avatar || ownerUser.avatar_data || ownerUser.avatar || ownerUser.avatar_url),
          status: "joined",
          chips: startingChips,
          total_granted_chips: startingChips,
          current_bet: 0,
          folded: false,
          all_in: false,
          is_dealer: true,
          is_sb: false,
          is_bb: false,
          hole_cards: [],
          hidden_cards_count: 0,
        },
      ];

      const inviteList = Array.isArray(body.invites) ? body.invites : parseIdentifierList(body.invites);
      let seatCursor = 2;
      for (const ident of inviteList) {
        if (players.length >= maxSeats) break;
        const found = await findUserByEmailOrNickname(ident);
        const invEmail = found ? found.email : normalizeEmail(ident);
        if (!invEmail || players.some((p) => normalizeEmail(p.email) === normalizeEmail(invEmail))) continue;
        players.push({
          user_id: found ? Number(found.id) : seatCursor + 5000,
          seat_number: seatCursor++,
          email: invEmail,
          nickname: found?.nickname || null,
          display_name: found ? getPublicName(found) : invEmail.split("@")[0],
          has_avatar: Boolean(found?.has_avatar || found?.avatar_data || found?.avatar || found?.avatar_url),
          status: "invited",
          chips: startingChips,
          total_granted_chips: startingChips,
          current_bet: 0,
          folded: false,
          all_in: false,
          is_dealer: false,
          is_sb: false,
          is_bb: false,
          hole_cards: [],
          hidden_cards_count: 0,
        });
      }

      const tbl = {
        id,
        title,
        game_type: gameType,
        zpoker_submode: rawVariant,
        deal_mode: dealMode,
        starting_chips: startingChips,
        min_raise: gameType === "zpoker" ? 10 : 20,
        max_seats: maxSeats,
        deck_config: deckConfig,
        status: "lobby",
        hand_number: 0,
        current_round: "waiting",
        dealing_step: "betting",
        current_bet: 0,
        pot: 0,
        current_turn_user_id: null,
        owner_email: ownerUser.email,
        last_hand_summary: "",
        shared_card: null,
        community_cards: [],
        deck: buildPokerDeck(deckConfig),
        players,
      };

      pokerTablesStore.set(id, tbl);
      return sendJson(res, 201, {
        ok: true,
        id,
        table: serializePokerTable(tbl, ownerUser.email),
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

  if (path === "/api/poker/table" && req.method === "GET") {
    const email = normalizeEmail(parsedUrl.searchParams.get("email"));
    const tableId = Number(parsedUrl.searchParams.get("tableId"));
    const tbl = pokerTablesStore.get(tableId);
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl) });
    return sendJson(res, 200, { ok: true, table: serializePokerTable(tbl, email) });
  }

  if (path === "/api/poker/start" && req.method === "POST") {
    const body = await readBody(req);
    const tableId = Number(body.tableId);
    const tbl = pokerTablesStore.get(tableId);
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });

    tbl.deck = buildPokerDeck(tbl.deck_config);
    tbl.hand_number = Number(tbl.hand_number || 0) + 1;
    tbl.status = "in_progress";
    tbl.current_round = "preflop";
    tbl.dealing_step = "betting";
    tbl.current_bet = 0;
    tbl.pot = 0;
    tbl.community_cards = [];
    tbl.shared_card = null;

    const joined = tbl.players.filter((p) => p.status === "joined");
    const holeCount = tbl.game_type === "zpoker" ? 5 : 2;
    for (const p of joined) {
      p.folded = false;
      p.all_in = false;
      p.current_bet = 0;
      p.hand_rank_label = "";
      p.hole_cards = [];
      for (let i = 0; i < holeCount; i++) {
        if (tbl.deck.length > 0) p.hole_cards.push(tbl.deck.pop());
      }
      p.hidden_cards_count = 0;
    }

    if (tbl.game_type === "zpoker" && tbl.deck.length > 0) {
      tbl.shared_card = tbl.deck.pop();
    }

    tbl.current_turn_user_id = joined[0] ? joined[0].user_id : null;
    tbl.last_hand_summary = `${titleOrHand(tbl)} başladı.`;
    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  function titleOrHand(tbl) {
    return `${tbl.title} · El #${tbl.hand_number || 1}`;
  }

  if (path === "/api/poker/action" && req.method === "POST") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const tableId = Number(body.tableId);
    const act = String(body.action || "").toLowerCase();
    const tbl = pokerTablesStore.get(tableId);
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });

    const actor = tbl.players.find((p) => normalizeEmail(p.email) === email && p.status === "joined");
    if (!actor) return sendJson(res, 403, { ok: false, message: trMsg(req, "notTableMember", {}, parsedUrl, body) });

    if (act === "fold") {
      actor.folded = true;
    } else if (act === "check") {
      // check
    } else if (act === "call") {
      const toCall = Math.min(actor.chips, Math.max(0, Number(tbl.current_bet || 0) - Number(actor.current_bet || 0)));
      actor.chips -= toCall;
      actor.current_bet += toCall;
      tbl.pot += toCall;
    } else if (act === "raise") {
      const addAmt = Math.min(actor.chips, Math.max(1, Number(body.raiseAmount) || tbl.min_raise || 20));
      actor.chips -= addAmt;
      actor.current_bet += addAmt;
      tbl.current_bet = Math.max(Number(tbl.current_bet || 0), actor.current_bet);
      tbl.pot += addAmt;
    } else if (act === "allin") {
      const allAmt = actor.chips;
      actor.chips = 0;
      actor.current_bet += allAmt;
      actor.all_in = true;
      tbl.current_bet = Math.max(Number(tbl.current_bet || 0), actor.current_bet);
      tbl.pot += allAmt;
    }

    const activePlayers = tbl.players.filter((p) => p.status === "joined" && !p.folded && !p.all_in);
    if (activePlayers.length > 0) {
      const idx = activePlayers.findIndex((p) => p.user_id === actor.user_id);
      const next = activePlayers[(idx + 1) % activePlayers.length];
      tbl.current_turn_user_id = next ? next.user_id : null;
    }

    if (tbl.game_type === "texas") {
      if (tbl.current_round === "preflop" && tbl.community_cards.length === 0) {
        tbl.community_cards.push(...[tbl.deck.pop(), tbl.deck.pop(), tbl.deck.pop()].filter(Boolean));
        tbl.current_round = "flop";
      } else if (tbl.current_round === "flop" && tbl.community_cards.length === 3) {
        tbl.community_cards.push(...[tbl.deck.pop()].filter(Boolean));
        tbl.current_round = "turn";
      } else if (tbl.current_round === "turn" && tbl.community_cards.length === 4) {
        tbl.community_cards.push(...[tbl.deck.pop()].filter(Boolean));
        tbl.current_round = "river";
      }
    }

    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  if (path === "/api/poker/deal-card" && req.method === "POST") {
    const body = await readBody(req);
    const tbl = pokerTablesStore.get(Number(body.tableId));
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
    if (tbl.game_type === "texas" && tbl.community_cards.length < 5 && tbl.deck.length > 0) {
      tbl.community_cards.push(tbl.deck.pop());
    } else if (tbl.game_type === "zpoker" && tbl.deck.length > 0) {
      tbl.shared_card = tbl.deck.pop();
    }
    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  if (path === "/api/poker/draw" && req.method === "POST") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const tbl = pokerTablesStore.get(Number(body.tableId));
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
    const actor = tbl.players.find((p) => normalizeEmail(p.email) === email && p.status === "joined");
    if (!actor) return sendJson(res, 403, { ok: false, message: trMsg(req, "notTableMember", {}, parsedUrl, body) });
    const dropSet = new Set((Array.isArray(body.dropIndices) ? body.dropIndices : []).map(Number));
    actor.hole_cards = (actor.hole_cards || []).filter((_, idx) => !dropSet.has(idx));
    while (actor.hole_cards.length < 5 && tbl.deck.length > 0) {
      actor.hole_cards.push(tbl.deck.pop());
    }
    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  if (path === "/api/poker/leave" && req.method === "POST") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const tbl = pokerTablesStore.get(Number(body.tableId));
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
    const member = tbl.players.find((p) => normalizeEmail(p.email) === email);
    if (member) member.status = "left";
    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  if (path === "/api/poker/rebuy/request" && req.method === "POST") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const tbl = pokerTablesStore.get(Number(body.tableId));
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
    const member = tbl.players.find((p) => normalizeEmail(p.email) === email);
    if (member) {
      member.rebuy_requested = true;
      member.rebuy_amount = tbl.starting_chips || 1000;
    }
    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  if (path === "/api/poker/rebuy/respond" && req.method === "POST") {
    const body = await readBody(req);
    const tbl = pokerTablesStore.get(Number(body.tableId));
    if (!tbl) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
    const target = tbl.players.find((p) => Number(p.user_id) === Number(body.targetUserId));
    if (target) {
      if (body.approve) {
        const amt = Number(target.rebuy_amount || tbl.starting_chips || 1000);
        target.chips = Number(target.chips || 0) + amt;
        target.total_granted_chips = Number(target.total_granted_chips || tbl.starting_chips || 1000) + amt;
      }
      target.rebuy_requested = false;
    }
    return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
  }

  if (
    path === "/api/friends" ||
    path === "/api/friends/request" ||
    path === "/api/friends/respond" ||
    path === "/api/friends/remove"
  ) {
    if (req.method === "GET" && path === "/api/friends") {
      const k = ensureSocialUser(parsedUrl.searchParams.get("email"));
      return sendJson(res, 200, {
        ok: true,
        friends: socialStore.friendsByEmail.get(k) || [],
        incoming: socialStore.incomingByEmail.get(k) || [],
        outgoing: socialStore.outgoingByEmail.get(k) || [],
      });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const meKey = ensureSocialUser(body.email);

      if (path === "/api/friends/respond") {
        const reqId = Number(body.requestId);
        const inc = socialStore.incomingByEmail.get(meKey) || [];
        const foundReq = inc.find((r) => Number(r.request_id) === reqId);
        socialStore.incomingByEmail.set(
          meKey,
          inc.filter((r) => Number(r.request_id) !== reqId)
        );
        if (foundReq && body.action === "accept") {
          const senderKey = ensureSocialUser(foundReq.sender_email);
          const myFriends = socialStore.friendsByEmail.get(meKey) || [];
          const theirFriends = socialStore.friendsByEmail.get(senderKey) || [];
          if (!myFriends.some((f) => normalizeEmail(f.friend_email) === senderKey)) {
            myFriends.push({
              friend_id: foundReq.sender_id,
              friend_email: foundReq.sender_email,
              friend_display: foundReq.sender_display,
              friend_short: foundReq.sender_short,
              friend_has_avatar: foundReq.sender_has_avatar,
            });
          }
          if (!theirFriends.some((f) => normalizeEmail(f.friend_email) === meKey)) {
            theirFriends.push({
              friend_id: 0,
              friend_email: meKey,
              friend_display: meKey,
              friend_short: meKey.slice(0, 1).toUpperCase(),
              friend_has_avatar: false,
            });
          }
          socialStore.friendsByEmail.set(meKey, myFriends);
          socialStore.friendsByEmail.set(senderKey, theirFriends);
        }
        return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
      }

      if (path === "/api/friends/remove") {
        const fId = Number(body.friendId);
        const cur = socialStore.friendsByEmail.get(meKey) || [];
        socialStore.friendsByEmail.set(
          meKey,
          cur.filter((f) => Number(f.friend_id) !== fId)
        );
        return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
      }

      const rawTarget = String(body.targetEmail || body.target || "").trim();
      if (!rawTarget) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const targetUser = await findUserByEmailOrNickname(rawTarget);
      const targetEmail = targetUser ? normalizeEmail(targetUser.email) : normalizeEmail(rawTarget);
      const targetDisplay = targetUser ? getPublicName(targetUser) : rawTarget;
      const targetKey = ensureSocialUser(targetEmail);

      const reqId = socialStore.nextReqId++;
      const outList = socialStore.outgoingByEmail.get(meKey) || [];
      outList.push({
        request_id: reqId,
        target_id: targetUser ? Number(targetUser.id) : reqId,
        target_email: targetEmail,
        target_display: targetDisplay,
        target_short: targetDisplay.slice(0, 1).toUpperCase(),
        target_has_avatar: Boolean(targetUser?.has_avatar || targetUser?.avatar_data || targetUser?.avatar || targetUser?.avatar_url),
      });
      socialStore.outgoingByEmail.set(meKey, outList);

      const incList = socialStore.incomingByEmail.get(targetKey) || [];
      incList.push({
        request_id: reqId,
        sender_id: 0,
        sender_email: meKey,
        sender_display: meKey,
        sender_short: meKey.slice(0, 1).toUpperCase(),
        sender_has_avatar: false,
      });
      socialStore.incomingByEmail.set(targetKey, incList);

      return sendJson(res, 200, { ok: true, message: trMsg(req, "friendAdded", {}, parsedUrl, body) });
    }
  }

  if (
    path === "/api/groups" ||
    path === "/api/groups/respond" ||
    path === "/api/groups/invite"
  ) {
    if (req.method === "GET" && path === "/api/groups") {
      const meKey = normalizeEmail(parsedUrl.searchParams.get("email"));
      const groups = [];
      const invites = [];
      for (const grp of socialStore.groups.values()) {
        const mem = grp.members.find((m) => normalizeEmail(m.email) === meKey);
        if (!mem) continue;
        if (mem.status === "invited") {
          invites.push({
            group_id: grp.group_id,
            group_name: grp.group_name,
            owner_email: grp.owner_email,
            invited_by_email: mem.invited_by || grp.owner_email,
            invited_by_display: mem.invited_by || grp.owner_email,
          });
        } else if (mem.status === "joined") {
          groups.push({
            group_id: grp.group_id,
            group_name: grp.group_name,
            my_role: normalizeEmail(grp.owner_email) === meKey ? "owner" : "member",
            members: grp.members.filter((x) => x.status === "joined"),
          });
        }
      }
      return sendJson(res, 200, { ok: true, groups, invites });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const meKey = normalizeEmail(body.email);

      if (path === "/api/groups/respond") {
        const grp = socialStore.groups.get(Number(body.groupId));
        if (grp) {
          const mem = grp.members.find((m) => normalizeEmail(m.email) === meKey);
          if (mem) mem.status = body.action === "accept" ? "joined" : "declined";
        }
        return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
      }

      if (path === "/api/groups/invite") {
        const grp = socialStore.groups.get(Number(body.groupId));
        const list = Array.isArray(body.emails) ? body.emails : parseIdentifierList(body.emails);
        if (grp) {
          for (const rawIdent of list) {
            const clean = String(rawIdent || "").trim();
            if (!clean) continue;
            const found = await findUserByEmailOrNickname(clean);
            const invEmail = found ? normalizeEmail(found.email) : normalizeEmail(clean);
            if (!grp.members.some((m) => normalizeEmail(m.email) === invEmail)) {
              grp.members.push({
                email: invEmail,
                short_name: found ? getPublicName(found) : clean,
                status: "invited",
                invited_by: meKey,
              });
            }
          }
        }
        return sendJson(res, 200, { ok: true, message: trMsg(req, "actionSuccess", {}, parsedUrl, body) });
      }

      const groupName = String(body.name || "").trim();
      if (!groupName) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const groupId = socialStore.nextGroupId++;
      const members = [
        {
          email: meKey,
          short_name: meKey.split("@")[0] || meKey,
          status: "joined",
          invited_by: meKey,
        },
      ];
      for (const rawMem of parseIdentifierList(body.members)) {
        const found = await findUserByEmailOrNickname(rawMem);
        const mEmail = found ? normalizeEmail(found.email) : normalizeEmail(rawMem);
        if (!members.some((m) => normalizeEmail(m.email) === mEmail)) {
          members.push({
            email: mEmail,
            short_name: found ? getPublicName(found) : rawMem,
            status: "invited",
            invited_by: meKey,
          });
        }
      }
      const grp = { group_id: groupId, group_name: groupName, owner_email: meKey, members };
      socialStore.groups.set(groupId, grp);
      return sendJson(res, 201, {
        ok: true,
        group: grp,
        message: trMsg(req, "groupCreated", {}, parsedUrl, body),
      });
    }
  }

  const avatarMatch = path.match(/^\/api\/users\/(\d+)\/avatar$/);
  if (req.method === "GET" && avatarMatch) {
    const userId = Number(avatarMatch[1]);
    try {
      const { rows } = await pool.query(
        "SELECT avatar_data, avatar_mime FROM users WHERE id = $1 LIMIT 1",
        [userId]
      );
      const row = rows[0];
      if (row && row.avatar_data) {
        const buf = Buffer.isBuffer(row.avatar_data)
          ? row.avatar_data
          : Buffer.from(row.avatar_data);
        if (buf.length > 0) {
          const mime = String(row.avatar_mime || "image/png").trim() || "image/png";
          res.writeHead(200, {
            "Content-Type": mime,
            "Cache-Control": "no-cache",
          });
          return res.end(buf);
        }
      }
    } catch (err) {
      console.error("Avatar fetch error:", err.message);
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("No avatar");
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

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server listening on port ${PORT}`);
});
