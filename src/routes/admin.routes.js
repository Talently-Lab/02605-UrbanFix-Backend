const express = require('express');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const service = require('../services/admin.service');
const { validateNoFilters } = require('../validators/admin.validator');
const { handleRequestCreationError } = require('./solicitudes.routes');

function requireJsonBodyContentType(req, res, next) {
  const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
  if (!hasBody || req.is('application/json')) return next();
  return res.status(415).type('application/problem+json').json({
    type: '/problems/unsupported-media-type', title: 'Formato no soportado', status: 415,
    detail: 'El formato o la codificación de la solicitud no están soportados.',
  });
}

function createAdminRouter({ prisma, jwtSecret }) {
  const router = express.Router();
  router.use(authenticate({ prisma, jwtSecret }), authorize('ADMIN'));
  router.use((req, res, next) => {
    res.locals.requestCreationStartedAt = performance.now();
    res.locals.databaseDiagnostics = new Map();
    res.locals.offerMutationMethod = req.method;
    res.locals.offerMutationRoute = '/api/admin';
    next();
  });
  const handle = operation => async (req, res, next) => {
    res.locals.offerMutationRoute = `/api/admin${req.route.path}`;
    try { res.status(200).json(await operation(req, { prisma, databaseDiagnostics: res.locals.databaseDiagnostics })); }
    catch (error) { next(error); }
  };
  router.get('/stats', handle((req, options) => {
    validateNoFilters(req.query); return service.getAdminStats(req.user, options);
  }));
  router.get('/usuarios', handle((req, options) => service.listAdminUsers(req.query, req.user, options)));
  router.get('/solicitudes', handle((req, options) => service.listAdminRequests(req.query, req.user, options)));
  router.get('/tecnicos', handle((req, options) => {
    validateNoFilters(req.query); return service.listAdminTechnicians(req.user, options);
  }));
  router.get('/tecnicos/:id', handle((req, options) => {
    validateNoFilters(req.query); return service.getAdminTechnician(req.params.id, req.user, options);
  }));
  router.patch('/tecnicos/:id/aprobacion', requireJsonBodyContentType, express.json({ strict: false }),
    handle((req, options) => service.reviewTechnician(req.params.id, req.body, req.user, options)));
  router.patch('/usuarios/:id/suspender', requireJsonBodyContentType, express.json({ strict: false }),
    handle((req, options) => service.suspendAccount(req.params.id, req.body, req.user, options)));
  router.patch('/usuarios/:id/reactivar', express.raw({ type: () => true }), handle((req, options) => {
    if (req.body?.length) throw Object.assign(new Error('Revisá los campos indicados.'), {
      status: 400, type: '/problems/validation-error', errors: [{ field: 'body', detail: 'Esta operación no recibe body.' }],
    });
    return service.reactivateAccount(req.params.id, req.user, options);
  }));
  router.use(handleRequestCreationError);
  return router;
}

module.exports = { createAdminRouter };
