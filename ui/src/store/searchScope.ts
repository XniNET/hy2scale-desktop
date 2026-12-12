import { useEffect, useRef, type ReactNode } from 'react';
import { create } from 'zustand';

/** One thing a page's search finds. */
export interface ScopeItem {
  key: string;
  label: ReactNode;
  /** a second, quieter line */
  sub?: ReactNode;
  icon?: ReactNode;
  run: () => void;
}

/**
 * What the search finds on the page shown (as GitHub searches the
 * repository you are in): its items, and on a list page a filter that the
 * typing drives directly. A page without one gets the global search.
 */
export interface SearchScope {
  page: string;
  label: string;
  /** the page's filter, when it has one */
  query?: string;
  setQuery?: (q: string) => void;
  results?: (q: string) => ScopeItem[];
}

export const useSearchScope = create<{ scope: SearchScope | null; set: (s: SearchScope | null) => void }>((set) => ({
  scope: null,
  set: (scope) => set({ scope }),
}));

/** Offers the page's search while the page is shown. */
export function usePageSearch(scope: SearchScope) {
  const latest = useRef(scope);
  latest.current = scope;
  const filter = !!scope.setQuery;
  useEffect(() => {
    useSearchScope.getState().set({
      page: scope.page,
      label: scope.label,
      query: scope.query,
      setQuery: filter ? (q) => latest.current.setQuery?.(q) : undefined,
      results: (q) => latest.current.results?.(q) ?? [],
    });
  }, [scope.page, scope.label, scope.query, filter]);
  useEffect(() => () => {
    if (useSearchScope.getState().scope?.page === latest.current.page) useSearchScope.getState().set(null);
  }, []);
}
