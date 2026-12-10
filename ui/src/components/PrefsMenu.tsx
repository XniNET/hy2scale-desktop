import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Menu, MenuRadioItem, MenuSub, useDismiss, IconChevronDown, IconLanguages, IconSunMoon, IconSlidersHorizontal,
} from '@hy2scale/ui';
import i18n from '@/i18n';
import { languages, currentLanguage } from '@/components/PrefSwitcher';
import { useTheme, setThemePref, themePrefs, themeLabelKey } from '@/theme';

/** Top bar: language and theme (the client has no account to sign out of). */
export default function PrefsMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<'lang' | 'theme' | null>(null);
  const { pref } = useTheme();
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { setOpen(false); setSub(null); }, []);
  useDismiss(ref, close, { enabled: open });
  const lang = currentLanguage();
  const toggleSub = (s: 'lang' | 'theme') => setSub((v) => (v === s ? null : s));

  return (
    <div ref={ref} className="hy-user-menu">
      <button type="button" className={clsx('hy-user-btn', open && 'open')} aria-haspopup="menu" aria-expanded={open}
        title={t('app.preferences')} data-testid="prefs-menu" onClick={() => (open ? close() : setOpen(true))}>
        <IconSlidersHorizontal />
        <IconChevronDown className="hy-user-caret" size={14} />
      </button>
      <Menu open={open} className="hy-user-dropdown">
        <MenuSub icon={IconLanguages} label={t('app.language')} meta={lang.name}
          open={sub === 'lang'} onToggle={() => toggleSub('lang')} testId="prefs-language">
          {languages.map((l) => (
            <MenuRadioItem key={l.code} checked={l.code === lang.code}
              onClick={() => { i18n.changeLanguage(l.code); close(); }}>{l.name}</MenuRadioItem>
          ))}
        </MenuSub>
        <MenuSub icon={IconSunMoon} label={t('app.theme')} meta={t(themeLabelKey[pref])}
          open={sub === 'theme'} onToggle={() => toggleSub('theme')} testId="prefs-theme">
          {themePrefs.map((p) => (
            <MenuRadioItem key={p} checked={p === pref} testId={`prefs-theme-${p}`}
              onClick={() => { setThemePref(p); close(); }}>{t(themeLabelKey[p])}</MenuRadioItem>
          ))}
        </MenuSub>
      </Menu>
    </div>
  );
}
