import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { useAuth } from '../../../app/auth-context';
import { useTenant } from '../../../app/tenant-context';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../../utils/permissions';
import { createInboundIntegration, getApiBaseUrl } from '../../../services/api';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { VisualFieldMapper } from '../../integrations/components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../../integrations/components/visual-mapper';
import { NewIntegrationStepper, type StepDefinition } from '../../integrations/routes/newIntegration/NewIntegrationStepper';
import { SentencePreviewCard } from '../../integrations/routes/newIntegration/SentencePreviewCard';
import { buildInboundSentence } from '../../integrations/routes/newIntegration/sentenceBuilder';
import '../../integrations/routes/easy-create.css';

const sample = { event: 'order.created', orderId: 'ord-1042', total: 48.5 };
const authOptions = [
  { value: 'NONE', label: 'No sign-in' },
  { value: 'API_KEY', label: 'API key' },
  { value: 'BEARER', label: 'Bearer token' },
  { value: 'BASIC', label: 'Username and password' },
  { value: 'HMAC', label: 'HMAC signature' },
];

const STEPS: StepDefinition[] = [
  { title: 'What calls you', description: 'Choose the address and access method for incoming requests.' },
  { title: 'What happens next', description: 'Choose what happens when a request arrives.' },
  { title: 'Shape it', description: 'Map the request fields and review the response.' },
  { title: 'Review & create', description: 'Confirm the summary and create inactive.' },
];

export function InboundGuidedCreateRoute() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { orgId } = useTenant();
  const readonly =
    Boolean((user as any)?.isPortalSession) ||
    !hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE);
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
  const [errorMessage, setErrorMessage] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [infoMessage, setInfoMessage] = useState('');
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

  const liveSentence = useMemo(
    () =>
      buildInboundSentence({
        name,
        address,
        authType: auth,
        action,
        targetUrl,
        method,
        channel,
        mappingCount: mapping.rows.length,
        isActive: false,
      }),
    [name, address, auth, action, targetUrl, method, channel, mapping.rows.length]
  );

  const hasChanges = Boolean(
    name.trim() ||
      address.trim() ||
      targetUrl.trim() ||
      Object.values(authConfig).some(Boolean) ||
      Object.values(communicationValues).some(Boolean) ||
      mapping.rows.length > 0 ||
      responseMapping.rows.length > 0
  );

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const fullFormState = () => {
    const configKey =
      provider === 'SMTP' ? 'smtp' : provider === 'META' ? 'meta' : provider === 'MSG91' ? 'msg91' : 'fcm';
    const commConfig = Object.fromEntries(Object.entries(communicationValues).filter(([, value]) => value));
    if (provider === 'SMTP' && commConfig.port) commConfig.port = Number(commConfig.port) as any;
    return {
      name,
      type: address,
      inboundAuthType: auth,
      inboundAuthConfig:
        auth === 'NONE'
          ? {}
          : auth === 'API_KEY'
            ? { headerName: authConfig.headerName || 'x-api-key', apiKey: authConfig.apiKey || '' }
            : authConfig,
      actionType: action,
      targetUrl,
      httpMethod: method,
      requestTransformScript: mapping.rows.length ? mappingToScript(mapping.rows) : '',
      responseTransformScript: shapeResponse && responseMapping.rows.length ? mappingToScript(responseMapping.rows) : '',
      ...(action === 'COMMUNICATION'
        ? {
            communicationConfig: {
              channel,
              provider,
              ...(provider === 'ROUTED_EMAIL'
                ? { senderRouting: { enabled: true, defaultProfileKey: communicationValues.defaultProfileKey } }
                : { [configKey]: commConfig }),
            },
          }
        : {}),
    };
  };

  const fullForm = () =>
    navigate(`/inbound-integrations/new?fullForm=1${params.get('orgId') ? `&orgId=${params.get('orgId')}` : ''}`, {
      state: { duplicate: fullFormState() },
    });

  const buildCallerExample = () => {
    const exampleMethod = action === 'HTTP' ? method : 'POST';
    const parts: string[] = [`curl -X ${exampleMethod} '${fullUrl}'`];
    if (auth === 'API_KEY') {
      const headerName = (authConfig.headerName || 'x-api-key').trim() || 'x-api-key';
      parts.push(`-H '${headerName}: <API_KEY>'`);
    } else if (auth === 'BEARER') {
      parts.push(`-H 'X-API-Key: <GATEWAY_API_KEY>'`);
      parts.push(`-H 'Authorization: Bearer <TOKEN>'`);
    } else if (auth === 'BASIC') {
      parts.push(`-H 'X-API-Key: <GATEWAY_API_KEY>'`);
      parts.push(`-H 'Authorization: Basic <BASE64_USER_PASS>'`);
    } else if (auth === 'HMAC') {
      parts.push(`-H 'X-Integration-ID: <MESSAGE_ID>'`);
      parts.push(`-H 'X-Integration-Timestamp: <UNIX_TIMESTAMP>'`);
      parts.push(`-H 'X-Integration-Signature: <V1_HMAC_SIGNATURE>'`);
    }
    if (exampleMethod !== 'GET') {
      parts.push(`-H 'Content-Type: application/json'`);
      parts.push(`-d '${JSON.stringify(payloadSample)}'`);
    }
    return `Save this integration before testing. Caller command:\n${parts.join(' ')}`;
  };

  const validateStep = (targetStep: number): Record<string, string> => {
    const errs: Record<string, string> = {};
    if (targetStep === 0) {
      if (!name.trim()) errs.name = 'Enter a name.';
      if (!address.trim()) errs.address = 'Enter an address.';
      else if (!/^[a-z0-9-]+$/.test(address.trim())) errs.address = 'Use lowercase letters, numbers, and hyphens only.';
    } else if (targetStep === 1) {
      if (action === 'HTTP') {
        if (!targetUrl.trim() || !/^https?:\/\//i.test(targetUrl.trim())) {
          errs.targetUrl = 'Enter a valid http:// or https:// URL.';
        }
      } else {
        for (const [key, label] of communicationFields) {
          const val = (communicationValues[key] || '').trim();
          if (!val) errs[`comm.${key}`] = `Enter ${label.toLowerCase()}.`;
          else if (provider === 'SMTP' && key === 'port') {
            const portNum = Number(val);
            if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
              errs[`comm.${key}`] = 'Enter a port between 1 and 65535.';
            }
          } else if (provider === 'MSG91' && key === 'senderId' && val.length !== 6) {
            errs[`comm.${key}`] = 'Sender ID must be exactly 6 characters.';
          }
        }
      }
    }
    return errs;
  };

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
      isActive: false,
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
    setErrorMessage('');
    if (!name.trim() || !address.trim() || (action === 'HTTP' && !/^https?:\/\//i.test(targetUrl))) {
      setErrorMessage('Enter a name and address, and a valid destination URL.');
      return;
    }
    setSaving(true);
    try {
      const created = await createInboundIntegration(makePayload());
      await queryClient.invalidateQueries({ queryKey: ['inbound-integrations'] });
      const createdId = created?.id ?? created?.data?.id;
      if (createdId) navigate(`/inbound-integrations/${encodeURIComponent(String(createdId))}?created=1`);
      else navigate('/inbound-integrations');
    } catch (error: any) {
      setErrorMessage(error?.message || 'Could not create the integration.');
    } finally {
      setSaving(false);
    }
  };

  const next = () => {
    const errs = validateStep(step);
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setErrorMessage('');
    setStep((value) => Math.min(STEPS.length - 1, value + 1));
  };
  const back = () => {
    setFieldErrors({});
    setStep((value) => Math.max(0, value - 1));
  };
  const handleCancel = () => {
    if (hasChanges) setConfirmLeave(true);
    else navigate('/inbound-integrations');
  };
  const select = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    values: { value: string; label: string }[]
  ) => <Selector label={label} value={value} onChange={(nextVal) => nextVal && onChange(nextVal)} options={values} />;
  const textInput = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    type: 'text' | 'password' | 'url' = 'text',
    placeholder?: string,
    errorKey?: string
  ) => (
    <TextInput
      label={label}
      value={value}
      type={type}
      placeholder={placeholder}
      status={errorKey && fieldErrors[errorKey] ? { type: 'error', message: fieldErrors[errorKey] } : undefined}
      onChange={(nextValue) => {
        if (errorKey) clearFieldError(errorKey);
        onChange(nextValue);
      }}
    />
  );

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

  return (
    <PageTemplate
      title={STEPS[step].title}
      breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
      className="easy-create"
    >
      <VStack gap={4} padding={5}>
        <HStack justify="between" align="start" wrap="wrap" className="easy-create__header">
          <NewIntegrationStepper steps={STEPS} currentStep={step} onJumpToStep={setStep} />
          <Button label="Open the full form" variant="ghost" onClick={fullForm} />
        </HStack>

        <div className="easy-create__layout">
          <VStack gap={4}>
            {step === 0 && (
              <Card padding={4}>
                <VStack gap={3}>
                  {textInput('Name', name, setName, 'text', 'For example, Order updates', 'name')}
                  {textInput('Address', address, setAddress, 'text', 'order-updates', 'address')}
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
                      {textInput('Service URL', targetUrl, setTargetUrl, 'url', 'https://api.example.com/events', 'targetUrl')}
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
                          ['password', 'accessToken', 'authKey', 'privateKey'].includes(key) ? 'password' : 'text',
                          undefined,
                          `comm.${key}`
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
                    onWriteCode={() => setInfoMessage('Use the full form to write a custom transformation.')}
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
                          onWriteCode={() => setInfoMessage('Use the full form to write a custom transformation.')}
                        />
                      )}
                    </>
                  )}
                  {infoMessage && <Banner status="info" title={infoMessage} />}
                  <Text color="secondary">
                    {readonly ? 'Read-only access: you can review setup, but cannot create or test.' : result}
                  </Text>
                  <Button
                    label="Show caller example (no request sent)"
                    variant="secondary"
                    isDisabled={readonly}
                    onClick={() => setResult(buildCallerExample())}
                  />
                </VStack>
              </Card>
            )}

            {step === 3 && (
              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={3}>Review before creating</Heading>
                  <Text>{liveSentence}</Text>
                  <StatusBadge label="Created turned off" variant="neutral" size="small" />
                  <Text color="secondary">
                    Inbound integrations are created turned off so you can check your settings before callers send live requests.
                  </Text>
                </VStack>
              </Card>
            )}

            {errorMessage && <Banner status="error" title={errorMessage} />}

            <HStack justify="between" align="center" className="easy-create__footer">
              <Button label="Back" variant="secondary" isDisabled={step === 0} onClick={back} />
              <HStack gap={2} align="center">
                <Button label="Cancel" variant="ghost" onClick={handleCancel} />
                {step < STEPS.length - 1 ? (
                  <Button label="Next" variant="primary" onClick={next} />
                ) : (
                  <Button
                    label="Create"
                    variant="primary"
                    isLoading={saving}
                    isDisabled={readonly}
                    onClick={create}
                  />
                )}
              </HStack>
            </HStack>
          </VStack>

          <SentencePreviewCard
            sentence={liveSentence}
            draftStatus="unsaved"
            checkStatus="untested"
            defaultsNote="Created turned off · Safe defaults applied · Back never discards your work."
          />
        </div>
      </VStack>
      <ConfirmDialog
        isOpen={confirmLeave}
        title="Leave without creating?"
        description="Your entries will be lost."
        actionLabel="Leave"
        destructive
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => {
          setConfirmLeave(false);
          navigate('/inbound-integrations');
        }}
      />
    </PageTemplate>
  );
}
