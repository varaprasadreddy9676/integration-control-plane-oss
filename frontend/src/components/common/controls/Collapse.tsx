import type { CSSProperties, FC, Key, ReactNode } from 'react';
import { Children, isValidElement, useId, useState } from 'react';
import { Icon as GatewayIcon } from '../Icon';
import './collapse.css';

export interface CollapseItem {
  key?: Key;
  label?: ReactNode;
  /** Shown beside the header button, never inside it, so it can hold its own buttons. */
  extra?: ReactNode;
  children?: ReactNode;
}

export interface CollapsePanelProps {
  header?: ReactNode;
  extra?: ReactNode;
  /** Only the header opens a panel; `extra` never does. This is how every panel behaves. */
  collapsible?: 'header';
  children?: ReactNode;
}

export interface CollapseProps {
  items?: CollapseItem[];
  /** `Collapse.Panel` elements, used when `items` is not given. */
  children?: ReactNode;
  activeKey?: string | string[];
  defaultActiveKey?: string | string[];
  onChange?: (activeKeys: string[]) => void;
  expandIcon?: (state: { isActive: boolean }) => ReactNode;
  expandIconPosition?: 'start' | 'end';
  size?: 'small';
  ghost?: boolean;
  bordered?: boolean;
  className?: string;
  style?: CSSProperties;
}

type Section = Omit<CollapseItem, 'key'> & { key: string };

const toKeys = (keys: string | string[] | undefined): string[] => {
  if (keys === undefined) return [];
  return Array.isArray(keys) ? keys : [keys];
};

/** Describes one section to its parent `Collapse`, which reads the props and draws it. */
const Panel: FC<CollapsePanelProps> = () => null;

const sectionsFromPanels = (children: ReactNode): Section[] => {
  const sections: Section[] = [];
  Children.forEach(children, (child, index) => {
    if (!isValidElement<CollapsePanelProps>(child)) return;
    const { header, extra, children: content } = child.props;
    sections.push({ key: String(child.key ?? index), label: header, extra, children: content });
  });
  return sections;
};

const defaultExpandIcon: NonNullable<CollapseProps['expandIcon']> = ({ isActive }) => (
  <GatewayIcon name="RightOutlined" size="xsm" rotate={isActive ? 90 : 0} />
);

interface CollapseSectionProps {
  section: Section;
  isOpen: boolean;
  onToggle: () => void;
  expandIcon: NonNullable<CollapseProps['expandIcon']>;
}

const CollapseSection = ({ section, isOpen, onToggle, expandIcon }: CollapseSectionProps) => {
  const contentId = useId();
  // Content mounts on first open and then stays, so what was typed in it survives closing.
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) setHasOpened(true);
  const isMounted = isOpen || hasOpened;

  return (
    <div className="ui-collapse-item">
      <div className="ui-collapse-header">
        <button
          type="button"
          className="ui-collapse-trigger"
          aria-expanded={isOpen}
          aria-controls={isMounted ? contentId : undefined}
          onClick={onToggle}
        >
          <span className="ui-collapse-expand-icon" aria-hidden="true">
            {expandIcon({ isActive: isOpen })}
          </span>
          <span className="ui-collapse-header-text">{section.label}</span>
        </button>
        {section.extra && <div className="ui-collapse-extra">{section.extra}</div>}
      </div>
      {isMounted && (
        <div id={contentId} className="ui-collapse-content" hidden={!isOpen}>
          <div className="ui-collapse-content-box">{section.children}</div>
        </div>
      )}
    </div>
  );
};

const CollapseBase = ({
  items,
  children,
  activeKey,
  defaultActiveKey,
  onChange,
  expandIcon = defaultExpandIcon,
  expandIconPosition = 'start',
  size,
  ghost = false,
  bordered = true,
  className,
  style,
}: CollapseProps) => {
  const [ownKeys, setOwnKeys] = useState(() => toKeys(defaultActiveKey));
  const openKeys = activeKey === undefined ? ownKeys : toKeys(activeKey);
  const sections: Section[] = items
    ? items.map((item, index) => ({ ...item, key: String(item.key ?? index) }))
    : sectionsFromPanels(children);

  const toggle = (key: string) => {
    const next = openKeys.includes(key) ? openKeys.filter((open) => open !== key) : [...openKeys, key];
    setOwnKeys(next);
    onChange?.(next);
  };

  const classes = [
    'ui-collapse',
    size === 'small' && 'ui-collapse--small',
    ghost && 'ui-collapse--ghost',
    !bordered && 'ui-collapse--borderless',
    expandIconPosition === 'end' && 'ui-collapse--icon-end',
    className,
  ].filter(Boolean);

  return (
    <div className={classes.join(' ')} style={style}>
      {sections.map((section) => (
        <CollapseSection
          key={section.key}
          section={section}
          isOpen={openKeys.includes(section.key)}
          onToggle={() => toggle(section.key)}
          expandIcon={expandIcon}
        />
      ))}
    </div>
  );
};

export const Collapse = Object.assign(CollapseBase, { Panel });
