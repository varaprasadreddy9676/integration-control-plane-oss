import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { type KeyboardEvent, type PointerEvent, type ReactNode, type Ref, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Icon as GatewayIcon } from './Icon';
import { RetainedTabs, type RetainedTabItem } from './RetainedTabs';
import './ObjectInspector.css';

export interface ObjectInspectorProps {
  ariaLabel: string;
  title: ReactNode;
  width: number;
  onWidthChange: (nextWidth: number) => void;
  minWidth?: number;
  maxWidth?: number;
  fullPageTo?: string;
  fullPageLabel?: string;
  actions?: ReactNode;
  onClose: () => void;
  tabs?: RetainedTabItem[];
  initialTab?: string;
  activeTab?: string;
  onTabChange?: (key: string) => void;
  tabsAriaLabel?: string;
  tabsIdPrefix?: string;
  children?: ReactNode;
  className?: string;
  inspectorRef?: Ref<HTMLElement>;
}

const DEFAULT_WIDTH = 50;
const TEXT_ENTRY =
  'textarea, select, [contenteditable="true"], input:not([readonly], [type="checkbox"], [type="radio"], [type="range"], [type="button"])';

/** A dialog, menu, list or date picker is open and has first use of Escape. Tooltips and messages do not. */
const hasOpenOverlay = () =>
  document.querySelector('dialog[open]') !== null ||
  [...document.querySelectorAll('[popover] :is([role="menu"], [role="listbox"], [role="dialog"])')].some(
    // A closed layer is not drawn.
    (layer) => layer.getClientRects().length > 0
  );

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Shared side-panel inspector with a draggable, keyboard-resizable width, full-page link,
 * Escape-to-close from anywhere on the page, and optional object tabs.
 */
export function ObjectInspector({
  ariaLabel,
  title,
  width,
  onWidthChange,
  minWidth = 40,
  maxWidth = 65,
  fullPageTo,
  fullPageLabel = 'Full page',
  actions,
  onClose,
  tabs,
  initialTab,
  activeTab,
  onTabChange,
  tabsAriaLabel,
  tabsIdPrefix = 'object-inspector',
  children,
  className,
  inspectorRef,
}: ObjectInspectorProps) {
  const panelRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // The page may hold focus (a click on the list, or on empty space), so Escape is heard on the window.
  useEffect(() => {
    let overlayUsesKey = false;
    // Looked up before anything else handles the key: by the time it bubbles here the overlay has closed.
    const beforeKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') overlayUsesKey = hasOpenOverlay();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || overlayUsesKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.matches(TEXT_ENTRY) && !panelRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    window.addEventListener('keydown', beforeKey, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', beforeKey, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const setPanel = (node: HTMLElement | null) => {
    panelRef.current = node;
    if (typeof inspectorRef === 'function') inspectorRef(node);
    else if (inspectorRef) inspectorRef.current = node;
  };

  const resize = (next: number) => onWidthChange(clamp(Math.round(next), minWidth, maxWidth));

  // The panel sits on the right, so moving the divider left makes it wider.
  const handleDividerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = ({ ArrowLeft: width + 1, ArrowRight: width - 1, PageUp: width + 5, PageDown: width - 5, Home: maxWidth, End: minWidth } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    resize(next);
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = panelRef.current?.parentElement?.getBoundingClientRect();
    if (box?.width) resize(((box.right - event.clientX) / box.width) * 100);
  };

  const resolvedInitialTab = initialTab ?? tabs?.[0]?.key ?? '';

  return (
    <aside
      className={['object-inspector', 'logs-inspector', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
      tabIndex={-1}
      ref={setPanel}
    >
      <header className="object-inspector__header logs-inspector-header">
        <Button
          size="sm"
          variant="ghost"
          isIconOnly
          label={`Close ${ariaLabel.toLowerCase()}`}
          icon={<GatewayIcon name="CloseOutlined" />}
          onClick={onClose}
        />
        <div className="object-inspector__title">{title}</div>
        <div className="object-inspector__actions">
          {fullPageTo ? (
            <Link to={fullPageTo} className="object-inspector__full-page">
              {fullPageLabel}
            </Link>
          ) : null}
          {actions}
        </div>
      </header>
      <div
        className="object-inspector__divider"
        role="separator"
        aria-orientation="vertical"
        aria-label="Inspector width"
        aria-valuenow={width}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        tabIndex={0}
        title="Drag to resize, double-click to reset"
        onKeyDown={handleDividerKeyDown}
        onDoubleClick={() => resize(DEFAULT_WIDTH)}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={drag}
      />
      <section className="object-inspector__body logs-inspector-body">
        {children}
        {tabs && tabs.length > 0 ? (
          <RetainedTabs
            ariaLabel={tabsAriaLabel || `${ariaLabel} sections`}
            idPrefix={tabsIdPrefix}
            items={tabs}
            initialKey={resolvedInitialTab}
            value={activeTab}
            onChange={onTabChange}
          />
        ) : null}
      </section>
    </aside>
  );
}
