const EXTRA_GAME_TYPES = new Set([
  "blackjack",
  "dice",
  "minesweeper",
  "memory",
  "guess",
  "rps",
]);

const SOLO_CAPABLE_GAMES = new Set([
  "blackjack",
  "dice",
  "minesweeper",
  "memory",
  "guess",
]);

const SOLO_ONLY_GAMES = new Set(["minesweeper"]);

const MEMORY_SYMBOLS = ["♠", "♥", "♦", "♣", "★", "☀", "☾", "⚡"];

const RPS_WINS = {
  rock: ["scissors", "lizard"],
  paper: ["rock", "spock"],
  scissors: ["paper", "lizard"],
  lizard: ["spock", "paper"],
  spock: ["scissors", "rock"],
};

const gameRoomsStore = new Map();
let nextGameRoomId = 1;

function createBjDeck() {
  const suits = ["♠", "♥", "♦", "♣"];
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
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

function bjHandTotal(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards || []) {
    const rank = String(c || "").slice(0, -1);
    if (rank === "A") {
      total += 11;
      aces += 1;
    } else if (["K", "Q", "J", "10"].includes(rank)) {
      total += 10;
    } else {
      total += Number(rank) || 0;
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

function rollFiveDice(currentDice, keepIndices = []) {
  const keepSet = new Set((keepIndices || []).map(Number));
  return Array.from({ length: 5 }, (_, idx) => {
    if (currentDice && keepSet.has(idx) && currentDice[idx]) {
      return Number(currentDice[idx]);
    }
    return Math.floor(Math.random() * 6) + 1;
  });
}

function scoreDiceRoll(dice) {
  const vals = (dice || []).map(Number);
  const sum = vals.reduce((a, b) => a + b, 0);
  const counts = new Map();
  for (const v of vals) counts.set(v, (counts.get(v) || 0) + 1);
  const maxSame = Math.max(0, ...counts.values());
  if (maxSame >= 5) return sum + 50;
  if (maxSame === 4) return sum + 30;
  if (maxSame === 3) return sum + 20;
  return sum;
}

function createMineBoard(size = 10, mineCount = 14, safeIndex = -1) {
  const total = size * size;
  const forbidden = new Set();
  if (safeIndex >= 0 && safeIndex < total) {
    forbidden.add(safeIndex);
    const sr = Math.floor(safeIndex / size);
    const sc = safeIndex % size;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const nr = sr + dr;
        const nc = sc + dc;
        if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
          forbidden.add(nr * size + nc);
        }
      }
    }
  }

  const mineSet = new Set();
  const actualMines = Math.min(mineCount, Math.max(1, total - forbidden.size - 1));
  while (mineSet.size < actualMines) {
    const idx = Math.floor(Math.random() * total);
    if (!forbidden.has(idx)) mineSet.add(idx);
  }

  const board = Array.from({ length: total }, (_, idx) => ({
    mine: mineSet.has(idx),
    revealed: false,
    flagged: false,
    adj: 0,
  }));

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      if (board[idx].mine) continue;
      let adj = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
            if (board[nr * size + nc].mine) adj += 1;
          }
        }
      }
      board[idx].adj = adj;
    }
  }
  return board;
}

function revealMineRecursive(board, startIdx, size = 10) {
  const stack = [startIdx];
  const opened = [];
  while (stack.length > 0) {
    const idx = stack.pop();
    const cell = board[idx];
    if (!cell || cell.revealed || cell.flagged) continue;
    cell.revealed = true;
    opened.push(idx);
    if (!cell.mine && cell.adj === 0) {
      const r = Math.floor(idx / size);
      const c = idx % size;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
            const nIdx = nr * size + nc;
            if (!board[nIdx].revealed && !board[nIdx].mine) stack.push(nIdx);
          }
        }
      }
    }
  }
  return opened;
}

function createMemoryDeck() {
  const pairs = [...MEMORY_SYMBOLS, ...MEMORY_SYMBOLS];
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  return pairs.map((symbol, idx) => ({ id: idx, symbol, matched: false }));
}

function createSecretGuessCode() {
  return Array.from({ length: 4 }, () => String(Math.floor(Math.random() * 6) + 1)).join("");
}

function evaluateBullsAndCows(secret, guess) {
  let bulls = 0;
  const sRest = [];
  const gRest = [];
  for (let i = 0; i < 4; i++) {
    if (secret[i] === guess[i]) bulls += 1;
    else {
      sRest.push(secret[i]);
      gRest.push(guess[i]);
    }
  }
  let cows = 0;
  const sCounts = new Map();
  for (const ch of sRest) sCounts.set(ch, (sCounts.get(ch) || 0) + 1);
  for (const ch of gRest) {
    const left = sCounts.get(ch) || 0;
    if (left > 0) {
      cows += 1;
      sCounts.set(ch, left - 1);
    }
  }
  return { bulls, cows };
}

function initializeGameState(room) {
  const joined = room.players.filter((p) => p.status === "joined");
  const firstTurnId = joined[0] ? joined[0].user_id : room.owner_id;
  const logs = [`${room.title} başladı.`];

  if (room.game_type === "blackjack") {
    const deck = createBjDeck();
    const dealerCards = [deck.pop(), deck.pop()];
    for (const p of joined) {
      p.hand_cards = [deck.pop(), deck.pop()];
      p.total = bjHandTotal(p.hand_cards);
      p.stood = false;
      p.busted = p.total > 21;
      p.score = p.score || 0;
    }
    room.status = "active";
    room.current_turn_user_id = firstTurnId;
    room.state = {
      deck,
      dealer_cards: dealerCards,
      dealer_total: bjHandTotal(dealerCards),
      summary: "Blackjack turu aktif.",
      winner_name: null,
      logs,
    };
    return;
  }

  if (room.game_type === "dice") {
    for (const p of joined) {
      p.dice = rollFiveDice(null, []);
      p.rolls_left = 2;
      p.scored = false;
      p.score = 0;
    }
    room.status = "active";
    room.current_turn_user_id = firstTurnId;
    room.state = {
      summary: "Zar atın veya tutmak istediğiniz zarları koruyun.",
      winner_name: null,
      logs,
    };
    return;
  }

  if (room.game_type === "minesweeper") {
    const size = 10;
    const mineCount = 14;
    const board = createMineBoard(size, mineCount, -1);
    for (const p of joined) p.score = 0;
    room.status = "active";
    room.current_turn_user_id = firstTurnId;
    room.state = {
      size,
      mine_count: mineCount,
      armed: false,
      board,
      opened_count: 0,
      safe_total: size * size - mineCount,
      combo: 0,
      multiplier: 1,
      pulse_charges: 1,
      pulse_cells: [],
      last_opened: [],
      exploded_index: null,
      summary: "10×10 Solo Mayın Tarlası aktif.",
      winner_name: null,
      logs,
    };
    return;
  }

  if (room.game_type === "memory") {
    const cards = createMemoryDeck();
    for (const p of joined) p.score = 0;
    room.status = "active";
    room.current_turn_user_id = firstTurnId;
    room.state = {
      cards,
      temp_open: [],
      summary: "8 çift kartı eşleştirin.",
      winner_name: null,
      logs,
    };
    return;
  }

  if (room.game_type === "guess") {
    for (const p of joined) {
      p.guesses = [];
      p.score = 0;
    }
    room.status = "active";
    room.current_turn_user_id = firstTurnId;
    room.state = {
      secret: createSecretGuessCode(),
      max_attempts: 8,
      summary: "1-6 arası 4 haneli kodu tahmin edin.",
      winner_name: null,
      logs,
    };
    return;
  }

  if (room.game_type === "rps") {
    for (const p of joined) {
      p.choice = null;
      p.score = 0;
    }
    room.status = "active";
    room.current_turn_user_id = null;
    room.state = {
      round: 1,
      max_rounds: 3,
      summary: "Seçiminizi yapın.",
      winner_name: null,
      logs,
    };
  }
}

function advanceTurnInRoom(room, actorUserId) {
  const active = room.players.filter((p) => p.status === "joined" && !p.stood && !p.busted);
  if (!active.length) {
    room.current_turn_user_id = null;
    return;
  }
  const idx = active.findIndex((p) => p.user_id === actorUserId);
  const next = active[(idx + 1) % active.length];
  room.current_turn_user_id = next ? next.user_id : null;
}

function serializeGameRoom(room) {
  const st = room.state || {};
  const publicState = { ...st };
  delete publicState.deck;
  delete publicState.secret;
  if (room.status !== "finished" && Array.isArray(publicState.board)) {
    publicState.board = publicState.board.map((cell) => ({
      revealed: cell.revealed,
      flagged: cell.flagged,
      adj: cell.revealed ? cell.adj : 0,
      mine: cell.revealed && cell.mine ? true : false,
    }));
  }
  return {
    id: room.id,
    title: room.title,
    game_type: room.game_type,
    mode: room.mode,
    owner_id: room.owner_id,
    owner_display: room.owner_display,
    max_players: room.max_players,
    status: room.status,
    current_turn_user_id: room.current_turn_user_id,
    created_at: room.created_at,
    players: room.players.map((p) => ({
      user_id: p.user_id,
      display_name: p.display_name,
      status: p.status,
      score: p.score || 0,
      total: p.total || 0,
      stood: Boolean(p.stood),
      busted: Boolean(p.busted),
      hand_cards: p.hand_cards || [],
      dice: p.dice || [],
      rolls_left: p.rolls_left ?? 0,
      guesses: p.guesses || [],
      choice: room.status === "finished" ? p.choice || null : null,
    })),
    state: publicState,
  };
}

function getGamesOverviewForUser(userId) {
  const invites = [];
  const rooms = [];
  for (const room of gameRoomsStore.values()) {
    const member = room.players.find((p) => p.user_id === userId);
    if (!member) continue;
    if (member.status === "invited" && room.status === "lobby") {
      invites.push({
        room_id: room.id,
        title: room.title,
        game_type: room.game_type,
        mode: room.mode,
        owner_display: room.owner_display,
      });
    } else if (member.status === "joined" && room.status !== "closed") {
      rooms.push(serializeGameRoom(room));
    }
  }
  return { invites, rooms: rooms.reverse() };
}

async function handleGamesApi({ req, res, path, parsedUrl, readBody, sendJson, trMsg, helpers }) {
  const { normalizeEmail, getUserByEmail, getPublicName, parseIdentifierList, findUserByEmailOrNickname } = helpers;

  if (req.method === "GET" && path === "/api/games/overview") {
    const email = normalizeEmail(parsedUrl.searchParams.get("email"));
    const user = await getUserByEmail(email);
    if (!user) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
    return sendJson(res, 200, { ok: true, ...getGamesOverviewForUser(Number(user.id)) });
  }

  if (req.method === "GET" && path === "/api/games/room") {
    const email = normalizeEmail(parsedUrl.searchParams.get("email"));
    const roomId = Number(parsedUrl.searchParams.get("roomId"));
    const user = await getUserByEmail(email);
    if (!user) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl) });
    const room = gameRoomsStore.get(roomId);
    if (!room) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl) });
    return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
  }

  if (req.method === "POST" && path === "/api/games/create") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const gameType = String(body.gameType || "").trim().toLowerCase();
    if (!EXTRA_GAME_TYPES.has(gameType)) {
      return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
    }
    const me = await getUserByEmail(email);
    if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });

    const requestedMode = String(body.mode || (SOLO_ONLY_GAMES.has(gameType) ? "solo" : "multi")).trim().toLowerCase();
    const isSolo = SOLO_ONLY_GAMES.has(gameType) || (requestedMode === "solo" && SOLO_CAPABLE_GAMES.has(gameType));
    const mode = isSolo ? "solo" : "multi";
    const maxPlayers = isSolo ? 1 : Math.min(8, Math.max(2, Number(body.maxPlayers || 6)));
    const title = String(body.title || "").trim() || gameType.toUpperCase();

    const players = [
      {
        user_id: Number(me.id),
        display_name: getPublicName(me),
        status: "joined",
        score: 0,
      },
    ];

    if (!isSolo) {
      const idents = parseIdentifierList(body.inviteIdentifiers);
      for (const ident of idents) {
        if (players.length >= maxPlayers) break;
        const target = await findUserByEmailOrNickname(ident);
        if (!target || players.some((p) => p.user_id === Number(target.id))) continue;
        players.push({
          user_id: Number(target.id),
          display_name: getPublicName(target),
          status: "invited",
          score: 0,
        });
      }
    }

    const room = {
      id: nextGameRoomId++,
      title,
      game_type: gameType,
      mode,
      owner_id: Number(me.id),
      owner_display: getPublicName(me),
      max_players: maxPlayers,
      status: isSolo ? "active" : "lobby",
      current_turn_user_id: null,
      created_at: new Date().toISOString(),
      players,
      state: { summary: "Başlatılmaya hazır.", winner_name: null, logs: [] },
    };

    if (isSolo) {
      initializeGameState(room);
    }

    gameRoomsStore.set(room.id, room);
    return sendJson(res, 201, {
      ok: true,
      message: trMsg(req, "tableCreated", { title: room.title, chips: 0 }, parsedUrl, body),
      room: serializeGameRoom(room),
    });
  }

  if (req.method === "POST" && path === "/api/games/respond") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const roomId = Number(body.roomId);
    const action = String(body.action || "").trim().toLowerCase();
    const me = await getUserByEmail(email);
    if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });
    const room = gameRoomsStore.get(roomId);
    if (!room) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });
    const p = room.players.find((x) => x.user_id === Number(me.id));
    if (!p) return sendJson(res, 403, { ok: false, message: trMsg(req, "notTableMember", {}, parsedUrl, body) });

    if (action === "decline") {
      p.status = "declined";
      return sendJson(res, 200, { ok: true, message: trMsg(req, "tableInviteDeclined", {}, parsedUrl, body) });
    }
    p.status = "joined";
    if (room.status === "lobby") initializeGameState(room);
    return sendJson(res, 200, { ok: true, message: trMsg(req, "tableJoinedSeat", { seat: 1 }, parsedUrl, body) });
  }

  if (req.method === "POST" && path === "/api/games/action") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const roomId = Number(body.roomId);
    const act = String(body.action || "").trim().toLowerCase();
    const me = await getUserByEmail(email);
    if (!me) return sendJson(res, 404, { ok: false, message: trMsg(req, "userNotFound", {}, parsedUrl, body) });

    const room = gameRoomsStore.get(roomId);
    if (!room) return sendJson(res, 404, { ok: false, message: trMsg(req, "tableNotFound", {}, parsedUrl, body) });

    const actor = room.players.find((p) => p.user_id === Number(me.id) && p.status === "joined");
    if (!actor) return sendJson(res, 403, { ok: false, message: trMsg(req, "notTableMember", {}, parsedUrl, body) });

    if (act === "start" || act === "restart") {
      if (room.owner_id !== Number(me.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "cannotAct", {}, parsedUrl, body) });
      }
      initializeGameState(room);
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    if (act === "finish") {
      if (room.owner_id !== Number(me.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "cannotAct", {}, parsedUrl, body) });
      }
      room.status = "finished";
      room.current_turn_user_id = null;
      const best = [...room.players]
        .filter((p) => p.status === "joined")
        .sort((a, b) => (b.score || 0) - (a.score || 0))[0];
      room.state.winner_name = best ? best.display_name : null;
      room.state.summary = "Oyun tamamlandı.";
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    if (room.status !== "active") {
      return sendJson(res, 409, { ok: false, message: trMsg(req, "notBettingPhase", {}, parsedUrl, body) });
    }

    if (room.game_type === "blackjack") {
      if (room.current_turn_user_id !== Number(me.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "notYourTurn", {}, parsedUrl, body) });
      }
      if (act === "hit") {
        const card = room.state.deck.pop();
        actor.hand_cards.push(card);
        actor.total = bjHandTotal(actor.hand_cards);
        room.state.logs.push(`${actor.display_name} kart çekti (${card} -> ${actor.total}).`);
        if (actor.total > 21) {
          actor.busted = true;
          actor.stood = true;
        }
      } else if (act === "stand") {
        actor.stood = true;
        room.state.logs.push(`${actor.display_name} ${actor.total} ile kaldı.`);
      } else {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }

      const remaining = room.players.filter((p) => p.status === "joined" && !p.stood && !p.busted);
      if (remaining.length > 0) {
        advanceTurnInRoom(room, Number(me.id));
      } else {
        while (bjHandTotal(room.state.dealer_cards) < 17 && room.state.deck.length > 0) {
          room.state.dealer_cards.push(room.state.deck.pop());
        }
        const dTot = bjHandTotal(room.state.dealer_cards);
        room.state.dealer_total = dTot;
        let topScore = -1;
        let winner = null;
        for (const p of room.players.filter((x) => x.status === "joined")) {
          if (!p.busted && (dTot > 21 || p.total >= dTot)) {
            p.score = (p.score || 0) + (p.total === 21 ? 150 : 100);
          }
          if ((p.score || 0) > topScore) {
            topScore = p.score || 0;
            winner = p;
          }
        }
        room.status = "finished";
        room.current_turn_user_id = null;
        room.state.winner_name = winner ? winner.display_name : "Krupiyer";
        room.state.summary = `Krupiyer: ${dTot}.`;
      }
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    if (room.game_type === "dice") {
      if (room.current_turn_user_id !== Number(me.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "notYourTurn", {}, parsedUrl, body) });
      }
      if (act === "roll") {
        if ((actor.rolls_left || 0) <= 0) {
          return sendJson(res, 400, { ok: false, message: trMsg(req, "cannotAct", {}, parsedUrl, body) });
        }
        actor.dice = rollFiveDice(actor.dice, body.keepIndices || []);
        actor.rolls_left -= 1;
        room.state.logs.push(`${actor.display_name} zar attı: [${actor.dice.join(", ")}].`);
      } else if (act === "score_dice") {
        const pts = scoreDiceRoll(actor.dice);
        actor.score = (actor.score || 0) + pts;
        actor.scored = true;
        room.state.logs.push(`${actor.display_name} +${pts} puan aldı (toplam ${actor.score}).`);
        const unscored = room.players.filter((p) => p.status === "joined" && !p.scored);
        if (unscored.length > 0) {
          room.current_turn_user_id = unscored[0].user_id;
        } else {
          const best = [...room.players].filter((p) => p.status === "joined").sort((a, b) => b.score - a.score)[0];
          room.status = "finished";
          room.current_turn_user_id = null;
          room.state.winner_name = best ? best.display_name : null;
          room.state.summary = "Zar turu tamamlandı.";
        }
      } else {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    if (room.game_type === "minesweeper") {
      const st = room.state;
      const size = st.size || 10;
      const board = st.board || [];

      if (act === "pulse_scan") {
        if ((st.pulse_charges || 0) <= 0) {
          return sendJson(res, 400, { ok: false, message: "Tarama hakkı kalmadı." });
        }
        const candidates = board
          .map((c, i) => ({ c, i }))
          .filter(({ c }) => !c.revealed && !c.flagged && !c.mine)
          .map(({ i }) => i);
        const pivot = candidates[Math.floor(Math.random() * candidates.length)];
        const highlighted = [];
        if (pivot !== undefined) {
          const pr = Math.floor(pivot / size);
          const pc = pivot % size;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              const nr = pr + dr;
              const nc = pc + dc;
              if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
                const nIdx = nr * size + nc;
                if (!board[nIdx].revealed && !board[nIdx].mine) highlighted.push(nIdx);
              }
            }
          }
        }
        st.pulse_charges -= 1;
        st.pulse_cells = highlighted;
        st.summary = "Nabız taraması güvenli hücreleri işaretledi.";
        return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
      }

      const cellIdx = Number(body.cellIndex);
      if (!Number.isInteger(cellIdx) || cellIdx < 0 || cellIdx >= board.length) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const cell = board[cellIdx];

      if (act === "flag_cell") {
        if (!cell.revealed) cell.flagged = !cell.flagged;
        return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
      }

      if (act === "chord_cell") {
        if (!cell.revealed || cell.adj <= 0) {
          return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
        }
        const r = Math.floor(cellIdx / size);
        const c = cellIdx % size;
        const neighbors = [];
        let flaggedCount = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < size && nc >= 0 && nc < size) {
              const nIdx = nr * size + nc;
              neighbors.push(nIdx);
              if (board[nIdx].flagged) flaggedCount += 1;
            }
          }
        }
        if (flaggedCount !== cell.adj) {
          return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
        }
        const allOpened = [];
        for (const nIdx of neighbors) {
          const nb = board[nIdx];
          if (nb.revealed || nb.flagged) continue;
          if (nb.mine) {
            nb.revealed = true;
            st.exploded_index = nIdx;
            for (const x of board) x.revealed = true;
            room.status = "finished";
            st.combo = 0;
            st.multiplier = 1;
            st.summary = "Zincirleme açılışta mayına basıldı!";
            return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
          }
          allOpened.push(...revealMineRecursive(board, nIdx, size));
        }
        if (allOpened.length) {
          st.combo = (st.combo || 0) + 1;
          st.multiplier = Math.min(5, 1 + Math.floor(st.combo / 3));
          const gained = allOpened.length * 15 * st.multiplier;
          actor.score = (actor.score || 0) + gained;
          st.last_opened = allOpened;
          st.pulse_cells = (st.pulse_cells || []).filter((idx) => !allOpened.includes(idx));
          st.summary = `+${gained} puan (${allOpened.length} blok · x${st.multiplier})`;
        }
        const openedCount = board.filter((x) => x.revealed && !x.mine).length;
        st.opened_count = openedCount;
        if (openedCount >= st.safe_total) {
          room.status = "finished";
          room.state.winner_name = actor.display_name;
          st.summary = `Alan temizlendi! Skor: ${actor.score}`;
        }
        return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
      }

      if (act === "open_cell") {
        if (cell.flagged || cell.revealed) {
          return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
        }
        if (!st.armed) {
          const fresh = createMineBoard(size, st.mine_count || 14, cellIdx);
          for (let i = 0; i < board.length; i++) board[i] = fresh[i];
          st.armed = true;
        }
        const target = board[cellIdx];
        if (target.mine) {
          target.revealed = true;
          st.exploded_index = cellIdx;
          for (const x of board) x.revealed = true;
          room.status = "finished";
          st.combo = 0;
          st.multiplier = 1;
          st.summary = "Boom! Mayına denk geldin.";
          st.logs.push(`${actor.display_name} mayına bastı.`);
          return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
        }
        const opened = revealMineRecursive(board, cellIdx, size);
        st.combo = (st.combo || 0) + 1;
        st.multiplier = Math.min(5, 1 + Math.floor(st.combo / 3));
        const bonus = opened.length >= 5 ? opened.length * 10 : 0;
        const gained = (opened.length * 15 + bonus) * st.multiplier;
        actor.score = (actor.score || 0) + gained;
        st.last_opened = opened;
        st.pulse_cells = (st.pulse_cells || []).filter((idx) => !opened.includes(idx));
        const openedCount = board.filter((x) => x.revealed && !x.mine).length;
        st.opened_count = openedCount;
        st.summary = `+${gained} puan (Kombo x${st.multiplier})`;
        if (openedCount >= st.safe_total) {
          room.status = "finished";
          room.state.winner_name = actor.display_name;
          st.summary = `Alan temizlendi! Skor: ${actor.score}`;
        }
        return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
      }
      return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
    }

    if (room.game_type === "memory") {
      if (room.current_turn_user_id !== Number(me.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "notYourTurn", {}, parsedUrl, body) });
      }
      if (act !== "flip_pair" || !Array.isArray(body.indices) || body.indices.length !== 2) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const [i1, i2] = body.indices.map(Number);
      const cards = room.state.cards || [];
      if (!cards[i1] || !cards[i2] || i1 === i2 || cards[i1].matched || cards[i2].matched) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      if (cards[i1].symbol === cards[i2].symbol) {
        cards[i1].matched = true;
        cards[i2].matched = true;
        actor.score = (actor.score || 0) + 50;
        room.state.logs.push(`${actor.display_name} ${cards[i1].symbol} çiftini buldu.`);
      } else {
        room.state.logs.push(`${actor.display_name} eşleştiremedi (${cards[i1].symbol} / ${cards[i2].symbol}).`);
        advanceTurnInRoom(room, Number(me.id));
      }
      if (cards.every((c) => c.matched)) {
        const best = [...room.players].filter((p) => p.status === "joined").sort((a, b) => b.score - a.score)[0];
        room.status = "finished";
        room.current_turn_user_id = null;
        room.state.winner_name = best ? best.display_name : null;
        room.state.summary = "Tüm çiftler eşleşti!";
      }
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    if (room.game_type === "guess") {
      if (room.current_turn_user_id !== Number(me.id)) {
        return sendJson(res, 403, { ok: false, message: trMsg(req, "notYourTurn", {}, parsedUrl, body) });
      }
      if (act !== "guess_code") {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const guess = String(body.guess || "").trim();
      if (!/^[1-6]{4}$/.test(guess)) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      actor.guesses = actor.guesses || [];
      const { bulls, cows } = evaluateBullsAndCows(room.state.secret, guess);
      actor.guesses.push({ attempt: actor.guesses.length + 1, guess, bulls, cows });
      room.state.logs.push(`${actor.display_name} ${guess} tahmin etti (${bulls}B / ${cows}C).`);

      if (bulls === 4) {
        actor.score = Math.max(20, (room.state.max_attempts - actor.guesses.length + 1) * 50);
        room.status = "finished";
        room.current_turn_user_id = null;
        room.state.winner_name = actor.display_name;
        room.state.summary = `Kod çözüldü (${room.state.secret})!`;
      } else if (actor.guesses.length >= room.state.max_attempts) {
        room.status = "finished";
        room.current_turn_user_id = null;
        room.state.summary = `Deneme hakkı bitti. Kod: ${room.state.secret}`;
      } else {
        advanceTurnInRoom(room, Number(me.id));
      }
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    if (room.game_type === "rps") {
      if (act !== "rps_pick") {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      const choice = String(body.choice || "").trim().toLowerCase();
      if (!RPS_WINS[choice]) {
        return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
      }
      actor.choice = choice;
      const joined = room.players.filter((p) => p.status === "joined");
      if (joined.every((p) => Boolean(p.choice))) {
        for (const p1 of joined) {
          for (const p2 of joined) {
            if (p1.user_id === p2.user_id) continue;
            if ((RPS_WINS[p1.choice] || []).includes(p2.choice)) {
              p1.score = (p1.score || 0) + 1;
            }
          }
        }
        room.state.logs.push(
          `Tur ${room.state.round}: ${joined.map((p) => `${p.display_name}=${p.choice}`).join(", ")}`
        );
        for (const p of joined) p.choice = null;

        if (room.state.round >= room.state.max_rounds) {
          const best = [...joined].sort((a, b) => b.score - a.score)[0];
          room.status = "finished";
          room.state.winner_name = best ? best.display_name : null;
          room.state.summary = "Karşılaşma bitti.";
        } else {
          room.state.round += 1;
          room.state.summary = `Tur ${room.state.round} / ${room.state.max_rounds}`;
        }
      }
      return sendJson(res, 200, { ok: true, room: serializeGameRoom(room) });
    }

    return sendJson(res, 400, { ok: false, message: trMsg(req, "invalidAction", {}, parsedUrl, body) });
  }

  return false;
}

module.exports = {
  EXTRA_GAME_TYPES,
  SOLO_CAPABLE_GAMES,
  SOLO_ONLY_GAMES,
  handleGamesApi,
};
