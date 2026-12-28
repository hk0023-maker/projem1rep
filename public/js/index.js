(function () {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const which = tab.dataset.tab;
      document.getElementById('login-form').classList.toggle('hidden', which !== 'login');
      document.getElementById('register-form').classList.toggle('hidden', which !== 'register');
      document.getElementById('login-error').textContent = '';
      document.getElementById('register-error').textContent = '';
    });
  });

  const loginForm = document.getElementById('login-form');
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(loginForm);
    const errEl = document.getElementById('login-error');
    errEl.textContent = '';
    try {
      await api('/auth/login', {
        method: 'POST',
        body: {
          email: fd.get('email'),
          password: fd.get('password'),
          remember: fd.get('remember') === 'on',
        },
      });
      window.location.href = '/lobby.html';
    } catch (err) {
      errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
    }
  });

  const registerForm = document.getElementById('register-form');
  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(registerForm);
    const errEl = document.getElementById('register-error');
    errEl.textContent = '';
    const nickname = (fd.get('nickname') || '').trim();
    try {
      await api('/auth/register', {
        method: 'POST',
        body: {
          email: fd.get('email'),
          password: fd.get('password'),
          nickname: nickname || undefined,
          locale: i18n.getCurrent(),
        },
      });
      window.location.href = '/lobby.html';
    } catch (err) {
      errEl.textContent = i18n.t('err_' + (err.message || 'request_failed'));
    }
  });

  i18n.initI18n().then(() => {
    i18n.initLocaleSelector(async (newLocale) => {
      // login öncesi: sadece UI dili değişir
      await i18n.loadLocale(newLocale);
    });
  });
})();