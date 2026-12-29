/**
 * Pause sending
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
import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { useNotify } from '../../hooks/useNotify';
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
  const notify = useNotify();
  const [confirm, setConfirm] = useState<'pause' | 'resume' | 'undo' | null>(null);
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

  const header = {
    title: 'Pause sending',
    description: 'Pause or resume everything the gateway sends.',
    compact: true,
  };

  if (!isSuperAdmin) {
    return (
      <PageTemplate {...header}>
        <StatePanel glyph="searching" tone="neutral" title="Access restricted" description="Only a platform administrator can pause or resume sending." />
      </PageTemplate>
    );
  }

  // Without the live state and the saved choice, any statement about sending would be a guess.
  const statusUnknown = health.isError || settings.isError || typeof health.data?.sending?.paused !== 'boolean' || !settings.data;
  if (statusUnknown && !health.isLoading && !settings.isLoading) {
    return (
      <PageTemplate {...header}>
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not check whether the gateway is sending"
          description="It may be sending or paused. Nothing was changed. If this continues, check the System status page."
          actions={<AstryxButton label="Try again" variant="secondary" isLoading={health.isFetching || settings.isFetching} onClick={() => { void health.refetch(); void settings.refetch(); }} />}
        />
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
  const stale = health.isError || settings.isError;

  const refreshAll = async () => {
    await Promise.all([health.refetch(), settings.refetch(), updates.refetch()]);
  };

  const change = async (pause: boolean) => {
    setSaving(true);
    try {
      await updateInstanceSetting(SETTING_KEY, pause);
      if (canRestart && !restarting) {
        await restartGateway();
        notify.success(`${pause ? 'Pausing' : 'Resuming'}: the gateway restarts now and is back in about a minute.`);
      } else {
        notify.warning(`Saved, but nothing has changed yet: the gateway keeps ${pause ? 'sending' : 'waiting, paused,'}. A server administrator must restart it manually before this takes effect.`);
      }
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not change sending');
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
      notify.success('The saved change was cancelled.');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not cancel the change');
    } finally {
      setSaving(false);
      await refreshAll();
    }
  };

  const restartNow = async () => {
    setSaving(true);
    try {
      await restartGateway();
      notify.success('Restart started. The gateway is back in about a minute.');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not start the restart');
    } finally {
      setSaving(false);
      await refreshAll();
    }
  };

  return (
    <PageTemplate {...header}>
      <Stack gap={4}>
        {stale && (
          <Banner status="warning" title="Could not refresh the state" description="What you see below may be out of date. Press Refresh to try again." />
        )}
        {restarting && (
          <Banner status="info" title="The gateway is restarting" description="Press Refresh in a moment to see the result." />
        )}
        {!restarting && restartPending && (
          <Banner
            status="warning"
            title={wanted ? 'Pausing is saved but not in effect yet' : 'Resuming is saved but not in effect yet'}
            description={canRestart ? 'It applies when the gateway restarts.' : `The gateway keeps ${wanted ? 'sending' : 'waiting, paused,'}. A server administrator must restart it manually before this takes effect.`}
            endContent={canRestart ? undefined : <AstryxButton label="How to restart" variant="secondary" size="sm" onClick={() => navigate('/settings/updates')} />}
          />
        )}

        <Card padding={4}>
          <Stack gap={3}>
            <Text weight="semibold">Sending</Text>
            {loading ? (
              <Text color="secondary">Loading the current state</Text>
            ) : running ? (
              <StatusBadge label="Paused" variant="warning" size="small" showIcon={false} />
            ) : (
              <StatusBadge label="Sending" variant="success" size="small" showIcon={false} />
            )}
            {!loading && <Text>
              {running
                ? 'Nothing is delivered, polled or emailed. Events from MySQL sources wait and are picked up when you resume. Applications that push events to the gateway get an error until then.'
                : 'The gateway is delivering, polling sources and running scheduled jobs.'}
            </Text>}
            <Stack direction="horizontal" gap={2} wrap="wrap">
              {!loading && !updates.isLoading && !running && !wanted && (
                <AstryxButton label="Pause sending" variant="secondary" isLoading={saving} isDisabled={restarting} onClick={() => setConfirm('pause')} />
              )}
              {!updates.isLoading && running && wanted && (
                <AstryxButton label="Resume sending" variant="primary" isLoading={saving} isDisabled={restarting} onClick={() => setConfirm('resume')} />
              )}
              {restartPending && canRestart && (
                <AstryxButton label="Restart now to apply" variant="primary" isLoading={saving} isDisabled={restarting} onClick={() => void restartNow()} />
              )}
              {restartPending && (
                <AstryxButton label="Undo the saved change" variant="ghost" isDisabled={saving || restarting} onClick={() => setConfirm('undo')} />
              )}
              <AstryxButton label="Refresh" variant="ghost" isLoading={health.isFetching || settings.isFetching} onClick={() => void refreshAll()} />
            </Stack>
          </Stack>
        </Card>

        <Card padding={4}>
          <Stack gap={3}>
            <Text weight="semibold">After a change</Text>
            <Text>After pausing or resuming, run the health check to see that everything came back as it should.</Text>
            <div>
              <AstryxButton label="Open the health check" variant="secondary" onClick={() => navigate('/settings/health-check')} />
            </div>
          </Stack>
        </Card>
      </Stack>

      <ConfirmDialog
        isOpen={confirm === 'pause'}
        onClose={() => setConfirm(null)}
        title="Pause all sending?"
        description={`${canRestart
          ? 'The gateway restarts for about a minute and comes back paused.'
          : 'This only saves the choice. The gateway keeps sending until a server administrator restarts it manually. After that restart it is paused.'} While paused, nothing is delivered, polled or emailed until you resume. Applications that push events to the gateway get an error meanwhile.`}
        actionLabel="Pause sending"
        onConfirm={() => { setConfirm(null); void change(true); }}
      />
      <ConfirmDialog
        isOpen={confirm === 'resume'}
        onClose={() => setConfirm(null)}
        title="Resume sending?"
        description={`Make sure no other gateway is reading the same sources, or both will send. ${canRestart
          ? 'The gateway restarts for about a minute.'
          : 'This only saves the choice. The gateway stays paused until a server administrator restarts it manually.'}`}
        actionLabel="Resume sending"
        onConfirm={() => { setConfirm(null); void change(false); }}
      />
      <ConfirmDialog
        isOpen={confirm === 'undo'}
        onClose={() => setConfirm(null)}
        title={wanted ? 'Cancel the pause?' : 'Cancel the resume?'}
        description="The saved choice goes back to what is running now."
        actionLabel="Cancel it"
        onConfirm={() => { setConfirm(null); void undo(); }}
      />
    </PageTemplate>
  );
};
