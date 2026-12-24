function searchError(status, type, message, errors) {
  return Object.assign(new Error(message), { status, type: `/problems/${type}`, ...(errors && { errors }) });
}

function technicianProfileEligibilityWhere({ category, neighborhoodId }) {
  return {
    approvalStatus: 'APPROVED', user: { is: { role: 'TECHNICIAN', accountStatus: 'ACTIVE' } },
    specialties: { some: { category } }, neighborhoods: { some: { neighborhoodId } },
  };
}

async function searchEligibleTechnicians(filters, clientId, { prisma, now = new Date(), databaseDiagnostics }) {
  async function query(model, operation, args) {
    try {
      return await prisma[model][operation](args);
    } catch (error) {
      const names = { neighborhood: 'Neighborhood', serviceRequest: 'ServiceRequest', technician: 'Technician' };
      databaseDiagnostics?.set(error, { modelName: names[model], operation });
      throw error;
    }
  }

  const { category, neighborhoodId, requestId } = filters;
  const neighborhood = await query('neighborhood', 'findUnique', {
    where: { id: neighborhoodId }, select: { id: true },
  });
  if (!neighborhood) throw searchError(404, 'not-found', 'El recurso solicitado no está disponible.');

  if (requestId !== undefined) {
    const request = await query('serviceRequest', 'findUnique', {
      where: { id: requestId }, select: { clientId: true, status: true, category: true, neighborhoodId: true },
    });
    if (!request || request.clientId !== clientId) {
      throw searchError(404, 'not-found', 'El recurso solicitado no está disponible.');
    }
    if (request.status !== 'PENDING') {
      throw searchError(409, 'invalid-state', 'El estado actual de la solicitud no permite realizar esta acción.');
    }
    const errors = [];
    if (request.category !== category) errors.push({ field: 'category', detail: 'Debe coincidir con la categoría de la solicitud.' });
    if (request.neighborhoodId.toLowerCase() !== neighborhoodId.toLowerCase()) {
      errors.push({ field: 'neighborhoodId', detail: 'Debe coincidir con el barrio de la solicitud.' });
    }
    if (errors.length) throw searchError(400, 'validation-error', 'Revisá los campos indicados.', errors);
  }

  const technicians = await query('technician', 'findMany', {
    where: {
      ...technicianProfileEligibilityWhere({ category, neighborhoodId }),
      serviceRequests: { none: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } } },
      ...(requestId !== undefined && {
        offers: {
          none: {
            requestId,
            OR: [
              { status: { in: ['REJECTED', 'EXPIRED'] } },
              { status: 'PENDING', expiresAt: { lte: now } },
              { status: 'ACCEPTED', unassignedAt: { not: null } },
            ],
          },
        },
      }),
    },
    select: {
      id: true, specialties: { select: { category: true } },
      neighborhoods: { select: { neighborhood: { select: { id: true, name: true } } } },
    },
  });
  return technicians.map(technician => ({
    id: technician.id,
    specialties: technician.specialties.map(specialty => specialty.category),
    neighborhoods: technician.neighborhoods.map(({ neighborhood: { id, name } }) => ({ id, name })),
  }));
}

module.exports = { searchEligibleTechnicians, technicianProfileEligibilityWhere };
