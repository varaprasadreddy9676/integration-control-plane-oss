'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

describe('public demo deployment safeguards', () => {
  it('uses the known two-hop proxy chain and disables unrestricted scripts', () => {
    const compose = read('deploy/demo/docker-compose.demo.yml');
    expect(compose).toMatch(/TRUST_PROXY:\s*'2'/);
    expect(compose).toMatch(/ALLOW_NODE_PROCESS_JOBS:\s*'false'/);
  });

  it('enables the landing page at build time only for the demo stack', () => {
    const dockerfile = read('frontend/Dockerfile');
    const compose = read('deploy/demo/docker-compose.demo.yml');
    expect(dockerfile).toContain('ARG VITE_LANDING_PUBLIC_MODE=false');
    expect(dockerfile.indexOf('ENV VITE_LANDING_PUBLIC_MODE=${VITE_LANDING_PUBLIC_MODE}')).toBeGreaterThan(-1);
    expect(dockerfile.indexOf('ENV VITE_LANDING_PUBLIC_MODE=')).toBeLessThan(dockerfile.indexOf('RUN npx vite build'));
    expect(compose).toMatch(/frontend:\s+build:\s+args:\s+VITE_LANDING_PUBLIC_MODE: 'true'/);
    expect(read('docker-compose.yml')).not.toContain('VITE_LANDING_PUBLIC_MODE');
  });

  it('limits reset to tenant collections and keeps seeded/global configuration', () => {
    const reset = read('deploy/demo/reset-demo.sh');
    expect(reset).toContain('const tenantCollections = [');
    expect(reset).toContain('deleteMany({ orgId: { $exists: true } })');
    expect(reset).not.toContain('for (const name of db.getCollectionNames())');
  });

  it('writes validated backups atomically and serializes restore with backups', () => {
    const backup = read('deploy/demo/backup.sh');
    const restore = read('deploy/demo/restore.sh');
    expect(backup).toContain('temporary="$target.tmp"');
    expect(backup).toContain('gzip -t "$temporary"');
    expect(backup).toContain('mongorestore --dryRun');
    expect(backup).toContain('mv "$temporary" "$target"');
    expect(restore).toContain('gzip -t "$archive"');
    expect(restore).toContain('flock -n 9');
    expect(restore).toContain('stop backend');
    expect(restore).toContain('trap restart_backend EXIT');
  });

  it('preserves TLS scheme and repeats security headers on SSE responses', () => {
    const nginx = read('frontend/nginx.conf');
    expect(nginx).toContain('proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;');
    const sse = nginx.slice(nginx.indexOf('location ^~ /api/v1/realtime/stream'), nginx.indexOf('location /api/'));
    expect(sse).toContain('add_header Strict-Transport-Security');
    expect(sse).toContain('add_header X-Content-Type-Options');
  });
});
