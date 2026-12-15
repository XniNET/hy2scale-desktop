// What changed in each version, shown once after the app is updated
// (the welcome page's notes). Written by hand for each release; every
// note in every language the app speaks.

export type Lang = 'en' | 'zh' | 'ko';
/** new: a new feature or a change in how something works; fix: a problem fixed */
export interface Note { kind: 'new' | 'fix'; text: Record<Lang, string> }

export const releases: Record<string, Note[]> = {
  '0.1.0': [
    { kind: 'new', text: {
      en: 'One switch for everything: turning it off takes the member networks offline too.',
      zh: '总开关管全部功能：关掉后成员网络也一起离线。',
      ko: '스위치 하나로 모든 기능을 켜고 끕니다. 끄면 멤버 네트워크도 오프라인이 됩니다.',
    } },
    { kind: 'new', text: {
      en: 'Without rules the rule mode is shown as Members; Global is now Exit.',
      zh: '没有规则时，规则模式显示为“成员”；“全局”改称“出口”。',
      ko: '규칙이 없으면 규칙 모드는 “멤버”로 표시되고, “전역”은 “출구”가 되었습니다.',
    } },
    { kind: 'new', text: {
      en: 'Windows: one file, run as it is or installed.',
      zh: 'Windows：只有一个文件，可以直接运行，也可以安装。',
      ko: 'Windows: 파일 하나로 바로 실행하거나 설치할 수 있습니다.',
    } },
    { kind: 'new', text: {
      en: 'The overview shows live traffic with a chart you can point at.',
      zh: '概览显示实时流量，图表可以逐点查看。',
      ko: '개요에서 실시간 트래픽을 차트로 하나씩 볼 수 있습니다.',
    } },
    { kind: 'fix', text: {
      en: 'Windows: renaming the app no longer loses its settings.',
      zh: 'Windows：给应用改名后不再丢失界面设置。',
      ko: 'Windows: 앱 이름을 바꿔도 설정이 사라지지 않습니다.',
    } },
    { kind: 'fix', text: {
      en: 'The tray and the main window always show the same mode.',
      zh: '托盘和主窗口显示的模式始终一致。',
      ko: '트레이와 기본 창에 항상 같은 모드가 표시됩니다.',
    } },
  ],
};

/** The notes of version v (or the newest when v has none, for a demo). A
 * pre-release or test build (0.1.0-test.16, 0.1.0+abc) shows its release's
 * notes under its own version. */
export function notesOf(v: string, fallback = false): { version: string; notes?: Note[] } {
  if (releases[v]) return { version: v, notes: releases[v] };
  const base = v.split(/[-+]/)[0];
  if (base !== v && releases[base]) return { version: v, notes: releases[base] };
  if (!fallback) return { version: v };
  const latest = Object.keys(releases).sort().pop();
  return latest ? { version: latest, notes: releases[latest] } : { version: v };
}

const SEEN = 'hy-seen-version';

/** The version whose notes were last seen (or whose welcome was done). */
export const seenVersion = () => localStorage.getItem(SEEN) || '';
export const markSeen = (v: string) => { if (v) localStorage.setItem(SEEN, v); };
