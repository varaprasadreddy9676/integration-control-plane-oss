import { PageTemplate } from '../../components/common/PageTemplate';
import { useEffect, useMemo, useState } from 'react';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Grid } from '@astryxdesign/core/Grid';
import { Card } from '@astryxdesign/core/Card';
import { VStack } from '@astryxdesign/core/Stack';
import { HStack } from '@astryxdesign/core/HStack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Link, useNavigate } from 'react-router-dom';
import { getGalleryExamples, installGalleryExample, runGalleryExample } from '../../services/api';
import type { GalleryExample } from '../../services/api';
import { getAuthUser } from '../../utils/auth-storage';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../utils/permissions';

export function ExamplesRoute() {
  const navigate = useNavigate();
  const user = getAuthUser();
  const canCreate = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !user?.isPortalSession;
  const canTest = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.EXECUTE) && !user?.isPortalSession;
  const [examples, setExamples] = useState<GalleryExample[]>([]);
  const [selected, setSelected] = useState<GalleryExample | null>(null);
  const [integrationIds, setIntegrationIds] = useState<Record<string, string>>({});
  const [traceUrls, setTraceUrls] = useState<Record<string, string>>({});
  const [failedLogIds, setFailedLogIds] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    getGalleryExamples()
      .then(({ examples: result }) => { if (active) setExamples(result); })
      .catch(() => { if (active) setError('Examples could not be loaded. Try again in a moment.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const install = async (example: GalleryExample) => {
    setBusyId(example.id);
    setError(null);
    try {
      const result = await installGalleryExample(example.id);
      setIntegrationIds((current) => ({ ...current, [example.id]: result.integration.id }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This example could not be added.');
    } finally {
      setBusyId(null);
    }
  };

  const run = async (example: GalleryExample) => {
    setBusyId(example.id);
    setError(null);
    try {
      const integrationId = integrationIds[example.id] || (await installGalleryExample(example.id)).integration.id;
      setIntegrationIds((current) => ({ ...current, [example.id]: integrationId }));
      const result = await runGalleryExample(example.id, integrationId, failedLogIds[example.id]);
      if (!result.traceUrl) throw new Error('The delivery finished without a trace link.');
      setTraceUrls((current) => ({ ...current, [example.id]: result.traceUrl! }));
      setFailedLogIds((current) => {
        if (result.status === 'FAILED' && result.logId) return { ...current, [example.id]: result.logId };
        const next = { ...current };
        delete next[example.id];
        return next;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The example run failed.');
    } finally {
      setBusyId(null);
    }
  };

  const stepSummary = useMemo(() => {
    if (!selected) return [];
    const config = selected.integration;
    const steps = Array.isArray(config.steps) ? config.steps as Array<Record<string, unknown>> : [];
    if (steps.length) return steps.map((step) => String(step.type || 'Step'));
    if (Array.isArray(config.actions)) return ['Send to each configured action', 'Apply any conditional route'];
    if (config.transformationMode === 'SCRIPT') return ['Transform the event payload', 'Send to the demo receiver'];
    if (config.triggerType === 'SCHEDULED') return ['Wait for the configured schedule', 'Send the reminder payload'];
    if (config.direction === 'INBOUND') return ['Receive the sample event', 'Validate required fields', 'Forward to the demo receiver'];
    if (config.endpoint === 'flaky?fail=1' || config.endpoint === 'flaky?fail=2') return ['Send to the flaky demo target', 'Retry after a failed response'];
    return ['Receive the sample event', 'Send a POST to the demo receiver'];
  }, [selected]);

  const detailActions = selected ? (
    <HStack gap={2} wrap="wrap">
      {canCreate && (
        <Button
          label={integrationIds[selected.id] ? 'Added to workspace' : 'Add to my workspace'}
          variant="secondary"
          isDisabled={Boolean(integrationIds[selected.id]) || busyId === selected.id}
          isLoading={busyId === selected.id && !integrationIds[selected.id]}
          onClick={() => void install(selected)}
        />
      )}
      {canTest && (
        <Button
          label={failedLogIds[selected.id] ? 'Replay failed delivery' : 'Run with sample data'}
          variant="primary"
          isLoading={busyId === selected.id}
          onClick={() => void run(selected)}
        />
      )}
    </HStack>
  ) : null;

  return (
    <PageTemplate title="Examples" description="Inspect a real integration setup, add a copy to your workspace, and run it with sample data.">
    <VStack gap={6}>
      {error ? <Text role="alert" color="secondary">{error}</Text> : null}
      {loading ? <Text role="status" color="secondary">Loading examples…</Text> : null}
      {!loading && examples.length === 0 ? <Text color="secondary">No examples are available right now.</Text> : null}
      <Grid columns={{ minWidth: 280 }} gap={4} width="100%">
        {examples.map((example) => (
          <Card key={example.id} padding={4} className="examples-card">
            <VStack gap={3} minHeight="100%">
              <VStack gap={1}>
                <Text type="label" color="accent">{example.tags.join(' · ')}</Text>
                <Heading level={3} accessibilityLevel={2}>{example.title}</Heading>
                <Text color="secondary">{example.goal}</Text>
              </VStack>
              <Text type="supporting" color="secondary">For: {example.audience}</Text>
              <Text type="supporting">{example.expectedOutcome}</Text>
              {/* Actions sit on the card's bottom edge, so a row of cards has its buttons in one line. */}
              <HStack gap={2} wrap="wrap" className="examples-card__actions">
                <Button label="View details" variant="ghost" onClick={() => setSelected(example)} />
                {canCreate && (
                  <Button
                    label={integrationIds[example.id] ? 'Added' : 'Add to workspace'}
                    variant="secondary"
                    isDisabled={Boolean(integrationIds[example.id]) || busyId === example.id}
                    isLoading={busyId === example.id && !integrationIds[example.id]}
                    onClick={() => void install(example)}
                  />
                )}
              </HStack>
              {traceUrls[example.id] ? <Link to={traceUrls[example.id]}>View delivery trace</Link> : null}
            </VStack>
          </Card>
        ))}
      </Grid>
      <Drawer isOpen={Boolean(selected)} onOpenChange={(open) => { if (!open) setSelected(null); }} label={selected ? `${selected.title} details` : 'Example details'} width={560} padding={5}>
        {selected ? (
          <VStack gap={4}>
            <VStack gap={1}>
              <Text type="label" color="accent">{selected.tags.join(' · ')}</Text>
              <Heading level={2}>{selected.title}</Heading>
              <Text color="secondary">{selected.goal}</Text>
              <Text type="supporting" color="secondary">For: {selected.audience}</Text>
            </VStack>
            <VStack gap={2}>
              <Heading level={3}>What happens</Heading>
              {stepSummary.map((step, index) => <Text key={`${index}-${step}`}>{index + 1}. {step}</Text>)}
              <Text color="secondary">{selected.expectedOutcome}</Text>
            </VStack>
            <VStack gap={2}>
              <Heading level={3}>Sample event</Heading>
              <CodeBlock code={JSON.stringify(selected.sampleEvent, null, 2)} language="json" hasLineNumbers={false} isWrapped />
            </VStack>
            <VStack gap={2}>
              <Heading level={3}>What to look at</Heading>
              {selected.whatToLookAt.map((hint) => <Text key={hint}>{hint}</Text>)}
            </VStack>
            {error ? <Text role="alert" color="secondary">{error}</Text> : null}
            {traceUrls[selected.id] ? <Link to={traceUrls[selected.id]}>Open delivery trace</Link> : null}
            {detailActions}
          </VStack>
        ) : null}
      </Drawer>
    </VStack>
    </PageTemplate>
  );
}
