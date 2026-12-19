import { useState } from 'react';
import clsx from 'clsx';

/**
 * A program's icon, served by the daemon from the program's file; when
 * there is none, a rounded square with the name's first letter in a colour
 * taken from the name.
 */
// programs without an icon, so their icon is not asked for again
const missing = new Set<string>();
// icons the app gave with a program it had the user choose (the daemon
// serves only programs it has seen or a saved rule names)
const given = new Map<string, string>();

/** Keeps the icon (a data URL) of a program just chosen, for this session. */
export function rememberIcon(path: string, src: string) {
  given.set(path, src);
  missing.delete(path);
}

export default function AppIcon({ name, path, size = 18, className }: { name?: string; path?: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const known = path ? given.get(path) : undefined;
  if (known) {
    return <img className={clsx('app-icon', className)} src={known} width={size} height={size} alt="" draggable={false} />;
  }
  if (path && failed !== path && !missing.has(path)) {
    return <img className={clsx('app-icon', className)} src={`/api/v1/apps/icon?path=${encodeURIComponent(path)}`} width={size} height={size}
      alt="" loading="lazy" draggable={false} onError={() => { missing.add(path); setFailed(path); }} />;
  }
  let h = 0;
  for (const c of name || '') h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span className={clsx('app-icon letter', className)} aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.55), background: `hsl(${h} 55% 52%)` }}>
      {(name || '?').charAt(0).toUpperCase()}
    </span>
  );
}
