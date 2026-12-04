const { validateRequestCreation, validateRequestId } = require('../validators/solicitudes.validator');
const { technicianProfileEligibilityWhere } = require('./tecnicos.service');

function requestError(status, type, message) {
  return Object.assign(new Error(message), { status, type: `/problems/${type}` });
}

async function databaseOperation(databaseDiagnostics, modelName, operation, action) {
  try {
    return await action();
  } catch (error) {
    databaseDiagnostics?.set(error, { modelName, operation });
    throw error;
  }
}

async function lockRequestParticipants(tx, clientId, technicianId, databaseDiagnostics) {
  const technician = await databaseOperation(databaseDiagnostics, 'Technician', 'findUnique', () =>
    tx.technician.findUnique({ where: { id: technicianId }, select: { id: true, userId: true } }));
  if (!technician) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');

  const accounts = await databaseOperation(databaseDiagnostics, 'User', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "role", "accountStatus" FROM "User"
    WHERE "id" IN (${clientId}::uuid, ${technician.userId}::uuid)
    ORDER BY "id" FOR SHARE
  `);
  const client = accounts.find(account => account.id === clientId);
  if (!client) throw requestError(401, 'invalid-token', 'La sesión no es válida. Iniciá sesión nuevamente.');
  if (client.accountStatus !== 'ACTIVE') {
    throw requestError(403, 'account-suspended', 'Tu cuenta está suspendida. Contactá al equipo de UrbanFix.');
  }
  if (client.role !== 'CLIENT') throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');

  const locked = await databaseOperation(databaseDiagnostics, 'Technician', '$queryRaw', () => tx.$queryRaw`
    SELECT "id" FROM "Technician" WHERE "id" = ${technicianId}::uuid FOR UPDATE
  `);
  if (locked.length === 0) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
}

async function createServiceRequest(input, clientId, { prisma, now = () => new Date(), databaseDiagnostics }) {
  const { technicianId, ...data } = validateRequestCreation(input);
  return prisma.$transaction(async tx => {
    await lockRequestParticipants(tx, clientId, technicianId, databaseDiagnostics);
    const neighborhood = await databaseOperation(databaseDiagnostics, 'Neighborhood', 'findUnique', () =>
      tx.neighborhood.findUnique({ where: { id: data.neighborhoodId }, select: { id: true } }));
    if (!neighborhood) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');

    const technician = await databaseOperation(databaseDiagnostics, 'Technician', 'findFirst', () =>
      tx.technician.findFirst({
        where: { id: technicianId, ...technicianProfileEligibilityWhere(data) },
        select: {
          id: true,
          serviceRequests: { where: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } }, select: { id: true }, take: 1 },
        },
      }));
    if (!technician) {
      throw requestError(409, 'technician-not-eligible', 'El técnico seleccionado ya no cumple los requisitos para recibir esta solicitud.');
    }
    if (technician.serviceRequests.length > 0) {
      throw requestError(409, 'technician-unavailable', 'El técnico ya tiene un trabajo activo.');
    }

    const createdAt = new Date(now());
    const expiresAt = new Date(createdAt.getTime() + 86400000);
    const request = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'create', () =>
      tx.serviceRequest.create({
        data: { ...data, clientId, status: 'PENDING', technicianId: null, createdAt },
        select: { id: true, status: true, createdAt: true },
      }));
    const offer = await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'create', () =>
      tx.serviceOffer.create({
        data: { requestId: request.id, technicianId, status: 'PENDING', createdAt, expiresAt },
        select: { id: true, technicianId: true, status: true, createdAt: true, expiresAt: true },
      }));
    return {
      id: request.id, status: request.status, createdAt: request.createdAt,
      offer: { id: offer.id, technicianId: offer.technicianId, status: offer.status,
        createdAt: offer.createdAt, expiresAt: offer.expiresAt },
    };
  }, { isolationLevel: 'ReadCommitted' });
}

async function listOwnServiceRequests(clientId, { prisma, now = () => new Date(), databaseDiagnostics }) {
  const instant = new Date(now());
  const requests = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'findMany', () =>
    prisma.serviceRequest.findMany({
      where: { clientId },
      select: {
        id: true, category: true, description: true, neighborhoodId: true,
        neighborhood: { select: { name: true } }, preferredTime: true, status: true,
        technicianId: true, technician: { select: { user: { select: { name: true } } } },
        createdAt: true, acceptedAt: true,
        offers: { where: { status: 'PENDING', expiresAt: { gt: instant } }, select: { expiresAt: true }, take: 1 },
      },
    }));
  return requests.map(request => ({
    id: request.id, category: request.category, description: request.description,
    neighborhoodId: request.neighborhoodId, neighborhoodName: request.neighborhood.name,
    preferredTime: request.preferredTime, status: request.status, technicianId: request.technicianId,
    technicianName: request.technicianId && request.acceptedAt &&
      ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(request.status)
      ? request.technician?.user?.name ?? null : null,
    createdAt: request.createdAt, acceptedAt: request.acceptedAt,
    offerExpiresAt: request.status === 'PENDING' ? request.offers[0]?.expiresAt ?? null : null,
  }));
}

async function getServiceRequestDetail(id, actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  if (!['CLIENT', 'TECHNICIAN'].includes(actor.role)) {
    throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  }
  const isClient = actor.role === 'CLIENT';
  if (!isClient && (!actor.technician?.id || actor.technician.approvalStatus !== 'APPROVED')) {
    throw requestError(403, 'technician-not-approved', 'Tu perfil técnico debe estar aprobado para realizar esta acción.');
  }
  validateRequestId(id);
  const where = isClient ? { id, clientId: actor.id } : {
    id,
    OR: [
      { technicianId: actor.technician.id, status: { in: ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] } },
      { status: 'PENDING', offers: { some: {
        technicianId: actor.technician.id, status: 'PENDING', expiresAt: { gt: new Date(now()) },
      } } },
    ],
  };
  const request = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'findFirst', () =>
    prisma.serviceRequest.findFirst({
      where,
      select: {
        id: true, category: true, description: true, neighborhoodId: true, neighborhood: { select: { name: true } },
        preferredTime: true, status: true, technicianId: true,
        createdAt: true, acceptedAt: true, completedAt: true, cancelledAt: true,
        technician: { select: { user: { select: { name: true, ...(isClient && { phone: true }) } } } },
        ...(!isClient && {
          street: true, streetNumber: true, floor: true, apartment: true, directions: true,
          client: { select: { phone: true } },
        }),
      },
    }));
  if (!request) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');

  const technicianVisible = Boolean(request.technicianId && request.acceptedAt &&
    ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(request.status));
  const result = {
    id: request.id, category: request.category, description: request.description,
    neighborhoodId: request.neighborhoodId, neighborhoodName: request.neighborhood.name,
    preferredTime: request.preferredTime, status: request.status, technicianId: request.technicianId,
    technicianName: technicianVisible ? request.technician?.user?.name ?? null : null,
    createdAt: request.createdAt, acceptedAt: request.acceptedAt, completedAt: request.completedAt, cancelledAt: request.cancelledAt,
  };
  if (isClient && technicianVisible && request.technician?.user?.phone != null) {
    result.technicianPhone = request.technician.user.phone;
  }
  if (!isClient && request.technicianId === actor.technician.id && ['ACCEPTED', 'IN_PROGRESS'].includes(request.status)) {
    result.address = {
      street: request.street, streetNumber: request.streetNumber, floor: request.floor,
      apartment: request.apartment, directions: request.directions,
    };
    result.clientPhone = request.client.phone;
  }
  return result;
}

async function listReceivedServiceOffers(actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  if (actor.role !== 'TECHNICIAN') {
    throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  }
  if (!actor.technician?.id || actor.technician.approvalStatus !== 'APPROVED') {
    throw requestError(403, 'technician-not-approved', 'Tu perfil técnico debe estar aprobado para realizar esta acción.');
  }
  const instant = new Date(now());
  const offers = await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'findMany', () =>
    prisma.serviceOffer.findMany({
      where: {
        technicianId: actor.technician.id, status: 'PENDING', expiresAt: { gt: instant },
        request: { is: { status: 'PENDING' } },
      },
      select: {
        id: true, status: true, createdAt: true, expiresAt: true,
        request: { select: {
          id: true, category: true, description: true, neighborhoodId: true,
          neighborhood: { select: { name: true } }, preferredTime: true, status: true,
        } },
      },
    }));
  return offers.map(offer => ({
    id: offer.request.id, category: offer.request.category, description: offer.request.description,
    neighborhoodId: offer.request.neighborhoodId, neighborhoodName: offer.request.neighborhood.name,
    preferredTime: offer.request.preferredTime, status: offer.request.status,
    offer: { id: offer.id, status: offer.status, createdAt: offer.createdAt, expiresAt: offer.expiresAt },
  }));
}

module.exports = { createServiceRequest, lockRequestParticipants, listOwnServiceRequests, getServiceRequestDetail, listReceivedServiceOffers };
