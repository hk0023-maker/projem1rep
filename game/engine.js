// Texas Hold'em motoru — saf fonksiyonlar, state objesi üzerinde çalışır.
// Mevcut texas_holdem.html'deki mantık sunucuya taşındı.

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const HAND_NAMES = [
  'high_card', 'pair', 'two_pair', 'three_of_a_kind', 'straight',
  'flush', 'full_house', 'four_of_a_kind', 'straight_flush',
];

function buildDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push({ r, s });
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function cardText(c) {
  return `${RANK_LABEL[c.r] || c.r}${c.s}`;
}

function score5(cards) {
  const ranks = cards.map((c) => c.r).sort((a, b) => b - a);
  const suits = cards.map((c) => c.s);
  const isFlush = suits.every((s) => s === suits[0]);
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([r, cnt]) => ({ r: Number(r), cnt }))
    .sort((a, b) => b.cnt - a.cnt || b.r - a.r);
  const uniq = [...new Set(ranks)];
  let isStraight = false, straightHigh = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) { isStraight = true; straightHigh = uniq[0]; }
    else if (uniq[0] === 14 && uniq[1] === 5 && uniq[2] === 4 && uniq[3] === 3 && uniq[4] === 2) {
      isStraight = true; straightHigh = 5;
    }
  }
  if (isStraight && isFlush) return [8, straightHigh];
  if (groups[0].cnt === 4) return [7, groups[0].r, groups[1].r];
  if (groups[0].cnt === 3 && groups[1].cnt === 2) return [6, groups[0].r, groups[1].r];
  if (isFlush) return [5, ...ranks];
  if (isStraight) return [4, straightHigh];
  if (groups[0].cnt === 3) return [3, groups[0].r, groups[1].r, groups[2].r];
  if (groups[0].cnt === 2 && groups[1].cnt === 2) return [2, groups[0].r, groups[1].r, groups[2].r];
  if (groups[0].cnt === 2) return [1, groups[0].r, groups[1].r, groups[2].r, groups[3].r];
  return [0, ...ranks];
}

function compareScore(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function bestHand(cards) {
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) {
            const sc = score5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (!best || compareScore(sc, best) > 0) best = sc;
          }
  return { score: best, name: HAND_NAMES[best[0]] };
}

function activePlayers(state) {
  return state.players.filter((p) => !p.folded && !p.out && !p.left);
}
function bettingPlayers(state) {
  return state.players.filter((p) => !p.folded && !p.out && !p.left && !p.allIn);
}
function nextIndex(state, fromIdx, pred) {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (fromIdx + i) % n;
    if (pred(state.players[idx])) return idx;
  }
  return -1;
}

// Yeni el başlat
function startHand(state) {
  const alive = state.players.filter((p) => p.chips > 0 && !p.left);
  if (alive.length < 2) {
    state.round = 'idle';
    state.handResult = alive.length === 1
      ? { type: 'champion', winnerId: alive[0].userId, winnerName: alive[0].name }
      : { type: 'no_players' };
    return state;
  }

  state.handNo += 1;
  state.deck = buildDeck();
  state.board = [];
  state.pot = 0;
  state.currentBet = state.bb;
  state.minRaise = state.bb;
  state.round = 'preflop';
  state.handResult = null;

  for (const p of state.players) {
    p.cards = [];
    p.bet = 0;
    p.folded = false;
    p.allIn = false;
    p.acted = false;
    p.out = p.chips <= 0 || p.left;
    p.isD = false; p.isSB = false; p.isBB = false;
    p.winner = false;
    p.handLabel = '';
  }

  state.dealerIdx = nextIndex(state, state.dealerIdx, (p) => !p.out && !p.left);
  const sbIdx = nextIndex(state, state.dealerIdx, (p) => !p.out && !p.left);
  const bbIdx = nextIndex(state, sbIdx, (p) => !p.out && !p.left);
  state.players[state.dealerIdx].isD = true;
  state.players[sbIdx].isSB = true;
  state.players[bbIdx].isBB = true;

  for (let r = 0; r < 2; r++) {
    for (const p of state.players) {
      if (!p.out && !p.left) p.cards.push(state.deck.pop());
    }
  }

  // Kör bahisler
  postBlind(state, state.players[sbIdx], state.sb);
  postBlind(state, state.players[bbIdx], state.bb);

  state.turnIdx = nextIndex(state, bbIdx, (p) => !p.out && !p.left && !p.allIn);
  return state;
}

function postBlind(state, p, amount) {
  const paid = Math.min(p.chips, amount);
  p.chips -= paid;
  p.bet += paid;
  state.pot += paid;
  if (p.chips === 0) p.allIn = true;
}

// Aksiyon uygula
function applyAction(state, playerIdx, action, raiseTo = 0) {
  const p = state.players[playerIdx];
  if (!p || state.round === 'showdown' || state.round === 'idle') return state;
  const toCall = Math.max(0, state.currentBet - p.bet);

  if (action === 'fold') {
    p.folded = true; p.acted = true;
  } else if (action === 'check') {
    if (toCall > 0) return state;
    p.acted = true;
  } else if (action === 'call') {
    const paid = Math.min(p.chips, toCall);
    p.chips -= paid; p.bet += paid; state.pot += paid;
    if (p.chips === 0) p.allIn = true;
    p.acted = true;
  } else if (action === 'allin') {
    const paid = p.chips;
    p.chips = 0; p.bet += paid; state.pot += paid;
    p.allIn = true; p.acted = true;
    if (p.bet > state.currentBet) {
      state.minRaise = Math.max(state.minRaise, p.bet - state.currentBet);
      state.currentBet = p.bet;
      for (const o of state.players) {
        if (o.id !== p.id && !o.folded && !o.allIn && !o.out && !o.left) o.acted = false;
      }
    }
  } else if (action === 'raise') {
    const maxTarget = p.bet + p.chips;
    const minTarget = state.currentBet + state.minRaise;
    const target = Math.max(minTarget, Math.min(maxTarget, raiseTo));
    const paid = target - p.bet;
    if (paid <= 0 || paid > p.chips) return state;
    p.chips -= paid; p.bet = target; state.pot += paid;
    if (p.chips === 0) p.allIn = true;
    state.minRaise = Math.max(state.bb, target - state.currentBet);
    state.currentBet = target;
    p.acted = true;
    for (const o of state.players) {
      if (o.id !== p.id && !o.folded && !o.allIn && !o.out && !o.left) o.acted = false;
    }
  }

  if (activePlayers(state).length === 1) {
    finishShowdown(state);
    return state;
  }

  const betters = bettingPlayers(state);
  const roundDone = betters.length === 0 ||
    betters.every((pl) => pl.acted && pl.bet === state.currentBet);
  if (roundDone) {
    advanceRound(state);
    return state;
  }

  state.turnIdx = nextIndex(state, playerIdx, (pl) => !pl.out && !pl.folded && !pl.allIn && !pl.left);
  return state;
}

function advanceRound(state) {
  for (const p of state.players) { p.bet = 0; p.acted = false; }
  state.currentBet = 0;
  state.minRaise = state.bb;

  if (state.round === 'preflop') {
    state.board.push(state.deck.pop(), state.deck.pop(), state.deck.pop());
    state.round = 'flop';
  } else if (state.round === 'flop') {
    state.board.push(state.deck.pop());
    state.round = 'turn';
  } else if (state.round === 'turn') {
    state.board.push(state.deck.pop());
    state.round = 'river';
  } else {
    finishShowdown(state);
    return state;
  }

  if (bettingPlayers(state).length <= 1) {
    while (state.board.length < 5) state.board.push(state.deck.pop());
    finishShowdown(state);
    return state;
  }

  state.turnIdx = nextIndex(state, state.dealerIdx,
    (p) => !p.out && !p.folded && !p.allIn && !p.left);
  return state;
}

function finishShowdown(state) {
  state.round = 'showdown';
  state.turnIdx = -1;
  const alive = activePlayers(state);

  if (alive.length === 1) {
    const w = alive[0];
    const gain = state.pot;
    w.chips += gain;
    w.winner = true;
    state.handResult = { type: 'fold_win', winnerId: w.userId, winnerName: w.name, pot: gain };
    state.pot = 0;
    return state;
  }

  let best = null;
  let winners = [];
  for (const p of alive) {
    const res = bestHand([...p.cards, ...state.board]);
    p.handLabel = res.name;
    if (!best || compareScore(res.score, best) > 0) {
      best = res.score;
      winners = [p];
    } else if (compareScore(res.score, best) === 0) {
      winners.push(p);
    }
  }

  const share = Math.floor(state.pot / winners.length);
  let rem = state.pot % winners.length;
  const potTotal = state.pot;
  for (const w of winners) {
    const gain = share + (rem > 0 ? 1 : 0);
    if (rem > 0) rem -= 1;
    w.chips += gain;
    w.winner = true;
  }
  state.handResult = {
    type: 'showdown',
    winners: winners.map((w) => ({ userId: w.userId, name: w.name, hand: w.handLabel })),
    pot: potTotal,
  };
  state.pot = 0;
  return state;
}

// Bot aksiyonu (mevcut basit mantık)
function botDecide(state, playerIdx) {
  const p = state.players[playerIdx];
  const toCall = Math.max(0, state.currentBet - p.bet);
  const r = Math.random();
  if (toCall === 0) {
    if (r < 0.72) return { action: 'check' };
    return { action: 'raise', raiseTo: state.currentBet + state.minRaise };
  }
  if (toCall <= state.bb * 2) {
    if (r < 0.15) return { action: 'fold' };
    if (r < 0.85) return { action: 'call' };
    return { action: 'raise', raiseTo: state.currentBet + state.minRaise };
  }
  if (r < 0.55) return { action: 'fold' };
  if (r < 0.92) return { action: 'call' };
  return { action: 'allin' };
}

module.exports = {
  buildDeck, cardText, bestHand, compareScore,
  startHand, applyAction, advanceRound, finishShowdown,
  botDecide, activePlayers, bettingPlayers, nextIndex,
  SUITS, RANKS, RANK_LABEL, HAND_NAMES,
};