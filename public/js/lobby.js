(function () {
  let me = null;
  let friendsCache = [];
  let wsConn = null;
  let wsRetryTimer = null;

  // ---------- BOOT ----------
  async function boot() {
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
    document.getElementById('p-email').textContent = me.email;
    document.getElementById('p-nickname').textContent = me.nickname;
    const chipsEl = document.getElementById('p-chips');
    if (chipsEl) chipsEl.textContent = me.chips ?? '—';
    document.getElementById('profile-form').nickname.value = me.nickname;

    initAvatarUi();
      if (me.avatar && me.avatar.path) {
        const ap = document.getElementById('avatar-preview');
        if (ap) ap.src = me.avatar.path;
    }
    
    bindTabs();
    bindActions();
    initTablesUi();
    initWs();

    // Profil sekmesi açıkken sayfaya geri dönüldüğünde bakiyeyi yenile
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && isProfileTabActive()) {
        refreshProfileChips();
      }
    });

    await refreshAll();
  }

  function isProfileTabActive() {
    const panel = document.getElementById('tab-profile');
    return panel && !panel.classList.contains('hidden');
  }

  // ---------- PROFILE CHIPS REFRESH ----------
  async function refreshProfileChips() {
    try {
      const { user } = await api('/users/me');
      if (!user) return;
      me = user;
      const chipsEl = document.getElementById('p-chips');
      if (chipsEl) chipsEl.textContent = user.chips ?? '—';
      const emailEl = document.getElementById('p-email');
      if (emailEl) emailEl.textContent = user.email;
      const nickEl = document.getElementById('p-nickname');
      if (nickEl) nickEl.textContent = user.nickname;
      const who = document.getElementById('whoami');
      if (who) who.textContent = `@${user.nickname}`;
    } catch { /* ignore */ }
  }

  // ---------- TABS ----------
  function bindTabs() {
    document.querySelectorAll('.main-tabs .tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.main-tabs .tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        ['tables', 'social', 'profile'].forEach((id) => {
          document.getElementById('tab-' + id).classList.toggle('hidden', id !== tab.dataset.tab);
        });

        // Profil sekmesine geçildiğinde bakiyeyi yenile
        if (tab.dataset.tab === 'profile') {
          refreshProfileChips();
        }
      });
    });
  }

  // ---------- ACTIONS (mevcut) ----------
  function bindActions() {
    document.getElementById('logout-btn').addEventListener('click', async () => {
      await api('/auth/logout', { method: 'POST' }).catch(() => {});
      window.location.href = '/';
    });

    document.getElementById('friend-add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = e.target.identifier;
      const errEl = document.getElementById('friend-add-error');
      errEl.textContent = '';
      try {
        await api('/friends/request', { method: 'POST', body: { identifier: input.value.trim() } });
        input.value = '';
        await refreshAll();
      } catch (err) {
        errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
      }
    });

    document.getElementById('group-create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = e.target.name;
      const errEl = document.getElementById('group-create-error');
      errEl.textContent = '';
      try {
        await api('/groups', { method: 'POST', body: { name: input.value.trim() } });
        input.value = '';
        await refreshAll();
      } catch (err) {
        errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
      }
    });

    document.getElementById('profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = document.getElementById('profile-error');
      const okEl = document.getElementById('profile-success');
      errEl.textContent = ''; okEl.textContent = '';
      const body = {};
      const nick = (fd.get('nickname') || '').trim();
      if (nick && nick !== me.nickname) body.nickname = nick;
      const cur = fd.get('current_password');
      const nw = fd.get('new_password');
      if (nw) { body.current_password = cur; body.new_password = nw; }
      try {
        if (Object.keys(body).length === 0) return;
        const { user } = await api('/users/me', { method: 'PATCH', body });
        me = user;
        document.getElementById('whoami').textContent = `@${me.nickname}`;
        document.getElementById('p-nickname').textContent = me.nickname;
        const chipsEl = document.getElementById('p-chips');
        if (chipsEl) chipsEl.textContent = me.chips ?? '—';
        e.target.nickname.value = me.nickname;
        e.target.current_password.value = '';
        e.target.new_password.value = '';
        okEl.textContent = i18n.t('profile_saved');
      } catch (err) {
        errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
      }
    });

    document.getElementById('delete-account-btn').addEventListener('click', async () => {
      if (!confirm(i18n.t('confirm_delete_account'))) return;
      try {
        await api('/users/me', { method: 'DELETE' });
        window.location.href = '/';
      } catch (err) {
        alert(i18n.t('err_' + (err.message || 'request_failed')));
      }
    });
  }

  // ---------- REFRESH ALL ----------
  async function refreshAll() {
    await Promise.all([refreshFriends(), refreshGroups(), refreshTables()]);
  }

  // ---------- FRIENDS ----------
  async function refreshFriends() {
    const data = await api('/friends');
    friendsCache = data.friends;

    renderList('incoming-list', data.incoming, (u) => ({
      text: `${u.nickname} (${u.email})`,
      buttons: [
        { label: i18n.t('btn_accept'), cls: 'primary', fn: () => friendAction(u.id, 'accept') },
        { label: i18n.t('btn_reject'), cls: '', fn: () => friendAction(u.id, 'reject') },
      ],
    }));
    renderList('outgoing-list', data.outgoing, (u) => ({
      text: `${u.nickname} (${u.email})`,
      buttons: [],
    }));
    renderList('friends-list', data.friends, (u) => ({
      text: `${u.nickname} (${u.email})`,
      buttons: [
        { label: i18n.t('btn_remove'), cls: '', fn: () => friendRemove(u.id) },
      ],
    }));

    renderInviteCheckboxes(friendsCache);
  }

  async function friendAction(id, action) {
    try {
      await api('/friends/action', { method: 'POST', body: { id, action } });
      await refreshFriends();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function friendRemove(userId) {
    if (!confirm(i18n.t('confirm_remove_friend'))) return;
    try {
      await api(`/friends/${userId}`, { method: 'DELETE' });
      await refreshFriends();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  // ---------- GROUPS ----------
  async function refreshGroups() {
    const data = await api('/groups');
    renderList('groups-list', data.groups, (g) => ({
      text: `${g.name} — ${i18n.t('groups_members_n', { n: g.member_count })}${g.role === 'owner' ? ' 👑' : ''}`,
      buttons: buildGroupButtons(g),
    }));
    renderList('group-invitations-list', data.invitations, (inv) => ({
      text: `${inv.group_name} — @${inv.inviter_nickname}`,
      buttons: [
        { label: i18n.t('btn_accept'), cls: 'primary', fn: () => groupInvitationAction(inv.id, 'accept') },
        { label: i18n.t('btn_reject'), cls: '', fn: () => groupInvitationAction(inv.id, 'reject') },
      ],
    }));
  }

  function buildGroupButtons(g) {
    const btns = [];
    if (g.role === 'owner') {
      btns.push({ label: i18n.t('btn_invite'), cls: 'primary', fn: () => inviteToGroup(g.id) });
      btns.push({ label: i18n.t('btn_delete'), cls: 'danger', fn: () => deleteGroup(g.id) });
    } else {
      btns.push({ label: i18n.t('btn_leave'), cls: '', fn: () => leaveGroup(g.id) });
    }
    return btns;
  }

  async function inviteToGroup(groupId) {
    if (friendsCache.length === 0) {
      alert(i18n.t('groups_no_friends'));
      return;
    }
    const names = friendsCache.map((f, i) => `${i + 1}. ${f.nickname}`).join('\n');
    const pick = prompt(`${i18n.t('groups_pick_friend')}\n${names}`);
    const idx = Number(pick) - 1;
    const target = friendsCache[idx];
    if (!target) return;
    try {
      await api('/groups/invite', {
        method: 'POST',
        body: { group_id: groupId, invitee_id: target.id },
      });
      alert(i18n.t('groups_invite_sent'));
      await refreshGroups();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function groupInvitationAction(id, action) {
    try {
      await api('/groups/invitation/action', { method: 'POST', body: { id, action } });
      await refreshGroups();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function deleteGroup(id) {
    if (!confirm(i18n.t('confirm_delete_group'))) return;
    try {
      await api(`/groups/${id}`, { method: 'DELETE' });
      await refreshGroups();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function leaveGroup(id) {
    if (!confirm(i18n.t('confirm_leave_group'))) return;
    try {
      await api(`/groups/${id}/leave`, { method: 'POST' });
      await refreshGroups();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  // ---------- TABLES ----------
  function initTablesUi() {
    const texasBtn = document.getElementById('btn-texas');
    if (texasBtn) {
      texasBtn.addEventListener('click', () => {
        document.getElementById('table-create-panel').classList.toggle('hidden');
      });
    }

    const capSelect = document.querySelector('#table-create-form select[name=capacity]');
    if (capSelect) {
      capSelect.addEventListener('change', (e) => {
        const isSolo = e.target.value === '1';
        document.getElementById('invite-friends-wrap').classList.toggle('hidden', isSolo);
      });
    }

    const form = document.getElementById('table-create-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const capacity = Number(fd.get('capacity'));
        const invitees = Array.from(
          form.querySelectorAll('#invite-friends-list input[type=checkbox]:checked')
        ).map((c) => c.value);
        const errEl = document.getElementById('table-create-error');
        errEl.textContent = '';
        const isSolo = capacity === 1;

        try {
          const { table } = await api('/tables', {
            method: 'POST',
            body: {
              name: (fd.get('name') || '').trim() || undefined,
              capacity,
              is_solo: isSolo,
              start_chips: Number(fd.get('start_chips')) || 1000,
              invitee_ids: isSolo ? [] : invitees,
            },
          });
          window.location.href = `/table.html?id=${table.id}`;
        } catch (err) {
          errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
        }
      });
    }
  }

  function renderInviteCheckboxes(friends) {
    const wrap = document.getElementById('invite-friends-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!friends || friends.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = i18n.t('groups_no_friends');
      wrap.appendChild(p);
      return;
    }
    friends.forEach((f) => {
      const label = document.createElement('label');
      label.className = 'checkbox';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = f.id;
      const span = document.createElement('span');
      span.textContent = f.nickname;
      label.appendChild(cb);
      label.appendChild(span);
      wrap.appendChild(label);
    });
  }

  async function refreshTables() {
    let data;
    try {
      data = await api('/tables');
    } catch (err) {
      console.error('tables refresh', err);
      return;
    }

    // Masadayım
    const myBox = document.getElementById('my-table-box');
    if (myBox) {
      myBox.innerHTML = '';
      if (data.myTable) {
        const t = data.myTable;
        const div = document.createElement('div');
        const nameP = document.createElement('p');
        nameP.innerHTML = `<strong>${escapeHtml(t.name)}</strong>`;
        div.appendChild(nameP);
        const metaP = document.createElement('p');
        metaP.className = 'muted';
        metaP.textContent = `${t.capacity} kişilik · ${t.start_chips} chip`;
        div.appendChild(metaP);
        const btn = document.createElement('button');
        btn.className = 'primary';
        btn.textContent = i18n.t('tables_enter');
        btn.addEventListener('click', () => {
          window.location.href = `/table.html?id=${t.id}`;
        });
        div.appendChild(btn);
        myBox.appendChild(div);
      } else {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = i18n.t('list_empty');
        myBox.appendChild(p);
      }
    }

    // Davet edildiğin masalar
    renderList('table-invitations-list', data.invitations, (inv) => ({
      text: `${inv.table_name} — @${inv.inviter_nickname} (${inv.capacity} kişilik, ${inv.start_chips} chip)`,
      buttons: [
        { label: i18n.t('btn_accept'), cls: 'primary',
          fn: () => tableInvitationAction(inv.id, 'accept') },
        { label: i18n.t('btn_reject'), cls: '',
          fn: () => tableInvitationAction(inv.id, 'reject') },
      ],
    }));

    // Açık masalar
    renderList('open-tables-list', data.openTables, (t) => ({
      text: `${t.name} — @${t.owner_nickname} (${t.occupied + t.reserved}/${t.capacity}, ${t.openSeats} boş)`,
      buttons: t.openSeats > 0
        ? [{ label: i18n.t('tables_join'), cls: 'primary', fn: () => joinTable(t.id) }]
        : [],
    }));
  }

  async function tableInvitationAction(id, action) {
    try {
      const res = await api('/tables/invitation/action', {
        method: 'POST',
        body: { id, action },
      });
      if (action === 'accept' && res.table_id) {
        window.location.href = `/table.html?id=${res.table_id}`;
        return;
      }
      await refreshTables();
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  async function joinTable(id) {
    try {
      await api(`/tables/${id}/join`, { method: 'POST' });
      window.location.href = `/table.html?id=${id}`;
    } catch (err) {
      alert(i18n.t('err_' + (err.message || 'request_failed')));
    }
  }

  // ---------- WEBSOCKET ----------
  function initWs() {
    try {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      wsConn = new WebSocket(`${proto}://${location.host}/api/ws`);
      wsConn.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'tables_changed') {
            refreshTables();
            if (isProfileTabActive()) refreshProfileChips();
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

  // ---------- RENDER HELPER ----------
  function renderList(elId, items, mapFn) {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = '';
    if (!items || items.length === 0) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = i18n.t('list_empty');
      el.appendChild(li);
      return;
    }
    items.forEach((item) => {
      const cfg = mapFn(item);
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.textContent = cfg.text;
      li.appendChild(span);
      if (cfg.buttons && cfg.buttons.length) {
        const btns = document.createElement('div');
        btns.className = 'row-actions';
        cfg.buttons.forEach((b) => {
          const btn = document.createElement('button');
          btn.textContent = b.label;
          if (b.cls) btn.className = b.cls;
          btn.addEventListener('click', b.fn);
          btns.appendChild(btn);
        });
        li.appendChild(btns);
      }
      el.appendChild(li);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  document.addEventListener('DOMContentLoaded', boot);

  path = '/opt/projem/app/public/js/lobby.js'
s = open(path, 'r', encoding='utf-8').read()

block = r'''
  // ---------- AVATAR UI ----------
  let avatarLoaded = false;
  let avatarCurrentCat = '';
  let avatarCurrentSub = '';
  let avatarSearch = '';

  function initAvatarUi() {
    const browseBtn = document.getElementById('avatar-browse-btn');
    const removeBtn = document.getElementById('avatar-remove-btn');
    const closeBtn = document.getElementById('avatar-modal-close');
    const modal = document.getElementById('avatar-modal');
    const searchEl = document.getElementById('avatar-search');

    if (browseBtn) browseBtn.addEventListener('click', openAvatarModal);
    if (removeBtn) removeBtn.addEventListener('click', removeAvatar);
    if (closeBtn) closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
    }
    if (searchEl) {
      let t = null;
      searchEl.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(() => {
          avatarSearch = searchEl.value.trim();
          loadAvatarGrid();
        }, 250);
      });
    }
  }

  async function openAvatarModal() {
    const modal = document.getElementById('avatar-modal');
    modal.classList.remove('hidden');
    const okEl = document.getElementById('avatar-success');
    const errEl = document.getElementById('avatar-error');
    if (okEl) okEl.textContent = '';
    if (errEl) errEl.textContent = '';
    if (!avatarLoaded) {
      await loadAvatarCategories();
      avatarLoaded = true;
    }
    await loadAvatarGrid();
  }

  async function loadAvatarCategories() {
    const wrap = document.getElementById('avatar-categories');
    if (!wrap) return;
    wrap.innerHTML = '';
    let data;
    try {
      data = await api('/avatars/categories');
    } catch {
      return;
    }
    const cats = data.categories || {};
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'avatar-cat-btn active';
    allBtn.textContent = i18n.t('avatar_category_all');
    allBtn.addEventListener('click', () => {
      avatarCurrentCat = '';
      avatarCurrentSub = '';
      document.querySelectorAll('.avatar-cat-btn').forEach((b) => b.classList.remove('active'));
      allBtn.classList.add('active');
      loadAvatarGrid();
    });
    wrap.appendChild(allBtn);

    Object.keys(cats).forEach((cat) => {
      (cats[cat] || []).forEach((sub) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'avatar-cat-btn';
        const label = sub.subcategory || cat;
        btn.textContent = `${label} (${sub.count})`;
        btn.addEventListener('click', () => {
          avatarCurrentCat = cat;
          avatarCurrentSub = sub.subcategory || '';
          document.querySelectorAll('.avatar-cat-btn').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          loadAvatarGrid();
        });
        wrap.appendChild(btn);
      });
    });
  }

  async function loadAvatarGrid() {
    const grid = document.getElementById('avatar-grid');
    const status = document.getElementById('avatar-modal-status');
    if (!grid) return;
    grid.innerHTML = '';
    if (status) status.textContent = '...';

    const params = new URLSearchParams();
    if (avatarCurrentCat) params.set('category', avatarCurrentCat);
    if (avatarCurrentSub) params.set('subcategory', avatarCurrentSub);
    if (avatarSearch) params.set('q', avatarSearch);
    params.set('limit', '200');

    let data;
    try {
      data = await api('/avatars?' + params.toString());
    } catch {
      if (status) status.textContent = i18n.t('avatar_load_error');
      return;
    }
    const items = data.items || [];
    if (status) status.textContent = `${items.length} / ${data.total ?? items.length}`;

    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = i18n.t('list_empty');
      grid.appendChild(p);
      return;
    }

    const currentPath = document.getElementById('avatar-preview')?.src || '';
    items.forEach((a) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'avatar-item';
      if (currentPath.endsWith(a.path)) el.classList.add('selected');

      const img = document.createElement('img');
      img.src = a.path;
      img.alt = a.name;
      img.loading = 'lazy';
      el.appendChild(img);

      el.addEventListener('click', () => selectAvatar(a));
      grid.appendChild(el);
    });
  }

  async function selectAvatar(a) {
    const errEl = document.getElementById('avatar-error');
    const okEl = document.getElementById('avatar-success');
    if (errEl) errEl.textContent = '';
    if (okEl) okEl.textContent = '';
    try {
      const res = await api('/avatars/me', { method: 'PATCH', body: { avatarId: a.id } });
      if (res && res.avatar) {
        document.getElementById('avatar-preview').src = res.avatar.path;
        me.avatar = res.avatar;
      }
      if (okEl) okEl.textContent = i18n.t('avatar_updated');
      document.getElementById('avatar-modal').classList.add('hidden');
    } catch (err) {
      if (errEl) errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
    }
  }

  async function removeAvatar() {
    const errEl = document.getElementById('avatar-error');
    const okEl = document.getElementById('avatar-success');
    if (errEl) errEl.textContent = '';
    if (okEl) okEl.textContent = '';
    try {
      await api('/avatars/me', { method: 'PATCH', body: { avatarId: null } });
      document.getElementById('avatar-preview').src = '/assets/avatars/default.png';
      me.avatar = null;
      if (okEl) okEl.textContent = i18n.t('avatar_removed');
    } catch (err) {
      if (errEl) errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
    }
  }

})();