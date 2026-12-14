// What changed in each version, shown once after the app is updated
// (the welcome page's notes). Written by hand for each release, in every
// language the app speaks.

export type Notes = Record<'en' | 'zh' | 'ko', string[]>;

export const releases: Record<string, Notes> = {
  '0.1.0': {
    en: [
      'One switch for everything: turning it off takes the member networks offline too.',
      'Without rules the rule mode is shown as Members; Global is now Exit.',
      'Windows: one file, run as it is or installed.',
      'The overview shows live traffic with a chart you can point at.',
    ],
    zh: [
      '总开关管全部功能：关掉后成员网络也一起离线。',
      '没有规则时，规则模式显示为“成员”；“全局”改称“出口”。',
      'Windows：只有一个文件，可以直接运行，也可以安装。',
      '概览显示实时流量，图表可以逐点查看。',
    ],
    ko: [
      '스위치 하나로 모든 기능을 켜고 끕니다. 끄면 멤버 네트워크도 오프라인이 됩니다.',
      '규칙이 없으면 규칙 모드는 “멤버”로 표시되고, “전역”은 “출구”가 되었습니다.',
      'Windows: 파일 하나로 바로 실행하거나 설치할 수 있습니다.',
      '개요에서 실시간 트래픽을 차트로 하나씩 볼 수 있습니다.',
    ],
  },
};

/** The notes of version v (or the newest when v has none, for a demo). */
export function notesOf(v: string, fallback = false): { version: string; notes?: Notes } {
  if (releases[v]) return { version: v, notes: releases[v] };
  if (!fallback) return { version: v };
  const latest = Object.keys(releases).sort().pop();
  return latest ? { version: latest, notes: releases[latest] } : { version: v };
}

const SEEN = 'hy-seen-version';

/** The version whose notes were last seen (or whose welcome was done). */
export const seenVersion = () => localStorage.getItem(SEEN) || '';
export const markSeen = (v: string) => { if (v) localStorage.setItem(SEEN, v); };
