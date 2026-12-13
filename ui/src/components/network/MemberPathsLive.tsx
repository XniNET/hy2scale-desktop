import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { getMemberPathsOf, type ClientNetwork, type MemberPathView } from '@/api';

/** The live dot of a path: hy2scale's live view tones. */
function health(p: MemberPathView): 'good' | 'slow' | 'bad' | 'unknown' | 'none' {
  if (p.disabled) return 'none';
  // degraded: left for a better path, or still used when every path is
  if (p.reason === 'degraded') return 'slow';
  if (p.usable) return 'good';
  if (p.reason === 'probing') return 'unknown';
  return 'bad';
}

/**
 * The live state of this device's paths to one member (hy2scale's live exit
 * view): each path in the order it is chosen, its state, latency and use.
 */
export function MemberPathsLive({ n, device }: { n: ClientNetwork; device: string }) {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ['member-paths-of', n.id, device],
    queryFn: () => getMemberPathsOf(n.id, device),
    refetchInterval: 2000,
  });
  if (!data) return <div className="live-pop live-empty">{t('net.live.loading')}</div>;
  if (!data.paths.length) return <div className="live-pop live-empty">{t('net.live.none')}</div>;
  return (
    <div className="live-pop live-inline" data-testid="member-paths-live">
      <table className="live-table">
        <thead>
          <tr>
            <th />
            <th>{t('net.path')}</th>
            <th>{t('net.live.state')}</th>
            <th>{t('net.latency')}</th>
            <th>{t('net.live.use')}</th>
          </tr>
        </thead>
        <tbody>
          {data.paths.map((p, i) => {
            const h = health(p);
            return (
              <tr key={p.id} className={p.active ? 'live-on' : undefined} data-testid="member-live-row">
                <td className="live-idx">{i + 1}</td>
                <td>
                  <span className="exit-path live-path mono">{p.path}</span>
                  {p.preferred && <span className="live-tag">{t('net.pathPrefer')}</span>}
                </td>
                <td className="live-state">
                  <span className={`live-dot ${h}`} />
                  {h === 'good' ? t('net.live.good') : t(`net.pathReason.${p.reason || 'disabled'}`, { defaultValue: p.reason })}
                </td>
                <td className="live-lat">{p.latency_ms != null && !p.disabled ? `${p.latency_ms} ms` : '—'}</td>
                <td>
                  {p.active ? <span className="live-carry">{t('net.live.active')}{(p.lines ?? 0) > 1 && <span className="live-muted"> · {t('net.live.standby', { count: p.lines! - 1 })}</span>}</span>
                    : (p.lines ?? 0) > 1 ? <span className="live-carry live-muted">{t('net.live.standby', { count: p.lines! - 1 })}</span>
                      : <span className="live-carry live-muted">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
