import { cloneElement, useState } from 'react';
import type { MouseEvent, ReactElement, ReactNode } from 'react';
import {
  DropdownMenu,
  DropdownMenuDivider,
  DropdownMenuGroup,
  DropdownMenuItem,
} from '@astryxdesign/core/DropdownMenu';
import { toAstryxPlacement } from './overlay-placement';
import './dropdown.css';

export interface MenuClickInfo {
  key: string;
  domEvent: MouseEvent;
}

export interface MenuActionItem {
  key: string;
  type?: 'item';
  label?: ReactNode;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onClick?: (info: MenuClickInfo) => void;
}

export interface MenuDividerItem {
  key?: string;
  type: 'divider';
}

export interface MenuGroupItem {
  key?: string;
  type: 'group';
  label?: ReactNode;
  children?: MenuItem[];
}

export type MenuItem = MenuActionItem | MenuDividerItem | MenuGroupItem | null;

export interface MenuProps {
  items?: MenuItem[];
  /** Runs for every item, after the item's own `onClick`. */
  onClick?: (info: MenuClickInfo) => void;
}

interface TriggerProps {
  disabled?: boolean;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
}

export interface DropdownProps {
  menu: MenuProps;
  /** Menus always open on click, tap or the keyboard. */
  trigger?: Array<'click'>;
  placement?: 'bottomLeft' | 'bottomRight';
  disabled?: boolean;
  /** One button. */
  children: ReactElement<TriggerProps>;
}

const MAX_MENU_HEIGHT = 480;

const renderItems = (items: MenuItem[], onMenuClick: MenuProps['onClick']): ReactNode =>
  items.map((item, index) => {
    if (!item) return null;
    if (item.type === 'divider') return <DropdownMenuDivider key={item.key ?? `divider-${index}`} />;
    if (item.type === 'group') {
      return (
        <DropdownMenuGroup key={item.key ?? `group-${index}`} title={item.label}>
          {renderItems(item.children ?? [], onMenuClick)}
        </DropdownMenuGroup>
      );
    }
    return (
      <DropdownMenuItem
        key={item.key}
        label={item.label}
        icon={item.icon}
        isDisabled={item.disabled}
        variant={item.danger ? 'destructive' : 'default'}
        onClick={(domEvent) => {
          const info = { key: item.key, domEvent };
          item.onClick?.(info);
          onMenuClick?.(info);
        }}
      />
    );
  });

export const Dropdown = ({ menu, placement = 'bottomLeft', disabled, children }: DropdownProps) => {
  const [isOpen, setIsOpen] = useState(false);
  // Tables have a menu on every row: build the items only once a menu is wanted.
  const [hasOpened, setHasOpened] = useState(false);
  return (
    <DropdownMenu
      {...toAstryxPlacement(placement)}
      className="ui-dropdown"
      menuMaxHeight={MAX_MENU_HEIGHT}
      isMenuOpen={isOpen}
      onOpenChange={(next) => {
        setIsOpen(next);
        if (next) setHasOpened(true);
      }}
      renderTrigger={(triggerProps) =>
        cloneElement(children, {
          ...triggerProps,
          disabled: disabled || children.props.disabled,
          onClick: (event: MouseEvent<HTMLElement>) => {
            children.props.onClick?.(event);
            triggerProps.onClick(event);
          },
        })
      }
    >
      {hasOpened && renderItems(menu.items ?? [], menu.onClick)}
    </DropdownMenu>
  );
};
