'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

describe('security hardening regressions', () => {
  test('evaluates repository condition syntax without executing JavaScript', () => {
    const { evaluateCondition } = require('../../src/processor/condition-evaluator');
    const examples = [
      ['eventType === \'PATIENT_REGISTERED\' || eventType === \'OP_VISIT_CREATED\'', { eventType: 'OP_VISIT_CREATED' }, true],
      ['eventType === "PATIENT_REGISTRATION" || eventType === "PATIENT_UPDATE"', { eventType: 'PATIENT_UPDATE' }, true],
      ['payload.patientPhone && payload.patientEmail', { payload: { patientPhone: '1', patientEmail: 'a@b' } }, true],
    ];
    examples.forEach(([condition, context, expected]) => {
      expect(evaluateCondition(condition, context)).toBe(expected);
    });
    expect(evaluateCondition("process.mainModule.require('child_process').execSync('id')", {})).toBe(false);
    expect(evaluateCondition("this.constructor.constructor('return process')()", {})).toBe(false);
    expect(evaluateCondition('payload.__proto__.constructor', { payload: {} })).toBe(false);
  });

  test('does not resolve env placeholders from the process environment', () => {
    const { replaceVariables } = require('../../src/services/data-source-executor');
    const prior = process.env.SECURITY_TEST_SECRET;
    process.env.SECURITY_TEST_SECRET = 'must-not-leak';
    try {
      expect(replaceVariables('{{env.SECURITY_TEST_SECRET}}', { config: {} })).toBe('{{env.SECURITY_TEST_SECRET}}');
    } finally {
      if (prior === undefined) delete process.env.SECURITY_TEST_SECRET;
      else process.env.SECURITY_TEST_SECRET = prior;
    }
  });

  test('resolves explicit data source secrets only through the supplied organization scope', async () => {
    const { resolveSecretReferences } = require('../../src/services/data-source-executor');
    const reads = [];
    const resolved = await resolveSecretReferences({ headers: { 'X-API-Key': '{{secret.API_KEY}}' } }, 42, async (key, orgId) => {
      reads.push({ key, orgId });
      return 'org-secret';
    });
    expect(resolved.headers['X-API-Key']).toBe('org-secret');
    expect(reads).toEqual([{ key: 'API_KEY', orgId: 42 }]);
  });

  test('rejects literal private destinations including metadata and MongoDB', () => {
    const { validateTargetUrl } = require('../../src/utils/url-check');
    ['http://169.254.169.254/latest/meta-data', 'http://localhost/', 'mongodb://127.0.0.1/'].forEach((url) => {
      expect(validateTargetUrl(url).valid).toBe(false);
    });
  });

  test('stage HTTP client blocks metadata, localhost DNS, and non-HTTP MongoDB destinations before connecting', async () => {
    const { request } = require('../../src/stages/http/client');
    await expect(request({ url: 'http://169.254.169.254/latest/meta-data' })).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
    await expect(request({ url: 'http://localhost/', resolve: async () => ['127.0.0.1'] })).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
    await expect(request({ url: 'mongodb://127.0.0.1:27017/admin' })).rejects.toMatchObject({ code: 'DESTINATION_BLOCKED' });
  });

  test('sends ClickHouse credentials in headers rather than URL parameters', async () => {
    const { createClickHouseClient } = require('../../src/log-store/clickhouse/client');
    let requestOptions;
    const client = createClickHouseClient({
      url: 'http://clickhouse:8123', user: 'auditor', password: 'do-not-put-in-url',
      request: async (options) => { requestOptions = options; return { status: 200, body: '' }; },
    });
    await client.command('SELECT 1');
    expect(new URL(requestOptions.url).searchParams.has('user')).toBe(false);
    expect(new URL(requestOptions.url).searchParams.has('password')).toBe(false);
    expect(requestOptions.headers['X-ClickHouse-User']).toBe('auditor');
    expect(requestOptions.headers['X-ClickHouse-Key']).toBe('do-not-put-in-url');
  });

  test('production secret validation rejects absent, short, and default keys', () => {
    const { validateProductionSecrets } = require('../../src/config');
    expect(() => validateProductionSecrets({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => validateProductionSecrets({ NODE_ENV: 'production', JWT_SECRET: 'short', GATEWAY_SECRET_KEY: 'a'.repeat(64) })).toThrow(/JWT_SECRET/);
    expect(() => validateProductionSecrets({ NODE_ENV: 'production', JWT_SECRET: 'change_me_dev_jwt_secret', GATEWAY_SECRET_KEY: 'a'.repeat(64) })).toThrow(/JWT_SECRET/);
    expect(() => validateProductionSecrets({ NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(32) })).toThrow(/GATEWAY_SECRET_KEY/);
    expect(() => validateProductionSecrets({ NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(32), GATEWAY_SECRET_KEY: 'a'.repeat(64), FRONTEND_URL: 'https://console.example' })).not.toThrow();
    expect(() => validateProductionSecrets({ NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(32), GATEWAY_SECRET_KEY: 'a'.repeat(64), FRONTEND_URL: 'https://console.example', MONGODB_AUTH_REQUIRED: 'true', MONGODB_URI: 'mongodb://mongo:27017/gateway' })).toThrow(/authenticated MONGODB_URI/);
    expect(() => validateProductionSecrets({ NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(32), GATEWAY_SECRET_KEY: 'a'.repeat(64), FRONTEND_URL: 'https://console.example', MONGODB_AUTH_REQUIRED: 'true', MONGODB_URI: ['mongodb://', 'user:pass', '@mongo:27017/gateway'].join('') })).not.toThrow();
  });

  test('production startup guard exits non-zero when required secrets are absent', () => {
    const code = "require('./src/config').validateProductionSecrets(process.env)";
    expect(() => childProcess.execFileSync(process.execPath, ['-e', code], {
      cwd: path.join(__dirname, '../..'),
      env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: '', GATEWAY_SECRET_KEY: '', FRONTEND_URL: 'https://console.example' },
      stdio: 'ignore',
    })).toThrow();
  });

  test('production encryption refuses to derive a key when GATEWAY_SECRET_KEY is absent', () => {
    const code = "require('./src/utils/secret-crypto').encrypt('probe')";
    expect(() => childProcess.execFileSync(process.execPath, ['-e', code], {
      cwd: path.join(__dirname, '../..'),
      env: { ...process.env, NODE_ENV: 'production', GATEWAY_SECRET_KEY: '', MONGODB_URI: 'mongodb://mongodb:27017/integration_gateway' },
      stdio: 'ignore',
    })).toThrow();
  });

  test('CORS origin policy and response security headers are configured', () => {
    const config = require('../../src/config');
    const allowlist = config.getCorsOrigins({ FRONTEND_URL: 'https://console.example', CORS_ALLOWED_ORIGINS: 'https://portal.example' });
    expect(allowlist)
      .toEqual(['https://console.example', 'https://portal.example']);
    expect(config.getCorsOrigins({ FRONTEND_URL: 'https://console.example/event-gateway' }))
      .toEqual(['https://console.example']);
    expect(config.isCorsOriginAllowed('https://evil.example', allowlist)).toBe(false);
    expect(config.isCorsOriginAllowed('https://console.example', allowlist)).toBe(true);
    const source = fs.readFileSync(path.join(__dirname, '../../src/config.js'), 'utf8');
    ['X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Content-Security-Policy', 'Strict-Transport-Security']
      .forEach((header) => expect(source).toContain(header));
    const indexSource = fs.readFileSync(path.join(__dirname, '../../src/index.js'), 'utf8');
    expect(indexSource).toContain('config.isCorsOriginAllowed(origin, config.corsAllowedOrigins)');
    const nginx = fs.readFileSync(path.join(__dirname, '../../../frontend/nginx.conf'), 'utf8');
    expect(nginx).toContain('~^/portal/launch(?:/|$)');
    expect(nginx).toContain('default "DENY"');
  });

  test('security header middleware sets required headers and adds HSTS only for HTTPS requests', async () => {
    const express = require('express');
    const request = require('supertest');
    const config = require('../../src/config');
    const app = express();
    app.set('trust proxy', true);
    app.use(config.securityHeadersMiddleware);
    app.get('/', (_req, res) => res.send('ok'));
    const plain = await request(app).get('/');
    expect(plain.headers['x-content-type-options']).toBe('nosniff');
    expect(plain.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(plain.headers['x-frame-options']).toBe('DENY');
    expect(plain.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(plain.headers['strict-transport-security']).toBeUndefined();
    const secure = await request(app).get('/').set('X-Forwarded-Proto', 'https');
    expect(secure.headers['strict-transport-security']).toContain('max-age=31536000');
  });

  test('CORS middleware omits ACAO for an evil origin', async () => {
    const express = require('express');
    const cors = require('cors');
    const request = require('supertest');
    const config = require('../../src/config');
    const allowlist = config.getCorsOrigins({ FRONTEND_URL: 'https://console.example' });
    const app = express();
    app.use(cors({ origin: (origin, callback) => callback(null, config.isCorsOriginAllowed(origin, allowlist) ? origin : false), credentials: true }));
    app.get('/', (_req, res) => res.json({ ok: true }));
    const response = await request(app).get('/').set('Origin', 'https://evil.example');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('built frontend index has no inline scripts requiring unsafe-inline CSP', () => {
    const htmlPath = path.join(__dirname, '../../../frontend/dist/index.html');
    if (!fs.existsSync(htmlPath)) {
      const nginx = fs.readFileSync(path.join(__dirname, '../../../frontend/nginx.conf'), 'utf8');
      expect(nginx).toContain('Content-Security-Policy-Report-Only');
      return;
    }
    const html = fs.readFileSync(htmlPath, 'utf8');
    const hasInlineScript = /<script(?![^>]*\bsrc=)[^>]*>/i.test(html);
    const nginx = fs.readFileSync(path.join(__dirname, '../../../frontend/nginx.conf'), 'utf8');
    if (hasInlineScript) expect(nginx).toContain('Content-Security-Policy-Report-Only');
    else expect(nginx).toContain("script-src 'self'");
  });
});
