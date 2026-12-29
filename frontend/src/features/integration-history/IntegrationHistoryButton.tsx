import { useEffect, useState } from 'react';

import { Icon as GatewayIcon } from "../../components/common/Icon";
import { IntegrationHistoryDrawer } from './IntegrationHistoryDrawer';
import { Button } from '../../components/common/LegacyButton';
import { useAuth } from '../../app/auth-context';
import { FEATURES, OPERATIONS, hasFeatureAccess } from '../../utils/permissions';

interface IntegrationHistoryButtonProps {
  /** Omit while creating: a new integration has no history yet. */
  integrationId?: string;
  label?: string;
  onRestored?: () => void;
  openOnLoad?: boolean;
}

/** "History" action for an integration's page header, opening its history drawer. */
export const IntegrationHistoryButton = ({ integrationId, label = 'History', onRestored, openOnLoad = false }: IntegrationHistoryButtonProps) => {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const canRestore = !user?.isPortalSession && hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE);
  useEffect(() => { if (openOnLoad && integrationId) setOpen(true); }, [openOnLoad, integrationId]);
  if (!integrationId) return null;
  return (
    <>
      <Button type="text" aria-label={label} icon={<GatewayIcon name="HistoryOutlined" />} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <IntegrationHistoryDrawer
        open={open}
        integrationId={integrationId}
        canRestore={canRestore}
        onClose={() => setOpen(false)}
        onRestored={onRestored}
      />
    </>
  );
};
