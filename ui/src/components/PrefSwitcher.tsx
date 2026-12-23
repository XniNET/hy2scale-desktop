import i18n from '@/i18n';

export const languages = [
  { code: 'en', name: 'English' },
  { code: 'ko', name: '한국어' },
  { code: 'zh', name: '简体中文' },
];

/** The language the UI currently shows. */
export function currentLanguage(): { code: string; name: string } {
  const lang = i18n.language || 'en';
  return languages.find((l) => lang.startsWith(l.code)) || languages[0];
}
