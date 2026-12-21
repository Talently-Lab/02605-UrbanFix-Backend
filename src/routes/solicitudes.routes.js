const express = require('express');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { createServiceRequest, listOwnServiceRequests, getServiceRequestDetail, listReceivedServiceOffers, createServiceOffer, rejectServiceOffer, acceptServiceOffer, startServiceRequest, completeServiceRequest, cancelOwnServiceRequest, listAssignedServiceRequests } = require('../services/solicitudes.service');
const { sendInternalProblem } = require('../lib/internal-problem');
const { isParserTransportError } = require('../middleware/problem.middleware');
const { cancelAdminRequest } = require('../services/admin.service');

function createSolicitudesRouter({ prisma, jwtSecret }) {
  const router = express.Router();
  router.use(authenticate({ prisma, jwtSecret }));
  router.post('/', authorize('CLIENT'), express.json({ strict: false }), async (req, res, next) => {
    res.locals.requestCreationStartedAt = performance.now();
    res.locals.databaseDiagnostics = new Map();
    try {
      const result = await createServiceRequest(req.body, req.user.id, {
        prisma, databaseDiagnostics: res.locals.databaseDiagnostics,
      });
      res.status(201).location(`/api/solicitudes/${result.id}`).json(result);
    } catch (error) {
      next(error);
    }
  });
  router.use(handleRequestCreationError);
  const startOfferMutation = (req, res, next) => {
    res.locals.requestCreationStartedAt = performance.now();
    res.locals.databaseDiagnostics = new Map();
    res.locals.offerMutationMethod = req.method;
    res.locals.offerMutationRoute = `/api/solicitudes${req.route.path}`;
    next();
  };
  router.post('/:id/ofertas', authorize('CLIENT'), startOfferMutation, express.json({ strict: false }), async (req, res, next) => {
    try {
      res.status(201).json(await createServiceOffer(req.params.id, req.body, req.user.id, {
        prisma, databaseDiagnostics: res.locals.databaseDiagnostics,
      }));
    } catch (error) { next(error); }
  });
  for (const [action, operation, role = 'TECHNICIAN'] of [
    ['rechazar', rejectServiceOffer], ['aceptar', acceptServiceOffer],
    ['iniciar', startServiceRequest], ['completar', completeServiceRequest],
    ['cancelar', (id, actor, options) => (actor.role === 'ADMIN' ? cancelAdminRequest : cancelOwnServiceRequest)(id, actor, options), ['CLIENT', 'ADMIN']],
  ]) {
    router.patch(`/:id/${action}`, authorize(...[role].flat()), (req, res, next) => {
      if (role === 'TECHNICIAN' && (!req.user.technician?.id || req.user.technician.approvalStatus !== 'APPROVED')) {
        return res.status(403).type('application/problem+json').json({
          type: '/problems/technician-not-approved', title: 'Aprobación requerida', status: 403,
          detail: 'Tu perfil técnico debe estar aprobado para realizar esta acción.',
        });
      }
      next();
    }, startOfferMutation, express.raw({ type: () => true }), async (req, res, next) => {
      try {
        if (req.body?.length) throw Object.assign(new Error('Revisá los campos indicados.'), {
          status: 400, type: '/problems/validation-error', errors: [{ field: 'body', detail: 'Esta operación no recibe body.' }],
        });
        res.status(200).json(await operation(req.params.id, req.user, {
          prisma, databaseDiagnostics: res.locals.databaseDiagnostics,
        }));
      } catch (error) { next(error); }
    });
  }
  router.use(handleRequestCreationError);
  router.get('/', authorize('TECHNICIAN'), async (req, res, next) => {
    const startedAt = performance.now();
    const databaseDiagnostics = new Map();
    try {
      res.status(200).json(await listReceivedServiceOffers(req.user, { prisma, databaseDiagnostics }));
    } catch (error) {
      const context = {
        method: 'GET', route: '/api/solicitudes', startedAt,
        databaseOperation: databaseDiagnostics.get(error),
      };
      if (res.headersSent) {
        res.locals.internalProblemContext = context;
        return next(error);
      }
      if (error?.status === 403 && error.type === '/problems/technician-not-approved') {
        return res.status(403).type('application/problem+json').json({
          type: error.type, title: 'Aprobación requerida', status: 403, detail: error.message,
        });
      }
      return sendInternalProblem(res, error, context);
    }
  });
  router.get('/mias', authorize('CLIENT'), async (req, res, next) => {
    const startedAt = performance.now();
    const databaseDiagnostics = new Map();
    try {
      res.status(200).json(await listOwnServiceRequests(req.user.id, { prisma, databaseDiagnostics }));
    } catch (error) {
      const context = {
        method: 'GET', route: '/api/solicitudes/mias', startedAt,
        databaseOperation: databaseDiagnostics.get(error),
      };
      if (res.headersSent) {
        res.locals.internalProblemContext = context;
        return next(error);
      }
      return sendInternalProblem(res, error, context);
    }
  });
  router.get('/:id', authorize('CLIENT', 'TECHNICIAN'), async (req, res, next) => {
    const startedAt = performance.now();
    const databaseDiagnostics = new Map();
    try {
      res.status(200).json(await getServiceRequestDetail(req.params.id, req.user, { prisma, databaseDiagnostics }));
    } catch (error) {
      const context = {
        method: 'GET', route: '/api/solicitudes/:id', startedAt,
        databaseOperation: databaseDiagnostics.get(error),
      };
      if (res.headersSent) {
        res.locals.internalProblemContext = context;
        return next(error);
      }
      const problems = {
        '/problems/validation-error': { status: 400, title: 'Datos inválidos' },
        '/problems/forbidden': { status: 403, title: 'Acceso prohibido' },
        '/problems/technician-not-approved': { status: 403, title: 'Aprobación requerida' },
        '/problems/not-found': { status: 404, title: 'Recurso no encontrado' },
      };
      const problem = problems[error?.type];
      if (problem && problem.status === error.status) {
        return res.status(problem.status).type('application/problem+json').json({
          type: error.type, title: problem.title, status: problem.status, detail: error.message,
          ...(problem.status === 400 && { errors: error.errors }),
        });
      }
      return sendInternalProblem(res, error, context);
    }
  });
  return router;
}

function handleRequestCreationError(error, req, res, next) {
  const context = {
    method: res.locals.offerMutationMethod ?? 'POST', route: res.locals.offerMutationRoute ?? '/api/solicitudes',
    startedAt: res.locals.requestCreationStartedAt ?? res.locals.problemStartedAt ?? performance.now(),
    databaseOperation: res.locals.databaseDiagnostics?.get(error),
  };
  if (res.headersSent) {
    res.locals.internalProblemContext = context;
    return next(error);
  }
  if (isParserTransportError(error)) return next(error);
  if (error instanceof SyntaxError && error.status === 400 && error.type === 'entity.parse.failed') {
    return res.status(400).type('application/problem+json').json({
      type: '/problems/invalid-json', title: 'JSON inválido', status: 400,
      detail: 'El cuerpo de la petición debe contener JSON válido',
    });
  }
  const problems = {
    '/problems/validation-error': { status: 400, title: 'Datos inválidos' },
    '/problems/invalid-token': { status: 401, title: 'Sesión inválida' },
    '/problems/account-suspended': { status: 403, title: 'Cuenta suspendida' },
    '/problems/forbidden': { status: 403, title: 'Acceso prohibido' },
    '/problems/not-found': { status: 404, title: 'Recurso no encontrado' },
    '/problems/technician-not-eligible': { status: 409, title: 'Técnico no elegible' },
    '/problems/technician-excluded': { status: 409, title: 'Selección no permitida' },
    '/problems/technician-unavailable': { status: 409, title: 'Técnico no disponible' },
    '/problems/technician-not-approved': { status: 403, title: 'Aprobación requerida' },
    '/problems/offer-not-available': { status: 409, title: 'Oferta no disponible' },
    '/problems/active-offer-exists': { status: 409, title: 'Oferta vigente' },
    '/problems/invalid-state': { status: 409, title: 'Estado incompatible' },
  };
  const problem = problems[error.type];
  if (problem && problem.status === error.status) {
    if (problem.status === 401) res.set('WWW-Authenticate', 'Bearer realm="urbanfix", error="invalid_token"');
    return res.status(problem.status).type('application/problem+json').json({
      type: error.type, title: problem.title, status: problem.status, detail: error.message,
      ...(problem.status === 400 && { errors: error.errors }),
    });
  }
  return sendInternalProblem(res, error, context);
}

function createTechnicianJobsRouter({ prisma, jwtSecret }) {
  const router = express.Router();
  router.get('/', authenticate({ prisma, jwtSecret }), authorize('TECHNICIAN'), async (req, res, next) => {
    res.locals.requestCreationStartedAt = performance.now();
    res.locals.databaseDiagnostics = new Map();
    res.locals.offerMutationMethod = 'GET';
    res.locals.offerMutationRoute = '/api/tecnico/trabajos';
    try {
      res.status(200).json(await listAssignedServiceRequests(req.user, { prisma, databaseDiagnostics: res.locals.databaseDiagnostics }));
    } catch (error) { next(error); }
  });
  router.use(handleRequestCreationError);
  return router;
}

module.exports = { createSolicitudesRouter, createTechnicianJobsRouter, handleRequestCreationError };
