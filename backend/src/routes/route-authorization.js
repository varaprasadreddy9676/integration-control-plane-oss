'use strict';

const { requirePermission, requireSuperAdmin } = require('../middleware/permission');
const { ForbiddenError } = require('../utils/errors');

/** Add a uniform permission boundary before every route registered on a router. */
function authorizeRouter(router, methods, options = {}) {
  const matrix = {
    methods: { ...methods },
    public: options.public || [],
    superAdminOnly: options.superAdminOnly === true,
    allowPortal: options.allowPortal === true,
    selfScopedPaths: (options.selfScopedPaths || []).map((entry) => ({ method: entry.method, path: entry.path.source, permission: entry.permission })),
    pathPermissions: options.pathPermissions || [],
  };
  router.authorizationMatrix = matrix;

  const guard = (req, res, next) => {
    if (req.method === 'OPTIONS' || options.superAdminOnly) return next();
    if (req.user && req.user.isPortalSession) {
      if (!options.allowPortal) return next(new ForbiddenError('This route is not available to portal sessions'));
      if (!req.portalScope || !(req.portalScope.allowedViews || []).includes('logs')) {
        return next(new ForbiddenError('This portal profile does not have access to logs'));
      }
    }
    const selfScoped = (options.selfScopedPaths || []).find((entry) => entry.method === req.method && entry.path.test(req.path));
    if (selfScoped) {
      const targetId = decodeURIComponent(req.path.split('/')[1] || '');
      if (req.user && targetId === String(req.user.id)) return next();
      return requirePermission(selfScoped.permission)(req, res, next);
    }
    const permission = typeof options.permissionForPath === 'function'
      ? options.permissionForPath(req.method, req.path, methods[req.method])
      : methods[req.method];
    if (!permission) return next(new ForbiddenError('This route is not available'));
    if (
      req.user && req.user.isPortalSession && req.user.role === 'VIEWER' &&
      !['GET', 'HEAD'].includes(req.method)
    ) {
      return next(new ForbiddenError('Portal viewer sessions cannot perform write operations'));
    }
    return requirePermission(permission)(req, res, next);
  };
  router.authorizationGuard = guard;
  router.use(guard);

  if (options.superAdminOnly) router.use(requireSuperAdmin);
  return router;
}

module.exports = { authorizeRouter };
