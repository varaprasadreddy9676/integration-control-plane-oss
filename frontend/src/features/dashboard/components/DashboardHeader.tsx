import { Dropdown, Tooltip } from '@/components/common/LegacyAntdControls';
import type { MenuProps } from '@/components/common/LegacyAntdControls';
import { PageTemplate } from '../../../components/common/PageTemplate';
import type { ReactNode } from 'react';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { cssVar } from '../../../design-system/utils';
import { Button } from '../../../components/common/LegacyButton';

interface DashboardHeaderProps {
  children?: ReactNode;
  title: string;
  subtitle: string;
  manageLabel: string;
  onManage: () => void;
  onViewLogs: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  exportMenuItems: MenuProps['items'];
  isExporting: boolean;
}

export const DashboardHeader = ({
  children,
  title,
  subtitle,
  manageLabel,
  onManage,
  onViewLogs,
  onRefresh,
  refreshing,
  exportMenuItems,
  isExporting,
}: DashboardHeaderProps) => {
  return (
    <PageTemplate
      className="dashboard-template"
      contentClassName="dashboard-template-content"
      title={title}
      description={subtitle}
      titleSuffix={
          <Button type="link" size="small" className="dashboard-manage-link" onClick={onManage}>
            <span>{manageLabel}</span>
            <span className="console-type-caption" aria-hidden="true">→</span>
          </Button>
      }
      actions={
      <div className="dashboard-actions">
        <Button
          icon={<GatewayIcon size="xsm" name="ArrowRightOutlined" />}
          onClick={onViewLogs}
          aria-label="View delivery logs"
          style={{
            height: 34,
            fontWeight: 600,
            fontSize: 'var(--console-type-caption)',
            borderRadius: 4,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 'var(--spacing-2)',
            borderColor: cssVar.border.default,
            boxShadow: 'none',
          }}
        >
          View deliveries
        </Button>
        <div className="dashboard-icon-actions">
          <Tooltip title="Refresh now">
            <Button
              icon={<GatewayIcon size="xsm" name="ReloadOutlined" />}
              onClick={onRefresh}
              loading={refreshing}
              aria-label="Refresh dashboard data"
              style={{
                height: 34,
                width: 34,
                borderRadius: 4,
                borderColor: cssVar.border.default,
                display: 'grid',
                placeItems: 'center',
              }}
            />
          </Tooltip>
          <Dropdown menu={{ items: exportMenuItems }} trigger={['click']} placement="bottomRight">
            <Button
              icon={<GatewayIcon size="xsm" name="DownloadOutlined" />}
              loading={isExporting}
              aria-label="Export dashboard data"
              aria-haspopup="true"
              style={{
                height: 34,
                width: 34,
                borderRadius: 4,
                borderColor: cssVar.border.default,
                display: 'grid',
                placeItems: 'center',
              }}
            />
          </Dropdown>
        </div>
      </div>
      }
    >
      {children}
    </PageTemplate>
  );
};
