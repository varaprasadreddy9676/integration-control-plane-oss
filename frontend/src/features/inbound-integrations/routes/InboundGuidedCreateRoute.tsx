import { PageTemplate } from '../../../components/common/PageTemplate';
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Selector } from '@astryxdesign/core/Selector';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { message } from '@/components/common/LegacyAntdControls';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../app/auth-context';
import { useTenant } from '../../../app/tenant-context';
import { createInboundIntegration, getApiBaseUrl } from '../../../services/api';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { VisualFieldMapper } from '../../integrations/components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../../integrations/components/visual-mapper';
import '../../integrations/routes/easy-create.css';

const sample = { event: 'order.created', orderId: 'ord-1042', total: 48.5 };
const authOptions = [
  { value: 'NONE', label: 'No sign-in' },
  { value: 'API_KEY', label: 'API key' },
  { value: 'BEARER', label: 'Bearer token' },
  { value: 'BASIC', label: 'Username and password' },
  { value: 'HMAC', label: 'HMAC signature' },
];

export function InboundGuidedCreateRoute() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { orgId } = useTenant();
  const readonly = Boolean((user as any)?.isPortalSession || user?.role === 'VIEWER');
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [auth, setAuth] = useState('NONE');
  const [authConfig, setAuthConfig] = useState<Record<string, string>>({});
  const [action, setAction] = useState<'HTTP' | 'COMMUNICATION'>('HTTP');
  const [targetUrl, setTargetUrl] = useState('');
  const [method, setMethod] = useState('POST');
  const [channel, setChannel] = useState('EMAIL');
  const [provider, setProvider] = useState('SMTP');
  const [communicationValues, setCommunicationValues] = useState<Record<string, string>>({});
  const [sampleText, setSampleText] = useState(JSON.stringify(sample, null, 2));
  const [mapping, setMapping] = useState<MappingDefinition>({ version: 1, rows: [] });
  const [responseMapping, setResponseMapping] = useState<MappingDefinition>({ version: 1, rows: [] });
  const [shapeResponse, setShapeResponse] = useState(false);
  const [result, setResult] = useState('');
  const [saving, setSaving] = useState(false);
  const base = getApiBaseUrl().replace(/\/$/, '');
  const runtimePath = auth === 'NONE' || auth === 'HMAC' ? 'public/integrations' : 'integrations';
  const callerOrgId = params.get('orgId') || orgId || '<orgId>';
  const fullUrl = `${base}/${runtimePath}/${encodeURIComponent(address || 'your-address')}?orgId=${encodeURIComponent(String(callerOrgId))}`;
  const payloadSample = useMemo(() => {
    try {
      return JSON.parse(sampleText);
    } catch {
      return sample;
    }
  }, [sampleText]);
  const fullForm = () =>
    navigate(`/inbound-integrations/new?fullForm=1${params.get('orgId') ? `&orgId=${params.get('orgId')}` : ''}`);
  const makePayload = () => {
    const requestScript = mapping.rows.length ? mappingToScript(mapping.rows) : '';
    const payload: any = {
      name,
      type: address,
      direction: 'INBOUND',
      inboundAuthType: auth,
      inboundAuthConfig:
        auth === 'NONE'
          ? {}
          : auth === 'API_KEY'
            ? { headerName: authConfig.headerName || 'x-api-key', apiKey: authConfig.apiKey || '' }
            : authConfig,
      requestTransformation: { mode: 'SCRIPT', script: requestScript },
      requestPolicy: {
        rateLimit: { enabled: false, maxRequests: 100, windowSeconds: 60 },
        allowedIpCidrs: [],
        allowedBrowserOrigins: [],
      },
      rateLimits: { enabled: false, maxRequests: 100, windowSeconds: 60 },
      isActive: true,
    };
    if (action === 'HTTP') {
      payload.targetUrl = targetUrl;
      payload.actionType = 'HTTP';
      payload.httpMethod = method;
      payload.outgoingAuthType = 'NONE';
      payload.outgoingAuthConfig = {};
      payload.timeout = 10000;
      payload.retryCount = 3;
      payload.contentType = 'application/json';
      payload.maxInboundFileSizeMb = 50;
      payload.streamResponse = false;
      payload.responseTransformation = {
        mode: 'SCRIPT',
        script: shapeResponse && responseMapping.rows.length ? mappingToScript(responseMapping.rows) : '',
      };
      payload.customHeaders = {};
    } else {
      payload.actionType = 'COMMUNICATION';
      const configKey =
        provider === 'SMTP' ? 'smtp' : provider === 'META' ? 'meta' : provider === 'MSG91' ? 'msg91' : 'fcm';
      const config = Object.fromEntries(Object.entries(communicationValues).filter(([, value]) => value));
      if (provider === 'SMTP' && config.port) config.port = Number(config.port) as any;
      payload.actions = [
        {
          name: `Send ${channel}`,
          kind: 'COMMUNICATION',
          communicationConfig: {
            channel,
            provider,
            ...(provider === 'ROUTED_EMAIL'
              ? { senderRouting: { enabled: true, defaultProfileKey: communicationValues.defaultProfileKey } }
              : { [configKey]: config }),
          },
          stages: [],
          send: {},
        },
      ];
    }
    return payload;
  };
  const create = async () => {
    if (readonly) return;
    if (!name.trim() || !address.trim() || (action === 'HTTP' && !/^https?:\/\//i.test(targetUrl))) {
      message.error('Enter a name and address, and a valid destination URL.');
      return;
    }
    setSaving(true);
    try {
      await createInboundIntegration(makePayload());
      await queryClient.invalidateQueries({ queryKey: ['inbound-integrations'] });
      message.success('Inbound integration created');
      navigate('/inbound-integrations');
    } catch (error: any) {
      message.error(error?.message || 'Could not create the integration');
    } finally {
      setSaving(false);
    }
  };
  const next = () => setStep((value) => Math.min(2, value + 1));
  const back = () => setStep((value) => Math.max(0, value - 1));
  const select = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    values: { value: string; label: string }[]
  ) => <Selector label={label} value={value} onChange={(next) => next && onChange(next)} options={values} />;
  const textInput = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    type: 'text' | 'password' | 'url' = 'text',
    placeholder?: string
  ) => <TextInput label={label} value={value} type={type} placeholder={placeholder} onChange={onChange} />;
  const communicationFields =
    provider === 'SMTP'
      ? [
          ['host', 'Mail server'],
          ['port', 'Port'],
          ['username', 'Username'],
          ['password', 'Password'],
          ['fromEmail', 'From email'],
        ]
      : provider === 'META'
        ? [
            ['phoneNumberId', 'Phone number ID'],
            ['accessToken', 'Access token'],
          ]
        : provider === 'MSG91'
          ? [
              ['authKey', 'Auth key'],
              ['senderId', 'Sender ID'],
            ]
          : provider === 'FCM'
            ? [
                ['projectId', 'Project ID'],
                ['clientEmail', 'Client email'],
                ['privateKey', 'Private key'],
              ]
            : [['defaultProfileKey', 'Sender profile key']];
  const stepNames = ['What calls you', 'What happens next', 'Shape it'];
  const stepDescriptions = [
    'Choose the address and access method for incoming requests.',
    'Choose what happens when a request arrives.',
    'Map the request fields and review the response.',
  ];
  return (
    <PageTemplate
      title={stepNames[step]}
      breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
      className="easy-create"
    >
    <VStack gap={4} padding={5}>
      <HStack justify="between" align="start" wrap="wrap" className="easy-create__header">
        <VStack gap={1}>
          <Text type="label" color="accent">
            STEP {step + 1} OF 3
          </Text>
          <Text color="secondary">{stepDescriptions[step]}</Text>
        </VStack>
        <Button label="Open the full form" variant="ghost" onClick={fullForm} />
      </HStack>
      {step === 0 && (
        <Card padding={4}>
          <VStack gap={3}>
            {textInput('Name', name, setName, 'text', 'For example, Order updates')}
            {textInput('Address', address, setAddress, 'text', 'order-updates')}
            <VStack gap={2}>
              <Text color="secondary">Callers will use this URL</Text>
              <HStack align="center" wrap="wrap" gap={2}>
                <Text className="easy-create__url">{fullUrl}</Text>
                <Button
                  label="Copy URL"
                  variant="secondary"
                  isDisabled={!address.trim()}
                  onClick={() => void copyTextToClipboard(fullUrl)}
                />
              </HStack>
            </VStack>
            {select('How callers prove who they are', auth, setAuth, authOptions)}
            {auth === 'API_KEY' && (
              <>
                {textInput('Header name', authConfig.headerName || '', (value) =>
                  setAuthConfig({ ...authConfig, headerName: value })
                )}
                {textInput(
                  'Key',
                  authConfig.apiKey || '',
                  (value) => setAuthConfig({ ...authConfig, apiKey: value }),
                  'password'
                )}
              </>
            )}
            {auth === 'BEARER' &&
              textInput(
                'Token',
                authConfig.token || '',
                (value) => setAuthConfig({ ...authConfig, token: value }),
                'password'
              )}
            {auth === 'BASIC' && (
              <>
                {textInput('Username', authConfig.username || '', (value) =>
                  setAuthConfig({ ...authConfig, username: value })
                )}
                {textInput(
                  'Password',
                  authConfig.password || '',
                  (value) => setAuthConfig({ ...authConfig, password: value }),
                  'password'
                )}
              </>
            )}
            {auth === 'HMAC' && (
              <>
                {textInput(
                  'Shared secret',
                  authConfig.secret || '',
                  (value) => setAuthConfig({ ...authConfig, secret: value }),
                  'password'
                )}
                <Text color="secondary">Callers sign each request with this shared secret.</Text>
              </>
            )}
          </VStack>
        </Card>
      )}
      {step === 1 && (
        <Card padding={4}>
          <VStack gap={3}>
            {select('When a request arrives', action, (value) => setAction(value as 'HTTP' | 'COMMUNICATION'), [
              { value: 'HTTP', label: 'Forward it to another service' },
              { value: 'COMMUNICATION', label: 'Send a message' },
            ])}
            {action === 'HTTP' ? (
              <>
                {textInput('Service URL', targetUrl, setTargetUrl, 'url', 'https://api.example.com/events')}
                {select(
                  'Method',
                  method,
                  setMethod,
                  ['POST', 'PUT', 'PATCH', 'GET'].map((value) => ({ value, label: value }))
                )}
                <Text color="secondary">
                  Sign-in for the service: none. Configure other sign-in options in the full form.
                </Text>
              </>
            ) : (
              <>
                {select(
                  'Message channel',
                  channel,
                  (value) => {
                    setChannel(value);
                    setProvider(
                      value === 'EMAIL' ? 'SMTP' : value === 'SMS' ? 'MSG91' : value === 'WHATSAPP' ? 'META' : 'FCM'
                    );
                    setCommunicationValues({});
                  },
                  [
                    { value: 'EMAIL', label: 'Email' },
                    { value: 'SMS', label: 'Text message' },
                    { value: 'WHATSAPP', label: 'WhatsApp message' },
                    { value: 'PUSH', label: 'Push notification' },
                  ]
                )}
                {select(
                  'Provider',
                  provider,
                  setProvider,
                  channel === 'EMAIL'
                    ? [
                        { value: 'SMTP', label: 'SMTP' },
                        { value: 'ROUTED_EMAIL', label: 'Saved sender profile' },
                      ]
                    : channel === 'SMS'
                      ? [{ value: 'MSG91', label: 'MSG91' }]
                      : channel === 'WHATSAPP'
                        ? [{ value: 'META', label: 'Meta' }]
                        : [{ value: 'FCM', label: 'Firebase' }]
                )}
                {communicationFields.map(([key, label]) =>
                  textInput(
                    label,
                    communicationValues[key] || '',
                    (value) => setCommunicationValues({ ...communicationValues, [key]: value }),
                    ['password', 'accessToken', 'authKey', 'privateKey'].includes(key) ? 'password' : 'text'
                  )
                )}
              </>
            )}
          </VStack>
        </Card>
      )}
      {step === 2 && (
        <Card padding={4}>
          <VStack gap={3}>
            <TextArea label="Paste a sample request" rows={4} value={sampleText} onChange={setSampleText} />
            <VisualFieldMapper
              payload={payloadSample}
              definition={mapping}
              onChange={(definition) => setMapping(definition)}
              onWriteCode={() => message.info('Use the full form to write a custom transformation.')}
            />
            {action === 'HTTP' && (
              <>
                <CheckboxInput
                  label="Shape the answer back to the caller"
                  value={shapeResponse}
                  onChange={setShapeResponse}
                />
                {shapeResponse && (
                  <VisualFieldMapper
                    payload={{ status: 'ok', received: true }}
                    definition={responseMapping}
                    onChange={(definition) => setResponseMapping(definition)}
                    onWriteCode={() => message.info('Use the full form to write a custom transformation.')}
                  />
                )}
              </>
            )}
            <Text color="secondary">
              {readonly ? 'Read-only access: you can review setup, but cannot create or test.' : result}
            </Text>
            <Button
              label="Send a test"
              variant="secondary"
              isDisabled={readonly}
              onClick={() =>
                setResult(
                  `Save this integration before testing. Caller command:\ncurl -X POST '${fullUrl}' -H 'Authorization: Bearer <TOKEN>' -H 'Content-Type: application/json' -d '${JSON.stringify(payloadSample)}'`
                )
              }
            />
          </VStack>
        </Card>
      )}
      <HStack justify="between" align="center" className="easy-create__footer">
        <Button label="Back" variant="secondary" isDisabled={step === 0} onClick={back} />
        <HStack gap={2} align="center">
          <Button label="Cancel" variant="ghost" onClick={() => navigate('/inbound-integrations')} />
          {step < 2 ? (
            <Button label="Next" variant="primary" onClick={next} />
          ) : (
            <Button label="Create" variant="primary" isLoading={saving} isDisabled={readonly} onClick={create} />
          )}
        </HStack>
      </HStack>
    </VStack>
    </PageTemplate>
  );
}
