'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  generateEvidenceBundle,
  assertLocalhostUrl,
  redactUserRow,
  redactAuditRow,
} = require('../evidence');

test('assertLocalhostUrl permits localhost/127.0.0.1 and rejects remote hosts or embedded creds', () => {
  assert.equal(assertLocalhostUrl('http://127.0.0.1:3545').hostname, '127.0.0.1');
  assert.equal(assertLocalhostUrl('http://localhost:3545').hostname, 'localhost');
  assert.throws(() => assertLocalhostUrl('https://prod.example.com'), /localhost or 127\.0\.0\.1/);
  assert.throws(() => assertLocalhostUrl('http://user:pass@127.0.0.1:3545'), /must not embed credentials/);
});

test('redactUserRow and redactAuditRow strip PII, hashes, IPs, and payloads', () => {
  const user = redactUserRow({
    id: 'u1',
    email: 'admin@hospital.example',
    passwordHash: '$2a$10$secret',
    role: 'ORG_ADMIN',
    orgId: 33,
    isActive: true,
    permissions: ['logs:view'],
  });
  assert.equal(user.email, undefined);
  assert.equal(user.passwordHash, undefined);
  assert.equal(user.role, 'ORG_ADMIN');
  assert.equal(user.hasCustomPermissions, true);

  const audit = redactAuditRow({
    timestamp: '2026-11-29T00:00:00.000Z',
    action: 'USER_LOGIN',
    resourceType: 'USER',
    orgId: 33,
    userRole: 'ORG_ADMIN',
    userEmail: 'admin@hospital.example',
    ipAddress: '10.1.2.3',
    changes: { before: { ssn: '123' } },
    success: true,
  });
  assert.equal(audit.userEmail, undefined);
  assert.equal(audit.ipAddress, undefined);
  assert.equal(audit.changes, undefined);
  assert.equal(audit.action, 'USER_LOGIN');
});

test('generateEvidenceBundle produces all required artifacts with valid SHA-256 manifest and Jest summary', async () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-ev-'));
  const jestFile = path.join(tmpOut, 'jest-sample.json');
  const bundleDir = path.join(tmpOut, 'bundle');

  fs.writeFileSync(
    jestFile,
    JSON.stringify({
      success: true,
      numTotalTestSuites: 12,
      numPassedTestSuites: 12,
      numFailedTestSuites: 0,
      numTotalTests: 145,
      numPassedTests: 145,
      numFailedTests: 0,
      numPendingTests: 0,
      startTime: 1795900000000,
    })
  );

  try {
    const res = await generateEvidenceBundle({
      rootDir: repoRoot,
      outDir: bundleDir,
      testsFile: jestFile,
      skipNpmAudit: true,
      live: false,
    });

    const expectedFiles = [
      'README.md',
      'config-baseline.json',
      'controls.csv',
      'controls.md',
      'dependency-audit.json',
      'docs-index.json',
      'git-info.json',
      'manifest.json',
      'routes-authz.json',
      'routes-authz.md',
      'sbom-lite.json',
      'test-inventory.json',
    ];
    for (const f of expectedFiles) {
      assert.equal(fs.existsSync(path.join(bundleDir, f)), true, 'Missing bundle file: ' + f);
    }

    assert.equal(res.manifest.missingEvidencePaths.length, 0);
    for (const entry of res.manifest.files) {
      const actualHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(bundleDir, entry.file))).digest('hex');
      assert.equal(entry.sha256, actualHash, 'Hash mismatch for ' + entry.file);
    }

    const routesAuthz = JSON.parse(fs.readFileSync(path.join(bundleDir, 'routes-authz.json'), 'utf8'));
    assert.equal(routesAuthz.hasAuthorizationRegistry, true);
    assert.ok(routesAuthz.registryProtectedRouters >= 22);

    const testInv = JSON.parse(fs.readFileSync(path.join(bundleDir, 'test-inventory.json'), 'utf8'));
    assert.equal(testInv.lastRunSummary.numPassedTests, 145);

    const sbom = JSON.parse(fs.readFileSync(path.join(bundleDir, 'sbom-lite.json'), 'utf8'));
    assert.ok(sbom.components[0].totalPackages > 0);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('generateEvidenceBundle --live collects redacted data from localhost and never leaks secrets', async () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'icp-live-'));
  const envFile = path.join(tmpDir, 'bench.env');
  const bundleDir = path.join(tmpDir, 'bundle');
  const secretToken = 'super-secret-jwt-token-do-not-write';

  fs.writeFileSync(envFile, `BENCH_API_TOKEN=${secretToken}\n`);

  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${secretToken}`);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health') {
      res.end(JSON.stringify({ status: 'healthy', workerSummary: { hardFailure: false } }));
    } else if (req.url === '/api/v1/users') {
      res.end(JSON.stringify([{ id: 'u1', email: 'phi-leak@example.com', passwordHash: 'hash123', role: 'VIEWER', orgId: 100 }]));
    } else if (req.url === '/api/v1/admin/roles') {
      res.end(JSON.stringify({ roles: { VIEWER: ['logs:view'] } }));
    } else if (req.url.startsWith('/api/v1/admin/audit/logs')) {
      res.end(JSON.stringify({ logs: [{ timestamp: '2026-11-29T00:00:00Z', action: 'LOGIN', resourceType: 'AUTH', userEmail: 'phi-leak@example.com', ipAddress: '1.2.3.4', success: true }] }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    await generateEvidenceBundle({
      rootDir: repoRoot,
      outDir: bundleDir,
      skipNpmAudit: true,
      live: true,
      url: `http://127.0.0.1:${port}`,
      envFile,
    });

    const rawLive = fs.readFileSync(path.join(bundleDir, 'live-evidence.json'), 'utf8');
    assert.equal(rawLive.includes(secretToken), false);
    assert.equal(rawLive.includes('phi-leak@example.com'), false);
    assert.equal(rawLive.includes('hash123'), false);
    assert.equal(rawLive.includes('1.2.3.4'), false);
    const parsed = JSON.parse(rawLive);
    assert.equal(parsed.endpoints.users.count, 1);
    assert.equal(parsed.endpoints.auditSample.count, 1);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
