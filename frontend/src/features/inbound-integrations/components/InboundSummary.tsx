import './inbound-summary.css';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';

const authNames: Record<string, string> = {
  NONE: 'None',
  API_KEY: 'API key',
  BEARER: 'Bearer token',
  BASIC: 'Username and password',
  HMAC: 'Signed request',
  OAUTH1: 'OAuth 1.0',
  OAUTH2: 'OAuth 2.0',
  CUSTOM_HEADERS: 'Custom headers',
};
const channelNames: Record<string, string> = {
  EMAIL: 'Email',
  SMS: 'Text message',
  WHATSAPP: 'WhatsApp message',
  PUSH: 'Push notification',
};
const providerNames: Record<string, string> = {
  SMTP: 'SMTP',
  ROUTED_EMAIL: 'Saved sender profile',
  META: 'Meta WhatsApp',
  MSG91: 'MSG91',
  FCM: 'Firebase',
};
const formatSeconds = (ms: number) => {
  const seconds = ms / 1000;
  const label = Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
  return `${label} ${seconds === 1 ? 'second' : 'seconds'}`;
};
const configured = (value: unknown) => (value && Object.keys(value).length ? 'Set' : 'Not set');
const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

export function isEmailInbound(record: any): boolean {
  const firstAction = record?.actions?.[0];
  return (
    firstAction?.kind === 'COMMUNICATION' &&
    String(firstAction?.communicationConfig?.channel || '').toUpperCase() === 'EMAIL'
  );
}

export function inboundPurpose(record: any) {
  const channel = record.actions?.[0]?.communicationConfig?.channel;
  const messages: Record<string, string> = {
    EMAIL: 'an email',
    SMS: 'a text message',
    WHATSAPP: 'a WhatsApp message',
    PUSH: 'a push notification',
  };
  return record.actions?.length
    ? `Sends ${messages[channel] ?? 'a message'} when called.`
    : `Forwards requests to another service using ${record.httpMethod || 'POST'}.`;
}

// Only show known display fields. Headers, URLs, scripts and provider settings can all contain secrets.
export function InboundSummary({
  tab,
  record,
  url,
  copy,
}: {
  tab: string;
  record: any;
  url: string;
  copy: () => void;
}) {
  const action = record.actions?.[0];
  const config = action?.communicationConfig;
  const policy = record.requestPolicy;
  const rate = policy?.rateLimit ?? record.rateLimits;
  const rows: Record<string, [string, ReactNode][]> = {
    basic: [
      ['Name', record.name],
      ['What it does', inboundPurpose(record)],
      [
        'Caller URL',
        <div key="url" className="inbound-caller-url">
          <code>{url}</code>
          <Button size="sm" variant="secondary" label="Copy" onClick={copy} />
        </div>,
      ],
    ],
    http: action
      ? [
          ['Channel', channelNames[config?.channel] ?? config?.channel],
          ['Provider', providerNames[config?.provider] ?? config?.provider?.replaceAll('_', ' ')],
          [
            'Provider settings',
            configured(config?.smtp ?? config?.meta ?? config?.fcm ?? config?.msg91 ?? config?.senderRouting),
          ],
        ]
      : [
          ['Target URL', configured(record.targetUrl)],
          ['Method', record.httpMethod || 'POST'],
          ['Request format', record.contentType || 'application/json'],
          ['Timeout', formatSeconds(record.timeout ?? 10000)],
          ['Retries after a failure', record.retryCount ?? 3],
          ['Maximum file size', `${record.maxInboundFileSizeMb || 50} MB`],
          ['Pass response straight through', yesNo(record.streamResponse)],
          ['Custom headers', configured(record.customHeaders)],
        ],
    policy: [
      ['Rate limit', rate?.enabled ? `${rate.maxRequests} requests every ${rate.windowSeconds} seconds` : 'Off'],
      ['Allowed caller IP addresses', policy?.allowedIpCidrs?.join(', ') || 'Any'],
      ['Allowed websites (CORS)', policy?.allowedBrowserOrigins?.join(', ') || 'No restrictions set'],
    ],
    auth: [
      ['Caller sign-in', authNames[record.inboundAuthType] ?? 'Custom'],
      ['Caller credentials', configured(record.inboundAuthConfig)],
      ...(!action
        ? ([
            ['Destination sign-in', authNames[record.outgoingAuthType || 'NONE'] ?? 'Custom'],
            ['Destination credentials', configured(record.outgoingAuthConfig)],
          ] as [string, string][])
        : []),
    ],
    'request-transform': [['Request script', configured(record.requestTransformation?.script?.trim())]],
    'response-transform': [
      ['Response script', configured(record.responseTransformation?.script?.trim())],
      ['Pass response straight through', yesNo(record.streamResponse)],
    ],
    delivery: [
      ['Follow-up steps', action?.stages?.length ?? 0],
      ['Follow-up steps paused', yesNo(record.stagesPaused)],
      ['Send settings', configured(action?.send)],
    ],
  };
  return (
    <dl className="integration-tab-content inbound-summary">
      {rows[tab]?.map(([label, value]) => (
        <div key={label}>
          <dt>
            <Text color="secondary">{label}</Text>
          </dt>
          <dd>{value ?? 'Not set'}</dd>
        </div>
      ))}
    </dl>
  );
}

// Inbound has no duplicate endpoint. Seed Create from safe fields only and require a fresh address.
export function duplicateDefaults(record: any) {
  const config = record.actions?.[0]?.communicationConfig;
  return {
    name: `${record.name} (copy)`,
    type: '',
    actionType: config ? 'COMMUNICATION' : 'HTTP',
    inboundAuthType: record.inboundAuthType,
    outgoingAuthType: record.outgoingAuthType,
    httpMethod: record.httpMethod,
    contentType: record.contentType,
    timeout: record.timeout,
    retryCount: record.retryCount,
    maxInboundFileSizeMb: record.maxInboundFileSizeMb,
    streamResponse: record.streamResponse,
    ...(config && { communicationConfig: { channel: config.channel, provider: config.provider } }),
    requestPolicy: {
      rateLimit: record.requestPolicy?.rateLimit ?? record.rateLimits,
      allowedIpCidrsText: record.requestPolicy?.allowedIpCidrs?.join('\n') ?? '',
      allowedBrowserOriginsText: record.requestPolicy?.allowedBrowserOrigins?.join('\n') ?? '',
    },
  };
}
