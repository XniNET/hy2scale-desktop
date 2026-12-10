// The daemon's configuration: one document with a revision. Every change
// is "read, modify, write with the revision": a concurrent change (the
// command-line tool, another window) makes the write fail with 409, the
// document is fetched again and the caller is told.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { toast } from '@hy2scale/ui';
import i18n from '@/i18n';
import { ApiError, getConfig, putConfig, type Config, type ConfigDoc } from '@/api';

export const configKey = ['config'] as const;

export function useConfig() {
  return useQuery({ queryKey: configKey, queryFn: getConfig, staleTime: 5000 });
}

/** Deep copy (the editors mutate their draft freely). */
export const cloneConfig = (c: Config): Config => JSON.parse(JSON.stringify(c));

/**
 * Returns save(update): applies update to a copy of the current
 * configuration and writes it. Resolves to the new document; rejects with
 * the daemon's message (shown by the caller) — a 409 refreshes first.
 */
export function useSaveConfig() {
  const qc = useQueryClient();
  return useCallback(async (update: (c: Config) => Config | void): Promise<ConfigDoc> => {
    const doc: ConfigDoc = qc.getQueryData<ConfigDoc>(configKey) ?? await qc.fetchQuery<ConfigDoc>({ queryKey: configKey, queryFn: getConfig });
    const draft = cloneConfig(doc.config);
    const next = update(draft) || draft;
    try {
      const saved = await putConfig(next, doc.revision);
      qc.setQueryData(configKey, saved);
      return saved;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await qc.invalidateQueries({ queryKey: configKey });
        toast.info(i18n.t('config.changedElsewhere'));
      }
      throw e;
    }
  }, [qc]);
}
