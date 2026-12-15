import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from '@hy2scale/ui';
import { pagePath, usePages } from '@/store/pages';

/** Opens a node's own panel in the pages area (busy while it opens). */
export function useManage(after?: () => void) {
  const navigate = useNavigate();
  const open = usePages((s) => s.open);
  const [busy, setBusy] = useState(false);
  const manage = async (path: string) => {
    setBusy(true);
    try {
      const p = await open(path);
      after?.();
      // null: the pages area asks for the node's credentials first
      if (p) navigate(pagePath(p.id));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return { manage, busy };
}
