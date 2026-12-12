import { useQueries, useQuery } from '@tanstack/react-query';
import { checkMemberPath, getMemberPaths, type MemberPathStatus } from '@/api';

/** A path goes through client-network members when some hop starts with "@". */
export const isMemberPath = (path: string) => path.split('/').some((hop) => hop.trim().startsWith('@'));

/** The members reachable as a plain "@name" path, usable or not. */
export function useMemberPaths(): MemberPathStatus[] {
  const { data = [] } = useQuery({ queryKey: ['member-paths'], queryFn: () => getMemberPaths().catch(() => []), refetchInterval: 5000 });
  return data;
}

/** The state of each member path among `paths` (other paths are left out). */
export function useMemberPathChecks(paths: string[]): Map<string, MemberPathStatus> {
  const wanted = [...new Set(paths.map((p) => p.trim()).filter(isMemberPath))];
  const results = useQueries({
    queries: wanted.map((path) => ({
      queryKey: ['member-path', path], queryFn: () => checkMemberPath(path), refetchInterval: 5000, retry: false,
    })),
  });
  const out = new Map<string, MemberPathStatus>();
  results.forEach((r, i) => { if (r.data) out.set(wanted[i], r.data); });
  return out;
}
