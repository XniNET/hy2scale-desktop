// The daemon's configuration: one document with a revision. Every change
// is "read, modify, write with the revision": a concurrent change (the
// command-line tool, another window) makes the write fail with 409, the
// document is fetched again and the caller is told.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { toast, useConfirm } from '@hy2scale/ui';
import i18n from '@/i18n';
import { ApiError, getConfig, previewCapture, putConfig, type Cause, type Config, type ConfigDoc } from '@/api';
import { useLive } from '@/store/live';
import { causeText } from '@/components/policy/CaptureStrip';

export const configKey = ['config'] as const;

export function useConfig() {
  return useQuery({ queryKey: configKey, queryFn: getConfig, staleTime: 5000 });
}

/** Deep copy (the editors mutate their draft freely). */
export const cloneConfig = (c: Config): Config => JSON.parse(JSON.stringify(c));

/** The user declined to save (nothing to report). */
export class SaveCancelled extends Error {
  constructor() { super('cancelled'); }
}
export const isSaveCancelled = (e: unknown): boolean => e instanceof SaveCancelled;

const causeKey = (c: Cause) => `${c.policy}|${c.path}|${c.reason}`;

/**
 * Returns save(update): applies update to a copy of the current
 * configuration and writes it. Resolves to the new document; rejects with
 * the daemon's message (shown by the caller) — a 409 refreshes first.
 * With checkCapture, a change that makes rules capture a whole family
 * (they decide without the destination) is confirmed first; declining
 * rejects with SaveCancelled.
 */
export function useSaveConfig(opts?: { checkCapture?: boolean; retryConflict?: boolean; latest?: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const check = !!opts?.checkCapture;
  const retry = !!opts?.retryConflict;
  // latest: read the config afresh before each change (connecting and
  // disconnecting rewrite it, so a cached copy is often a revision behind)
  const latest = !!opts?.latest;
  const save = useCallback(async (update: (c: Config) => Config | void, fresh = false, again = false): Promise<ConfigDoc> => {
    const doc: ConfigDoc = (!fresh && qc.getQueryData<ConfigDoc>(configKey))
      || await qc.fetchQuery<ConfigDoc>({ queryKey: configKey, queryFn: getConfig, staleTime: 0 });
    const draft = cloneConfig(doc.config);
    const next = update(draft) || draft;
    if (check) {
      let added: Cause[] = [];
      let fam = '';
      try {
        const pre = await previewCapture(next);
        const now = new Set((useLive.getState().status?.capture?.full_by || []).map(causeKey));
        const seen = new Set<string>();
        added = (pre.full_by || []).filter((c) => !now.has(causeKey(c)) && !seen.has(causeKey(c)) && !!seen.add(causeKey(c)));
        fam = pre.full4 && pre.full6 ? 'IPv4 / IPv6' : pre.full4 ? 'IPv4' : pre.full6 ? 'IPv6' : '';
      } catch {
        // an older service without the preview: save as before
      }
      if (added.length && !await confirm({
        title: i18n.t('policy.cap.fullConfirmTitle'),
        message: i18n.t('policy.cap.fullConfirm', { family: fam, rules: added.map((c) => causeText(c, next.policy, i18n.t)).join(', ') }),
      })) throw new SaveCancelled();
    }
    try {
      const saved = await putConfig(next, doc.revision);
      qc.setQueryData(configKey, saved);
      return saved;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // a change the user did not make (the service saved something of its
        // own): with retryConflict, make this change again on the fresh config
        if (retry && !again) return save(update, true, true);
        await qc.invalidateQueries({ queryKey: configKey });
        toast.info(i18n.t('config.changedElsewhere'));
      }
      throw e;
    }
  }, [qc, check, confirm, retry]);
  return useCallback((update: (c: Config) => Config | void) => save(update, latest), [save, latest]);
}
