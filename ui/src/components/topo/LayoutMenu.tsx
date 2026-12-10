import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import clsx from 'clsx';
import { useDismiss, IconCheck, IconChevronDown, IconLayers } from '@hy2scale/ui';
import type { PresetId } from './layouts';

/** The automatic layouts the client offers (hy2scale's canvas menu, presets only). */
export const LAYOUTS: PresetId[] = ['layered', 'radial'];

interface Props {
  value: PresetId;
  onChange: (id: PresetId) => void;
}

/** Toolbar button with a dropdown of the automatic layouts (hy2scale's CanvasMenuButton). */
export default function LayoutMenu({ value, onChange }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, close, { enabled: open });
  const label = (id: PresetId) => t(`nodes.canvas.preset.${id}`);
  return (
    <div ref={ref} className="hy-topo-canvas">
      <button
        type="button"
        className={clsx('iface-topo-tool hy-topo-canvas-btn', open && 'open')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('nodes.canvas.title')}
        data-testid="canvas-menu"
        onClick={() => setOpen((v) => !v)}
      >
        <IconLayers size={14} />
        <span className="hy-topo-canvas-label">{label(value)}</span>
        <IconChevronDown className="hy-topo-canvas-caret" size={12} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            className="hy-dropdown hy-topo-canvas-menu"
            role="menu"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
          >
            <div className="hy-topo-canvas-sec">{t('nodes.canvas.presets')}</div>
            {LAYOUTS.map((id) => (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={id === value}
                className={clsx('hy-dropdown-item', id === value && 'current')}
                data-testid={`canvas-item-p:${id}`}
                onClick={() => { close(); onChange(id); }}
              >
                <span className="hy-dd-check">{id === value && <IconCheck size={14} />}</span>
                <span className="hy-topo-canvas-name">{label(id)}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
