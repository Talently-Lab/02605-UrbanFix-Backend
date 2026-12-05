const { ServiceCategory, PreferredTime } = require('@prisma/client');
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateRequestCreation(input) {
  const errors = [];
  const fields = ['category', 'neighborhoodId', 'technicianId', 'street', 'streetNumber', 'description',
    'floor', 'apartment', 'directions', 'preferredTime'];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    errors.push({ field: 'body', detail: 'El cuerpo debe ser un objeto JSON.' });
  } else {
    for (const field of Object.keys(input)) {
      if (!fields.includes(field)) errors.push({ field, detail: 'Campo no permitido.' });
    }
    for (const field of ['neighborhoodId', 'technicianId']) {
      if (typeof input[field] !== 'string' || !uuidPattern.test(input[field])) {
        errors.push({ field, detail: 'Informá un UUID válido.' });
      }
    }
    for (const field of ['street', 'streetNumber', 'description', 'floor', 'apartment', 'directions']) {
      if (['floor', 'apartment', 'directions'].includes(field) && !Object.hasOwn(input, field)) continue;
      if (typeof input[field] !== 'string' || !input[field].trim()) {
        errors.push({ field, detail: 'Informá un texto no vacío.' });
      } else if (field === 'description' && (input[field].length < 20 || input[field].length > 500)) {
        errors.push({ field, detail: 'La descripción debe tener entre 20 y 500 caracteres.' });
      }
    }
    if (!Object.values(ServiceCategory).includes(input.category)) {
      errors.push({ field: 'category', detail: 'Informá una categoría de servicio válida.' });
    }
    if (Object.hasOwn(input, 'preferredTime') && !Object.values(PreferredTime).includes(input.preferredTime)) {
      errors.push({ field: 'preferredTime', detail: 'Informá un horario preferido válido.' });
    }
  }
  if (errors.length) {
    throw Object.assign(new Error('Revisá los campos indicados.'), {
      status: 400, type: '/problems/validation-error', errors,
    });
  }
  return {
    category: input.category, neighborhoodId: input.neighborhoodId, technicianId: input.technicianId,
    street: input.street, streetNumber: input.streetNumber, description: input.description,
    floor: input.floor ?? null, apartment: input.apartment ?? null, directions: input.directions ?? null,
    preferredTime: input.preferredTime ?? 'ANY',
  };
}

function validateRequestId(id) {
  if (typeof id !== 'string' || !uuidPattern.test(id)) {
    throw Object.assign(new Error('Revisá los campos indicados.'), {
      status: 400, type: '/problems/validation-error', errors: [{ field: 'id', detail: 'Informá un UUID válido.' }],
    });
  }
  return id;
}

function validateOfferSelection(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    errors.push({ field: 'body', detail: 'El cuerpo debe ser un objeto JSON.' });
  } else {
    for (const field of Object.keys(input)) if (field !== 'technicianId') errors.push({ field, detail: 'Campo no permitido.' });
    if (typeof input.technicianId !== 'string' || !uuidPattern.test(input.technicianId)) {
      errors.push({ field: 'technicianId', detail: 'Informá un UUID válido.' });
    }
  }
  if (errors.length) throw Object.assign(new Error('Revisá los campos indicados.'), {
    status: 400, type: '/problems/validation-error', errors,
  });
  return { technicianId: input.technicianId };
}

module.exports = { validateRequestCreation, validateRequestId, validateOfferSelection };
