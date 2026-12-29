import { Tooltip } from "@/components/common/controls";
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
    icon?: React.ReactNode;
    items: Array<{ key: string; icon: React.ReactNode; label: string; section?: string }>;
  }>;
  activeKey: string;
  onNavigate: (path: string) => void;
  onToggle: () => void;
}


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
  // A logo that no longer loads shows the built-in mark, not a broken picture.
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  const menuId = useId();
  const current = navGroups.find(group => isRouteInGroup(activeKey, group.items))?.label;
  const [open, setOpen] = useState(current);
  // Follows where you are, not how often the screen redraws.
  // biome-ignore lint/correctness/useExhaustiveDependencies: moving to another page in the same section reopens it
  useEffect(() => {
    setOpen(current);
  }, [current, activeKey]);

  const isCollapsed = collapsed && !isMobile;
  const collapseConfig = useMemo(
    () => ({ isCollapsed, onCollapsedChange: onToggle, hasButton: false }),
    [isCollapsed, onToggle]
  );

  return (
    <SideNav
      className={`app-sidebar${isCollapsed ? ' app-sidebar--collapsed' : ''}`}
      collapsible={isMobile ? false : collapseConfig}
      header={
        <SideNavHeading
          icon={
            branding.logoUrl && branding.logoUrl !== brokenLogo ? (
              <img
                className="app-sidebar__brand-mark app-sidebar__brand-logo"
                src={branding.logoUrl}
                onError={() => setBrokenLogo(branding.logoUrl)}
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
        const link = (item: (typeof group.items)[number], showIcon = false) => (
          <SideNavItem
            label={item.label}
            icon={showIcon ? item.icon : undefined}
            href={buildUrlWithOrgId(item.key)}
            isSelected={activeKey === item.key}
            onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              event.preventDefault();
              onNavigate(item.key);
            }}
          />
        );
        // A group with one page is a link to that page, not a menu to open first.
        if (group.items.length === 1) {
          if (isCollapsed) return <Fragment key={group.label}>{link(group.items[0], true)}</Fragment>;
          return (
            <div key={group.label} className="app-sidebar__destination app-sidebar__direct">
              {link(group.items[0], true)}
            </div>
          );
        }
        const links = group.items.map(item => (
          <Fragment key={item.key}>
            {item.section && <div className="app-sidebar__section">{item.section}</div>}
            {link(item)}
          </Fragment>
        ));
        const icon = group.icon ?? group.items[0]?.icon;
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
