import { useTranslation } from 'react-i18next';
import { Badge, Tooltip } from '@hy2scale/ui';
import { useExitTopology, type PathStatus } from './topology';

interface ExitViaCellProps {
  /** the exit paths in order (first = primary); empty = none */
  paths?: string[];
  /** '' | 'quality' | 'aggregate' */
  mode?: string;
  /** a path's state; default: computed from the live tree */
  status?: (path: string) => PathStatus | undefined;
}

/** Sort key for an exit column: the path the cell shows first. */
export function exitViaSortValue(paths?: string[]): string | null {
  return paths?.find(Boolean) ?? null;
}

/**
 * An exit in a table or a result: the primary path as hops (green up to
 * the hop that blocks it, red from there), the mode badge (Q / A) and
 * "+n" for the other paths.
 */
export function ExitViaCell({ paths: given, mode, status }: ExitViaCellProps) {
  const { t } = useTranslation();
  const topo = useExitTopology();
  const statusOf = status ?? topo.status;
  const paths = (given || []).filter(Boolean);

  if (!paths.length) return <span className="text-muted">—</span>;
  const primary = paths[0];

  // Hops before the blocking one are green, the blocking hop and everything
  // after it red. A path whose state is unknown stays neutral.
  const renderPath = (path: string) => {
    const hops = path.split('/');
    const st = statusOf(path);
    return (
      <span className="exit-path">
        {hops.map((hop, i) => {
          const blocked = st && !st.ok && i >= st.hop;
          const tone = !st ? 'pending' : blocked ? 'bad' : 'ok';
          const title = st && !st.ok && i === st.hop && st.reason ? t(`exit.reason.${st.reason}`) : undefined;
          return (
            <span key={i}>
              {i > 0 && <span className="exit-path-sep">/</span>}
              <span className={`exit-hop ${tone}`} title={title} data-reason={title ? st?.reason : undefined}>{hop}</span>
            </span>
          );
        })}
      </span>
    );
  };

  const modeBadge = mode === 'quality' ? (
    <Badge variant="green">{t('exit.modeQualityShort')}</Badge>
  ) : mode === 'aggregate' ? (
    <Badge variant="blue">{t('exit.modeAggregateShort')}</Badge>
  ) : null;

  const extraCount = paths.length - 1;

  return (
    <span className="exit-cell">
      {renderPath(primary)}
      {modeBadge}
      {extraCount > 0 && (
        <Tooltip
          content={
            <div>
              {paths.map((p, i) => (
                <div key={i} className="cell-small">
                  <span className="text-muted">{i === 0 ? t('exit.primary') : t('exit.fallback', { n: i })} </span>
                  {renderPath(p)}
                </div>
              ))}
            </div>
          }
        >
          <Badge variant="muted">+{extraCount}</Badge>
        </Tooltip>
      )}
    </span>
  );
}
