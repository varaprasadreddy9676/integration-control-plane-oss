import { useLayer } from '@astryxdesign/core/Layer';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { cx } from './fieldShared';
import './select.css';

/**
 * Drop-down surface under a field. It uses the browser's top layer (through Astryx), so it also
 * shows above an open <dialog>, which a panel appended to <body> would not.
 */
export const useFieldPopup = (open: boolean, onClose: () => void) => {
  const layer = useLayer({ mode: 'context', lazyMount: true });
  const anchor = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ layer, onClose });
  latest.current = { layer, onClose };

  const attachLayer = layer.ref;
  const anchorRef = useCallback(
    (node: HTMLElement | null) => {
      anchor.current = node;
      attachLayer(node);
    },
    [attachLayer]
  );

  useLayoutEffect(() => {
    if (!open) return;
    latest.current.layer.show();
    return () => latest.current.layer.hide();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!anchor.current?.contains(target) && !panel.current?.contains(target)) latest.current.onClose();
    };
    document.addEventListener('mousedown', closeOutside, true);
    return () => document.removeEventListener('mousedown', closeOutside, true);
  }, [open]);

  const render = (children: ReactNode, className?: string) =>
    layer.render(
      // Pressing inside the panel must not take focus from the field: losing focus closes it.
      <div ref={panel} className={cx('ui-popup__body', className)} onMouseDown={(event) => event.preventDefault()}>
        {children}
      </div>,
      { placement: 'below', alignment: 'start', offset: 'var(--spacing-1)', className: 'ui-popup', style: { minWidth: 'anchor-size(width)' } }
    );

  return { anchorRef, render };
};
