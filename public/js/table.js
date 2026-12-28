(function () {
  const params = new URLSearchParams(location.search);
  const tableId = params.get('id');
  let me = null;
  let wsConn = null;
  let wsRetryTimer = null;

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
    document.getElementById('owner-close-btn').addEventListener('click', onClose);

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

    document.getElementById('table-title').textContent = table.name;
    document.title = table.name;
    document.getElementById('table-meta').textContent =
      `${table.capacity} ${i18n.t('table_seats_word')} · ${table.start_chips} ${i18n.t('table_chips_word')} · ${table.is_solo ? i18n.t('table_solo') : i18n.t('table_players')}`;

    document.getElementById('owner-panel').hidden = !isOwner;

    renderSeats(table, seats);
    renderPendingInvites(pendingInvitations);
  }

  function renderSeats(table, seats) {
    const grid = document.getElementById('seats-grid');
    grid.innerHTML = '';
    const totalSeats = table.is_solo ? 2 : table.capacity;
    const bySeat = {};
    seats.forEach((s) => { bySeat[s.seat_no] = s; });

    for (let i = 0; i < totalSeats; i++) {
      const seat = bySeat[i];
      const div = document.createElement('div');
      div.className = 'seat';
      if (!seat) {
        div.classList.add('seat-empty');
        const label = document.createElement('span');
        label.className = 'muted';
        label.textContent = i18n.t('table_seat_empty');
        div.appendChild(label);
      } else if (seat.is_bot) {
        div.classList.add('seat-bot');
        const label = document.createElement('span');
        label.textContent = i18n.t('table_bot');
        div.appendChild(label);
      } else {
        const label = document.createElement('span');
        label.textContent = seat.nickname || '?';
        if (seat.user_id === me.id) label.textContent += ' (You)';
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
      span.textContent = inv.nickname;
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

  function initWs() {
    try {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      wsConn = new WebSocket(`${proto}://${location.host}/api/ws`);
      wsConn.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'tables_changed') {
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