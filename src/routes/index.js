const express = require('express');
const { createAuthRouter } = require('./auth.routes');
const { createSolicitudesRouter, createTechnicianJobsRouter } = require('./solicitudes.routes');
const { createAdminRouter } = require('./admin.routes');
const { createUsuariosRouter } = require('./usuarios.routes');
const { createCatalogosRouter } = require('./catalogos.routes');
const { createTecnicosRouter } = require('./tecnicos.routes');

function createApiRouter({ prisma, jwtSecret }) {
  const router = express.Router();
  router.use(createCatalogosRouter({ prisma }));
  router.use('/auth', createAuthRouter({ prisma, jwtSecret }));
  router.use('/usuarios', createUsuariosRouter({ prisma, jwtSecret }));
  router.use('/tecnicos', createTecnicosRouter({ prisma, jwtSecret }));
  router.use('/solicitudes', createSolicitudesRouter({ prisma, jwtSecret }));
  router.use('/tecnico/trabajos', createTechnicianJobsRouter({ prisma, jwtSecret }));
  router.use('/admin', createAdminRouter({ prisma, jwtSecret }));
  return router;
}

module.exports = { createApiRouter };
