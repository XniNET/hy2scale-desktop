import { useCallback, useEffect, useRef } from 'react';

// Form state is seeded from server data exactly when the operator starts
// editing — never again because a query refetched. Polling (users list,
// 30 s traffic flush), reconnect refetches and other sections' saves all
// produce new data objects; re-seeding on those overwrote whatever had been
// typed but not saved yet.

/**
 * Dialogs: run `init` when the dialog opens, or when it is re-targeted to a
 * different record (`key` changes) while open.
 */
export function useDialogInit(open: boolean, key: unknown, init: () => void) {
  const prev = useRef<{ open: boolean; key: unknown }>({ open: false, key: undefined });
  const fn = useRef(init);
  fn.current = init;
  useEffect(() => {
    const p = prev.current;
    prev.current = { open, key };
    if (open && (!p.open || p.key !== key)) fn.current();
  }, [open, key]);
}

interface ServerQuery<T> {
  data: T | undefined;
  isFetchedAfterMount: boolean;
  dataUpdatedAt: number;
}

/**
 * Page forms: run `init` once, with the data there is when the page opens
 * (a cached snapshot when the page was left only a moment ago, otherwise
 * the first fetch), and once more if the first fetch after opening brings
 * something newer than that cached snapshot. Later refetches never re-seed.
 * The returned `resync` re-seeds from the next fetch — call it after this
 * form's own successful save so server-side normalisation shows up.
 */
export function useServerFormInit<T>(q: ServerQuery<T>, init: (data: T) => void) {
  // when it was seeded: 0 = not yet; the cached snapshot's time while the
  // first fetch after opening is still due; -1 once that fetch was seen
  const seededAt = useRef(0);
  const resyncAfter = useRef(0);
  const fn = useRef(init);
  fn.current = init;
  const { data, isFetchedAfterMount, dataUpdatedAt } = q;
  useEffect(() => {
    if (data == null) return;
    if (seededAt.current === 0) {
      fn.current(data);
      seededAt.current = isFetchedAfterMount ? -1 : dataUpdatedAt || 1;
      return;
    }
    if (seededAt.current > 0 && isFetchedAfterMount) {
      const cachedAt = seededAt.current;
      seededAt.current = -1;
      if (dataUpdatedAt > cachedAt) fn.current(data);
      return;
    }
    if (resyncAfter.current && dataUpdatedAt > resyncAfter.current) {
      resyncAfter.current = 0;
      fn.current(data);
    }
  }, [data, isFetchedAfterMount, dataUpdatedAt]);
  return useCallback(() => { resyncAfter.current = Date.now(); }, []);
}
