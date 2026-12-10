import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// One flat file of dotted keys per area and language (locales/<lang>/<area>.json),
// merged at build time; every key exists in every language (scripts/i18n-check.mjs).
const files = import.meta.glob('./locales/*/*.json', { eager: true, import: 'default' }) as Record<string, Record<string, string>>;
const resources: Record<string, { translation: Record<string, string> }> = {};
for (const [path, map] of Object.entries(files)) {
  const lang = path.split('/')[2];
  resources[lang] ??= { translation: {} };
  Object.assign(resources[lang].translation, map);
}

const LANG_KEY = 'hy-lang';
const SUPPORTED = ['en', 'ko', 'zh'];

const detectLanguage = (): string => {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved && SUPPORTED.includes(saved)) return saved;
  } catch { /* storage unavailable */ }
  const lang = navigator.language;
  if (lang.startsWith('ko')) return 'ko';
  if (lang.startsWith('zh')) return 'zh';
  return 'en';
};

i18n.use(initReactI18next).init({
  resources,
  lng: detectLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

// The app's tray menu speaks the same language.
const tellShell = (lng: string) => {
  fetch('/shell/set-language', { method: 'POST', credentials: 'same-origin', body: JSON.stringify({ lang: lng }) }).catch(() => {});
};

i18n.on('languageChanged', (lng) => {
  try { localStorage.setItem(LANG_KEY, lng); } catch { /* storage unavailable */ }
  document.documentElement.lang = lng;
  tellShell(lng);
});
document.documentElement.lang = i18n.language;
tellShell(i18n.language);

export default i18n;
