const { log } = require('../logger');
const crypto = require('crypto');
const { requestFetchForOrg } = require('../services/destination-http-client');
const { assertSendingAllowed } = require('../services/sending-guard');
const { clearCachedToken, getToken, rememberToken, tokenExpiry, updateCachedToken } = require('./token-cache');

async function fetchWithTimeout(url, options, timeoutMs = 10000, orgId) {
  return requestFetchForOrg(url, { ...options, timeoutMs }, orgId);
}

/**
 * Extract value from object using dot notation path
 * e.g., "data.token" extracts obj.data.token
 */
function extractValueByPath(obj, path) {
  const parts = path.split('.');
  let current = obj;

  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = current[part];
    } else {
      return null;
    }
  }

  return current;
}

/**
 * Fetch OAuth2 token using client credentials flow
 * Returns token metadata for caching: { token, expiresAt, refreshToken }
 */
async function fetchOAuth2Token(authConfig) {
  assertSendingAllowed('OAuth token request');
  const { tokenUrl, tokenEndpoint, clientId, clientSecret, scope } = authConfig;

  // Support both 'tokenUrl' (from UI) and 'tokenEndpoint' (legacy)
  const endpoint = tokenUrl || tokenEndpoint;

  if (!endpoint || !clientId || !clientSecret) {
    throw new Error('OAuth2 requires tokenUrl, clientId, and clientSecret');
  }

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });

  if (scope) {
    body.append('scope', scope);
  }

  try {
    log('debug', 'Fetching new OAuth2 token', { endpoint, clientId });

    const response = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      },
      10000,
      authConfig.orgId
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`OAuth2 token endpoint returned ${response.status}: ${errorText}`);
    }

    const data = await response.json();

    if (!data.access_token) {
      log('error', 'OAuth2 response missing access_token', {
        responseKeys: Object.keys(data),
        endpoint,
      });
      throw new Error('OAuth2 token endpoint did not return access_token');
    }

    // Validate token is a string
    if (typeof data.access_token !== 'string') {
      throw new Error(`OAuth2 access_token is not a string: ${typeof data.access_token}`);
    }

    const expiresAt = tokenExpiry(data.expires_in, data.access_token);

    log('info', 'OAuth2 token fetched successfully', {
      endpoint,
      expiresAt: expiresAt.toISOString(),
    });

    // Return token metadata for caching
    return {
      token: data.access_token,
      expiresAt: expiresAt.toISOString(),
      refreshToken: data.refresh_token || null,
      cached: false,
    };
  } catch (err) {
    // Wrap network/fetch errors with more context
    if (err.name === 'AbortError' || err.code === 'ETIMEDOUT') {
      throw new Error(`OAuth2 token request timed out: ${endpoint}`);
    }
    if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED') {
      throw new Error(`Cannot connect to OAuth2 endpoint: ${endpoint}`);
    }
    throw err;
  }
}

/**
 * Generate OAuth 1.0a signature for request
 * Used by NetSuite, Twitter API, and other OAuth 1.0a services
 */
function generateOAuth1Signature(method, url, params, consumerSecret, tokenSecret) {
  // 1. Sort parameters alphabetically
  const sortedParams = Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&');

  // 2. Create signature base string
  const signatureBaseString = [method.toUpperCase(), encodeURIComponent(url), encodeURIComponent(sortedParams)].join(
    '&'
  );

  // 3. Create signing key
  const signingKey = `${encodeURIComponent(consumerSecret)}&${encodeURIComponent(tokenSecret || '')}`;

  // 4. Generate HMAC-SHA256 signature
  const signature = crypto.createHmac('sha256', signingKey).update(signatureBaseString).digest('base64');

  return signature;
}

/**
 * Build OAuth 1.0a Authorization header
 * Supports NetSuite RESTlet authentication and other OAuth 1.0a APIs
 */
function buildOAuth1AuthHeader(method, url, authConfig, additionalParams = {}) {
  const { consumerKey, consumerSecret, token, tokenSecret, realm, signatureMethod = 'HMAC-SHA256' } = authConfig;

  if (!consumerKey || !consumerSecret || !token || !tokenSecret) {
    throw new Error('OAUTH1 requires consumerKey, consumerSecret, token, and tokenSecret');
  }

  // Generate OAuth parameters
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(16).toString('hex');

  // Parse URL to separate base URL and query parameters
  const urlObj = new URL(url);
  const baseUrl = `${urlObj.protocol}//${urlObj.host}${urlObj.pathname}`;

  // Combine OAuth params with query params for signature
  const allParams = {
    oauth_consumer_key: consumerKey,
    oauth_token: token,
    oauth_signature_method: signatureMethod,
    oauth_timestamp: timestamp,
    oauth_nonce: nonce,
    oauth_version: '1.0',
    ...additionalParams,
  };

  // Add query parameters to signature calculation
  urlObj.searchParams.forEach((value, key) => {
    allParams[key] = value;
  });

  // Generate signature
  const signature = generateOAuth1Signature(method, baseUrl, allParams, consumerSecret, tokenSecret);

  // Build Authorization header (only OAuth params, not query params)
  const oauthParams = {
    oauth_consumer_key: consumerKey,
    oauth_token: token,
    oauth_signature_method: signatureMethod,
    oauth_timestamp: timestamp,
    oauth_nonce: nonce,
    oauth_version: '1.0',
    oauth_signature: signature,
  };

  // Add realm if provided (NetSuite requires this)
  let authHeader = 'OAuth ';
  if (realm) {
    authHeader += `realm="${encodeURIComponent(realm)}",`;
  }

  authHeader += Object.keys(oauthParams)
    .map((key) => `${encodeURIComponent(key)}="${encodeURIComponent(oauthParams[key])}"`)
    .join(',');

  return authHeader;
}

/**
 * Fetch custom token with configurable endpoint and body
 * Returns token metadata for caching: { token, expiresAt }
 */
function addConfiguredHeaders(headers, configured, authType) {
  if (!configured || typeof configured !== 'object') throw new Error(`${authType} auth requires headers object`);
  for (const [key, value] of Object.entries(configured)) {
    if (!key) throw new Error(`${authType}: all header names must be non-empty strings`);
    if (value === undefined || value === null) throw new Error(`${authType}: header "${key}" has undefined/null value`);
    headers[key] = String(value);
  }
}

/** The address and headers of a custom sign-in, with any configured fields. */
function tokenRequestParts(endpoint, extraHeaders, extraQuery) {
  const fields = (value, name) => {
    if (value == null) return [];
    if (typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([key, entry]) => !key || typeof entry !== 'string')) {
      throw new Error(`${name} must be an object of names and text values`);
    }
    return Object.entries(value);
  };
  const headerFields = fields(extraHeaders, 'tokenRequestHeaders');
  const queryFields = fields(extraQuery, 'tokenRequestQuery');
  const headers = { 'Content-Type': 'application/json' };
  if (!headerFields.length && !queryFields.length) return { url: endpoint, headers, configured: false };
  const url = new URL(endpoint);
  if (url.protocol !== 'https:') throw new Error('Custom sign-in headers or query fields require HTTPS');
  queryFields.forEach(([name, value]) => url.searchParams.set(name, value));
  headerFields.forEach(([name, value]) => { headers[name.toLowerCase() === 'content-type' ? 'Content-Type' : name.toLowerCase()] = value; });
  return { url: url.href, headers, configured: true };
}

async function fetchCustomToken(authConfig) {
  const {
    tokenEndpoint, tokenRequestMethod, tokenRequestBody, tokenRequestHeaders, tokenRequestQuery,
    tokenSuccessValue, tokenResponsePath, tokenExpiresInPath,
  } = authConfig;
  // Session sign-in: the endpoint only confirms the caller; no token comes back to send on.
  const sessionOnly = authConfig.tokenMode === 'session';

  if (!tokenEndpoint) {
    throw new Error('CUSTOM auth requires tokenEndpoint');
  }

  const method = (tokenRequestMethod || 'POST').toUpperCase();
  const { url: tokenUrl, headers: requestHeaders, configured } = tokenRequestParts(tokenEndpoint, tokenRequestHeaders, tokenRequestQuery);

  // Handle requestBody - can be string (JSON) or object
  let requestBody = tokenRequestBody || {};
  if (typeof requestBody === 'string') {
    try {
      requestBody = JSON.parse(requestBody);
    } catch (err) {
      throw new Error(`Invalid JSON in tokenRequestBody: ${err.message}`);
    }
  }

  // Validate requestBody is an object
  if (typeof requestBody !== 'object' || requestBody === null) {
    throw new Error('tokenRequestBody must be a JSON object');
  }

  try {
    log('debug', 'Fetching new custom token', { tokenEndpoint });

    const response = await fetchWithTimeout(
      tokenUrl,
      {
        method,
        headers: requestHeaders,
        // Configured sign-in values must never follow a redirect to another address.
        ...(configured ? { redirect: 'error' } : {}),
        body: method !== 'GET' ? JSON.stringify(requestBody) : undefined,
      },
      10000,
      authConfig.orgId
    );

    if (!response.ok) {
      // A sign-in sent as configured fields can be echoed back, so its answer is not quoted.
      const errorText = configured ? '' : `: ${await response.text()}`;
      throw new Error(`Custom token endpoint returned ${response.status}${errorText}`);
    }

    const data = await response.json();

    // Extract token from response using path (e.g., "data.token" or "access_token")
    const tokenPath = tokenResponsePath || 'access_token';
    const token = extractValueByPath(data, tokenPath);
    if (sessionOnly) {
      if (tokenSuccessValue == null || token == null || String(token) !== String(tokenSuccessValue)) {
        throw new Error('Custom session endpoint did not confirm authentication');
      }
      return null;
    }

    if (!token) {
      log('error', 'Failed to extract token from response', {
        tokenPath,
        // Names only: the reply may hold secrets.
        responseKeys: Object.keys(data),
      });
      throw new Error(`Could not extract token from response using path: ${tokenPath}`);
    }

    // Validate token is a string
    if (typeof token !== 'string') {
      throw new Error(`Extracted token is not a string: ${typeof token}`);
    }

    const expiresAt = tokenExpiry(tokenExpiresInPath ? extractValueByPath(data, tokenExpiresInPath) : null, token);

    log('info', 'Custom token fetched successfully', {
      tokenEndpoint,
      expiresAt: expiresAt.toISOString(),
    });

    // Return token metadata for caching
    return {
      token,
      expiresAt: expiresAt.toISOString(),
      cached: false,
    };
  } catch (err) {
    // Query fields hold credentials, so neither the address nor the cause is repeated.
    if (tokenRequestQuery) throw new Error('Custom session or token authentication failed');
    // Wrap network/fetch errors with more context
    if (err.name === 'AbortError' || err.code === 'ETIMEDOUT') {
      throw new Error(`Token endpoint request timed out: ${tokenEndpoint}`);
    }
    if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED') {
      throw new Error(`Cannot connect to token endpoint: ${tokenEndpoint}`);
    }
    throw err;
  }
}

/**
 * Build authentication headers based on integration auth configuration
 * Supports: NONE, API_KEY, BASIC, BEARER, OAUTH1, OAUTH2, CUSTOM, CUSTOM_HEADERS
 * freshToken: request a new OAUTH2/CUSTOM token even if a cached one looks valid (tests, or after a 401)
 */
async function buildAuthHeaders(integration, method = 'POST', targetUrl = null, { freshToken = false } = {}) {
  const headers = {};
  const authType = integration.outgoingAuthType || 'NONE';
  const authConfig = { ...(integration.outgoingAuthConfig || {}), orgId: integration.orgId };

  switch (authType) {
    case 'NONE':
      // No authentication
      break;

    case 'API_KEY':
      // Add API key to custom header
      if (!authConfig.headerName || !authConfig.apiKey) {
        throw new Error('API_KEY auth requires headerName and apiKey');
      }
      headers[authConfig.headerName] = authConfig.apiKey;
      break;

    case 'BASIC': {
      // Basic authentication with username:password
      if (!authConfig.username || !authConfig.password) {
        throw new Error('BASIC auth requires username and password');
      }
      const credentials = Buffer.from(`${authConfig.username}:${authConfig.password}`).toString('base64');
      headers.Authorization = `Basic ${credentials}`;
      break;
    }

    case 'BEARER':
      // Bearer token authentication
      if (!authConfig.token) {
        throw new Error('BEARER auth requires token');
      }
      headers.Authorization = `Bearer ${authConfig.token}`;
      break;

    case 'OAUTH1':
      // OAuth 1.0a (for NetSuite, Twitter API, etc.)
      try {
        const url = targetUrl || integration.targetUrl;
        if (!url) {
          throw new Error('OAUTH1 requires targetUrl');
        }
        const httpMethod = method || integration.httpMethod || 'POST';
        headers.Authorization = buildOAuth1AuthHeader(httpMethod, url, authConfig);
      } catch (err) {
        throw new Error(`OAuth1 auth failed: ${err.message}`);
      }
      break;

    case 'OAUTH2':
      // OAuth2 client credentials flow with token caching
      try {
        const tokenRequest = { integration, authConfig, authType, fetchToken: fetchOAuth2Token };
        const tokenData = await getToken({ ...tokenRequest, fresh: freshToken });
        headers.Authorization = `Bearer ${tokenData.token}`;
        rememberToken(headers, tokenData, tokenRequest);
      } catch (err) {
        throw new Error(`OAuth2 token fetch failed: ${err.message}`);
      }
      break;

    case 'CUSTOM':
      // Custom token endpoint with configurable body and token caching
      try {
        // Fixed headers the destination wants on every call, next to the token or session.
        if (authConfig.headers) addConfiguredHeaders(headers, authConfig.headers, 'CUSTOM');
        if (authConfig.tokenMode === 'session') {
          await fetchCustomToken(authConfig);
          break;
        }
        const tokenRequest = { integration, authConfig, authType, fetchToken: fetchCustomToken };
        const tokenData = await getToken({ ...tokenRequest, fresh: freshToken });
        // Apply token to configured header or default to Authorization
        const headerName = authConfig.tokenHeaderName || 'Authorization';
        // Use explicit check: empty string '' means no prefix (e.g. PartnerHub sends raw token).
        // Fall back to 'Bearer' only when the field is absent (undefined/null).
        const headerPrefix = authConfig.tokenHeaderPrefix != null ? authConfig.tokenHeaderPrefix : 'Bearer';
        headers[headerName] = headerPrefix ? `${headerPrefix} ${tokenData.token}` : tokenData.token;
        rememberToken(headers, tokenData, tokenRequest);
      } catch (err) {
        throw new Error(`Custom token fetch failed: ${err.message}`);
      }
      break;

    case 'CUSTOM_HEADERS':
      // Multiple custom headers (e.g., for CleverTap, custom APIs)
      addConfiguredHeaders(headers, authConfig.headers, 'CUSTOM_HEADERS');
      if (authConfig.dynamicHeaders) {
        const dynamic = authConfig.dynamicHeaders;
        if (!dynamic.key || !dynamic.salt) {
          throw new Error('CUSTOM_HEADERS dynamicHeaders requires key and salt');
        }
        const randomByteCount = Math.max(8, Number(dynamic.randomByteCount) || 16);
        const timestamp = Math.floor(Date.now() / 1000);
        const randomIdentifier = crypto.randomBytes(randomByteCount).toString('hex');
        const separator = dynamic.nonceSeparator !== undefined ? String(dynamic.nonceSeparator) : '|';
        const nonce = `${timestamp}${separator}${randomIdentifier}`;
        const template = dynamic.signatureInput || '{{key}}|{{nonce}}|{{salt}}';
        const signatureInput = String(template)
          .replace(/\{\{key\}\}/g, String(dynamic.key))
          .replace(/\{\{nonce\}\}/g, nonce)
          .replace(/\{\{salt\}\}/g, String(dynamic.salt));
        const algorithm = String(dynamic.algorithm || 'sha512').toLowerCase();
        const digest = String(dynamic.digest || 'hex');
        const signature = crypto.createHash(algorithm).update(signatureInput, 'utf8').digest(digest);
        headers[dynamic.keyHeader || 'key'] = String(dynamic.key);
        headers[dynamic.nonceHeader || 'nonce'] = nonce;
        headers[dynamic.signatureHeader || 'signature'] = signature;
      }
      break;

    default:
      log('warn', 'Unknown auth type, using no authentication', { authType });
  }

  return headers;
}

module.exports = {
  buildAuthHeaders,
  fetchOAuth2Token,
  fetchCustomToken,
  extractValueByPath,
  updateCachedToken,
  clearCachedToken,
};
