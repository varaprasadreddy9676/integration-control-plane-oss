/**
 * Sending
 * /settings/sending
 *
 * Super admins pause or resume all sending. The choice is saved (it survives restarts) and applies after
 * the gateway restarts; where the host updater is installed the restart is started from here.
 * See docs/guides/UPDATES.md.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { App, Card, Popconfirm } from '@/components/common/LegacyAntdControls';
import { PageHeader } from '../../components/common';
import { PageTemplate } from '../../components/common/PageTemplate';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useAuth } from '../../app/auth-context';
import { useGatewayHealth, GATEWAY_HEALTH_QUERY_KEY } from '../system-status/useGatewayHealth';
import { subscribeRealtimeEvents } from '../../services/realtime-events';
import { getInstanceSettings, getUpdates, restartGateway, updateInstanceSetting } from '../../services/api';

const SETTING_KEY = 'sendingPaused';

export const SendingRoute = () => {
  const { user } = useAuth();
  const { message: messageApi } = App.useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  const health = useGatewayHealth(user?.role);
  const settings = useQuery({ queryKey: ['instance-settings'], queryFn: getInstanceSettings, enabled: isSuperAdmin, staleTime: 10_000 });
  const updates = useQuery({ queryKey: ['updates'], queryFn: getUpdates, enabled: isSuperAdmin, staleTime: 10_000 });

  // No polling (project rule): refresh on Refresh, after your own actions, and when the console reconnects
  // after the gateway restarted.
  useEffect(() => {
    const unsubscribe = subscribeRealtimeEvents((event) => {
      if (!event.connected) return;
      void queryClient.invalidateQueries({ queryKey: GATEWAY_HEALTH_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ['instance-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['updates'] });
    });
    return () => {
      unsubscribe();
    };
  }, [queryClient]);

  const header = (
    <PageHeader
      title="Sending"
      description="Pause or resume everything the gateway sends."
      breadcrumb={[{ label: 'Settings', path: '/settings' }, { label: 'Sending' }]}
      compact
    />
  );

  if (!isSuperAdmin) {
    return (
      <PageTemplate as="main" header={header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can pause or resume sending." />
      </PageTemplate>
    );
  }

  const running = health.data?.sending?.paused === true;
  const saved = settings.data?.settings.find((setting) => setting.key === SETTING_KEY)?.value;
  const wanted = typeof saved === 'boolean' ? saved : running;
  const restartPending = wanted !== running;
  const canRestart = Boolean(updates.data?.installed);
  const restarting = Boolean(updates.data?.busy);
  const loading = health.isLoading || settings.isLoading;

  const refreshAll = async () => {
    await Promise.all([health.refetch(), settings.refetch(), updates.refetch()]);
  };

  const change = async (pause: boolean) => {
    setSaving(true);
    try {
      await updateInstanceSetting(SETTING_KEY, pause);
      if (canRestart && !restarting) {
        await restartGateway();
        messageApi.success(`${pause ? 'Pausing' : 'Resuming'}: the gateway restarts now and is back in about a minute.`);
      } else {
        messageApi.success('Saved. Restart the gateway to apply it.');
      }
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not change sending');
    } finally {
      setSaving(false);
      await refreshAll();
    }
  };

  // Puts the saved choice back to what is running, without restarting anything.
  const undo = async () => {
    setSaving(true);
    try {
      await updateInstanceSetting(SETTING_KEY, running);
      messageApi.success('The saved change was cancelled.');
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not cancel the change');
    } finally {
      setSaving(false);
      await refreshAll();
    }
  };

  const restartNow = async () => {
    setSaving(true);
    try {
      await restartGateway();
      messageApi.success('Restart started. The gateway is back in about a minute.');
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not start the restart');
    } finally {
      setSaving(false);
      await refreshAll();
    }
  };

  return (
    <PageTemplate as="main" header={header}>
      {restarting && (
        <Banner status="info" title="The gateway is restarting" description="Press Refresh in a moment to see the result." />
      )}
      {!restarting && restartPending && (
        <Banner
          status="warning"
          title={wanted ? 'Pausing is saved but not in effect yet' : 'Resuming is saved but not in effect yet'}
          description={canRestart ? 'It applies when the gateway restarts.' : 'Restart the gateway to apply it. The host updater is not installed, so this has to be done on the server.'}
        />
      )}

      <Card title="Sending" loading={loading} className="console-margin-top-3">
        {running ? (
          <StatusBadge label="Paused" variant="warning" size="small" showIcon={false} />
        ) : (
          <StatusBadge label="Sending" variant="success" size="small" showIcon={false} />
        )}
        <Text>
          {running
            ? 'Nothing is delivered, polled or emailed. Events from MySQL sources wait and are picked up when you resume. Applications that push events to the gateway get an error until then.'
            : 'The gateway is delivering, polling sources and running scheduled jobs.'}
        </Text>
        {!running && !wanted && (
          <Popconfirm
            title="Pause all sending?"
            description="The gateway restarts for about a minute and comes back paused. Nothing is delivered, polled or emailed until you resume. Applications that push events to the gateway get an error meanwhile."
            okText="Pause sending"
            onConfirm={() => void change(true)}
          >
            <AstryxButton label="Pause sending" variant="secondary" isLoading={saving} isDisabled={restarting} />
          </Popconfirm>
        )}
        {running && wanted && (
          <Popconfirm
            title="Resume sending?"
            description="Make sure no other gateway is reading the same sources, or both will send. The gateway restarts for about a minute."
            okText="Resume sending"
            onConfirm={() => void change(false)}
          >
            <AstryxButton label="Resume sending" variant="primary" isLoading={saving} isDisabled={restarting} />
          </Popconfirm>
        )}
        {restartPending && canRestart && (
          <AstryxButton label="Restart now to apply" variant="primary" isLoading={saving} isDisabled={restarting} onClick={() => void restartNow()} />
        )}
        {restartPending && (
          <Popconfirm
            title={wanted ? 'Cancel the pause?' : 'Cancel the resume?'}
            description="The saved choice goes back to what is running now."
            okText="Cancel it"
            onConfirm={() => void undo()}
          >
            <AstryxButton label="Undo the saved change" variant="ghost" isDisabled={saving || restarting} />
          </Popconfirm>
        )}
        <AstryxButton label="Refresh" variant="ghost" isLoading={health.isFetching || settings.isFetching} onClick={() => void refreshAll()} />
      </Card>

      <Card title="After a change" className="console-margin-top-3">
        <Text>After pausing or resuming, run the health check to see that everything came back as it should.</Text>
        <AstryxButton label="Open the health check" variant="secondary" onClick={() => navigate('/settings/health-check')} />
      </Card>
    </PageTemplate>
  );
};
