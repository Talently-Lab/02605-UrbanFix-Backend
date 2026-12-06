const { Prisma } = require('@prisma/client');
const { validateUserFilters, validateRequestFilters, validateApproval } = require('../validators/admin.validator');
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

module.exports = { listAdminUsers, listAdminRequests, listAdminTechnicians, getAdminTechnician, reviewTechnician };
