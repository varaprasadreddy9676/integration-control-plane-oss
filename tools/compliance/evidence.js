#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { spawnSync } = require('child_process');
const {
  loadControls,
  verifyControlPaths,
  summarizeStatuses,
  renderControlsMarkdown,
  renderControlsCsv,
} = require('./lib/controls');

function parseArgs(argv) {
  const opts = {
    outDir: null,
    testsFile: null,
    live: false,
    url: 'http://127.0.0.1:3545',
    envFile: process.env.BENCH_ENV_FILE || null,
    rootDir: path.resolve(__dirname, '../..'),
    skipNpmAudit: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--tests' && argv[i + 1]) opts.testsFile = path.resolve(argv[++i]);
    else if (arg === '--live') opts.live = true;
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--env-file' && argv[i + 1]) opts.envFile = argv[++i];
    else if (arg === '--root' && argv[i + 1]) opts.rootDir = path.resolve(argv[++i]);
    else if (arg === '--skip-npm-audit') opts.skipNpmAudit = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return opts;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function runCmd(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd: cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: 60000,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? res.error.message : null,
  };
}

function collectGitInfo(rootDir) {
  const sha = runCmd('git', ['rev-parse', 'HEAD'], rootDir);
  const shortSha = runCmd('git', ['rev-parse', '--short', 'HEAD'], rootDir);
  const branch = runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], rootDir);
  const commitDate = runCmd('git', ['show', '-s', '--format=%cI', 'HEAD'], rootDir);
  const status = runCmd('git', ['status', '--porcelain'], rootDir);
  const dirtyFiles = status.stdout
    .split(/\r?\n/)
    .map(function (l) { return l.trim(); })
    .filter(Boolean);

  return {
    collectedAt: new Date().toISOString(),
    sha: sha.stdout.trim() || null,
    shortSha: shortSha.stdout.trim() || null,
    branch: branch.stdout.trim() || null,
    commitTimestamp: commitDate.stdout.trim() || null,
    isDirty: dirtyFiles.length > 0,
    dirtyCount: dirtyFiles.length,
  };
}

function collectSingleNpmAudit(pkgDir, label) {
  if (!fs.existsSync(path.join(pkgDir, 'package-lock.json'))) {
    return { target: label, status: 'skipped', reason: 'package-lock.json not found' };
  }
  const res = runCmd('npm', ['audit', '--omit=dev', '--json'], pkgDir);
  if (res.error) {
    return {
      target: label,
      status: 'error',
      exitCode: res.status,
      error: res.error,
    };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(res.stdout || '{}');
  } catch (err) {
    return {
      target: label,
      status: 'parse-error',
      exitCode: res.status,
      error: err.message,
      stderr: res.stderr.slice(0, 1000),
    };
  }

  const vulnMeta = (parsed.metadata && parsed.metadata.vulnerabilities) || {};
  const advisories = {};
  if (parsed.vulnerabilities && typeof parsed.vulnerabilities === 'object') {
    Object.keys(parsed.vulnerabilities).forEach(function (pkgName) {
      const info = parsed.vulnerabilities[pkgName];
      advisories[pkgName] = {
        severity: info.severity || 'unknown',
        isDirect: Boolean(info.isDirect),
        fixAvailable: Boolean(info.fixAvailable),
        range: info.range || null,
      };
    });
  }

  return {
    target: label,
    status: res.status === 0 ? 'clean' : 'vulnerabilities-found',
    exitCode: res.status,
    summary: {
      info: vulnMeta.info || 0,
      low: vulnMeta.low || 0,
      moderate: vulnMeta.moderate || 0,
      high: vulnMeta.high || 0,
      critical: vulnMeta.critical || 0,
      total: vulnMeta.total || 0,
    },
    vulnerabilities: advisories,
  };
}

function collectDependencyAudit(rootDir, skipNpmAudit) {
  if (skipNpmAudit) {
    return {
      collectedAt: new Date().toISOString(),
      skipped: true,
      targets: [],
    };
  }
  return {
    collectedAt: new Date().toISOString(),
    skipped: false,
    targets: [
      collectSingleNpmAudit(path.join(rootDir, 'backend'), 'backend'),
      collectSingleNpmAudit(path.join(rootDir, 'frontend'), 'frontend'),
    ],
  };
}

function parseLockfilePackages(lockfilePath, targetName) {
  if (!fs.existsSync(lockfilePath)) {
    return { target: targetName, lockfilePresent: false, packages: [] };
  }
  const lock = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));
  const items = [];

  if (lock.packages && typeof lock.packages === 'object') {
    Object.keys(lock.packages).forEach(function (pkgPath) {
      if (pkgPath === '') return;
      const meta = lock.packages[pkgPath] || {};
      const parts = pkgPath.split('node_modules/');
      const name = meta.name || parts[parts.length - 1];
      items.push({
        name: name,
        version: meta.version || null,
        license: meta.license || null,
        dev: Boolean(meta.dev),
        optional: Boolean(meta.optional),
      });
    });
  } else if (lock.dependencies && typeof lock.dependencies === 'object') {
    const walkDeps = function (deps) {
      Object.keys(deps).forEach(function (name) {
        const meta = deps[name] || {};
        items.push({
          name: name,
          version: meta.version || null,
          license: meta.license || null,
          dev: Boolean(meta.dev),
          optional: Boolean(meta.optional),
        });
        if (meta.dependencies) walkDeps(meta.dependencies);
      });
    };
    walkDeps(lock.dependencies);
  }

  items.sort(function (a, b) {
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return String(a.version || '') < String(b.version || '') ? -1 : 1;
  });

  const licenseCounts = {};
  let prodCount = 0;
  let devCount = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].dev) devCount += 1;
    else prodCount += 1;
    const lic = items[i].license || 'UNSPECIFIED';
    licenseCounts[lic] = (licenseCounts[lic] || 0) + 1;
  }

  return {
    target: targetName,
    lockfilePresent: true,
    lockfileVersion: lock.lockfileVersion || null,
    totalPackages: items.length,
    productionPackages: prodCount,
    devPackages: devCount,
    licenseCounts: licenseCounts,
    packages: items,
  };
}

function collectSbomLite(rootDir) {
  return {
    collectedAt: new Date().toISOString(),
    components: [
      parseLockfilePackages(path.join(rootDir, 'backend', 'package-lock.json'), 'backend'),
      parseLockfilePackages(path.join(rootDir, 'frontend', 'package-lock.json'), 'frontend'),
    ],
  };
}

function parseMountsFromIndex(indexPath) {
  const mounts = {};
  if (!fs.existsSync(indexPath)) return mounts;
  const content = fs.readFileSync(indexPath, 'utf8');
  const varToFile = {};
  const reqRe = /const\s+(\w+)\s*=\s*require\(['"]\.\/routes\/([^'"]+)['"]\)/g;
  let m;
  while ((m = reqRe.exec(content)) !== null) {
    varToFile[m[1]] = m[2].endsWith('.js') ? m[2] : m[2] + '.js';
  }
  const useRe = /app\.use\(\s*`?\$\{config\.api\.basePrefix\}([^`,)]+)`?\s*,\s*([^)]+)\)/g;
  while ((m = useRe.exec(content)) !== null) {
    const mountPath = '/api/v1' + m[1];
    const args = m[2].split(',').map(function (s) { return s.trim(); });
    const routerVar = args[args.length - 1];
    const fileName = varToFile[routerVar];
    if (fileName) {
      if (!mounts[fileName]) mounts[fileName] = [];
      mounts[fileName].push({
        mountPath: mountPath,
        requiresGlobalAuth: args.indexOf('auth') !== -1,
      });
    }
  }
  return mounts;
}

function collectRoutesAuthz(rootDir) {
  const routesDir = path.join(rootDir, 'backend', 'src', 'routes');
  const registryPath = path.join(routesDir, 'route-authorization.js');
  const hasRegistry = fs.existsSync(registryPath);
  const mounts = parseMountsFromIndex(path.join(rootDir, 'backend', 'src', 'index.js'));
  const routers = [];

  if (!fs.existsSync(routesDir)) {
    return { collectedAt: new Date().toISOString(), hasAuthorizationRegistry: hasRegistry, routers: [] };
  }

  const files = fs.readdirSync(routesDir).filter(function (f) {
    return f.endsWith('.js') && f !== 'route-authorization.js';
  }).sort();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const content = fs.readFileSync(path.join(routesDir, file), 'utf8');
    const authzMatch = content.match(/authorizeRouter\(\s*router\s*,\s*\{([^}]*)\}(?:\s*,\s*\{([\s\S]*?)\}\s*)?\)/);
    let methodPermissions = null;
    let superAdminOnly = false;
    let allowPortal = false;
    if (authzMatch) {
      methodPermissions = {};
      const pairs = authzMatch[1].match(/(GET|POST|PUT|PATCH|DELETE)\s*:\s*['"]([^'"]+)['"]/g) || [];
      for (let p = 0; p < pairs.length; p++) {
        const kv = pairs[p].split(':');
        methodPermissions[kv[0].trim()] = kv[1].trim().replace(/['"]/g, '');
      }
      const optBlock = authzMatch[2] || '';
      superAdminOnly = /superAdminOnly\s*:\s*true/.test(optBlock);
      allowPortal = /allowPortal\s*:\s*true/.test(optBlock);
    }

    const perRoutePerms = [];
    const permRe = /requirePermission\(([^)]+)\)/g;
    let pm;
    while ((pm = permRe.exec(content)) !== null) {
      perRoutePerms.push(pm[1].trim().replace(/['"]/g, ''));
    }

    const routes = [];
    const routeRe = /router\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/gi;
    let rm;
    while ((rm = routeRe.exec(content)) !== null) {
      const method = rm[1].toUpperCase();
      routes.push({
        method: method,
        path: rm[2],
        registryPermission: methodPermissions ? (methodPermissions[method] || null) : null,
      });
    }

    routers.push({
      file: 'backend/src/routes/' + file,
      mounts: mounts[file] || [],
      usesAuthorizeRouter: Boolean(authzMatch),
      superAdminOnly: superAdminOnly || /router\.use\(requireSuperAdmin\)/.test(content),
      allowPortal: allowPortal,
      methodPermissions: methodPermissions,
      explicitPermissions: Array.from(new Set(perRoutePerms)),
      routeCount: routes.length,
      routes: routes,
    });
  }

  return {
    collectedAt: new Date().toISOString(),
    hasAuthorizationRegistry: hasRegistry,
    registryFile: hasRegistry ? 'backend/src/routes/route-authorization.js' : null,
    totalRouters: routers.length,
    registryProtectedRouters: routers.filter(function (r) { return r.usesAuthorizeRouter; }).length,
    routers: routers,
  };
}

function renderRoutesAuthzMarkdown(data) {
  const lines = [
    '# Route Authorization Inventory',
    '',
    '- **Registry Present:** ' + (data.hasAuthorizationRegistry ? 'Yes (`' + data.registryFile + '`)' : 'No (grep fallback)'),
    '- **Routers Scanned:** ' + data.totalRouters,
    '- **Routers Using `authorizeRouter`:** ' + data.registryProtectedRouters,
    '',
    '| Router | Mount(s) | `authorizeRouter` | SuperAdmin Only | Portal Allowed | Routes | Method / Explicit Permissions |',
    '|---|---|---|---|---|---|---|',
  ];

  for (let i = 0; i < data.routers.length; i++) {
    const r = data.routers[i];
    const mountText = r.mounts.length
      ? r.mounts.map(function (m) { return '`' + m.mountPath + '`' + (m.requiresGlobalAuth ? ' (auth)' : ' (public/custom)'); }).join(', ')
      : '—';
    let perms = '—';
    if (r.methodPermissions) {
      perms = Object.keys(r.methodPermissions).map(function (k) { return k + ':' + r.methodPermissions[k]; }).join(', ');
    } else if (r.explicitPermissions.length) {
      perms = r.explicitPermissions.join(', ');
    }
    lines.push('| `' + r.file + '` | ' + mountText + ' | ' + (r.usesAuthorizeRouter ? 'yes' : 'no') + ' | ' + (r.superAdminOnly ? 'yes' : 'no') + ' | ' + (r.allowPortal ? 'yes' : 'no') + ' | ' + r.routeCount + ' | ' + perms + ' |');
  }
  lines.push('');
  return lines.join('\n');
}

function scanTestDir(dir, rootDir, suiteName) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  const walk = function (current) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const full = path.join(current, e.name);
      if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'coverage') {
        walk(full);
      } else if (e.isFile() && /\.(test|spec)\.(js|mjs|ts|tsx)$/.test(e.name)) {
        const content = fs.readFileSync(full, 'utf8');
        const caseMatches = content.match(/\b(?:it|test)\s*\(/g) || [];
        files.push({
          suite: suiteName,
          file: path.relative(rootDir, full),
          testCases: caseMatches.length,
        });
      }
    }
  };
  walk(dir);
  files.sort(function (a, b) { return a.file < b.file ? -1 : 1; });
  return files;
}

function parseJestSummary(testsFile) {
  if (!testsFile) return null;
  if (!fs.existsSync(testsFile)) {
    return { provided: true, error: 'Test results file not found: ' + testsFile };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(testsFile, 'utf8'));
    return {
      provided: true,
      file: path.basename(testsFile),
      success: Boolean(raw.success),
      numTotalTestSuites: raw.numTotalTestSuites || 0,
      numPassedTestSuites: raw.numPassedTestSuites || 0,
      numFailedTestSuites: raw.numFailedTestSuites || 0,
      numTotalTests: raw.numTotalTests || 0,
      numPassedTests: raw.numPassedTests || 0,
      numFailedTests: raw.numFailedTests || 0,
      numPendingTests: raw.numPendingTests || 0,
      startTime: raw.startTime ? new Date(raw.startTime).toISOString() : null,
    };
  } catch (err) {
    return { provided: true, error: 'Failed to parse test results JSON: ' + err.message };
  }
}

function collectTestInventory(rootDir, testsFile) {
  const suites = []
    .concat(scanTestDir(path.join(rootDir, 'backend', 'test'), rootDir, 'backend-jest'))
    .concat(scanTestDir(path.join(rootDir, 'frontend', 'src'), rootDir, 'frontend-vitest'))
    .concat(scanTestDir(path.join(rootDir, 'tools'), rootDir, 'tools-node-test'))
    .concat(scanTestDir(path.join(rootDir, 'scripts', 'tests'), rootDir, 'scripts-tests'));

  let totalCases = 0;
  for (let i = 0; i < suites.length; i++) totalCases += suites[i].testCases;

  return {
    collectedAt: new Date().toISOString(),
    totalTestFiles: suites.length,
    estimatedTestCases: totalCases,
    lastRunSummary: parseJestSummary(testsFile),
    files: suites,
  };
}

function parseComposeFile(filePath, relPath) {
  if (!fs.existsSync(filePath)) return null;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const services = [];
  let inServices = false;
  let current = null;
  let subSection = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.match(/^\s*/)[0].length;
    const trimmed = raw.trim();

    if (indent === 0) {
      inServices = trimmed === 'services:';
      current = null;
      subSection = null;
      continue;
    }
    if (!inServices) continue;

    if (indent === 2 && trimmed.endsWith(':')) {
      current = {
        name: trimmed.slice(0, -1),
        image: null,
        ports: [],
        profiles: [],
        restart: null,
        hasHealthcheck: false,
        networkMode: null,
        readOnly: false,
      };
      services.push(current);
      subSection = null;
      continue;
    }
    if (!current) continue;

    if (indent === 4) {
      subSection = null;
      if (trimmed.startsWith('image:')) current.image = trimmed.slice(6).trim();
      else if (trimmed.startsWith('restart:')) current.restart = trimmed.slice(8).trim();
      else if (trimmed.startsWith('network_mode:')) current.networkMode = trimmed.slice(13).trim();
      else if (trimmed.startsWith('read_only:')) current.readOnly = trimmed.slice(10).trim() === 'true';
      else if (trimmed.startsWith('ports:')) subSection = 'ports';
      else if (trimmed.startsWith('profiles:')) {
        const val = trimmed.slice(9).trim();
        if (val.startsWith('[') && val.endsWith(']')) {
          current.profiles = val.slice(1, -1).split(',').map(function (s) { return s.trim().replace(/['"]/g, ''); }).filter(Boolean);
        } else {
          subSection = 'profiles';
        }
      } else if (trimmed.startsWith('healthcheck:')) {
        current.hasHealthcheck = true;
        subSection = 'healthcheck';
      }
    } else if (indent >= 6 && subSection === 'ports' && trimmed.startsWith('-')) {
      current.ports.push(trimmed.slice(1).trim().replace(/['"]/g, ''));
    } else if (indent >= 6 && subSection === 'profiles' && trimmed.startsWith('-')) {
      current.profiles.push(trimmed.slice(1).trim().replace(/['"]/g, ''));
    } else if (indent >= 6 && subSection === 'healthcheck' && trimmed.startsWith('disable:') && trimmed.slice(8).trim() === 'true') {
      current.hasHealthcheck = false;
    }
  }

  return { file: relPath, services: services };
}

function parseNginxConfig(nginxPath) {
  if (!fs.existsSync(nginxPath)) return null;
  const content = fs.readFileSync(nginxPath, 'utf8');
  const headers = [];
  const headerRe = /add_header\s+([^\s]+)\s+([^;]+);/g;
  let m;
  while ((m = headerRe.exec(content)) !== null) {
    headers.push({ header: m[1], value: m[2].trim() });
  }
  const uniqueHeaders = [];
  const seen = {};
  for (let i = 0; i < headers.length; i++) {
    const key = headers[i].header + '::' + headers[i].value;
    if (!seen[key]) {
      seen[key] = true;
      uniqueHeaders.push(headers[i]);
    }
  }
  const locations = [];
  const locRe = /location\s+([^{]+)\{/g;
  while ((m = locRe.exec(content)) !== null) {
    locations.push(m[1].trim());
  }
  return {
    file: 'frontend/nginx.conf',
    listenPorts: (content.match(/listen\s+([^;]+);/g) || []).map(function (s) { return s.replace(/listen\s+|;/g, '').trim(); }),
    securityHeaders: uniqueHeaders,
    locations: locations,
  };
}

function collectConfigBaseline(rootDir) {
  const composeFiles = [
    'docker-compose.yml',
    'docker-compose.prod.yml',
    'docker-compose.clickhouse.yml',
    'docker-compose.dev.yml',
  ];
  const compose = [];
  for (let i = 0; i < composeFiles.length; i++) {
    const parsed = parseComposeFile(path.join(rootDir, composeFiles[i]), composeFiles[i]);
    if (parsed) compose.push(parsed);
  }
  return {
    collectedAt: new Date().toISOString(),
    composeFiles: compose,
    nginx: parseNginxConfig(path.join(rootDir, 'frontend', 'nginx.conf')),
  };
}

function collectDocsIndex(rootDir) {
  const entries = [];
  const complianceDir = path.join(rootDir, 'docs', 'compliance');
  const walk = function (dir) {
    if (!fs.existsSync(dir)) return;
    const list = fs.readdirSync(dir, { withFileTypes: true });
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        const stat = fs.statSync(full);
        entries.push({
          path: path.relative(rootDir, full),
          bytes: stat.size,
          sha256: sha256File(full),
        });
      }
    }
  };
  walk(complianceDir);

  const rootDocs = [
    'SECURITY.md',
    'docs/production-safety-lessons.md',
    'docs/guides/SECRETS-AND-RECOVERY.md',
    'docs/design/deployment-and-data-protection.md',
    'docs/design/integration-platform-overhaul.md',
  ];
  for (let i = 0; i < rootDocs.length; i++) {
    const full = path.join(rootDir, rootDocs[i]);
    if (fs.existsSync(full)) {
      const stat = fs.statSync(full);
      entries.push({
        path: rootDocs[i],
        bytes: stat.size,
        sha256: sha256File(full),
      });
    }
  }
  entries.sort(function (a, b) { return a.path < b.path ? -1 : 1; });
  return {
    collectedAt: new Date().toISOString(),
    totalDocuments: entries.length,
    documents: entries,
  };
}

function assertLocalhostUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_err) {
    throw new Error('Invalid --url: ' + rawUrl);
  }
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname.toLowerCase())) {
    throw new Error('--live only permits localhost or 127.0.0.1 URLs (got ' + parsed.hostname + ')');
  }
  if (parsed.username || parsed.password) {
    throw new Error('--url must not embed credentials');
  }
  return parsed;
}

function readExternalEnvFile(filePath, rootDir) {
  if (!filePath) throw new Error('--live requires --env-file <path> or BENCH_ENV_FILE pointing outside repo .env');
  const resolved = fs.realpathSync(path.resolve(filePath));
  const rootDotEnv = path.join(rootDir, '.env');
  if (resolved === rootDotEnv || (path.basename(resolved) === '.env' && resolved.indexOf(rootDir + path.sep) === 0)) {
    throw new Error('Refusing to read repository .env file');
  }
  const values = {};
  const lines = fs.readFileSync(resolved, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let val = match[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    values[match[1]] = val;
  }
  return values;
}

function httpJsonRequest(baseUrl, endpoint, headers, method, body) {
  return new Promise(function (resolve, reject) {
    const target = new URL(endpoint.replace(/^\//, ''), baseUrl.replace(/\/$/, '') + '/');
    const transport = target.protocol === 'https:' ? https : http;
    const payload = body === undefined ? null : JSON.stringify(body);
    const reqHeaders = Object.assign({ Accept: 'application/json' }, headers || {});
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname + target.search,
        method: method || 'GET',
        headers: reqHeaders,
      },
      function (res) {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', function (chunk) { text += chunk; });
        res.on('end', function () {
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (_e) { json = null; }
          resolve({ status: res.statusCode, json: json });
        });
      }
    );
    req.setTimeout(10000, function () {
      req.destroy(new Error('Request timed out for ' + target.pathname));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function resolveLiveAuthHeaders(baseUrl, envValues) {
  const token = process.env.COMPLIANCE_API_TOKEN || envValues.BENCH_API_TOKEN || envValues.API_TOKEN || envValues.JWT_TOKEN;
  if (token) return { Authorization: 'Bearer ' + token };
  if (envValues.ADMIN_EMAIL && envValues.ADMIN_PASSWORD) {
    const login = await httpJsonRequest(baseUrl, '/api/v1/auth/login', {}, 'POST', {
      email: envValues.ADMIN_EMAIL,
      password: envValues.ADMIN_PASSWORD,
    });
    if (login.status === 200 && login.json && login.json.accessToken) {
      return { Authorization: 'Bearer ' + login.json.accessToken };
    }
    throw new Error('Live login failed with HTTP ' + login.status);
  }
  if (envValues.API_KEY) {
    return { 'X-API-Key': envValues.API_KEY };
  }
  throw new Error('No token, login credentials, or API_KEY found in env file');
}

function redactUserRow(u) {
  return {
    id: u.id || u._id || null,
    role: u.role || null,
    orgId: u.orgId !== undefined ? u.orgId : null,
    isActive: u.isActive !== false,
    hasCustomPermissions: Array.isArray(u.permissions) && u.permissions.length > 0,
    lastLogin: u.lastLogin || null,
  };
}

function redactAuditRow(row) {
  return {
    timestamp: row.timestamp || row.createdAt || null,
    action: row.action || null,
    resourceType: row.resourceType || null,
    orgId: row.orgId !== undefined ? row.orgId : null,
    userRole: row.userRole || null,
    success: row.success !== false,
  };
}

async function collectLiveEvidence(opts) {
  const parsedUrl = assertLocalhostUrl(opts.url);
  const baseUrl = parsedUrl.origin;
  const envValues = readExternalEnvFile(opts.envFile, opts.rootDir);
  const authHeaders = await resolveLiveAuthHeaders(baseUrl, envValues);

  const result = {
    collectedAt: new Date().toISOString(),
    targetOrigin: baseUrl,
    redactionPolicy: 'User emails/hashes/names and audit IPs/userAgents/payloads/PHI stripped',
    endpoints: {},
  };

  const health = await httpJsonRequest(baseUrl, '/health', authHeaders, 'GET');
  result.endpoints.health = {
    status: health.status,
    overallStatus: health.json && health.json.status ? health.json.status : null,
    workerSummary: health.json && health.json.workerSummary ? health.json.workerSummary : null,
  };

  const users = await httpJsonRequest(baseUrl, '/api/v1/users', authHeaders, 'GET');
  const rawUsers = Array.isArray(users.json)
    ? users.json
    : (users.json && Array.isArray(users.json.users) ? users.json.users : []);
  result.endpoints.users = {
    status: users.status,
    count: rawUsers.length,
    records: rawUsers.map(redactUserRow),
  };

  const roles = await httpJsonRequest(baseUrl, '/api/v1/admin/roles', authHeaders, 'GET');
  result.endpoints.roles = {
    status: roles.status,
    roles: roles.json && roles.json.roles ? roles.json.roles : roles.json,
  };

  const audit = await httpJsonRequest(baseUrl, '/api/v1/admin/audit/logs?limit=20', authHeaders, 'GET');
  const rawLogs = (audit.json && Array.isArray(audit.json.logs))
    ? audit.json.logs
    : (Array.isArray(audit.json) ? audit.json : []);
  result.endpoints.auditSample = {
    status: audit.status,
    count: rawLogs.length,
    records: rawLogs.map(redactAuditRow),
  };

  return result;
}

function buildAuditorReadme(meta) {
  const s = meta.controlSummary;
  const lines = [
    '# Integration Control Plane — Compliance Evidence Bundle',
    '',
    '- **Generated At (UTC):** `' + meta.generatedAt + '`',
    '- **Git Branch / SHA:** `' + (meta.git.branch || 'unknown') + '` @ `' + (meta.git.sha || 'unknown') + '`',
    '- **Working Tree Dirty:** ' + (meta.git.isDirty ? 'Yes (' + meta.git.dirtyCount + ' path(s))' : 'No'),
    '- **Readiness Claim:** This bundle supports customer and auditor evaluation against HIPAA, SOC 2, ISO 27001, GDPR, DPDP, and OWASP ASVS v4.0 L2. It does **not** assert accredited compliance or formal attestation.',
    '',
    '## Control Status Summary (from `docs/compliance/controls.yaml`)',
    '',
    '- Total controls: **' + s.total + '**',
    '- Met: **' + s.met + '**',
    '- Partial: **' + s.partial + '**',
    '- Missing: **' + s.missing + '**',
    '- Org-Process: **' + s['org-process'] + '**',
    '- Missing Evidence Paths Flagged: **' + meta.missingEvidencePaths.length + '**',
    '',
    '## Bundle Contents',
    '',
    '| File | Purpose |',
    '|---|---|',
    '| `controls.md` / `controls.csv` | Rendered control matrix with path verification against this checkout |',
    '| `git-info.json` | Commit SHA, branch, timestamp, and clean/dirty status |',
    '| `dependency-audit.json` | Production dependency audit (`npm audit --omit=dev --json`) for backend and frontend |',
    '| `sbom-lite.json` | Lockfile package inventory with versions and licenses |',
    '| `routes-authz.json` / `routes-authz.md` | Express router permission and portal-scope inventory |',
    '| `test-inventory.json` | Automated test inventory and optional Jest run summary (`--tests`) |',
    '| `config-baseline.json` | Docker Compose service baselines and Nginx security header configuration |',
    '| `docs-index.json` | SHA-256 inventory of compliance policies, records, and security guides |',
    '| `manifest.json` | SHA-256 checksums and byte sizes for every file in this bundle |',
  ];

  if (meta.liveIncluded) {
    lines.push('| `live-evidence.json` | Redacted read-only live API snapshot (localhost only; zero secrets/PHI) |');
  }

  lines.push(
    '',
    '## Verifying Bundle Integrity',
    '',
    'Verify each artifact SHA-256 against `manifest.json` using `shasum -a 256 *` (macOS) or `sha256sum *` (Linux).',
    ''
  );
  return lines.join('\n');
}

async function generateEvidenceBundle(opts) {
  if (!opts.outDir) {
    throw new Error('--out <dir> is required');
  }
  fs.mkdirSync(opts.outDir, { recursive: true });

  const controlsDoc = loadControls(opts.rootDir);
  const controls = controlsDoc.controls || [];
  const missingEvidencePaths = [];
  for (let i = 0; i < controls.length; i++) {
    const check = verifyControlPaths(controls[i], opts.rootDir);
    for (let m = 0; m < check.missing.length; m++) {
      missingEvidencePaths.push({
        controlId: controls[i].id,
        kind: check.missing[m].kind,
        path: check.missing[m].path,
        reason: check.missing[m].reason,
      });
    }
  }

  const gitInfo = collectGitInfo(opts.rootDir);
  const depAudit = collectDependencyAudit(opts.rootDir, opts.skipNpmAudit);
  const sbom = collectSbomLite(opts.rootDir);
  const routesAuthz = collectRoutesAuthz(opts.rootDir);
  const testInventory = collectTestInventory(opts.rootDir, opts.testsFile);
  const configBaseline = collectConfigBaseline(opts.rootDir);
  const docsIndex = collectDocsIndex(opts.rootDir);

  const filesToWrite = {
    'git-info.json': JSON.stringify(gitInfo, null, 2) + '\n',
    'dependency-audit.json': JSON.stringify(depAudit, null, 2) + '\n',
    'sbom-lite.json': JSON.stringify(sbom, null, 2) + '\n',
    'routes-authz.json': JSON.stringify(routesAuthz, null, 2) + '\n',
    'routes-authz.md': renderRoutesAuthzMarkdown(routesAuthz),
    'test-inventory.json': JSON.stringify(testInventory, null, 2) + '\n',
    'config-baseline.json': JSON.stringify(configBaseline, null, 2) + '\n',
    'docs-index.json': JSON.stringify(docsIndex, null, 2) + '\n',
    'controls.md': renderControlsMarkdown(controlsDoc, opts.rootDir),
    'controls.csv': renderControlsCsv(controlsDoc, opts.rootDir),
  };

  let liveIncluded = false;
  if (opts.live) {
    const liveData = await collectLiveEvidence(opts);
    filesToWrite['live-evidence.json'] = JSON.stringify(liveData, null, 2) + '\n';
    liveIncluded = true;
  }

  const generatedAt = new Date().toISOString();
  const controlSummary = summarizeStatuses(controls);
  filesToWrite['README.md'] = buildAuditorReadme({
    generatedAt: generatedAt,
    git: gitInfo,
    controlSummary: controlSummary,
    missingEvidencePaths: missingEvidencePaths,
    liveIncluded: liveIncluded,
  });

  const manifestFiles = [];
  const fileNames = Object.keys(filesToWrite).sort();
  for (let i = 0; i < fileNames.length; i++) {
    const name = fileNames[i];
    const fullPath = path.join(opts.outDir, name);
    const content = filesToWrite[name];
    fs.writeFileSync(fullPath, content, 'utf8');
    const buf = Buffer.from(content, 'utf8');
    manifestFiles.push({
      file: name,
      bytes: buf.length,
      sha256: sha256Buffer(buf),
    });
  }

  const manifest = {
    schemaVersion: '1.0',
    generatedAt: generatedAt,
    gitSha: gitInfo.sha,
    branch: gitInfo.branch,
    controlSummary: controlSummary,
    missingEvidencePaths: missingEvidencePaths,
    files: manifestFiles,
  };
  fs.writeFileSync(path.join(opts.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return {
    outDir: opts.outDir,
    manifest: manifest,
  };
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (opts.help || !opts.outDir) {
    console.log('Usage: node tools/compliance/evidence.js --out <dir> [--tests <jest-json>] [--live --url http://127.0.0.1:3545 --env-file <path>]');
    process.exit(opts.help ? 0 : 1);
  }
  generateEvidenceBundle(opts)
    .then(function (res) {
      console.log('Evidence bundle written to ' + res.outDir + ' (' + res.manifest.files.length + ' files + manifest.json)');
      if (res.manifest.missingEvidencePaths.length > 0) {
        console.warn('WARNING: ' + res.manifest.missingEvidencePaths.length + ' missing evidence path(s) flagged in controls.md/csv');
      }
    })
    .catch(function (err) {
      console.error('Evidence collection failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  parseArgs: parseArgs,
  generateEvidenceBundle: generateEvidenceBundle,
  collectRoutesAuthz: collectRoutesAuthz,
  collectSbomLite: collectSbomLite,
  collectConfigBaseline: collectConfigBaseline,
  assertLocalhostUrl: assertLocalhostUrl,
  redactUserRow: redactUserRow,
  redactAuditRow: redactAuditRow,
};
