import { useQueries } from '@tanstack/react-query';
import { getPendingAdmissions, type PendingAdmission } from '@/api';
import { useNetworks } from '@/hooks/useNetworks';
import { can } from '@/components/network/parts';
import { usePages } from '@/store/pages';

/**
 * The small numbers on navigation icons, only where they matter: the open
 * pages once there is more than one, and joins waiting for this device's
 * approval.
 */
export function useNavBadges(): Record<string, { n: number; alert?: boolean }> {
  const pages = usePages((s) => s.pages.length);
  const { data: nets = [] } = useNetworks();
  const admitting = nets.filter((n) => !!n.role && can(n, 'invite'));
  const waiting = useQueries({
    // the members page asks the same (same key): one request for both
    queries: admitting.map((n) => ({
      queryKey: ['admissions', n.id],
      queryFn: () => getPendingAdmissions(n.id).catch(() => [] as PendingAdmission[]),
      refetchInterval: 5000,
    })),
  }).reduce((a, q) => a + (q.data?.length ?? 0), 0);
  const out: Record<string, { n: number; alert?: boolean }> = {};
  if (pages > 1) out.pages = { n: pages };
  if (waiting > 0) out.members = { n: waiting, alert: true };
  return out;
}

/** An icon with its badge, if any. */
export function NavIcon({ icon, badge }: { icon: React.ReactNode; badge?: { n: number; alert?: boolean } }) {
  return (
    <span className="nav-ico">
      {icon}
      {badge && badge.n > 0 && <span className={`nav-badge${badge.alert ? ' alert' : ''}`}>{badge.n > 9 ? '9+' : badge.n}</span>}
    </span>
  );
}
