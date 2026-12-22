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
const configured = (value: unknown) => (value && Object.keys(value).length ? 'Set' : 'Not set');
const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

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
          ['Channel', config?.channel],
          ['Provider', config?.provider?.replaceAll('_', ' ')],
          [
            'Provider settings',
            configured(config?.smtp ?? config?.meta ?? config?.fcm ?? config?.msg91 ?? config?.senderRouting),
          ],
        ]
      : [
          ['Target URL', configured(record.targetUrl)],
          ['Method', record.httpMethod || 'POST'],
          ['Content type', record.contentType || 'application/json'],
          ['Timeout', `${record.timeout ?? 10000} ms`],
          ['Retries', record.retryCount ?? 3],
          ['Maximum file size', `${record.maxInboundFileSizeMb || 50} MB`],
          ['Stream response', yesNo(record.streamResponse)],
          ['Custom headers', configured(record.customHeaders)],
        ],
    policy: [
      ['Rate limit', rate?.enabled ? `${rate.maxRequests} requests every ${rate.windowSeconds} seconds` : 'Off'],
      ['Allowed IP ranges', policy?.allowedIpCidrs?.join(', ') || 'Any'],
      ['Allowed browser origins', policy?.allowedBrowserOrigins?.join(', ') || 'No restrictions set'],
    ],
    auth: [
      ['Caller authentication', authNames[record.inboundAuthType] ?? 'Custom'],
      ['Caller credentials', configured(record.inboundAuthConfig)],
      ...(!action
        ? ([
            ['Service authentication', authNames[record.outgoingAuthType || 'NONE'] ?? 'Custom'],
            ['Service credentials', configured(record.outgoingAuthConfig)],
          ] as [string, string][])
        : []),
    ],
    'request-transform': [['Request script', configured(record.requestTransformation?.script?.trim())]],
    'response-transform': [
      ['Response script', configured(record.responseTransformation?.script?.trim())],
      ['Stream response', yesNo(record.streamResponse)],
    ],
    delivery: [
      ['Stages', action?.stages?.length ?? 0],
      ['Stages paused', yesNo(record.stagesPaused)],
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
