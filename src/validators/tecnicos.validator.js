const { ServiceCategory } = require('@prisma/client');

function validateTechnicianSearch(input) {
  const errors = [];
  for (const field of Object.keys(input)) {
    if (!['category', 'neighborhoodId', 'requestId'].includes(field)) {
      errors.push({ field, detail: 'Campo no permitido.' });
    }
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof input.category !== 'string' || !Object.values(ServiceCategory).includes(input.category)) {
    errors.push({ field: 'category', detail: 'Informá una categoría de servicio válida.' });
  }
  for (const field of ['neighborhoodId', 'requestId']) {
    if (field === 'requestId' && input[field] === undefined) continue;
    if (typeof input[field] !== 'string' || !uuid.test(input[field])) {
      errors.push({ field, detail: 'Informá un UUID válido.' });
    }
  }
  if (errors.length) {
    const error = new Error('Revisá los campos indicados.');
    error.status = 400;
    error.type = '/problems/validation-error';
    error.errors = errors;
    throw error;
  }
  return {
    category: input.category, neighborhoodId: input.neighborhoodId,
    ...(input.requestId !== undefined && { requestId: input.requestId }),
  };
}

module.exports = { validateTechnicianSearch };
