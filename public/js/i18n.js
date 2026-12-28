const SUPPORTED = ['tr','en','de','it','pt','fr','es'];

function getCookie(name) {
  const m = document.cookie.match(new RegExp('(^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[2]) : null;
}

function setCookie(name, value, days = 365) {
  const d = new Date(Date.now() + days * 864e5).toUTCString();
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; expires=${d}; SameSite=Strict`;
}

let dict = {};
let currentLocale = 'tr';

async function loadLocale(locale) {
  if (!SUPPORTED.includes(locale)) locale = 'tr';
  const res = await fetch(`/locales/${locale}.json`, { cache: 'no-cache' });
  dict = await res.json();
  currentLocale = locale;
  setCookie('locale', locale);
  document.documentElement.lang = locale;
  applyTranslations();
  document.querySelectorAll('[data-locale-select]').forEach((el) => {
    el.value = locale;
  });
}

function t(key, vars) {
  let s = dict[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, v);
  return s;
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
  // Aktif dil butonunu işaretle
  document.querySelectorAll('[data-locale-btn]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-locale-btn') === currentLocale);
  });
}

function initLocaleSelector(onChange) {
  // <select> desteği
  document.querySelectorAll('[data-locale-select]').forEach((el) => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('change', async (e) => {
      await loadLocale(e.target.value);
      if (onChange) onChange(e.target.value);
    });
  });
  // Buton barı desteği
  document.querySelectorAll('[data-locale-btn]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      const code = btn.getAttribute('data-locale-btn');
      if (code === currentLocale) return;
      await loadLocale(code);
      if (onChange) onChange(code);
    });
  });
}

async function initI18n() {
  const cookieLocale = getCookie('locale');
  const browserLocale = (navigator.language || 'tr').slice(0, 2).toLowerCase();
  const initial = SUPPORTED.includes(cookieLocale) ? cookieLocale
    : (SUPPORTED.includes(browserLocale) ? browserLocale : 'tr');
  await loadLocale(initial);
}

window.i18n = { initI18n, loadLocale, t, applyTranslations, initLocaleSelector, getCurrent: () => currentLocale };