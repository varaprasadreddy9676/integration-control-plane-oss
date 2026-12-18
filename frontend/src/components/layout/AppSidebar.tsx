import { Tooltip } from "@/components/common/LegacyAntdControls";
import { Icon as GatewayIcon } from '../common/Icon';
import { SideNav, SideNavHeading, SideNavItem } from '@astryxdesign/core/SideNav';
import { Fragment, useEffect, useId, useMemo, useState } from 'react';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { buildUrlWithOrgId } from '../../utils/navigation';
import { useBranding } from '../../app/branding-provider';

interface AppSidebarProps {
  collapsed: boolean;
  isMobile: boolean;
  navGroups: Array<{
    label: string;
    items: Array<{ key: string; icon: React.ReactNode; label: string; section?: string }>;
  }>;
  activeKey: string;
  onNavigate: (path: string) => void;
  onToggle: () => void;
}

const COLLAPSED_GROUPS_KEY = 'sidebar-collapsed-groups';

const isRouteInGroup = (activeKey: string, items: AppSidebarProps['navGroups'][number]['items']) =>
  items.some((item) => activeKey === item.key);

export const AppSidebar = ({
  collapsed,
  isMobile,
  navGroups,
  activeKey,
  onNavigate,
  onToggle,
}: AppSidebarProps) => {
  const { branding } = useBranding();
  const menuId = useId();
  const current = navGroups.find(group => isRouteInGroup(activeKey, group.items))?.label;
  const [open, setOpen] = useState(current ?? (isMobile ? navGroups[0]?.label : undefined));
  useEffect(() => {
    setOpen(current ?? (isMobile ? navGroups[0]?.label : undefined));
  }, [current, activeKey, isMobile, navGroups]);

  const isCollapsed = collapsed && !isMobile;
  const collapseConfig = useMemo(
    () => ({ isCollapsed, onCollapsedChange: onToggle, hasButton: false }),
    [isCollapsed, onToggle]
  );

  useEffect(() => {
    try {
      const state = Object.fromEntries(navGroups.map(group => [group.label, group.label !== open]));
      window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(state));
    } catch {
      // Navigation remains usable when browser storage is unavailable.
    }
  }, [open, navGroups]);

  return (
    <SideNav
      className={`app-sidebar${isCollapsed ? ' app-sidebar--collapsed' : ''}`}
      collapsible={isMobile ? false : collapseConfig}
      header={
        <SideNavHeading
          icon={
            branding.logoUrl ? (
              <img
                className="app-sidebar__brand-mark app-sidebar__brand-logo"
                src={branding.logoUrl}
                alt=""
                aria-hidden="true"
              />
            ) : (
              <GatewayIcon className="app-sidebar__brand-mark" name="PlusOutlined" />
            )
          }
          heading={branding.workspaceName ?? branding.productName}
          subheading={branding.workspaceName ? branding.productName : undefined}
          headerEndContent={
            !isMobile && !isCollapsed ? (
              <Tooltip title="Collapse sidebar" placement="right">
                <AstryxButton
                  label="Collapse sidebar"
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  className="app-sidebar__collapse-button"
                  icon={<GatewayIcon name="PanelLeftClose" aria-hidden="true" />}
                  aria-label="Collapse sidebar"
                  onClick={onToggle}
                />
              </Tooltip>
            ) : undefined
          }
        />
      }
      topContent={
        isCollapsed ? (
          <div className="app-sidebar__collapse-row">
            <Tooltip title="Expand sidebar" placement="right">
              <AstryxButton
                label="Expand sidebar"
                variant="ghost"
                size="sm"
                isIconOnly
                className="app-sidebar__collapse-button"
                icon={<GatewayIcon name="PanelLeftOpen" aria-hidden="true" />}
                aria-label="Expand sidebar"
                onClick={onToggle}
              />
            </Tooltip>
          </div>
        ) : undefined
      }
      aria-label="Workspace navigation"
      data-testid="app-sidebar"
    >
      {navGroups.map((group, index) => {
        const expanded = open === group.label;
        const links = group.items.map(item => (
          <Fragment key={item.key}>
            {item.section && <div className="app-sidebar__section">{item.section}</div>}
            <SideNavItem
              label={item.label}
              href={buildUrlWithOrgId(item.key)}
              isSelected={activeKey === item.key}
              onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                onNavigate(item.key);
              }}
            />
          </Fragment>
        ));
        const icon = group.items[0]?.icon;
        if (isCollapsed) {
          return (
            <SideNavItem key={group.label} label={group.label} icon={icon} isSelected={current === group.label}
              aria-current={current === group.label ? 'location' : undefined}>
              {links}
            </SideNavItem>
          );
        }
        const id = menuId + index;
        return (
          <div key={group.label} className="app-sidebar__destination">
            <AstryxButton
              variant="ghost"
              label={group.label}
              aria-label={isMobile ? group.label : `${expanded ? 'Collapse' : 'Expand'} ${group.label}`}
              aria-expanded={expanded}
              aria-controls={id}
              icon={icon}
              className="app-sidebar__group-toggle"
              endContent={<GatewayIcon name="CaretDownOutlined" rotate={expanded ? 0 : -90} aria-hidden="true" />}
              onClick={() => setOpen(expanded ? undefined : group.label)}
            />
            <div id={id} role="group" aria-label={group.label} hidden={!expanded} className="app-sidebar__links">
              {expanded && links}
            </div>
          </div>
        );
      })}
    </SideNav>
  );
};
