const express = require('express');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { createServiceRequest, listOwnServiceRequests, getServiceRequestDetail, listReceivedServiceOffers } = require('../services/solicitudes.service');
const { sendInternalProblem } = require('../lib/internal-problem');
const { isParserTransportError } = require('../middleware/problem.middleware');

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
    method: 'POST', route: '/api/solicitudes',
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
    '/problems/technician-unavailable': { status: 409, title: 'Técnico no disponible' },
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

module.exports = { createSolicitudesRouter, handleRequestCreationError };
