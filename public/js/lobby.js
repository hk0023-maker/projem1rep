(function () {
  let me = null;
  let friendsCache = [];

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
    document.getElementById('profile-form').nickname.value = me.nickname;

    bindTabs();
    bindActions();
    await refreshAll();
  }

  function bindTabs() {
    document.querySelectorAll('.main-tabs .tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.main-tabs .tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        ['empty', 'social', 'profile'].forEach((id) => {
          document.getElementById('tab-' + id).classList.toggle('hidden', id !== tab.dataset.tab);
        });
      });
    });
  }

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

  async function refreshAll() {
    await Promise.all([refreshFriends(), refreshGroups()]);
  }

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

  function renderList(elId, items, mapFn) {
    const el = document.getElementById(elId);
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

  document.addEventListener('DOMContentLoaded', boot);
})();