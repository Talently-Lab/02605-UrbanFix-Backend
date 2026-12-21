const { Prisma } = require('@prisma/client');
const { validateUserFilters, validateRequestFilters, validateApproval, validateSuspension } = require('../validators/admin.validator');
const { validateRequestId } = require('../validators/solicitudes.validator');

function adminError(status, type, message) {
  return Object.assign(new Error(message), { status, type: `/problems/${type}` });
}

function requireAdmin(actor) {
  if (actor.role !== 'ADMIN') throw adminError(403, 'forbidden', 'Tu rol no tiene permiso para realizar esta acción.');
  if (actor.accountStatus !== 'ACTIVE') throw adminError(403, 'account-suspended', 'Tu cuenta está suspendida. Contactá al equipo de UrbanFix.');
}

async function query(diagnostics, modelName, operation, action) {
  try { return await action(); }
  catch (error) { diagnostics?.set(error, { modelName, operation }); throw error; }
}

const userSelect = { id: true, name: true, email: true, role: true, accountStatus: true, createdAt: true };
const technicianSelect = {
  id: true, userId: true, approvalStatus: true,
  user: { select: { name: true, email: true, accountStatus: true } },
  specialties: { select: { category: true, licenseNumber: true } },
  neighborhoods: { select: { neighborhood: { select: { id: true, name: true } } } },
};
const technicianDto = ({ user, neighborhoods, ...technician }) => ({ ...technician, ...user,
  neighborhoods: neighborhoods.map(row => row.neighborhood) });

async function listAdminUsers(filters, actor, { prisma, databaseDiagnostics }) {
  requireAdmin(actor);
  const where = validateUserFilters(filters);
  return query(databaseDiagnostics, 'User', 'findMany', () => prisma.user.findMany({ where, select: userSelect }));
}

async function getAdminStats(actor, { prisma, databaseDiagnostics, now = () => new Date() }) {
  requireAdmin(actor);
  const instant = new Date(now()), day = 86400000;
  const cutoff = new Date(instant.getTime() - day);
  const currentFrom = new Date(instant.getTime() - 8 * day);
  const previousFrom = new Date(instant.getTime() - 15 * day);
  const [row] = await query(databaseDiagnostics, 'ServiceRequest', '$queryRaw', () => prisma.$queryRaw`
    WITH bounds AS (
      SELECT ${instant}::timestamptz AS as_of, ${cutoff}::timestamptz AS cutoff,
        ${currentFrom}::timestamptz AS current_from, ${previousFrom}::timestamptz AS previous_from
    ), request_base AS (
      SELECT sr."createdAt", sr.status,
        sr."createdAt" < b.cutoff
          AND NOT (sr."acceptedAt" IS NULL AND COALESCE(uc.role::text, '') = 'ADMIN') AS mature,
        EXISTS (
          SELECT 1 FROM "ServiceOffer" so
          JOIN "Technician" t ON t.id = so."technicianId"
          JOIN "User" u ON u.id = t."userId"
          WHERE so."requestId" = sr.id AND so.status = 'ACCEPTED'
            AND so."unassignedAt" IS NULL AND u."isTestUser" = false
        ) AS matched,
        EXISTS (
          SELECT 1 FROM "ServiceOffer" so
          JOIN "Technician" t ON t.id = so."technicianId"
          JOIN "User" u ON u.id = t."userId"
          WHERE so."requestId" = sr.id AND so.status = 'PENDING'
            AND so."expiresAt" > b.as_of AND u."isTestUser" = false
        ) AS active_offer
      FROM "ServiceRequest" sr
      JOIN "User" cli ON cli.id = sr."clientId"
      LEFT JOIN "User" uc ON uc.id = sr."cancelledById"
      CROSS JOIN bounds b
      WHERE cli."isTestUser" = false
    ), request_metrics AS (
      SELECT
        (count(*) FILTER (WHERE r.mature AND r."createdAt" >= b.current_from))::int AS current_total,
        (count(*) FILTER (WHERE r.mature AND r."createdAt" >= b.current_from AND r.matched))::int AS current_accepted,
        (count(*) FILTER (WHERE r.mature AND r."createdAt" >= b.previous_from AND r."createdAt" < b.current_from))::int AS previous_total,
        (count(*) FILTER (WHERE r.mature AND r."createdAt" >= b.previous_from AND r."createdAt" < b.current_from AND r.matched))::int AS previous_accepted,
        (count(*) FILTER (WHERE r.mature))::int AS historical_total,
        (count(*) FILTER (WHERE r.mature AND r.matched))::int AS historical_accepted,
        (count(*) FILTER (WHERE r.status = 'PENDING'))::int AS pending_total,
        (count(*) FILTER (WHERE r.status = 'PENDING' AND r.active_offer))::int AS pending_active,
        (count(*) FILTER (WHERE r.status = 'PENDING' AND r."createdAt" <= b.cutoff))::int AS pending_old
      FROM request_base r CROSS JOIN bounds b
    ), technician_metrics AS (
      SELECT
        (count(*) FILTER (WHERE t."approvalStatus" = 'APPROVED'))::int AS approved_active,
        (count(*) FILTER (WHERE t."approvalStatus" = 'APPROVED' AND NOT EXISTS (
          SELECT 1 FROM "ServiceRequest" sr WHERE sr."technicianId" = t.id AND sr.status IN ('ACCEPTED', 'IN_PROGRESS')
        )))::int AS available_now,
        (count(*) FILTER (WHERE t."approvalStatus" = 'PENDING'))::int AS pending_approval
      FROM "Technician" t JOIN "User" u ON u.id = t."userId"
      WHERE u."accountStatus" = 'ACTIVE' AND u."isTestUser" = false
    )
    SELECT r.*, t.* FROM request_metrics r CROSS JOIN technician_metrics t
  `);
  const rate = (accepted, total) => total === 0 ? null : Math.round(10000 * accepted / total) / 100;
  const current = { from: currentFrom.toISOString(), to: cutoff.toISOString(), accepted: row.current_accepted,
    total: row.current_total, value: rate(row.current_accepted, row.current_total) };
  const previous = { from: previousFrom.toISOString(), to: currentFrom.toISOString(), accepted: row.previous_accepted,
    total: row.previous_total, value: rate(row.previous_accepted, row.previous_total) };
  return {
    generatedAt: instant.toISOString(), filters: { excludeTestUsers: true, excludeAdminModeration: true },
    matchRate: { current, previous,
      deltaPp: current.value === null || previous.value === null ? null : Number((current.value - previous.value).toFixed(2)),
      historical: { to: cutoff.toISOString(), accepted: row.historical_accepted, total: row.historical_total,
        value: rate(row.historical_accepted, row.historical_total) } },
    pendingRequests: { total: row.pending_total, withActiveOffer: row.pending_active,
      withoutActiveOffer: row.pending_total - row.pending_active, olderThan24h: row.pending_old },
    technicians: { approvedActive: row.approved_active, availableNow: row.available_now, pendingApproval: row.pending_approval },
  };
}

async function listAdminRequests(filters, actor, { prisma, databaseDiagnostics }) {
  requireAdmin(actor);
  const where = validateRequestFilters(filters);
  const requests = await query(databaseDiagnostics, 'ServiceRequest', 'findMany', () => prisma.serviceRequest.findMany({
    where, select: { id: true, category: true, description: true, neighborhoodId: true, neighborhood: { select: { name: true } },
      preferredTime: true, status: true, clientId: true, client: { select: { name: true, email: true } },
      technicianId: true, technician: { select: { user: { select: { name: true } } } },
      createdAt: true, acceptedAt: true, completedAt: true, cancelledAt: true },
  }));
  return requests.map(({ neighborhood, client, technician, ...request }) => ({ ...request,
    neighborhoodName: neighborhood.name, clientName: client.name, clientEmail: client.email, technicianName: technician?.user.name ?? null }));
}

async function listAdminTechnicians(actor, { prisma, databaseDiagnostics }) {
  requireAdmin(actor);
  const technicians = await query(databaseDiagnostics, 'Technician', 'findMany', () => prisma.technician.findMany({ select: technicianSelect }));
  return technicians.map(technicianDto);
}

async function getAdminTechnician(id, actor, { prisma, databaseDiagnostics }) {
  requireAdmin(actor); validateRequestId(id);
  const technician = await query(databaseDiagnostics, 'Technician', 'findUnique', () => prisma.technician.findUnique({ where: { id }, select: technicianSelect }));
  if (!technician) throw adminError(404, 'not-found', 'El recurso solicitado no está disponible.');
  return technicianDto(technician);
}

const notFound = () => adminError(404, 'not-found', 'El recurso solicitado no está disponible.');
const conflict = () => adminError(409, 'invalid-state', 'El estado actual no permite realizar esta acción.');
const uuidList = ids => Prisma.join([...new Set(ids)].sort().map(id => Prisma.sql`${id}::uuid`));

async function lockAccounts(tx, ids, actor, diagnostics) {
  const accounts = await query(diagnostics, 'User', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "role", "accountStatus" FROM "User" WHERE "id" IN (${uuidList(ids)}) ORDER BY "id" FOR UPDATE
  `);
  const current = accounts.find(row => row.id === actor.id);
  if (!current) throw adminError(401, 'invalid-token', 'La sesión no es válida. Iniciá sesión nuevamente.');
  requireAdmin(current);
  return accounts;
}

async function reviewTechnician(id, input, actor, { prisma, databaseDiagnostics }) {
  requireAdmin(actor); validateRequestId(id);
  const { approvalStatus } = validateApproval(input);
  return prisma.$transaction(async tx => {
    const profile = await query(databaseDiagnostics, 'Technician', 'findUnique', () => tx.technician.findUnique({ where: { id }, select: { userId: true } }));
    if (!profile) throw notFound();
    const accounts = await lockAccounts(tx, [actor.id, profile.userId], actor, databaseDiagnostics);
    if (accounts.find(row => row.id === profile.userId)?.role !== 'TECHNICIAN') throw conflict();
    const locked = await query(databaseDiagnostics, 'Technician', '$queryRaw', () => tx.$queryRaw`
      SELECT "id", "userId", "approvalStatus" FROM "Technician" WHERE "id" = ${id}::uuid FOR UPDATE
    `);
    if (!locked.length) throw notFound();
    if (locked[0].approvalStatus === approvalStatus) return { id: locked[0].id, approvalStatus };
    if (locked[0].approvalStatus !== 'PENDING') throw conflict();
    if (approvalStatus === 'APPROVED') {
      const data = await query(databaseDiagnostics, 'Technician', 'findUnique', () => tx.technician.findUnique({
        where: { id }, select: { user: { select: { name: true, email: true, phone: true } },
          specialties: { select: { category: true, licenseNumber: true } }, neighborhoods: { select: { neighborhoodId: true } } },
      }));
      if (![data.user.name, data.user.email, data.user.phone].every(value => typeof value === 'string' && value.trim()) ||
        !data.neighborhoods.length || !data.specialties.length || data.specialties.some(row =>
          ['GAS', 'ELECTRICITY'].includes(row.category) && !(typeof row.licenseNumber === 'string' && row.licenseNumber.trim()))) throw conflict();
    }
    const result = await query(databaseDiagnostics, 'Technician', 'update', () => tx.technician.update({ where: { id }, data: { approvalStatus }, select: { id: true, approvalStatus: true } }));
    return { id: result.id, approvalStatus: result.approvalStatus };
  }, { isolationLevel: 'ReadCommitted' });
}

const accountDto = row => ({ id: row.id, role: row.role, accountStatus: row.accountStatus });
const cancellationDto = row => ({ id: row.id, status: row.status, cancelledAt: row.cancelledAt, cancelledById: row.cancelledById });

async function targetAccount(tx, id, diagnostics) {
  const target = await query(diagnostics, 'User', 'findUnique', () => tx.user.findUnique({
    where: { id }, select: { id: true, role: true, technician: { select: { id: true } } },
  }));
  if (!target) throw notFound();
  if (!['CLIENT', 'TECHNICIAN'].includes(target.role)) throw adminError(403, 'forbidden', 'Solo se pueden administrar cuentas de clientes y técnicos.');
  if (target.role === 'TECHNICIAN' && !target.technician) throw conflict();
  return target;
}

async function lockModerationScope(tx, scope, actor, diagnostics) {
  const discover = () => query(diagnostics, 'ServiceRequest', 'findMany', () => tx.serviceRequest.findMany({
    where: scope.requestId ? { id: scope.requestId } : scope.target.role === 'CLIENT'
      ? { clientId: scope.target.id, status: { in: ['PENDING', 'ACCEPTED', 'IN_PROGRESS'] } }
      : { OR: [{ technicianId: scope.target.technician.id, status: { in: ['ACCEPTED', 'IN_PROGRESS'] } },
        { offers: { some: { technicianId: scope.target.technician.id, status: 'PENDING' } } }] },
    select: { id: true, clientId: true, technicianId: true, technician: { select: { userId: true } },
      offers: { where: { status: 'PENDING' }, select: { technicianId: true, technician: { select: { userId: true } } } } },
  }));
  const accountIds = rows => [...new Set([actor.id, ...(scope.target ? [scope.target.id] : []),
    ...rows.flatMap(row => [row.clientId, ...(row.technician ? [row.technician.userId] : []), ...row.offers.map(offer => offer.technician.userId)])])];
  const before = await discover();
  if (scope.requestId && !before.length) throw notFound();
  const accounts = await lockAccounts(tx, accountIds(before), actor, diagnostics);
  const graph = await discover();
  // A new participant committed before the account locks requires a fresh operation, never a lock out of order.
  const lockedAccountIds = new Set(accounts.map(row => row.id));
  if (accountIds(graph).some(id => !lockedAccountIds.has(id))) throw conflict();
  const technicianIds = [...new Set([...(scope.target?.role === 'TECHNICIAN' ? [scope.target.technician.id] : []),
    ...graph.flatMap(row => [...(row.technicianId ? [row.technicianId] : []), ...row.offers.map(offer => offer.technicianId)])])];
  if (technicianIds.length) await query(diagnostics, 'Technician', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "userId", "approvalStatus" FROM "Technician" WHERE "id" IN (${uuidList(technicianIds)}) ORDER BY "id" FOR UPDATE
  `);
  const ids = graph.map(row => row.id);
  if (!ids.length) return { accounts, requests: [], offers: [] };
  const requests = await query(diagnostics, 'ServiceRequest', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "clientId", "technicianId", "status", "acceptedAt", "updatedAt", "cancelledAt", "cancelledById"
    FROM "ServiceRequest" WHERE "id" IN (${uuidList(ids)}) ORDER BY "id" FOR UPDATE
  `);
  const offers = await query(diagnostics, 'ServiceOffer', '$queryRaw', () => tx.$queryRaw`
    SELECT "id", "requestId", "technicianId", "status", "acceptedAt", "unassignedAt", "expiresAt"
    FROM "ServiceOffer" WHERE "requestId" IN (${uuidList(ids)}) ORDER BY "id" FOR UPDATE
  `);
  return { accounts, requests, offers };
}

async function cancelRequests(tx, requests, actor, instant, diagnostics) {
  if (!requests.length) return;
  const ids = requests.map(row => row.id);
  const result = await query(diagnostics, 'ServiceRequest', 'updateMany', () => tx.serviceRequest.updateMany({
    where: { id: { in: ids }, status: { in: ['PENDING', 'ACCEPTED', 'IN_PROGRESS'] } },
    data: { status: 'CANCELLED', cancelledAt: instant, cancelledById: actor.id, updatedAt: instant },
  }));
  if (result.count !== ids.length) throw conflict();
  for (const [status, expiresAt] of [['CANCELLED', { gt: instant }], ['EXPIRED', { lte: instant }]]) {
    await query(diagnostics, 'ServiceOffer', 'updateMany', () => tx.serviceOffer.updateMany({
      where: { requestId: { in: ids }, status: 'PENDING', expiresAt }, data: { status },
    }));
  }
}

async function suspendAccount(id, input, actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  requireAdmin(actor); validateRequestId(id);
  const { confirmInProgressCancellation } = validateSuspension(input);
  return prisma.$transaction(async tx => {
    const target = await targetAccount(tx, id, databaseDiagnostics);
    const { accounts, requests, offers } = await lockModerationScope(tx, { target }, actor, databaseDiagnostics);
    const instant = new Date(now()), account = accounts.find(row => row.id === target.id);
    if (!account) throw notFound();
    if (account.role !== target.role) throw conflict();
    if (account.accountStatus === 'SUSPENDED') return accountDto(account);
    const running = requests.filter(row => row.status === 'IN_PROGRESS' &&
      (target.role === 'CLIENT' ? row.clientId === target.id : row.technicianId === target.technician.id));
    if (running.length && !confirmInProgressCancellation) throw adminError(409, 'invalid-state', 'La suspensión requiere confirmar la cancelación de los trabajos en curso. No se realizaron cambios.');
    if (target.role === 'CLIENT') {
      await cancelRequests(tx, requests.filter(row => ['PENDING', 'ACCEPTED', 'IN_PROGRESS'].includes(row.status)), actor, instant, databaseDiagnostics);
    } else {
      const accepted = requests.filter(row => row.status === 'ACCEPTED' && row.technicianId === target.technician.id);
      const acceptedIds = accepted.map(row => row.id);
      if (acceptedIds.length) {
        const assigned = offers.filter(row => acceptedIds.includes(row.requestId) && row.technicianId === target.technician.id && row.status === 'ACCEPTED' && row.unassignedAt === null);
        if (accepted.some(row => assigned.filter(offer => offer.requestId === row.id).length !== 1)) throw conflict();
        const withdrawn = await query(databaseDiagnostics, 'ServiceOffer', 'updateMany', () => tx.serviceOffer.updateMany({
          where: { id: { in: assigned.map(row => row.id) }, status: 'ACCEPTED', unassignedAt: null }, data: { unassignedAt: instant },
        }));
        if (withdrawn.count !== acceptedIds.length) throw conflict();
        const returned = await query(databaseDiagnostics, 'ServiceRequest', 'updateMany', () => tx.serviceRequest.updateMany({
          where: { id: { in: acceptedIds }, status: 'ACCEPTED', technicianId: target.technician.id }, data: { status: 'PENDING', technicianId: null, updatedAt: instant },
        }));
        if (returned.count !== acceptedIds.length) throw conflict();
      }
      await cancelRequests(tx, running, actor, instant, databaseDiagnostics);
      for (const [status, expiresAt] of [['RELEASED', { gt: instant }], ['EXPIRED', { lte: instant }]]) {
        await query(databaseDiagnostics, 'ServiceOffer', 'updateMany', () => tx.serviceOffer.updateMany({
          where: { technicianId: target.technician.id, status: 'PENDING', expiresAt }, data: { status },
        }));
      }
    }
    const result = await query(databaseDiagnostics, 'User', 'update', () => tx.user.update({ where: { id: target.id }, data: { accountStatus: 'SUSPENDED' }, select: { id: true, role: true, accountStatus: true } }));
    return accountDto(result);
  }, { isolationLevel: 'ReadCommitted' });
}

async function reactivateAccount(id, actor, { prisma, databaseDiagnostics }) {
  requireAdmin(actor); validateRequestId(id);
  return prisma.$transaction(async tx => {
    const target = await targetAccount(tx, id, databaseDiagnostics);
    const accounts = await lockAccounts(tx, [actor.id, target.id], actor, databaseDiagnostics);
    const account = accounts.find(row => row.id === target.id);
    if (!account) throw notFound();
    if (account.role !== target.role) throw conflict();
    if (account.accountStatus === 'ACTIVE') return accountDto(account);
    const result = await query(databaseDiagnostics, 'User', 'update', () => tx.user.update({ where: { id: target.id }, data: { accountStatus: 'ACTIVE' }, select: { id: true, role: true, accountStatus: true } }));
    return accountDto(result);
  }, { isolationLevel: 'ReadCommitted' });
}

async function cancelAdminRequest(id, actor, { prisma, now = () => new Date(), databaseDiagnostics }) {
  requireAdmin(actor); validateRequestId(id);
  return prisma.$transaction(async tx => {
    const { requests } = await lockModerationScope(tx, { requestId: id }, actor, databaseDiagnostics);
    const instant = new Date(now()), request = requests[0];
    if (!request) throw notFound();
    if (request.status === 'CANCELLED' && request.cancelledById === actor.id) return cancellationDto(request);
    if (!['PENDING', 'ACCEPTED', 'IN_PROGRESS'].includes(request.status)) throw conflict();
    await cancelRequests(tx, [request], actor, instant, databaseDiagnostics);
    return { id: request.id, status: 'CANCELLED', cancelledAt: instant, cancelledById: actor.id };
  }, { isolationLevel: 'ReadCommitted' });
}

module.exports = { getAdminStats, listAdminUsers, listAdminRequests, listAdminTechnicians, getAdminTechnician, reviewTechnician, suspendAccount, reactivateAccount, cancelAdminRequest };
