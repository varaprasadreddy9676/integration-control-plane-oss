'use strict';

jest.mock('../../src/data', () => ({}));
jest.mock('../../src/mongodb', () => ({
  getDb: jest.fn(), getDbSafe: jest.fn(), isConnected: jest.fn(() => false), toObjectId: jest.fn(),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn(), closeLogStreams: jest.fn() }));

const { PERMISSIONS, ROLES, userHasPermission } = require('../../src/rbac/permissions');
const express = require('express');
const { authorizeRouter } = require('../../src/routes/route-authorization');

const routeMatrix = [
  ['users', 'users:view', 'users:create', 'users:edit', 'users:delete'],
  ['system-logs', 'system:worker_control', 'system:worker_control', 'system:worker_control', 'system:worker_control'],
  ['config', 'system:config', 'system:edit_config', 'system:edit_config', 'system:edit_config'],
  ['bulk', 'integration:view', 'integration:create', 'integration:edit', 'integration:delete'],
  ['import-export', 'integration:view', 'integration:create', 'integration:edit', 'integration:delete'],
  ['integrations', 'integration:view', 'integration:create', 'integration:edit', 'integration:delete'],
  ['logs', 'logs:view', 'logs:delete', 'logs:delete', 'logs:delete'],
  ['execution-logs', 'execution_logs:view', 'logs:delete', 'logs:delete', 'logs:delete'],
  ['dlq', 'dlq:view', 'dlq:retry', 'dlq:retry', 'dlq:delete'],
  ['events', 'event_catalogue:view', 'event_catalogue:manage', 'event_catalogue:manage', 'event_catalogue:manage'],
  ['lookups', 'lookups:view', 'lookups:create', 'lookups:edit', 'lookups:delete'],
  ['templates', 'templates:view', 'templates:create', 'templates:edit', 'templates:delete'],
  ['versions', 'integration:version_history', 'integration:edit', 'integration:edit', 'integration:delete'],
  ['scheduled-integrations', 'scheduled:view', 'scheduled:create', 'scheduled:edit', 'scheduled:delete'],
  ['alert-center', 'admin:audit_logs', 'admin:notifications', 'admin:notifications', 'admin:notifications'],
  ['daily-reports', 'analytics:view', 'analytics:export', 'analytics:export', 'analytics:export'],
  ['analytics', 'analytics:view', 'analytics:export', 'analytics:export', 'analytics:export'],
  ['providers', 'integration:view', 'integration:create', 'integration:edit', 'integration:delete'],
  ['sender-profiles', 'credentials:view', 'credentials:manage', 'credentials:manage', 'credentials:manage'],
  ['outbound-integrations', 'integration:view', 'integration:create', 'integration:edit', 'integration:delete'],
  ['gateway-secrets', 'credentials:view', 'credentials:manage', 'credentials:manage', 'credentials:manage'],
  ['connection-profiles', 'credentials:view', 'credentials:manage', 'credentials:manage', 'credentials:manage'],
];

const routers = routeMatrix.map(([name]) => [name, require(`../../src/routes/${name}`)]);

function registeredRoutes(router) {
  return router.stack.filter((layer) => layer.route).map((layer) => layer.route);
}

describe('route authorization matrix', () => {
  it('enumerates every registered route in the P0-02 routers and marks it protected', () => {
    const names = new Set(routeMatrix.map(([name]) => name));
    expect(routers.map(([name]) => name).sort()).toEqual(Array.from(names).sort());
    for (const [name, router] of routers) {
      const routes = registeredRoutes(router);
      expect(routes.length).toBeGreaterThan(0);
      expect(router.authorizationMatrix).toBeDefined();
      expect(router.authorizationMatrix.public || []).toEqual([]);
      const guardIndex = router.stack.findIndex((layer) => layer.handle === router.authorizationGuard);
      const firstRouteIndex = router.stack.findIndex((layer) => layer.route);
      expect(guardIndex).toBeGreaterThanOrEqual(0);
      expect(guardIndex).toBeLessThan(firstRouteIndex);
      for (const route of routes) {
        const routeMethods = Object.keys(route.methods).filter((method) => route.methods[method]);
        expect(routeMethods.length).toBeGreaterThan(0);
        for (const method of routeMethods) {
          expect(router.authorizationMatrix.methods[method.toUpperCase()]).toBeDefined();
        }
      }
      if (name === 'system-logs') expect(router.authorizationMatrix.superAdminOnly).toBe(true);
      expect(router.authorizationMatrix.allowPortal).toBe(name === 'logs');
    }
  });

  it('denies read access to VIEWER, ORG_USER, API_KEY and portal roles when the view permission is absent', () => {
    const roleNames = ['VIEWER', 'ORG_USER', 'API_KEY'];
    for (const [, readPermission] of routeMatrix) {
      if (!readPermission) continue;
      for (const role of roleNames) {
        const hasPermission = ROLES[role].permissions.includes(readPermission);
        expect(userHasPermission({ role }, readPermission)).toBe(hasPermission);
      }
      expect(userHasPermission({ role: 'VIEWER', isPortalSession: true }, readPermission)).toBe(
        ROLES.VIEWER.permissions.includes(readPermission)
      );
    }
  });

  it('requires an explicit allowlist for intentionally public registered routes', () => {
    const allowlist = require('./security-route-matrix-allowlist');
    expect(allowlist).toEqual(expect.arrayContaining([
      { mount: '/api/v1/public/integrations', method: 'GET', path: '/:type' },
      { mount: '/api/v1/auth', method: 'POST', path: '/login' },
    ]));
    const auth = require('../../src/middleware/auth');
    const publicRouters = [
      ['/api/v1/auth', require('../../src/routes/auth'), true],
      ['/api/v1/public/integrations', require('../../src/routes/inbound-runtime-public'), false],
    ];
    const listed = new Set(allowlist.map((entry) => `${entry.mount} ${entry.method} ${entry.path}`));
    const observed = new Set();
    for (const [mount, router, hasRouteAuth] of publicRouters) {
      for (const route of registeredRoutes(router)) {
        const routeMethods = Object.keys(route.methods).filter((method) => route.methods[method]);
        const protectedRoute = hasRouteAuth && route.stack.some((layer) => layer.handle === auth);
        for (const method of routeMethods) {
          const key = `${mount} ${method.toUpperCase()} ${route.path}`;
          if (!protectedRoute) {
            expect(listed.has(key)).toBe(true);
            observed.add(key);
          }
        }
      }
    }
    expect(observed).toEqual(listed);
  });

  it('protects hold and resume with integrations:write and bulk recovery with ops:replay', () => {
    const outbound = routers.find(([name]) => name === 'outbound-integrations')[1];
    expect(outbound.authorizationMatrix.pathPermissions).toEqual(expect.arrayContaining([
      { method: 'POST', path: '/:id/hold', permission: 'integrations:write' },
      { method: 'POST', path: '/:id/resume', permission: 'integrations:write' },
    ]));
    expect(PERMISSIONS['integrations:write']).toBeDefined();
    expect(userHasPermission({ role: 'ORG_ADMIN' }, 'integrations:write')).toBe(true);
    expect(userHasPermission({ role: 'VIEWER' }, 'integrations:write')).toBe(false);
    const ops = require('../../src/routes/ops');
    expect(ops.authorizationMatrix.pathPermissions).toContainEqual({ method: 'POST', path: '/recover', permission: 'ops:replay' });
  });

  it('matches each endpoint permission against the declared role matrix', () => {
    const roles = ['VIEWER', 'ORG_USER', 'ORG_ADMIN', 'API_KEY'];
    for (const [name, read, create, edit, remove] of routeMatrix) {
      const router = routers.find(([routerName]) => routerName === name)[1];
      const policy = router.authorizationMatrix.methods;
      const expected = { GET: read, POST: create, PUT: edit, PATCH: edit, DELETE: remove };
      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        if (policy[method] !== undefined) expect(policy[method]).toBe(expected[method]);
      }
      for (const role of roles) {
        for (const [method, permission] of Object.entries(policy)) {
          if (method === 'OPTIONS') continue;
          if (name === 'system-logs') {
            expect(router.authorizationMatrix.superAdminOnly).toBe(true);
            expect(userHasPermission({ role }, permission)).toBe(false);
            continue;
          }
          expect(PERMISSIONS[permission]).toBeDefined();
          const allowed = userHasPermission({ role }, permission);
          if (role === 'VIEWER' || role === 'ORG_USER' || role === 'API_KEY') {
            expect(allowed).toBe(ROLES[role].permissions.includes(permission));
          }
        }
      }
    }
  });

  it('allows only log reads for portal Viewer sessions with the logs view enabled', (done) => {
    const router = express.Router();
    authorizeRouter(router, { GET: 'logs:view', POST: 'logs:delete' }, { allowPortal: true });
    const guard = router.stack[0].handle;
    const req = {
      method: 'GET', path: '/', user: { role: 'VIEWER', isPortalSession: true },
      portalScope: { allowedViews: ['logs'] },
    };
    guard(req, {}, (err) => {
      expect(err).toBeUndefined();
      const writeReq = { ...req, method: 'POST' };
      guard(writeReq, {}, (writeErr) => {
        expect(writeErr).toBeDefined();
        expect(writeErr.statusCode).toBe(403);
        done();
      });
    });
  });

  it("keeps a user's own password change scoped to the authenticated user", (done) => {
    const usersRouter = routers.find(([name]) => name === 'users')[1];
    expect(usersRouter.authorizationMatrix.selfScopedPaths).toEqual([
      { method: 'PUT', path: '^\\/[^/]+\\/password$', permission: 'users:reset_password' },
    ]);
    const guard = usersRouter.authorizationGuard;
    guard({ method: 'PUT', path: '/viewer-1/password', user: { id: 'viewer-1', role: 'ORG_USER' } }, {}, (selfErr) => {
      expect(selfErr).toBeUndefined();
      guard({ method: 'PUT', path: '/someone-else/password', user: { id: 'viewer-1', role: 'ORG_USER' } }, {}, (otherErr) => {
        expect(otherErr).toBeDefined();
        expect(otherErr.statusCode).toBe(403);
        done();
      });
    });
  });

  it('keeps both global checkpoint routes and all system log routes super-admin only', () => {
    const { requireSuperAdmin } = require('../../src/middleware/permission');
    const configRouter = require('../../src/routes/config');
    const checkpoints = registeredRoutes(configRouter).filter((route) => route.path === '/checkpoint');
    expect(checkpoints).toHaveLength(2);
    for (const route of checkpoints) {
      expect(route.stack.some((layer) => layer.handle === requireSuperAdmin)).toBe(true);
    }
    const systemLogs = routers.find(([name]) => name === 'system-logs')[1];
    expect(systemLogs.stack.some((layer) => layer.handle === requireSuperAdmin)).toBe(true);
  });
});
