'use strict';

const fs = require('fs');
const path = require('path');
const guard = require('../../src/services/sending-guard');

describe('sending guard', () => {
  afterEach(() => guard.setSendingPausedForTests(false));

  test('throws the stable 503 error while paused', () => {
    guard.setSendingPausedForTests(true);
    expect(() => guard.assertSendingAllowed('test')).toThrow('Sending is paused on this instance');
    try { guard.assertSendingAllowed('test'); } catch (error) {
      expect(error).toMatchObject({ code: 'SENDING_PAUSED', statusCode: 503 });
    }
  });

  test('allows calls when not paused', () => {
    expect(guard.assertSendingAllowed('test')).toBeUndefined();
  });

  test('outbound transport source files guard the call or document a read-only allowlist', () => {
    const root = path.resolve(__dirname, '../../src');
    const scan = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const filename = path.join(dir, entry.name);
      return entry.isDirectory() ? scan(filename) : filename.endsWith('.js') ? [filename] : [];
    });
    const allowlist = new Map([
      ['routes/auth.js', 'OIDC/GitHub requests authenticate a console user'],
      ['routes/instance-settings.js', 'Latest-release metadata check'],
      ['routes/components-ops.js', 'control-plane maintenance traffic'],
      ['routes/examples.js', 'local demo traffic'],
      ['scripts/seed-demo-org.js', 'Local seed traffic'],
      ['log-store/clickhouse/client.js', 'ClickHouse log shipping'],
      ['stages/http/client.js', 'shared guarded transport'],
      ['stages/runtime/transport.js', 'local stage runner socket'],
      ['scripts/post-restart-gate.js', "Local call to this gateway's own post-restart check"],
    ]);
    const pattern = /\baxios\b|\bfetch\s*\(|\b(?:http|https)\.request\s*\(|\bnodemailer\b|\b(?:net|tls)\.(?:connect|createConnection)\s*\(|new net\.Socket\b/;
    for (const file of scan(root)) {
      const source = fs.readFileSync(file, 'utf8');
      if (!pattern.test(source)) continue;
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (allowlist.has(rel)) {
        expect(source).toContain(allowlist.get(rel));
      } else {
        expect(source).toMatch(/assertSendingAllowed|sendingPausedResponse/);
      }
    }
  });
});
