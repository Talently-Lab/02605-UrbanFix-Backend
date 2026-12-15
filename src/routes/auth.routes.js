const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { isDeepStrictEqual } = require('node:util');
const { sendInternalProblem } = require('../lib/internal-problem');
const { isParserTransportError } = require('../middleware/problem.middleware');
const { validateLogin, isLoginValidationError } = require('../validators/auth.validator');

const { registerUser, loginUser, isLoginOperationalError } = require('../services/auth.service');

function createAuthRouter({ prisma, jwtSecret }) {
  const router = express.Router();

  function initializeDiagnostics(req, res, next) {
    res.locals.authStartedAt = performance.now();
    res.locals.databaseDiagnostics = new Map();
    next();
  }

  router.post('/login', initializeDiagnostics, express.json(), async (req, res, next) => {
    try {
      const result = await loginUser(req.body, {
        prisma,
        databaseDiagnostics: res.locals.databaseDiagnostics,
        comparePassword: bcrypt.compare,
        signToken: (payload) => {
          if (typeof jwtSecret !== 'string' || !jwtSecret.trim()) {
            throw new Error('JWT_SECRET is required');
          }
          return jwt.sign(payload, jwtSecret, { algorithm: 'HS256', expiresIn: 3600 });
        },
      });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }, handleLoginError);

  router.post('/register', initializeDiagnostics, express.json(), async (req, res, next) => {
    try {
      const user = await registerUser(req.body, {
        prisma,
        databaseDiagnostics: res.locals.databaseDiagnostics,
        hashPassword: (password) => bcrypt.hash(password, 10),
      });
      res.status(201).json(user);
    } catch (error) {
      next(error);
    }
  }, handleRegistrationError);

  return router;
}

function handleLoginError(error, req, res, next) {
  res.locals ??= {};
  const startedAt = Number.isFinite(res.locals.authStartedAt) ? res.locals.authStartedAt
    : Number.isFinite(res.locals.problemStartedAt) ? res.locals.problemStartedAt : performance.now();
  const context = {
    method: 'POST', route: '/api/auth/login', startedAt,
    databaseOperation: res.locals.databaseDiagnostics?.get(error),
  };
  if (res.headersSent) {
    res.locals.internalProblemContext = context;
    return next(error);
  }
  if (isParserTransportError(error)) return next(error);
  const invalidJson = error instanceof SyntaxError && error.status === 400 && 'body' in error;
  if (invalidJson) {
    return res.status(400).type('application/problem+json').json({
      type: '/problems/invalid-json', title: 'JSON inválido', status: 400,
      detail: 'El cuerpo de la petición debe contener JSON válido',
    });
  }

  const problems = {
    '/problems/validation-error': { status: 400, title: 'Datos inválidos', detail: 'Revisá los campos indicados.' },
    '/problems/invalid-credentials': { status: 401, title: 'Credenciales incorrectas', detail: 'El email o la contraseña son incorrectos.' },
    '/problems/account-suspended': { status: 403, title: 'Cuenta suspendida', detail: 'Tu cuenta está suspendida. Contactá al equipo de UrbanFix.' },
  };
  const problem = problems[error.type];
  const recognized = problem?.status === 400 ? isLoginValidationError(error) : isLoginOperationalError(error);
  if (!recognized || !problem || error.status !== problem.status) {
    return sendInternalProblem(res, error, context);
  }
  let errors;
  if (problem.status === 400) {
    try {
      validateLogin(req.body);
    } catch (validationError) {
      if (isLoginValidationError(validationError) && isDeepStrictEqual(error.errors, validationError.errors)) {
        errors = validationError.errors;
      }
    }
    if (!errors) return sendInternalProblem(res, error, context);
  }
  if (problem.status === 401) res.set('WWW-Authenticate', 'Bearer realm="urbanfix"');
  return res.status(problem.status).type('application/problem+json').json({
    type: error.type, title: problem.title, status: problem.status, detail: problem.detail,
    ...(errors && { errors }),
  });
}

function handleRegistrationError(error, req, res, next) {
  res.locals ??= {};
  const startedAt = Number.isFinite(res.locals.authStartedAt) ? res.locals.authStartedAt
    : Number.isFinite(res.locals.problemStartedAt) ? res.locals.problemStartedAt : performance.now();
  const context = {
    method: 'POST', route: '/api/auth/register', startedAt,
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
  if (error.status === 400 && error.type === '/problems/validation-error') {
    return res.status(400).type('application/problem+json').json({
      type: error.type, title: 'Datos inválidos', status: 400,
      detail: error.errors.length === 1 && error.errors[0].field === 'email'
        ? 'Revisá el campo email.' : 'Revisá los campos indicados.',
      errors: error.errors,
    });
  }
  if (error.status === 409 && error.type === '/problems/email-already-registered') {
    return res.status(409).type('application/problem+json').json({
      type: error.type, title: 'Email registrado', status: 409,
      detail: 'Ya existe una cuenta registrada con ese email.',
    });
  }
  if (error.status === 404 && error.type === '/problems/not-found') {
    return res.status(404).type('application/problem+json').json({
      type: error.type, title: 'Recurso no encontrado', status: 404,
      detail: 'El recurso solicitado no está disponible.',
    });
  }
  return sendInternalProblem(res, error, context);
}

module.exports = { createAuthRouter, handleLoginError, handleRegistrationError };
