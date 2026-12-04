import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Input, Select, Space, message } from '@/components/common/LegacyAntdControls';
import { Alert } from 'antd';
import { Button } from '../../../components/common/LegacyButton';
import { Typography } from '@/components/common/LegacyTypography';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../app/auth-context';
import { useTenant } from '../../../app/tenant-context';
import { createInboundIntegration, getApiBaseUrl } from '../../../services/api';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { VisualFieldMapper } from '../../integrations/components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../../integrations/components/visual-mapper';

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
  const fullUrl = `${base}/${runtimePath}/${encodeURIComponent(address || '<address>')}?orgId=${encodeURIComponent(String(callerOrgId))}`;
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
  return (
    <main className="page-template" style={{ maxWidth: 980, margin: '0 auto', padding: 24 }}>
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <div>
          <Typography.Title level={2}>New inbound integration</Typography.Title>
          <Typography.Paragraph>
            Other systems call a URL we give you. We forward the request or send a message.
          </Typography.Paragraph>
          <Typography.Text>
            Step {step + 1} of 3 · {['What calls you', 'What happens next', 'Shape it'][step]}
          </Typography.Text>
          <Button type="link" onClick={fullForm}>
            Open the full form
          </Button>
        </div>
        {step === 0 && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <label>
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="For example, Order updates" />
            </label>
            <label>
              Address
              <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="order-updates" />
            </label>
            <Alert
              type="info"
              message="Callers will use this URL"
              description={
                <Space wrap>
                  <code>{fullUrl}</code>
                  <Button onClick={() => copyTextToClipboard(fullUrl)}>Copy URL</Button>
                </Space>
              }
            />
            <label>
              How callers prove who they are
              <Select value={auth} options={authOptions} onChange={setAuth} style={{ width: '100%' }} />
            </label>
            {auth === 'API_KEY' && (
              <>
                <label>
                  Header name
                  <Input
                    value={authConfig.headerName}
                    onChange={(e) => setAuthConfig({ ...authConfig, headerName: e.target.value })}
                  />
                </label>
                <label>
                  Key
                  <Input.Password
                    value={authConfig.apiKey || ''}
                    onChange={(e) => setAuthConfig({ ...authConfig, apiKey: e.target.value })}
                  />
                </label>
              </>
            )}
            {auth === 'BEARER' && (
              <label>
                Token
                <Input.Password
                  value={authConfig.token || ''}
                  onChange={(e) => setAuthConfig({ ...authConfig, token: e.target.value })}
                />
              </label>
            )}
            {auth === 'BASIC' && (
              <>
                <label>
                  Username
                  <Input
                    value={authConfig.username || ''}
                    onChange={(e) => setAuthConfig({ ...authConfig, username: e.target.value })}
                  />
                </label>
                <label>
                  Password
                  <Input.Password
                    value={authConfig.password || ''}
                    onChange={(e) => setAuthConfig({ ...authConfig, password: e.target.value })}
                  />
                </label>
              </>
            )}
            {auth === 'HMAC' && (
              <>
                <label>
                  Shared secret
                  <Input.Password
                    value={authConfig.secret || ''}
                    onChange={(e) => setAuthConfig({ ...authConfig, secret: e.target.value })}
                  />
                </label>
                <Alert type="info" message="Callers sign each request with this shared secret." />
              </>
            )}
          </Space>
        )}
        {step === 1 && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Select
              value={action}
              onChange={setAction}
              options={[
                { value: 'HTTP', label: 'Forward it to another service' },
                { value: 'COMMUNICATION', label: 'Send a message' },
              ]}
              style={{ width: '100%' }}
            />
            {action === 'HTTP' ? (
              <>
                <label>
                  Service URL
                  <Input
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder="https://api.example.com/events"
                  />
                </label>
                <label>
                  Method
                  <Select
                    value={method}
                    onChange={setMethod}
                    options={['POST', 'PUT', 'PATCH', 'GET'].map((x) => ({ value: x, label: x }))}
                  />
                </label>
                <Typography.Text>
                  Sign-in for the service: none. Configure other sign-in options in the full form.
                </Typography.Text>
              </>
            ) : (
              <>
                <label>
                  Message channel
                  <Select
                    value={channel}
                    onChange={(value) => {
                      setChannel(value);
                      setProvider(
                        value === 'EMAIL' ? 'SMTP' : value === 'SMS' ? 'MSG91' : value === 'WHATSAPP' ? 'META' : 'FCM'
                      );
                      setCommunicationValues({});
                    }}
                    options={[
                      { value: 'EMAIL', label: 'Email' },
                      { value: 'SMS', label: 'Text message' },
                      { value: 'WHATSAPP', label: 'WhatsApp message' },
                      { value: 'PUSH', label: 'Push notification' },
                    ]}
                  />
                </label>
                <label>
                  Provider
                  <Select
                    value={provider}
                    onChange={setProvider}
                    options={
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
                    }
                  />
                </label>
                {(provider === 'SMTP'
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
                        : [['defaultProfileKey', 'Sender profile key']]
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    {['password', 'accessToken', 'authKey', 'privateKey'].includes(key) ? (
                      <Input.Password
                        value={communicationValues[key] || ''}
                        onChange={(e) => setCommunicationValues({ ...communicationValues, [key]: e.target.value })}
                      />
                    ) : (
                      <Input
                        value={communicationValues[key] || ''}
                        onChange={(e) => setCommunicationValues({ ...communicationValues, [key]: e.target.value })}
                      />
                    )}
                  </label>
                ))}
              </>
            )}
          </Space>
        )}
        {step === 2 && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <label>
              Paste a sample request
              <Input.TextArea rows={4} value={sampleText} onChange={(e) => setSampleText(e.target.value)} />
            </label>
            <VisualFieldMapper
              payload={payloadSample}
              definition={mapping}
              onChange={(definition) => setMapping(definition)}
              onWriteCode={() => message.info('Use the full form to write a custom transformation.')}
            />
            {action === 'HTTP' && (
              <>
                <label>
                  <input type="checkbox" checked={shapeResponse} onChange={(e) => setShapeResponse(e.target.checked)} />{' '}
                  Shape the answer back to the caller
                </label>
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
            <Space wrap>
              <Button
                disabled={readonly}
                onClick={() =>
                  setResult(
                    `Save this integration before testing. Caller command:\ncurl -X POST '${fullUrl}' -H 'Authorization: Bearer <TOKEN>' -H 'Content-Type: application/json' -d '${JSON.stringify(payloadSample)}'`
                  )
                }
              >
                Send a test
              </Button>
              <Typography.Text>
                {readonly ? 'Read-only access: you can review setup, but cannot create or test.' : result}
              </Typography.Text>
            </Space>
          </Space>
        )}
        {step > 0 && <Button onClick={back}>Back</Button>}
        {step < 2 ? (
          <Button type="primary" onClick={next}>
            Continue
          </Button>
        ) : (
          <Button type="primary" loading={saving} disabled={readonly} onClick={create}>
            Create
          </Button>
        )}
        <Button type="link" onClick={() => navigate('/inbound-integrations')}>
          Cancel
        </Button>
      </Space>
    </main>
  );
}
