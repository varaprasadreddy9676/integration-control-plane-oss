import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import type { KeyboardEvent, ReactNode, Ref } from 'react';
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

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Shared side-panel inspector with keyboard-resizable width, full-page link,
 * Escape-to-close, and optional object tabs.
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
  const handleAsideKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
  };

  const handleSliderKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    let next: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = width + 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = width - 1;
    else if (event.key === 'PageUp') next = width + 5;
    else if (event.key === 'PageDown') next = width - 5;
    else if (event.key === 'Home') next = minWidth;
    else if (event.key === 'End') next = maxWidth;
    if (next === null) return;
    event.preventDefault();
    onWidthChange(clamp(next, minWidth, maxWidth));
  };

  const resolvedInitialTab = initialTab ?? tabs?.[0]?.key ?? '';

  return (
    <aside
      className={['object-inspector', 'logs-inspector', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
      tabIndex={-1}
      ref={inspectorRef}
      onKeyDown={handleAsideKeyDown}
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
      <label className="object-inspector__resize logs-split-resize">
        <Text size="sm" color="secondary">
          Inspector width
        </Text>
        <input
          type="range"
          className="object-inspector__resize-input"
          min={minWidth}
          max={maxWidth}
          step={1}
          value={width}
          aria-valuetext={`${width} percent`}
          onKeyDown={handleSliderKeyDown}
          onChange={(event) => onWidthChange(clamp(Number(event.target.value), minWidth, maxWidth))}
        />
      </label>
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
