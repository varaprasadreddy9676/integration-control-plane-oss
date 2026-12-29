import { useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { useQuery } from '@tanstack/react-query';
import {
  buildFromTemplateCatalog,
  createInboundIntegration,
  createIntegration,
  getApiBaseUrl,
  getEventTypes,
  getTemplateCatalog,
  type TemplateCatalogEntry,
  type TemplateCatalogInput,
} from '../../../services/api';
import { cssVar } from '../../../design-system/utils';
import { useNavigateWithParams } from '../../../utils/navigation';
import { useTenant } from '../../../app/tenant-context';
import { useNotify } from '../../../hooks/useNotify';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { getAuthUser } from '../../../utils/auth-storage';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../../utils/permissions';

const CATEGORY_ICON: Record<string, React.ReactNode> = {
  Messaging: <GatewayIcon name="MessageOutlined" aria-hidden />,
  Payments: <GatewayIcon name="CreditCardOutlined" aria-hidden />,
  CRM: <GatewayIcon name="TeamOutlined" aria-hidden />,
};

/** "Slack: post events to a channel" → "Slack" */
const serviceName = (template: TemplateCatalogEntry) => template.name.split(':')[0];

interface Created {
  template: TemplateCatalogEntry;
  path: string;
  firstRunPath: string;
  /** For inbound setups: the URL the external service must call. */
  endpointUrl?: string;
}

/** What is wrong with each filled-in input, by key. Empty when the form can be sent. */
export function validateQuickSetup(inputs: TemplateCatalogInput[], values: Record<string, string>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const input of inputs) {
    const value = (values[input.key] ?? '').trim();
    if (!value) {
      if (input.required) errors[input.key] = `${input.label} is required`;
    } else if (input.pattern && !new RegExp(input.pattern).test(value)) {
      errors[input.key] = input.patternMessage || 'Not valid';
    }
  }
  return errors;
}

const InputField = ({
  input,
  value,
  error,
  eventTypes,
  onChange,
}: {
  input: TemplateCatalogInput;
  value: string;
  error?: string;
  eventTypes: string[];
  onChange: (value: string) => void;
}) => (
  <Stack gap={2}>
    <TextInput
      label={input.label}
      type={input.type === 'secret' ? 'password' : 'text'}
      isRequired={input.required}
      isOptional={!input.required}
      autoComplete="off"
      description={input.help}
      placeholder={input.type === 'eventType' ? 'Pick or type an event, e.g. ORDER_PLACED' : input.placeholder}
      value={value}
      status={error ? { type: 'error', message: error } : undefined}
      onChange={onChange}
    />
    {input.type === 'eventType' && eventTypes.length > 0 && (
      <Selector
        label="Known events"
        placeholder="Pick an event"
        hasClear
        value={eventTypes.includes(value) ? value : null}
        options={eventTypes.map((type) => ({ label: type, value: type }))}
        onChange={(picked) => { if (picked) onChange(picked); }}
      />
    )}
  </Stack>
);

/** One-step setups for common services, shown at the top of the Templates page. */
export const QuickSetupSection = () => {
  const notify = useNotify();
  const navigate = useNavigateWithParams();
  const { orgId } = useTenant();
  const user = getAuthUser();
  const canCreateIntegration =
    hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !user?.isPortalSession;
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [active, setActive] = useState<TemplateCatalogEntry | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);

  const catalogQuery = useQuery({ queryKey: ['template-catalog'], queryFn: getTemplateCatalog });
  const eventTypesQuery = useQuery({
    queryKey: ['event-types', orgId],
    queryFn: getEventTypes,
    enabled: Boolean(active?.inputs.some((input) => input.type === 'eventType')),
  });

  const open = (template: TemplateCatalogEntry) => {
    setValues(Object.fromEntries(template.inputs.map((input) => [input.key, input.default ?? ''])));
    setErrors({});
    setCreated(null);
    setActive(template);
  };
  const close = () => {
    setActive(null);
    setCreated(null);
  };
  const copyEndpointUrl = async () => {
    if (!created?.endpointUrl) return;
    const copied = await copyTextToClipboard(created.endpointUrl);
    if (copied) notify.success('Endpoint URL copied');
    else notify.error('Could not copy endpoint URL');
  };

  const submit = async () => {
    if (!active) return;
    const found = validateQuickSetup(active.inputs, values);
    setErrors(found);
    if (Object.keys(found).length) return; // each field shows what to fix
    setSubmitting(true);
    try {
      const built = await buildFromTemplateCatalog(active.id, values, false);
      if (built.direction === 'INBOUND') {
        const result = await createInboundIntegration(built.payload);
        const id = result?.id ?? result?.data?.id;
        setCreated({
          template: active,
          path: `/inbound-integrations/${id}`,
          firstRunPath: `/logs?integrationId=${encodeURIComponent(String(id))}`,
          endpointUrl: `${getApiBaseUrl()}/public/integrations/${built.payload.type}?orgId=${orgId}`,
        });
      } else {
        const result = await createIntegration(built.payload);
        setCreated({
          template: active,
          path: `/integrations/${result.id}`,
          firstRunPath: `/logs?integrationId=${encodeURIComponent(String(result.id))}`,
        });
      }
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Could not create the integration');
    } finally {
      setSubmitting(false);
    }
  };

  if (catalogQuery.isError || (catalogQuery.isSuccess && catalogQuery.data.length === 0)) return null;

  return (
    <section aria-labelledby="quick-setup-heading" className="ui-extracted-1a0543ca12">
      <Heading level={5} accessibilityLevel={2} id="quick-setup-heading" className="console-margin-bottom-1">
        Quick setup
      </Heading>
      <Text as="p" display="block" type="supporting" color="secondary" className="console-margin-bottom-3">
        Connect a common service in one step. You can edit everything afterwards.
      </Text>
      <div
        className="ui-extracted-2d8d511c2c"
      >
        {(catalogQuery.data || []).map((template) => (
          <Card key={template.id} padding={3} className="quick-setup-card" style={{ borderColor: cssVar.border.default }}>
            <Stack direction="horizontal" align="start" gap={3} className="quick-setup-card__row">
              <span style={{ fontSize: 'var(--console-type-title)', color: cssVar.accent.text }}>
                {CATEGORY_ICON[template.category] || <GatewayIcon name="ApiOutlined" aria-hidden />}
              </span>
              <div className="console-min-width-0 quick-setup-card__body">
                <Text weight="semibold">{template.name}</Text>
                <Text
                  as="p"
                  display="block"
                  type="supporting"
                  size="base"
                  color="secondary"
                  className="ui-extracted-b805e0ab82"
                >
                  {template.description}
                </Text>
                <Stack direction="horizontal" gap={1} wrap="wrap" align="center" className="quick-setup-card__actions">
                  <StatusBadge
                    label={template.direction === 'INBOUND' ? 'Inbound' : 'Outbound'}
                    variant="info"
                    showIcon={false}
                  />
                  {/* The page's primary action is Create Template in the header;
                      a starting point offers a quiet way in. */}
                  {canCreateIntegration && (
                    <Button label="Set up" variant="secondary" size="sm" onClick={() => open(template)} aria-label={`Set up ${serviceName(template)}`} />
                  )}
                </Stack>
              </div>
            </Stack>
          </Card>
        ))}
      </div>

      <Dialog isOpen={Boolean(active)} onOpenChange={(next) => { if (!next) close(); }} aria-label={active?.name ?? 'Set up'} purpose="form" width={560}>
        {active && (
          <Stack gap={3} padding={4}>
            <Text type="large">{active.name}</Text>
            {!created ? (
              <>
                <Text as="p" display="block" type="supporting" color="secondary">
                  {active.description}
                  {active.docsUrl && (
                    <>
                      {' '}
                      <a href={active.docsUrl} target="_blank" rel="noreferrer">{serviceName(active)} docs</a>
                    </>
                  )}
                </Text>
                {active.inputs.map((input) => (
                  <InputField
                    key={input.key}
                    input={input}
                    value={values[input.key] ?? ''}
                    error={errors[input.key]}
                    eventTypes={eventTypesQuery.data || []}
                    onChange={(value) => {
                      setValues((prev) => ({ ...prev, [input.key]: value }));
                      setErrors((prev) => ({ ...prev, [input.key]: '' }));
                    }}
                  />
                ))}
                <Banner
                  status="info"
                  title="Created inactive by default"
                  description="Open the integration after setup to simulate saved steps, then activate it explicitly once checks pass."
                />
                <Stack direction="horizontal" gap={2} justify="end">
                  <Button label="Cancel" variant="secondary" onClick={close} />
                  <Button label="Create inactive" variant="primary" isLoading={submitting} onClick={() => void submit()} />
                </Stack>
              </>
            ) : (
              <>
                <Banner
                  status="success"
                  title={`${serviceName(created.template)} integration created inactive`}
                  description="Open it to simulate saved steps and activate it explicitly when ready."
                />
                {created.endpointUrl && (
                  <Banner
                    status="info"
                    title={`Give this URL to ${serviceName(created.template)}`}
                    description={<Text type="code" wordBreak="break-word">{created.endpointUrl}</Text>}
                    endContent={<Button label="Copy" variant="secondary" size="sm" aria-label="Copy endpoint URL" onClick={() => void copyEndpointUrl()} />}
                  />
                )}
                <Stack direction="horizontal" gap={2} justify="end">
                  <Button label="Done" variant="secondary" onClick={close} />
                  <Button label="View first matching run" variant="secondary" onClick={() => navigate(created.firstRunPath)} />
                  <Button label="Open integration" variant="primary" onClick={() => navigate(created.path)} />
                </Stack>
              </>
            )}
          </Stack>
        )}
      </Dialog>
    </section>
  );
};
