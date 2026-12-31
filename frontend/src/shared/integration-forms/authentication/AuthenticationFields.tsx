import { Row, Col, Form, Input, Select, Space } from "@/components/common/controls";
import { SECRET_MASK } from '../../../utils/credentials';
import { HelpPopover } from './OAuth2Help';
import type { AuthenticationFieldsProps } from '../types';
import { Button } from '../../../components/common/LegacyButton';

const spacingToNumber = (value: any): number => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return parseInt(value, 10) || 0;
  return 0;
};

/**
 * OAuth2 Requirements Help Content
 */
const OAuth2RequirementsHelp = () => (
  <div>
    <p className="console-margin-bottom-2">
      <strong>Token endpoint must support:</strong>
    </p>
    <ul className="console-indent-5-margin-bottom-2">
      <li>POST requests with client_credentials grant</li>
      <li>Content-Type: application/x-www-form-urlencoded</li>
      <li>Response with access_token field</li>
    </ul>
    <p className="console-margin-bottom-none">Tokens are cached and automatically refreshed when expired.</p>
  </div>
);

/**
 * AuthenticationFields - Generic authentication configuration component
 *
 * Supports all authentication types: NONE, API_KEY, BASIC, BEARER, OAUTH1, OAUTH2, CUSTOM, CUSTOM_HEADERS
 * Can be used across outbound integrations, inbound integrations, and scheduled jobs.
 *
 * Enterprise-focused design: NO explanatory alerts for auth types.
 * Users selecting OAuth, Bearer, etc. already know what these mean.
 * Only provides help for complex OAuth2 token endpoint requirements.
 */
export const AuthenticationFields = ({
  form,
  uiConfig,
  selectedAuthType,
  fieldPrefix,
  mode,
  spacing,
  authTypeFieldName = 'outgoingAuthType',
  secretLabel,
}: AuthenticationFieldsProps) => {
  const secure = (label: string) => (secretLabel ? secretLabel(label) : label);
  // Context-aware labels
  const getLabel = (baseLabel: string) => {
    if (mode === 'inbound') {
      return baseLabel.replace('Authentication', 'Inbound Authentication');
    }
    return baseLabel;
  };

  const authOptions = (() => {
    const options = Array.isArray(uiConfig?.authTypes) ? [...uiConfig.authTypes] : [];
    if (mode !== 'inbound') return options;
    if (options.some((option: any) => option?.value === 'HMAC')) return options;
    return [...options, { value: 'HMAC', label: 'HMAC Signature' }];
  })();

  return (
    <Row gutter={[spacingToNumber(spacing[4]), 0]}>
      <Col xs={24}>
        <Form.Item name={authTypeFieldName} label={getLabel('Authentication Type')} rules={[{ required: true }]}>
          <Select options={authOptions} />
        </Form.Item>
      </Col>

      {/* API_KEY fields */}
      {selectedAuthType === 'API_KEY' && (
        <>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'headerName']}
              label="Header Name"
              rules={[{ required: true, message: 'Header name is required for API Key auth' }]}
            >
              <Input placeholder="e.g., X-API-Key" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'apiKey']}
              label={secure('API Key')}
              rules={[{ required: true, message: 'API Key is required' }]}
            >
              <Input.Password placeholder="Enter your API key" />
            </Form.Item>
          </Col>
        </>
      )}

      {/* BASIC auth fields */}
      {selectedAuthType === 'BASIC' && (
        <>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'username']}
              label="Username"
              rules={[{ required: true, message: 'Username is required for Basic auth' }]}
            >
              <Input placeholder="Enter username" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'password']}
              label={secure('Password')}
              rules={[{ required: true, message: 'Password is required' }]}
            >
              <Input.Password placeholder="Enter password" />
            </Form.Item>
          </Col>
        </>
      )}

      {/* BEARER token field */}
      {selectedAuthType === 'BEARER' && (
        <Col xs={24}>
          <Form.Item
            name={[...fieldPrefix, 'token']}
            label={secure('Bearer Token')}
            rules={[{ required: true, message: 'Token is required for Bearer auth' }]}
          >
            <Input.Password placeholder="Enter bearer token" />
          </Form.Item>
        </Col>
      )}

      {selectedAuthType === 'HMAC' && (
        <>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'scheme']}
              label="Signature Format"
              extra="Stripe signs requests with a single Stripe-Signature header."
            >
              <Select
                allowClear
                placeholder="Standard webhooks (ID, timestamp and signature headers)"
                options={[{ value: 'STRIPE', label: 'Stripe (Stripe-Signature header)' }]}
              />
            </Form.Item>
          </Col>
          <Col xs={24}>
            <Form.Item
              name={[...fieldPrefix, 'secret']}
              label={secure('HMAC Secret')}
              rules={[{ required: true, message: 'HMAC secret is required' }]}
            >
              <Input.Password placeholder="Enter shared signing secret" />
            </Form.Item>
          </Col>
          {/* Stripe uses one Stripe-Signature header, so these do not apply. */}
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) =>
              getFieldValue([...fieldPrefix, 'scheme']) === 'STRIPE' ? null : (
                <>
                  <Col xs={24} md={8}>
                    <Form.Item name={[...fieldPrefix, 'signatureHeader']} label="Signature Header">
                      <Input placeholder="X-Integration-Signature" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={8}>
                    <Form.Item name={[...fieldPrefix, 'timestampHeader']} label="Timestamp Header">
                      <Input placeholder="X-Integration-Timestamp" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={8}>
                    <Form.Item name={[...fieldPrefix, 'messageIdHeader']} label="Message ID Header">
                      <Input placeholder="X-Integration-ID" />
                    </Form.Item>
                  </Col>
                </>
              )
            }
          </Form.Item>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'toleranceSeconds']}
              label="Replay Tolerance (seconds)"
              tooltip="Reject requests whose timestamp is older than this window"
              initialValue={300}
              rules={[
                {
                  validator: (_, value) => {
                    if (value === undefined || value === null || value === '') return Promise.resolve();
                    const numericValue = Number(value);
                    if (Number.isFinite(numericValue) && numericValue >= 0) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('Tolerance must be a non-negative number'));
                  },
                },
              ]}
            >
              <Input type="number" min={0} placeholder="300" />
            </Form.Item>
          </Col>
        </>
      )}

      {/* OAUTH1 fields - For NetSuite, Twitter API, etc. */}
      {selectedAuthType === 'OAUTH1' && (
        <>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'consumerKey']}
              label={secure('Consumer Key')}
              rules={[{ required: true, message: 'Consumer Key is required for OAuth 1.0a' }]}
            >
              <Input.Password placeholder="Enter consumer key" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'consumerSecret']}
              label={secure('Consumer Secret')}
              rules={[{ required: true, message: 'Consumer Secret is required' }]}
            >
              <Input.Password placeholder="Enter consumer secret" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'token']}
              label={secure('Access Token')}
              rules={[{ required: true, message: 'Access Token is required' }]}
            >
              <Input.Password placeholder="Enter access token" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'tokenSecret']}
              label={secure('Token Secret')}
              rules={[{ required: true, message: 'Token Secret is required' }]}
            >
              <Input.Password placeholder="Enter token secret" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'realm']}
              label="Realm (optional)"
              tooltip="Required for NetSuite (e.g., 5688780)"
            >
              <Input placeholder="e.g., 5688780" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name={[...fieldPrefix, 'signatureMethod']} label="Signature Method" initialValue="HMAC-SHA256">
              <Select
                options={[
                  { value: 'HMAC-SHA256', label: 'HMAC-SHA256' },
                  { value: 'HMAC-SHA1', label: 'HMAC-SHA1' },
                ]}
              />
            </Form.Item>
          </Col>
        </>
      )}

      {/* OAUTH2 fields */}
      {selectedAuthType === 'OAUTH2' && (
        <>
          <Col xs={24}>
            <Form.Item
              name={[...fieldPrefix, 'tokenUrl']}
              label={
                <Space size={4}>
                  Token URL
                  <HelpPopover title="OAuth2 Requirements" content={<OAuth2RequirementsHelp />} />
                </Space>
              }
              rules={[{ required: true, message: 'Token URL is required for OAuth2' }]}
            >
              <Input placeholder="https://auth.example.com/oauth/token" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'clientId']}
              label="Client ID"
              rules={[{ required: true, message: 'Client ID is required' }]}
            >
              <Input placeholder="Enter client ID" />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item
              name={[...fieldPrefix, 'clientSecret']}
              label={secure('Client Secret')}
              rules={[{ required: true, message: 'Client Secret is required' }]}
            >
              <Input.Password placeholder="Enter client secret" />
            </Form.Item>
          </Col>
          <Col xs={24}>
            <Form.Item name={[...fieldPrefix, 'scope']} label="Scope (optional)">
              <Input placeholder="e.g., read write" />
            </Form.Item>
          </Col>
        </>
      )}

      {/* CUSTOM token auth fields */}
      {selectedAuthType === 'CUSTOM' && (
        <>
          <Col xs={24}>
            <Form.Item
              name={[...fieldPrefix, 'tokenEndpoint']}
              label="Token Endpoint URL"
              rules={[{ required: true, message: 'Token endpoint is required' }]}
            >
              <Input placeholder="https://api.example.com/auth/login" />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item name={[...fieldPrefix, 'tokenRequestMethod']} label="Request Method" initialValue="POST">
              <Select
                options={[
                  { value: 'POST', label: 'POST' },
                  { value: 'GET', label: 'GET' },
                ]}
              />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item
              name={[...fieldPrefix, 'tokenResponsePath']}
              label="Token Path in Response"
              tooltip="e.g., 'access_token' or 'data.token'"
            >
              <Input placeholder="access_token" />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item
              name={[...fieldPrefix, 'tokenHeaderName']}
              label="Token Header Name"
              tooltip="Default: Authorization"
            >
              <Input placeholder="Authorization" />
            </Form.Item>
          </Col>
          <Col xs={24} md={8}>
            <Form.Item
              name={[...fieldPrefix, 'tokenHeaderPrefix']}
              label="Token Header Prefix"
              tooltip="Prefix before the token value. Use 'Bearer' for standard APIs, or leave empty if the token is sent without a prefix (e.g. PartnerHub sends Authorization: <token> directly)."
            >
              <Input placeholder="Bearer (leave empty for no prefix)" />
            </Form.Item>
          </Col>
          <Col xs={24}>
            <Form.Item
              name={[...fieldPrefix, 'tokenRequestBody']}
              label="Request Body (JSON)"
              tooltip="JSON with credentials"
              rules={[
                { required: true, message: 'Request body is required' },
                {
                  validator: (_, value) => {
                    // The hidden form of a saved body: the server puts the stored one back.
                    if (!value || value === SECRET_MASK) return Promise.resolve();
                    try {
                      JSON.parse(value);
                      return Promise.resolve();
                    } catch {
                      return Promise.reject(new Error('Must be valid JSON'));
                    }
                  },
                },
              ]}
            >
              <Input.TextArea
                placeholder={'{\n  "username": "your-username",\n  "password": "your-password"\n}'}
                rows={4}
              />
            </Form.Item>
          </Col>
        </>
      )}

      {/* CUSTOM_HEADERS */}
      {selectedAuthType === 'CUSTOM_HEADERS' && (
        <Col xs={24}>
          <Form.List name={[...fieldPrefix, 'headers']}>
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name, ...restField }) => (
                  <Row
                    key={key}
                    gutter={[spacingToNumber(spacing[2]), 0]}
                    className="console-margin-bottom-2"
                  >
                    <Col xs={24} md={10}>
                      <Form.Item
                        {...restField}
                        name={[name, 'key']}
                        rules={[{ required: true, message: 'Header name is required' }]}
                      >
                        <Input placeholder="Header Name (e.g., X-CleverTap-Account-Id)" />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={12}>
                      <Form.Item
                        {...restField}
                        name={[name, 'value']}
                        rules={[{ required: true, message: 'Header value is required' }]}
                      >
                        <Input.Password placeholder="Header Value" />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={2}>
                      <Button type="text" danger onClick={() => remove(name)} className="console-width-full">
                        Remove
                      </Button>
                    </Col>
                  </Row>
                ))}
                <Button
                  type="dashed"
                  onClick={() => add()}
                  block
                  style={{ marginTop: fields.length > 0 ? spacingToNumber(spacing[2]) : 0 }}
                >
                  + Add Header
                </Button>
              </>
            )}
          </Form.List>
        </Col>
      )}

      {/* NONE - No fields required */}
    </Row>
  );
};
