const { validateRequestCreation, validateRequestId, validateOfferSelection } = require('../validators/solicitudes.validator');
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

async function lockRequestOffers(tx, id, databaseDiagnostics, releaseTechnicianId) {
  const requests = await databaseOperation(databaseDiagnostics, 'ServiceRequest', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "clientId", "status", "technicianId", "category", "neighborhoodId", "acceptedAt",
      "updatedAt", "completedAt", "cancelledAt", "cancelledById"
    FROM "ServiceRequest" WHERE "id" = ${id}::uuid FOR UPDATE
  `);
  if (!requests.length) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
  const offers = await databaseOperation(databaseDiagnostics, 'ServiceOffer', '$queryRaw', () => releaseTechnicianId ? tx.$queryRaw`
    SELECT "id", "requestId", "technicianId", "status", "expiresAt", "acceptedAt", "unassignedAt"
    FROM "ServiceOffer"
    WHERE "requestId" = ${id}::uuid OR ("technicianId" = ${releaseTechnicianId}::uuid AND "status" = 'PENDING')
    ORDER BY "id" FOR UPDATE
  ` : tx.$queryRaw`
    SELECT "id", "requestId", "technicianId", "status", "expiresAt", "acceptedAt", "unassignedAt"
    FROM "ServiceOffer" WHERE "requestId" = ${id}::uuid ORDER BY "id" FOR UPDATE
  `);
  return { request: requests[0], offers };
}

async function createServiceOffer(id, input, clientId, { prisma, now = () => new Date(), databaseDiagnostics }) {
  validateRequestId(id);
  const { technicianId } = validateOfferSelection(input);
  return prisma.$transaction(async tx => {
    const owned = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'findFirst', () =>
      tx.serviceRequest.findFirst({ where: { id, clientId }, select: { id: true } }));
    if (!owned) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
    await lockRequestParticipants(tx, clientId, technicianId, databaseDiagnostics);
    const { request, offers } = await lockRequestOffers(tx, id, databaseDiagnostics);
    if (request.clientId !== clientId) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
    const instant = new Date(now());
    if (request.status !== 'PENDING' || request.technicianId !== null) {
      throw requestError(409, 'invalid-state', 'El estado actual de la solicitud no permite realizar esta acción.');
    }
    if (offers.some(offer => offer.status === 'PENDING' && offer.expiresAt > instant)) {
      throw requestError(409, 'active-offer-exists', 'La solicitud ya tiene una oferta vigente.');
    }
    const technician = await databaseOperation(databaseDiagnostics, 'Technician', 'findFirst', () =>
      tx.technician.findFirst({
        where: { id: technicianId, ...technicianProfileEligibilityWhere(request) },
        select: { id: true, serviceRequests: { where: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } }, select: { id: true }, take: 1 } },
      }));
    if (!technician) {
      throw requestError(409, 'technician-not-eligible', 'El técnico seleccionado ya no cumple los requisitos para recibir esta solicitud.');
    }
    if (offers.some(offer => offer.technicianId.toLowerCase() === technicianId.toLowerCase() &&
      (['REJECTED', 'EXPIRED'].includes(offer.status) || (offer.status === 'PENDING' && offer.expiresAt <= instant)))) {
      throw requestError(409, 'technician-excluded', 'Ese técnico ya rechazó esta solicitud o dejó vencer su oferta. Elegí otro técnico.');
    }
    if (offers.some(offer => offer.technicianId.toLowerCase() === technicianId.toLowerCase() &&
      offer.status === 'ACCEPTED' && offer.unassignedAt != null)) {
      throw requestError(409, 'technician-excluded', 'Ese técnico fue desasignado de esta solicitud por suspensión. Elegí otro técnico.');
    }
    if (technician.serviceRequests.length) throw requestError(409, 'technician-unavailable', 'El técnico ya tiene un trabajo activo.');
    if (offers.some(offer => offer.status === 'PENDING' && offer.expiresAt <= instant)) {
      await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'updateMany', () => tx.serviceOffer.updateMany({
        where: { requestId: id, status: 'PENDING', expiresAt: { lte: instant } }, data: { status: 'EXPIRED' },
      }));
    }
    return databaseOperation(databaseDiagnostics, 'ServiceOffer', 'create', () => tx.serviceOffer.create({
      data: { requestId: id, technicianId, status: 'PENDING', createdAt: instant, expiresAt: new Date(instant.getTime() + 86400000) },
      select: { id: true, requestId: true, technicianId: true, status: true, createdAt: true, expiresAt: true },
    }));
  }, { isolationLevel: 'ReadCommitted' });
}

function validateOfferTechnician(id, actor) {
  if (actor.role !== 'TECHNICIAN') throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  if (!actor.technician?.id || actor.technician.approvalStatus !== 'APPROVED') {
    throw requestError(403, 'technician-not-approved', 'Tu perfil técnico debe estar aprobado para realizar esta acción.');
  }
  validateRequestId(id);
}

async function lockOfferTechnician(tx, id, actor, databaseDiagnostics) {
  const technicianId = actor.technician.id;
  const related = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'findFirst', () =>
    tx.serviceRequest.findFirst({ where: { id, offers: { some: { technicianId } } }, select: { clientId: true } }));
  if (!related) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
  const accounts = await databaseOperation(databaseDiagnostics, 'User', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "role", "accountStatus" FROM "User"
    WHERE "id" IN (${related.clientId}::uuid, ${actor.id}::uuid) ORDER BY "id" FOR SHARE
  `);
  const account = accounts.find(row => row.id === actor.id);
  if (!account) throw requestError(401, 'invalid-token', 'La sesión no es válida. Iniciá sesión nuevamente.');
  if (account.accountStatus !== 'ACTIVE') throw requestError(403, 'account-suspended', 'Tu cuenta está suspendida. Contactá al equipo de UrbanFix.');
  if (account.role !== 'TECHNICIAN') throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  const locked = await databaseOperation(databaseDiagnostics, 'Technician', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "userId", "approvalStatus" FROM "Technician" WHERE "id" = ${technicianId}::uuid FOR UPDATE
  `);
  if (!locked.length || locked[0].userId !== actor.id || locked[0].approvalStatus !== 'APPROVED') {
    throw requestError(403, 'technician-not-approved', 'Tu perfil técnico debe estar aprobado para realizar esta acción.');
  }
}

async function rejectServiceOffer(id, actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  validateOfferTechnician(id, actor);
  const technicianId = actor.technician.id;
  return prisma.$transaction(async tx => {
    await lockOfferTechnician(tx, id, actor, databaseDiagnostics);
    const { request, offers } = await lockRequestOffers(tx, id, databaseDiagnostics);
    const instant = new Date(now());
    const own = offers.filter(offer => offer.technicianId === technicianId);
    if (!own.length) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
    const rejected = own.find(offer => offer.status === 'REJECTED');
    if (rejected) return { requestId: id, offerId: rejected.id, status: 'REJECTED' };
    if (request.status !== 'PENDING' || request.technicianId !== null) {
      throw requestError(409, 'invalid-state', 'El estado actual de la solicitud no permite realizar esta acción.');
    }
    const offer = own.find(offer => offer.status === 'PENDING' && offer.expiresAt > instant);
    if (!offer) throw requestError(409, 'offer-not-available', 'La oferta ya no está disponible para esta operación.');
    const technician = await databaseOperation(databaseDiagnostics, 'Technician', 'findFirst', () => tx.technician.findFirst({
      where: { id: technicianId },
      select: { serviceRequests: { where: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } }, select: { id: true }, take: 1 } },
    }));
    if (technician.serviceRequests.length) throw requestError(409, 'technician-unavailable', 'El técnico ya tiene un trabajo activo.');
    const result = await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'update', () => tx.serviceOffer.update({
      where: { id: offer.id }, data: { status: 'REJECTED' }, select: { id: true, requestId: true, status: true },
    }));
    return { requestId: result.requestId, offerId: result.id, status: result.status };
  }, { isolationLevel: 'ReadCommitted' });
}

async function acceptServiceOffer(id, actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  validateOfferTechnician(id, actor);
  const technicianId = actor.technician.id;
  return prisma.$transaction(async tx => {
    await lockOfferTechnician(tx, id, actor, databaseDiagnostics);
    const { request, offers } = await lockRequestOffers(tx, id, databaseDiagnostics, technicianId);
    const instant = new Date(now());
    const own = offers.filter(offer => offer.requestId === request.id && offer.technicianId === technicianId);
    if (!own.length) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
    const accepted = own.find(offer => offer.status === 'ACCEPTED' && offer.unassignedAt === null);
    if (request.status === 'ACCEPTED' && request.technicianId === technicianId && accepted) {
      return { id: request.id, status: request.status, technicianId, acceptedAt: request.acceptedAt,
        offer: { id: accepted.id, status: accepted.status } };
    }
    if (request.status !== 'PENDING' || request.technicianId !== null) {
      throw requestError(409, 'invalid-state', 'El estado actual de la solicitud no permite realizar esta acción.');
    }
    const offer = own.find(offer => offer.status === 'PENDING' && offer.expiresAt > instant);
    if (!offer) throw requestError(409, 'offer-not-available', 'La oferta ya no está disponible para esta operación.');
    const technician = await databaseOperation(databaseDiagnostics, 'Technician', 'findFirst', () => tx.technician.findFirst({
      where: { id: technicianId, ...technicianProfileEligibilityWhere(request) },
      select: { id: true, serviceRequests: { where: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } }, select: { id: true }, take: 1 } },
    }));
    if (!technician) throw requestError(409, 'technician-not-eligible', 'El técnico seleccionado ya no cumple los requisitos para recibir esta solicitud.');
    if (technician.serviceRequests.length) throw requestError(409, 'technician-unavailable', 'El técnico ya tiene un trabajo activo.');
    const decision = await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'update', () => tx.serviceOffer.update({
      where: { id: offer.id }, data: { status: 'ACCEPTED', acceptedAt: instant, unassignedAt: null }, select: { id: true, status: true },
    }));
    const assigned = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'update', () => tx.serviceRequest.update({
      where: { id: request.id },
      data: { status: 'ACCEPTED', technicianId, updatedAt: instant, ...(request.acceptedAt === null && { acceptedAt: instant }) },
      select: { id: true, status: true, technicianId: true, acceptedAt: true },
    }));
    for (const [status, expiresAt] of [['RELEASED', { gt: instant }], ['EXPIRED', { lte: instant }]]) {
      await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'updateMany', () => tx.serviceOffer.updateMany({
        where: { technicianId, id: { not: offer.id }, status: 'PENDING', expiresAt }, data: { status },
      }));
    }
    return { id: assigned.id, status: assigned.status, technicianId: assigned.technicianId, acceptedAt: assigned.acceptedAt,
      offer: { id: decision.id, status: decision.status } };
  }, { isolationLevel: 'ReadCommitted' });
}

async function advanceAssignedRequest(id, actor, from, to, timestamp, { prisma, now = () => new Date(), databaseDiagnostics }) {
  validateOfferTechnician(id, actor);
  return prisma.$transaction(async tx => {
    await lockOfferTechnician(tx, id, actor, databaseDiagnostics);
    const { request } = await lockRequestOffers(tx, id, databaseDiagnostics);
    const instant = new Date(now());
    if (request.technicianId !== actor.technician.id) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
    const select = { id: true, status: true, technicianId: true, [timestamp]: true };
    if (request.status === to) return Object.fromEntries(Object.keys(select).map(key => [key, request[key]]));
    if (request.status !== from) throw requestError(409, 'invalid-state', 'El estado actual de la solicitud no permite realizar esta acción.');
    return databaseOperation(databaseDiagnostics, 'ServiceRequest', 'update', () => tx.serviceRequest.update({
      where: { id: request.id }, data: { status: to, updatedAt: instant, [timestamp]: instant }, select,
    }));
  }, { isolationLevel: 'ReadCommitted' });
}

const startServiceRequest = (id, actor, options) => advanceAssignedRequest(id, actor, 'ACCEPTED', 'IN_PROGRESS', 'updatedAt', options);
const completeServiceRequest = (id, actor, options) => advanceAssignedRequest(id, actor, 'IN_PROGRESS', 'COMPLETED', 'completedAt', options);

async function cancelOwnServiceRequest(id, actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  if (actor.role !== 'CLIENT') throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  validateRequestId(id);
  return prisma.$transaction(async tx => {
    const accounts = await databaseOperation(databaseDiagnostics, 'User', '$queryRaw', () => tx.$queryRaw`
      SELECT "id", "role", "accountStatus" FROM "User" WHERE "id" = ${actor.id}::uuid FOR SHARE
    `);
    const account = accounts.find(row => row.id === actor.id);
    if (!account) throw requestError(401, 'invalid-token', 'La sesión no es válida. Iniciá sesión nuevamente.');
    if (account.accountStatus !== 'ACTIVE') throw requestError(403, 'account-suspended', 'Tu cuenta está suspendida. Contactá al equipo de UrbanFix.');
    if (account.role !== 'CLIENT') throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
    const { request } = await lockRequestOffers(tx, id, databaseDiagnostics);
    const instant = new Date(now());
    if (request.clientId !== actor.id) throw requestError(404, 'not-found', 'El recurso solicitado no está disponible.');
    const select = { id: true, status: true, cancelledAt: true, cancelledById: true };
    if (request.status === 'CANCELLED' && request.cancelledById === actor.id) {
      return Object.fromEntries(Object.keys(select).map(key => [key, request[key]]));
    }
    if (request.status !== 'PENDING' || request.technicianId !== null) {
      throw requestError(409, 'invalid-state', 'El estado actual de la solicitud no permite realizar esta acción.');
    }
    const result = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'update', () => tx.serviceRequest.update({
      where: { id: request.id }, data: { status: 'CANCELLED', cancelledAt: instant, cancelledById: actor.id, updatedAt: instant }, select,
    }));
    for (const [status, expiresAt] of [['CANCELLED', { gt: instant }], ['EXPIRED', { lte: instant }]]) {
      await databaseOperation(databaseDiagnostics, 'ServiceOffer', 'updateMany', () => tx.serviceOffer.updateMany({
        where: { requestId: request.id, status: 'PENDING', expiresAt }, data: { status },
      }));
    }
    return result;
  }, { isolationLevel: 'ReadCommitted' });
}

async function listAssignedServiceRequests(actor, { prisma, databaseDiagnostics }) {
  if (actor.role !== 'TECHNICIAN') throw requestError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  if (!actor.technician?.id || actor.technician.approvalStatus !== 'APPROVED') {
    throw requestError(403, 'technician-not-approved', 'Tu perfil técnico debe estar aprobado para realizar esta acción.');
  }
  const requests = await databaseOperation(databaseDiagnostics, 'ServiceRequest', 'findMany', () => prisma.serviceRequest.findMany({
    where: { technicianId: actor.technician.id, status: { in: ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] } },
    select: { id: true, category: true, description: true, neighborhoodId: true, neighborhood: { select: { name: true } },
      preferredTime: true, status: true, acceptedAt: true, completedAt: true, cancelledAt: true },
  }));
  return requests.map(({ neighborhood, ...request }) => ({ ...request, neighborhoodName: neighborhood.name }));
}

module.exports = { createServiceRequest, lockRequestParticipants, listOwnServiceRequests, getServiceRequestDetail, listReceivedServiceOffers, createServiceOffer, rejectServiceOffer, acceptServiceOffer, startServiceRequest, completeServiceRequest, cancelOwnServiceRequest, listAssignedServiceRequests };
