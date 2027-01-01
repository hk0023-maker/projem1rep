(function () {
  const params = new URLSearchParams(location.search);
  const tableId = params.get('id');
  let me = null;
  let wsConn = null;
  let wsRetryTimer = null;
  let currentTable = null;
  let gameState = null;
  let pendingInvitations = [];
  let isOwner = false;

  async function boot() {
    if (!tableId) { window.location.href = '/lobby.html'; return; }

    await i18n.initI18n();
    i18n.initLocaleSelector(async (newLocale) => {
      try { await api('/users/me', { method: 'PATCH', body: { locale: newLocale } }); } catch {}
    });

    try {
      const { user } = await api('/users/me');
      me = user;
    } catch { window.location.href = '/'; return; }
    document.getElementById('whoami').textContent = `@${me.nickname}`;

    document.getElementById('leave-btn').addEventListener('click', onLeave);
    document.getElementById('close-table-btn').addEventListener('click', onClose);
    document.getElementById('start-game-btn').addEventListener('click', onStartGame);
    document.getElementById('early-continue-btn').addEventListener('click', () => {
      document.getElementById('early-leave-modal').classList.add('hidden');
    });
    document.getElementById('early-end-btn').addEventListener('click', onClose);

    document.getElementById('btn-check-call').addEventListener('click', () => sendAction('check_or_call'));
    document.getElementById('btn-raise').addEventListener('click', () => {
      const val = Number(document.getElementById('raise-input').value) || 0;
      sendAction('raise', val);
    });
    document.getElementById('btn-allin').addEventListener('click', () => sendAction('allin'));
    document.getElementById('btn-fold').addEventListener('click', () => sendAction('fold'));
    document.getElementById('btn-next-hand').addEventListener('click', () => {
      if (!wsConn || wsConn.readyState !== 1) return;
      wsConn.send(JSON.stringify({ type: 'start_hand', tableId }));
    });

    await refresh();
    initWs();
  }

  // ---------- HTTP refresh (masa detay + davetler) ----------
  async function refresh() {
    let data;
    try {
      data = await api(`/tables/${tableId}`);
    } catch (err) {
      if (err.status === 404) { alert(i18n.t('err_not_found')); window.location.href = '/lobby.html'; return; }
      console.error('[table]', err);
      return;
    }
    currentTable = data.table;
    isOwner = data.isOwner;
    pendingInvitations = data.pendingInvitations || [];

    renderHeader();
    renderLobby(data.seats);
    renderPending(data.pendingInvitations);

    if (data.table.status === 'playing' || data.table.status === 'closed') {
      showGameArea(data.table.status === 'playing');
    } else {
      hideGameArea();
    }
  }

  function renderHeader() {
    const t = currentTable;
    document.getElementById('table-title').textContent = t.name;
    document.title = t.name;
    const statusLabel = {
      open: i18n.t('table_status_open'),
      playing: i18n.t('table_status_playing'),
      closed: i18n.t('table_status_closed'),
    }[t.status] || t.status;
    document.getElementById('table-meta').textContent =
      `${t.capacity} ${i18n.t('table_seats_word')} · ${t.start_chips} ${i18n.t('table_chips_word')} · ${t.is_solo ? i18n.t('table_solo') : `${t.capacity} ${i18n.t('table_players')}`} · ${t.sb}/${t.bb}`;
    const badge = document.getElementById('table-status-badge');
    badge.textContent = statusLabel;
    badge.className = 'status-badge status-' + t.status;
  }

  function renderLobby(seats) {
    const grid = document.getElementById('lobby-seats');
    grid.innerHTML = '';
    const totalSeats = currentTable.is_solo ? 2 : currentTable.capacity;
    const bySeat = {};
    seats.forEach((s) => { bySeat[s.seat_no] = s; });

    const pendingBySeat = {};
    const used = new Set(Object.keys(bySeat).map(Number));
    let next = 0;
    pendingInvitations.forEach((inv) => {
      while (used.has(next)) next++;
      if (next < 6) { pendingBySeat[next] = inv; used.add(next); next++; }
    });

    for (let i = 0; i < totalSeats; i++) {
      const seat = bySeat[i];
      const pending = pendingBySeat[i];
      const div = document.createElement('div');
      div.className = 'seat';
      if (seat && seat.is_bot) { div.classList.add('seat-bot'); div.textContent = i18n.t('table_bot'); }
      else if (seat) {
        div.classList.add('seat-occupied');
        div.textContent = (seat.nickname || '?') + (seat.user_id === me.id ? ' (You)' : '');
      } else if (pending) {
        div.classList.add('seat-pending');
        const span = document.createElement('span'); span.textContent = pending.nickname || pending.email;
        const sub = document.createElement('small'); sub.className = 'muted'; sub.textContent = i18n.t('table_pending_label');
        div.appendChild(span); div.appendChild(sub);
      } else {
        div.classList.add('seat-empty');
        div.textContent = i18n.t('table_seat_empty');
      }
      grid.appendChild(div);
    }

    const ownerPanel = document.getElementById('owner-panel');
    ownerPanel.hidden = !isOwner;
    const pip = document.getElementById('pending-invites-panel');
    if (pip) pip.hidden = !isOwner;

    if (isOwner) {
      const startBtn = document.getElementById('start-game-btn');
      const startHint = document.getElementById('start-hint');
      const total = currentTable.is_solo ? 2 : currentTable.capacity;
      const occupied = seats.length;
      const isFull = occupied >= total;
      const canStart = currentTable.status === 'open' && isFull;
      startBtn.disabled = !canStart;
      startHint.textContent = isFull
        ? i18n.t('table_ready_to_start')
        : i18n.t('table_waiting_players', { n: total - occupied });
      startBtn.classList.toggle('btn-green', canStart);
    }
  }

  function renderPending(list) {
    const ul = document.getElementById('pending-invites-list');
    ul.innerHTML = '';
    if (!list || list.length === 0) {
      const li = document.createElement('li'); li.className = 'muted'; li.textContent = i18n.t('list_empty');
      ul.appendChild(li); return;
    }
    list.forEach((inv) => {
      const li = document.createElement('li');
      li.textContent = inv.nickname || inv.email;
      ul.appendChild(li);
    });
  }

  function showGameArea(playing) {
    document.getElementById('lobby-area').classList.add('hidden');
    document.getElementById('game-area').classList.remove('hidden');
    if (!playing) {
      document.getElementById('game-banner').textContent = i18n.t('table_status_closed');
    }
  }
  function hideGameArea() {
    document.getElementById('game-area').classList.add('hidden');
    document.getElementById('lobby-area').classList.remove('hidden');
  }

  // ---------- WS ----------
  function initWs() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    wsConn = new WebSocket(`${proto}://${location.host}/api/ws`);

    wsConn.onopen = () => {
      wsConn.send(JSON.stringify({ type: 'join_game', tableId }));
    };

    wsConn.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'game_state' && msg.tableId === tableId) {
        gameState = msg.state;
        renderGame();
      } else if (msg.type === 'tables_changed') {
        if (!msg.tableId || msg.tableId === tableId) {
          refresh();
        }
      } else if (msg.type === 'error') {
        console.warn('[ws error]', msg.error);
      }
    };

    wsConn.onclose = () => {
      if (wsRetryTimer) clearTimeout(wsRetryTimer);
      wsRetryTimer = setTimeout(initWs, 3000);
    };
    wsConn.onerror = () => { try { wsConn.close(); } catch {} };
  }

  function sendAction(action, raiseTo) {
    if (!wsConn || wsConn.readyState !== 1) return;
    // check_or_call → sunucu toCall'a göre check veya call uygular
    if (action === 'check_or_call') {
      const s = gameState;
      const meP = s?.players?.find((p) => p.userId === me.id);
      if (!meP) return;
      const toCall = Math.max(0, (s.currentBet || 0) - (meP.bet || 0));
      wsConn.send(JSON.stringify({ type: 'action', tableId, action: toCall === 0 ? 'check' : 'call' }));
      return;
    }
    wsConn.send(JSON.stringify({ type: 'action', tableId, action, raiseTo }));
  }

  // ---------- Oyun render ----------
  function cardEl(c, back) {
    const div = document.createElement('div');
    if (back || !c) { div.className = 'poker-card back'; div.textContent = '🂠'; return div; }
    const isRed = c.s === '♥' || c.s === '♦';
    const rank = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[c.r] || c.r;
    div.className = `poker-card ${isRed ? 'red' : ''}`;
    div.textContent = `${rank}${c.s}`;
    return div;
  }

  function renderGame() {
    const s = gameState;
    if (!s) return;
    document.getElementById('hud-hand').textContent = `#${s.handNo}`;
    document.getElementById('hud-round').textContent = (s.round || '').toUpperCase();
    document.getElementById('hud-pot').textContent = s.pot;
    document.getElementById('hud-bet').textContent = s.currentBet;
    const turnP = s.turnIdx >= 0 ? s.players[s.turnIdx] : null;
    document.getElementById('hud-turn').textContent = turnP ? turnP.name : '-';

    // Banner
    const banner = document.getElementById('game-banner');
    if (s.handResult) {
      if (s.handResult.type === 'fold_win') banner.textContent = `${s.handResult.winnerName} ${i18n.t('game_won_fold')} (+${s.handResult.pot})`;
      else if (s.handResult.type === 'showdown') {
        banner.textContent = s.handResult.winners.map((w) => `${w.name} (${i18n.t('game_hand_' + w.hand) || w.hand})`).join(', ') + ` — Pot ${s.handResult.pot}`;
      } else if (s.handResult.type === 'champion') banner.textContent = `${i18n.t('game_champion')}: ${s.handResult.winnerName}`;
      else banner.textContent = i18n.t('game_over');
    } else {
      banner.textContent = s.round ? i18n.t('game_round_' + s.round) : '';
    }

    // Board
    const boardEl = document.getElementById('game-board');
    boardEl.innerHTML = '';
    if (!s.board || s.board.length === 0) {
      const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = i18n.t('game_waiting_cards');
      boardEl.appendChild(sp);
    } else {
      s.board.forEach((c) => boardEl.appendChild(cardEl(c)));
    }

    // Seats
    const seatsEl = document.getElementById('game-seats');
    seatsEl.innerHTML = '';
    for (const p of s.players) {
      const card = document.createElement('div');
      card.className = 'seat' +
        (s.turnIdx === p.id ? ' active' : '') +
        (p.folded ? ' folded' : '') +
        (p.out || p.left ? ' out' : '') +
        (p.winner ? ' winner' : '');
      const badges = [];
      if (p.isD) badges.push('<span class="badge b-d">D</span>');
      if (p.isSB) badges.push('<span class="badge b-sb">SB</span>');
      if (p.isBB) badges.push('<span class="badge b-bb">BB</span>');
      if (p.folded) badges.push('<span class="badge b-st">FOLD</span>');
      else if (p.allIn) badges.push('<span class="badge b-st">ALL-IN</span>');
      else if (p.out || p.left) badges.push('<span class="badge b-st">OUT</span>');

      const handLabel = p.handLabel ? i18n.t('game_hand_' + p.handLabel) : '';
      card.innerHTML = `
        <div class="seat-top">
          <span class="seat-name">${escapeHtml(p.name)}${p.userId === me.id ? ' (You)' : ''}</span>
          <div class="badges">${badges.join('')}</div>
        </div>
        <div class="seat-meta">${i18n.t('game_chips')}: <strong>${p.chips}</strong> · ${i18n.t('game_bet')}: <strong>${p.bet}</strong></div>
        <div class="seat-hand">${handLabel}</div>
      `;
      const row = document.createElement('div');
      row.className = 'cards-row';
      const count = p.cardCount ?? (p.cards ? p.cards.length : 0);
      if (p.cards && p.cards.length && p.cards[0]) {
        p.cards.forEach((c) => row.appendChild(cardEl(c, p.folded)));
      } else {
        for (let i = 0; i < count; i++) row.appendChild(cardEl(null, true));
      }
      card.appendChild(row);
      seatsEl.appendChild(card);
    }

    // Aksiyon butonları
    const meP = s.players.find((p) => p.userId === me.id);
    const myTurn = Boolean(meP && s.turnIdx === meP.id && !meP.folded && !meP.allIn && !meP.out && !meP.left && s.round !== 'showdown' && s.round !== 'idle');
    const toCall = meP ? Math.max(0, s.currentBet - meP.bet) : 0;

    const btnCC = document.getElementById('btn-check-call');
    btnCC.disabled = !myTurn;
    btnCC.textContent = toCall === 0 ? i18n.t('game_check') : `${i18n.t('game_call')} (${Math.min(toCall, meP.chips)})`;

    const minTarget = s.currentBet + s.minRaise;
    const maxTarget = meP ? meP.bet + meP.chips : minTarget;
    const raiseInput = document.getElementById('raise-input');
    raiseInput.disabled = !myTurn || maxTarget <= s.currentBet;
    raiseInput.min = minTarget;
    raiseInput.max = maxTarget;
    raiseInput.value = Math.max(minTarget, Number(raiseInput.value) || minTarget);
    document.getElementById('btn-raise').disabled = raiseInput.disabled;
    document.getElementById('btn-allin').disabled = !myTurn;
    document.getElementById('btn-fold').disabled = !myTurn;
    // Sonraki el: showdown'da, sıradaki dealer'a (veya sahibe) izin ver
    const nextDealerPlayer = s.players.length > 0
      ? s.players[(s.dealerIdx + 1) % s.players.length]
      : null;
    const isFirstHand = s.handNo <= 1;
    const canStartNext = s.round === 'showdown' && (
    isFirstHand
      ? isOwner
      : (nextDealerPlayer && nextDealerPlayer.userId === me.id)
);
document.getElementById('btn-next-hand').disabled = !canStartNext;

    const statusEl = document.getElementById('game-status');
    if (s.handResult) statusEl.textContent = i18n.t('game_hand_ended');
    else if (myTurn) statusEl.textContent = toCall === 0
      ? i18n.t('game_your_turn_check')
      : i18n.t('game_your_turn_call', { n: Math.min(toCall, meP.chips) });
    else if (turnP) statusEl.textContent = `${turnP.name} ${i18n.t('game_thinking')}`;
    else statusEl.textContent = i18n.t('game_ready');

    // Log
    const logEl = document.getElementById('game-log');
    logEl.textContent = '';
    if (s.handResult) {
      if (s.handResult.type === 'showdown') {
        s.handResult.winners.forEach((w) => {
          const d = document.createElement('div');
          d.textContent = `${w.name} → ${i18n.t('game_hand_' + w.hand) || w.hand}`;
          logEl.appendChild(d);
        });
      }
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  // ---------- Aksiyonlar ----------
  async function onLeave() {
    if (!confirm(i18n.t('confirm_leave_table'))) return;
    try {
      if (wsConn && wsConn.readyState === 1) {
        wsConn.send(JSON.stringify({ type: 'leave_game', tableId }));
      }
      await api(`/tables/${tableId}/leave`, { method: 'POST' });
      window.location.href = '/lobby.html';
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function onClose() {
    if (!confirm(i18n.t('confirm_close_table'))) return;
    try {
      await api(`/tables/${tableId}`, { method: 'DELETE' });
      window.location.href = '/lobby.html';
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function onStartGame() {
    try {
      await api(`/tables/${tableId}/start`, { method: 'POST' });
      // WS zaten game_state yayınlayacak
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();