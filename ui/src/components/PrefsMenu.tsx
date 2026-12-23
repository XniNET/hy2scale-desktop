import { useTranslation } from 'react-i18next';
import {
  HoverCard, MenuRadioItem, MenuSub, IconChevronDown, IconLanguages, IconSunMoon, IconSlidersHorizontal, IconLayoutGrid,
} from '@hy2scale/ui';
import i18n from '@/i18n';
import { languages, currentLanguage } from '@/components/PrefSwitcher';
import { useTheme, setThemePref, themePrefs, themeLabelKey } from '@/theme';
import { useLayoutStore } from '@/store/layout';
import type { Layout } from '@/shell/area';

const layoutLabel: Record<Layout, string> = { tabs: 'settings.layoutTabs', console: 'settings.layoutConsole' };

/** Title bar: language, theme and window layout (the client has no account to sign out of). */
export default function PrefsMenu() {
  const { t } = useTranslation();
  const { layout, setLayout } = useLayoutStore();
  const { pref } = useTheme();
  const lang = currentLanguage();

  return (
    <HoverCard menu className="hy-user-dropdown" content={(close) => (<>
      <MenuSub icon={IconLanguages} label={t('app.language')} meta={lang.name} testId="prefs-language">
        {languages.map((l) => (
          <MenuRadioItem key={l.code} checked={l.code === lang.code}
            onClick={() => { i18n.changeLanguage(l.code); close(); }}>{l.name}</MenuRadioItem>
        ))}
      </MenuSub>
      <MenuSub icon={IconSunMoon} label={t('app.theme')} meta={t(themeLabelKey[pref])} testId="prefs-theme">
        {themePrefs.map((p) => (
          <MenuRadioItem key={p} checked={p === pref} testId={`prefs-theme-${p}`}
            onClick={() => { setThemePref(p); close(); }}>{t(themeLabelKey[p])}</MenuRadioItem>
        ))}
      </MenuSub>
      <MenuSub icon={IconLayoutGrid} label={t('settings.layout')} meta={t(layoutLabel[layout])} testId="prefs-layout">
        {(['tabs', 'console'] as const).map((l) => (
          <MenuRadioItem key={l} checked={l === layout} testId={`prefs-layout-${l}`}
            onClick={() => { setLayout(l); close(); }}>{t(layoutLabel[l])}</MenuRadioItem>
        ))}
      </MenuSub>
    </>)}>
      <button type="button" className="hy-user-btn" aria-label={t('app.preferences')} data-testid="prefs-menu">
        <IconSlidersHorizontal />
        <IconChevronDown className="hy-user-caret" size={14} />
      </button>
    </HoverCard>
  );
}
