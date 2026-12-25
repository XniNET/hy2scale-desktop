import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@hy2scale/ui';
import { shellAction } from '@/api';
import { cancelUpdate, checkUpdate, downloadUpdate, getUpdate, patchUpdate, type UpdateStatus } from '@/api/update';
import { showServiceError } from '@/components/ServiceError';
import { useUpdating } from '@/store/updating';

/** The state of the client's updates and what can be done with it. */
export function useUpdate() {
  const qc = useQueryClient();
  const { data } = useQuery<UpdateStatus | null>({
    queryKey: ['update'],
    // a service of before has none
    queryFn: () => getUpdate().catch(() => null),
    refetchInterval: (q) => (q.state.data?.state === 'downloading' || q.state.data?.checking ? 1000 : 60_000),
  });
  const [busy, setBusy] = useState<'check' | null>(null);
  const { version: applying, setVersion } = useUpdating();
  const run = async (f: () => Promise<UpdateStatus | void>) => {
    try {
      const s = await f();
      if (s) qc.setQueryData(['update'], s);
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
    await qc.invalidateQueries({ queryKey: ['update'] });
  };
  return {
    data: data ?? undefined,
    busy,
    /** the version being put in place */
    applying,
    check: async () => { setBusy('check'); await run(checkUpdate); setBusy(null); },
    download: () => run(downloadUpdate),
    cancel: () => run(cancelUpdate),
    set: (p: Parameters<typeof patchUpdate>[0]) => run(() => patchUpdate(p)),
    /** the app closes and the new version opens; it stays busy until then */
    apply: async () => {
      setVersion(data?.release?.version ?? '');
      try {
        await shellAction('apply-update');
      } catch (e) {
        // declined at the system's prompt: nothing to report
        if ((e as Error)?.message !== 'cancelled') showServiceError(e);
        setVersion(null);
        await qc.invalidateQueries({ queryKey: ['update'] });
      }
    },
  };
}

export const percent = (s: UpdateStatus): number =>
  (s.release?.size ? Math.min(100, Math.floor(((s.done ?? 0) / s.release.size) * 100)) : 0);
