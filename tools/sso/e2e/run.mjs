import { chromium } from 'playwright';

const appUrl = process.env.SSO_E2E_APP_URL || 'http://frontend';
const apiUrl = process.env.SSO_E2E_API_URL || 'http://backend:3545/api/v1';
const setupCode = process.env.SSO_E2E_SETUP_CODE || 'local-sso-e2e-setup-code';
const providerIssuer = process.env.SSO_E2E_ISSUER || 'http://keycloak:8080/realms/icp-e2e';
const testPassword = 'Local-E2E-Password-2026!';

async function request(path, options = {}) {
  const response = await fetch(`${apiUrl}${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${path} failed (${response.status}): ${JSON.stringify(body)}`);
  return body;
}

const status = await request('/setup/status');
if (status.needsSetup) {
  const initial = await request('/setup/admin', { method: 'POST', body: JSON.stringify({ name: 'Test Administrator', email: 'admin@example.test', password: testPassword, setupCode }) });
  const headers = { Authorization: `Bearer ${initial.accessToken}` };
  const org = await request('/setup/organization', { method: 'POST', headers, body: JSON.stringify({ name: 'Test Organization' }) });
  await request('/users', { method: 'POST', headers, body: JSON.stringify({ name: 'Existing Account', email: 'existing@example.test', password: testPassword, role: 'ORG_USER', orgId: org.org.orgId }) });
  await request('/admin/instance-settings/providers', { method: 'POST', headers, body: JSON.stringify({
    type: 'oidc', label: 'Continue with Keycloak', issuerUrl: providerIssuer, clientId: 'icp-sso-e2e', clientSecret: 'local-e2e-client-secret',
    allowedDomains: ['example.test', 'join.example.test'], enabled: true, order: 0,
    autoJoinRules: [{ id: 'join-rule', domain: 'join.example.test', orgId: org.org.orgId, role: 'ORG_ADMIN' }],
  }) });
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
async function signInAs(username) {
  await page.goto(`${appUrl}/login`);
  await page.getByRole('button', { name: 'Continue with Keycloak' }).click();
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(testPassword);
  await page.getByRole('button', { name: 'Sign In' }).click();
}

try {
  await signInAs('existing-user');
  await page.waitForURL(/\/dashboard/);
  if (!await page.evaluate(() => localStorage.getItem('integration_gateway_token'))) throw new Error('Existing user did not receive an application session');

  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.context().clearCookies();
  await signInAs('new-user');
  await page.waitForURL(/\/dashboard/);
  if (!await page.evaluate(() => localStorage.getItem('integration_gateway_token'))) throw new Error('Auto-joined user did not receive an application session');

  const adminPage = await browser.newPage();
  const login = await request('/auth/login', { method: 'POST', body: JSON.stringify({ email: 'admin@example.test', password: testPassword }) });
  const headers = { Authorization: `Bearer ${login.accessToken}` };
  const listing = await request('/admin/instance-settings/providers', { headers });
  const provider = listing.providers.find((item) => item.label === 'Continue with Keycloak');
  if (!provider) throw new Error('Configured Keycloak provider is missing');
  await request(`/admin/instance-settings/providers/${provider.id}`, { method: 'PUT', headers, body: JSON.stringify({ ...provider, allowedDomains: ['example.test'] }) });

  await adminPage.goto(`${appUrl}/login`);
  await adminPage.getByRole('button', { name: 'Continue with Keycloak' }).click();
  await adminPage.locator('#username').fill('new-user');
  await adminPage.locator('#password').fill(testPassword);
  await adminPage.getByRole('button', { name: 'Sign In' }).click();
  await adminPage.waitForURL(/sso_error=domain_not_allowed/);
  await adminPage.getByText('This email domain is not allowed.').waitFor({ state: 'visible', timeout: 10000 });
  const domainDeniedText = await adminPage.locator('body').innerText();
  if (!domainDeniedText.includes('This email domain is not allowed.')) throw new Error(`Disallowed email domain message was missing at ${adminPage.url()}: ${domainDeniedText}`);

  await request(`/admin/instance-settings/providers/${provider.id}`, { method: 'PUT', headers, body: JSON.stringify({ ...provider, allowedDomains: ['example.test'], enabled: false }) });
  const publicConfig = await request('/auth/sso/config');
  if (publicConfig.providers.some((item) => item.id === provider.id)) throw new Error('Disabled provider remained visible in public config');
  await adminPage.reload();
  if (await adminPage.getByRole('button', { name: 'Continue with Keycloak' }).count()) throw new Error('Disabled provider remained visible on login');
  console.log('SSO_E2E_PASS existing-user auto-join domain-denied disabled-provider');
} finally {
  await browser.close();
}
