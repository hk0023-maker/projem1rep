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

  if (path === "/api/friends" && (req.method === "GET" || req.method === "POST")) {
    if (req.method === "GET") {
      return sendJson(res, 200, { ok: true, friends: [] });
    }
    const body = await readBody(req);
    const target = String(body.target || "").trim();
    if (!target) {
      return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
    }
    return sendJson(res, 200, { ok: true, message: trMsg(req, "friendAdded", {}, parsedUrl, body) });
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