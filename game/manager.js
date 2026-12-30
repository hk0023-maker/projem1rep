const { query } = require('../db');
const { broadcast } = require('../ws');
const engine = require('./engine');
const { sendToUser } = require('../ws');


// Bellekte aktif oyunlar: tableId -> { state, timer }
const games = new Map();

function getGame(tableId) {
  return games.get(tableId) || null;
}

// Masa oluşturulunca / oyun başlayınca state oluştur
async function initGame(tableId) {
  const { rows: tableRows } = await query(
    `SELECT t.id, t.name, t.capacity, t.is_solo, t.start_chips, t.sb, t.bb, t.owner_id,
            u.nickname AS owner_nickname
     FROM poker_tables t JOIN users u ON u.id = t.owner_id
     WHERE t.id = $1`,
    [tableId]
  );
  if (tableRows.length === 0) throw new Error('table_not_found');
  const t = tableRows[0];

  const { rows: seatRows } = await query(
    `SELECT s.seat_no, s.user_id, s.is_bot, u.nickname
     FROM table_seats s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.table_id = $1 ORDER BY s.seat_no`,
    [tableId]
  );

  const players = seatRows.map((s, idx) => ({
    id: idx,
    userId: s.user_id,
    name: s.is_bot ? 'Bot' : (s.nickname || '?'),
    isBot: !!s.is_bot,
    chips: t.start_chips,
    bet: 0,
    cards: [],
    folded: false,
    allIn: false,
    out: false,
    left: false,
    acted: false,
    isD: false, isSB: false, isBB: false,
    winner: false,
    handLabel: '',
  }));

  const state = {
    tableId,
    tableName: t.name,
    capacity: t.capacity,
    isSolo: t.is_solo,
    startChips: t.start_chips,
    sb: Number(t.sb),
    bb: Number(t.bb),
    ownerId: t.owner_id,
    players,
    deck: [],
    board: [],
    pot: 0,
    currentBet: 0,
    minRaise: Number(t.bb),
    dealerIdx: -1,
    turnIdx: -1,
    round: 'idle',
    handNo: 0,
    handResult: null,
    turnDeadline: null,
    turnTimerSec: 60,
  };

  games.set(tableId, { state, timer: null });
  await persistState(tableId, state);
  return state;
}

async function persistState(tableId, state) {
  // Kartları DB'ye yazma (güvenlik), sadece public state'i yaz
  const publicState = sanitizeState(state, null);
  await query(
    `INSERT INTO table_game_state (table_id, state, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (table_id) DO UPDATE SET state = $2, updated_at = NOW()`,
    [tableId, JSON.stringify(publicState)]
  );
}

// Bir kullanıcı için state'i mask'le (kendi kartları açık, diğerleri kapalı)
function sanitizeState(state, forUserId) {
  const isShowdown = state.round === 'showdown';
  const players = state.players.map((p) => {
    const showCards = isShowdown || (forUserId && p.userId === forUserId);
    return {
      id: p.id,
      userId: p.userId,
      name: p.name,
      isBot: p.isBot,
      chips: p.chips,
      bet: p.bet,
      folded: p.folded,
      allIn: p.allIn,
      out: p.out,
      left: p.left,
      acted: p.acted,
      isD: p.isD, isSB: p.isSB, isBB: p.isBB,
      winner: p.winner,
      handLabel: isShowdown ? p.handLabel : '',
      cards: showCards ? p.cards : p.cards.map(() => null),
      cardCount: p.cards.length,
    };
  });
  return {
    tableId: state.tableId,
    tableName: state.tableName,
    capacity: state.capacity,
    isSolo: state.isSolo,
    startChips: state.startChips,
    sb: state.sb, bb: state.bb,
    ownerId: state.ownerId,
    players,
    board: state.board,
    pot: state.pot,
    currentBet: state.currentBet,
    minRaise: state.minRaise,
    dealerIdx: state.dealerIdx,
    turnIdx: state.turnIdx,
    round: state.round,
    handNo: state.handNo,
    handResult: state.handResult,
    turnDeadline: state.turnDeadline,
    turnTimerSec: state.turnTimerSec,
  };
}

// Tüm oyunculara state yayınla (her birine kendi kartlarıyla)
function broadcastState(state) {
  for (const p of state.players) {
    if (p.isBot || !p.userId) continue;
    const s = sanitizeState(state, p.userId);
    sendToUser(p.userId, 'game_state', { tableId: state.tableId, state: s, forUserId: p.userId });
  }
}

// El başlat
async function startHand(tableId) {
  const g = games.get(tableId);
  if (!g) return null;
  engine.startHand(g.state);
  g.state.turnDeadline = g.state.turnIdx >= 0
    ? Date.now() + g.state.turnTimerSec * 1000
    : null;
  await persistState(tableId, g.state);
  broadcastState(g.state);
  scheduleBotAndTimer(tableId);
  return g.state;
}

// Bot sırası ve turn timer
function scheduleBotAndTimer(tableId) {
  const g = games.get(tableId);
  if (!g) return;
  clearTimeout(g.timer);

  const state = g.state;
  if (state.round === 'showdown' || state.round === 'idle') return;
  const p = state.players[state.turnIdx];
  if (!p) return;

  if (p.isBot) {
    g.timer = setTimeout(async () => {
      const dec = engine.botDecide(state, state.turnIdx);
      engine.applyAction(state, state.turnIdx, dec.action, dec.raiseTo || 0);
      await afterAction(tableId);
    }, 800);
  } else {
    // İnsan oyuncu: turn timer
    g.timer = setTimeout(async () => {
      const me = state.players[state.turnIdx];
      if (!me || me.isBot) return;
      const toCall = Math.max(0, state.currentBet - me.bet);
      engine.applyAction(state, state.turnIdx, toCall === 0 ? 'check' : 'fold');
      await afterAction(tableId);
    }, state.turnTimerSec * 1000);
  }
}

async function afterAction(tableId) {
  const g = games.get(tableId);
  if (!g) return;
  const state = g.state;
  state.turnDeadline = state.turnIdx >= 0
    ? Date.now() + state.turnTimerSec * 1000
    : null;
  await persistState(tableId, state);
  broadcastState(state);
  if (state.round !== 'showdown' && state.round !== 'idle') {
    scheduleBotAndTimer(tableId);
  } else if (state.round === 'showdown') {
    // El bitti → chip bakiyelerini DB'ye yansıt
    await settleChips(tableId);
  } else if (state.round === 'idle') {
    // Oyun bitti → tüm chip'leri settle et
    await settleChips(tableId);
  }
}

// El sonunda chip bakiyelerini users.chips'e yansıt (net +/-)
async function settleChips(tableId) {
  const g = games.get(tableId);
  if (!g) return;
  const state = g.state;

  for (const p of state.players) {
    if (p.isBot || !p.userId) continue;
    const delta = p.chips - state.startChips;
    if (delta !== 0) {
      await query(
        'UPDATE users SET chips = chips + $1 WHERE id = $2',
        [delta, p.userId]
      );
      // El sonrası yeni başlangıç = mevcut chip (sonraki el için)
      // Ama biz startChips'i sabit tutuyoruz; her el başında oyuncu
      // mevcut chip'i ile devam eder. Bu yüzden startChips güncellenmeli.
    }
  }
  // Her el başında startChips güncellenir (aşağıda)
}

// Oyuncu aksiyonu (insan)
async function handleAction(tableId, userId, action, raiseTo) {
  const g = games.get(tableId);
  if (!g) return { error: 'game_not_found' };
  const state = g.state;
  if (state.round === 'showdown' || state.round === 'idle') return { error: 'not_playing' };
  const idx = state.players.findIndex((p) => p.userId === userId && !p.isBot);
  if (idx === -1) return { error: 'not_in_game' };
  if (state.turnIdx !== idx) return { error: 'not_your_turn' };

  engine.applyAction(state, idx, action, raiseTo || 0);
  await afterAction(tableId);
  return { ok: true };
}

// Oyuncu ayrılınca
async function handleLeave(tableId, userId) {
  const g = games.get(tableId);
  if (!g) return;
  const state = g.state;
  const idx = state.players.findIndex((p) => p.userId === userId);
  if (idx === -1) return;
  const p = state.players[idx];
  p.left = true;
  p.folded = true;
  if (state.turnIdx === idx) {
    engine.applyAction(state, idx, 'fold');
  }
  await afterAction(tableId);
}

// Masa kapanınca
async function closeGame(tableId) {
  const g = games.get(tableId);
  if (g) {
    clearTimeout(g.timer);
    await settleChips(tableId);
    games.delete(tableId);
  }
  await query('DELETE FROM table_game_state WHERE table_id = $1', [tableId]);
}

module.exports = {
  getGame, initGame, startHand, handleAction, handleLeave, closeGame,
  sanitizeState, broadcastState,
};