import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { IconChevronRight } from '@hy2scale/ui';

/** A tile's title that opens its page. */
export function TileHead({ icon, label, meta, to, action }: {
  icon: ReactNode; label: string; meta?: string; to: string; action?: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <div className="ov-tile-header">
      <button type="button" className="ov-tile-head" onClick={() => navigate(to)}>
        {icon}{label}{meta && <span className="ov-tile-meta">{meta}</span>}
        <IconChevronRight size={14} className="ov-tile-go" />
      </button>
      {action}
    </div>
  );
}
