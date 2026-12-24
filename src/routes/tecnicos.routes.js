const express = require('express');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const { sendInternalProblem } = require('../lib/internal-problem');
const { validateTechnicianSearch } = require('../validators/tecnicos.validator');
const { searchEligibleTechnicians } = require('../services/tecnicos.service');

function createTecnicosRouter({ prisma, jwtSecret }) {
  const router = express.Router();
  router.get('/', authenticate({ prisma, jwtSecret }), authorize('CLIENT'), async (req, res, next) => {
    const startedAt = performance.now();
    const databaseDiagnostics = new Map();
    try {
      const filters = validateTechnicianSearch(req.query);
      res.status(200).json(await searchEligibleTechnicians(filters, req.user.id, { prisma, databaseDiagnostics }));
    } catch (error) {
      const context = {
        method: 'GET', route: '/api/tecnicos', startedAt,
        databaseOperation: databaseDiagnostics.get(error),
      };
      if (res.headersSent) {
        res.locals.internalProblemContext = context;
        return next(error);
      }
      const problems = {
        '/problems/validation-error': { status: 400, title: 'Datos inválidos' },
        '/problems/not-found': { status: 404, title: 'Recurso no encontrado' },
        '/problems/invalid-state': { status: 409, title: 'Estado incompatible' },
      };
      const problem = problems[error.type];
      if (problem && error.status === problem.status) {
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

module.exports = { createTecnicosRouter };
