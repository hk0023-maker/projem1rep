(function () {
  const params = new URLSearchParams(location.search);
  const tableId = params.get('id');
  let me = null;
  let wsConn = null;
  let wsRetryTimer = null;
  let lastSeatsSignature = '';
  let lastStatus = 'open';
  let lastTable = null;

  async function boot() {
    if (!tableId) {
      window.location.href = '/lobby.html';
      return;
    }

    await i18n.initI18n();
    i18n.initLocaleSelector(async (newLocale) => {
      try {
        await api('/users/me', { method: 'PATCH', body: { locale: newLocale } });
      } catch { /* ignore */ }
    });

    try {
      const { user } = await api('/users/me');
      me = user;
    } catch {
      window.location.href = '/';
      return;
    }
    document.getElementById('whoami').textContent = `@${me.nickname}`;

    document.getElementById('leave-btn').addEventListener('click', onLeave);
    document.getElementById('close-table-btn').addEventListener('click', onClose);
    document.getElementById('start-game-btn').addEventListener('click', onStartGame);
    document.getElementById('early-continue-btn').addEventListener('click', () => {
      document.getElementById('early-leave-modal').classList.add('hidden');
    });
    document.getElementById('early-end-btn').addEventListener('click', onClose);

    await refresh();
    initWs();
  }

  async function refresh() {
    let data;
    try {
      data = await api(`/tables/${tableId}`);
    } catch (err) {
      if (err.status === 404) {
        alert(i18n.t('err_not_found'));
        window.location.href = '/lobby.html';
        return;
      }
      console.error('[table]', err);
      return;
    }

    const { table, seats, pendingInvitations, isOwner } = data;
    lastTable = table;

    document.getElementById('table-title').textContent = table.name;
    document.title = table.name;

    const statusLabel = {
      open: i18n.t('table_status_open'),
      playing: i18n.t('table_status_playing'),
      closed: i18n.t('table_status_closed'),
    }[table.status] || table.status;

    document.getElementById('table-meta').textContent =
      `${table.capacity} ${i18n.t('table_seats_word')} · ${table.start_chips} ${i18n.t('table_chips_word')} · ${table.is_solo ? i18n.t('table_solo') : `${table.capacity} ${i18n.t('table_players')}`}`;

    const badge = document.getElementById('table-status-badge');
    badge.textContent = statusLabel;
    badge.className = 'status-badge status-' + table.status;

    document.getElementById('owner-panel').hidden = !isOwner;

    renderSeats(table, seats, pendingInvitations);
    renderPendingInvites(pendingInvitations);
    const pip = document.getElementById('pending-invites-panel');
    if (pip) pip.hidden = !isOwner;
    
    // Oyun başlat butonu
    if (isOwner) {
      const startBtn = document.getElementById('start-game-btn');
      const startHint = document.getElementById('start-hint');
      const totalSeats = table.is_solo ? 2 : table.capacity;
      const occupied = seats.length;
      const isFull = occupied >= totalSeats;
      const canStart = table.status === 'open' && isFull;
      startBtn.disabled = !canStart;
      if (table.status === 'open') {
        startHint.textContent = isFull
          ? i18n.t('table_ready_to_start')
          : i18n.t('table_waiting_players', { n: totalSeats - occupied });
      } else if (table.status === 'playing') {
        startHint.textContent = i18n.t('table_status_playing');
      }
      startBtn.classList.toggle('btn-green', canStart);
    }

    // Erken çıkış algılama
    const sig = seats.map((s) => `${s.seat_no}:${s.user_id || (s.is_bot ? 'B' : 'E')}`).join(',');
    if (lastStatus === 'playing' && table.status === 'playing' && sig !== lastSeatsSignature) {
      const prevCount = lastSeatsSignature ? lastSeatsSignature.split(',').length : 0;
      const nowCount = seats.length;
      if (prevCount > 0 && nowCount < prevCount) {
        const missing = prevCount - nowCount;
        document.getElementById('early-leave-text').textContent =
          i18n.t('table_early_leave_text', { n: missing });
        document.getElementById('early-leave-modal').classList.remove('hidden');
      }
    }
    lastSeatsSignature = sig;
    lastStatus = table.status;
  }

  function renderSeats(table, seats, pendingInvitations) {
    const grid = document.getElementById('seats-grid');
    grid.innerHTML = '';
    const totalSeats = table.is_solo ? 2 : table.capacity;
    const bySeat = {};
    seats.forEach((s) => { bySeat[s.seat_no] = s; });

    const pendingBySeat = {};
    const usedSeats = new Set(Object.keys(bySeat).map(Number));
    let nextSeat = 0;
    pendingInvitations.forEach((inv) => {
      while (usedSeats.has(nextSeat)) nextSeat++;
      if (nextSeat < 6) {
        pendingBySeat[nextSeat] = inv;
        usedSeats.add(nextSeat);
        nextSeat++;
      }
    });

    for (let i = 0; i < totalSeats; i++) {
      const seat = bySeat[i];
      const pending = pendingBySeat[i];
      const div = document.createElement('div');
      div.className = 'seat';

      if (seat && seat.is_bot) {
        div.classList.add('seat-bot');
        const label = document.createElement('span');
        label.textContent = i18n.t('table_bot');
        div.appendChild(label);
      } else if (seat) {
        div.classList.add('seat-occupied');
        const label = document.createElement('span');
        label.textContent = seat.nickname || '?';
        if (seat.user_id === me.id) label.textContent += ' (You)';
        div.appendChild(label);
      } else if (pending) {
        div.classList.add('seat-pending');
        const label = document.createElement('span');
        label.textContent = pending.nickname || pending.email;
        const sub = document.createElement('small');
        sub.className = 'muted';
        sub.textContent = i18n.t('table_pending_label');
        div.appendChild(label);
        div.appendChild(sub);
      } else {
        div.classList.add('seat-empty');
        const label = document.createElement('span');
        label.className = 'muted';
        label.textContent = i18n.t('table_seat_empty');
        div.appendChild(label);
      }
      grid.appendChild(div);
    }
  }

  function renderPendingInvites(list) {
    const ul = document.getElementById('pending-invites-list');
    ul.innerHTML = '';
    if (!list || list.length === 0) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = i18n.t('list_empty');
      ul.appendChild(li);
      return;
    }
    list.forEach((inv) => {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.textContent = inv.nickname || inv.email;
      li.appendChild(span);
      ul.appendChild(li);
    });
  }

  async function onLeave() {
    if (!confirm(i18n.t('confirm_leave_table'))) return;
    try {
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
      await refresh();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  function initWs() {
    try {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      wsConn = new WebSocket(`${proto}://${location.host}/api/ws`);
      wsConn.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'tables_changed') {
            if (msg.tableId && msg.tableId !== tableId) return;
            refresh();
          }
        } catch { /* ignore */ }
      };
      wsConn.onclose = () => {
        if (wsRetryTimer) clearTimeout(wsRetryTimer);
        wsRetryTimer = setTimeout(initWs, 3000);
      };
      wsConn.onerror = () => {
        try { wsConn.close(); } catch { /* ignore */ }
      };
    } catch { /* ignore */ }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();