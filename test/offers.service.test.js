const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/solicitudes.service');
const id = n => `b6000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const clientId = id(1), technicianId = id(2), technicianUserId = id(3), requestId = id(4);
const instant = new Date('2026-12-05T12:00:00.000Z');

function fixture(options = {}) {
  let state = { request: { id: requestId, clientId, status: 'PENDING', technicianId: null,
    category: 'GAS', neighborhoodId: id(5), acceptedAt: instant, ...options.request }, offers: structuredClone(options.offers || []) };
  const calls = [], diagnostics = new Map();
  const actor = { id: technicianUserId, role: 'TECHNICIAN', technician: { id: technicianId, approvalStatus: 'APPROVED' } };
  const record = (name, args) => { calls.push({ name, args }); if (name === options.failAt) throw new Error('private-database-detail'); };
  const prisma = { $transaction: async (callback, config) => {
    record('transaction', config); const staged = structuredClone(state);
    const tx = {
      $queryRaw: async (strings, ...values) => {
        assert.ok(strings.raw); const sql = strings.join('?');
        const table = ['User', 'Technician', 'ServiceRequest', 'ServiceOffer'].find(table => sql.includes(`FROM "${table}"`));
        record(`lock.${table}`, { sql, values });
        if (table === 'User') return [{ id: clientId, role: 'CLIENT', accountStatus: options.clientStatus || 'ACTIVE' },
          { id: technicianUserId, role: 'TECHNICIAN', accountStatus: options.techStatus || 'ACTIVE' }];
        if (table === 'Technician') return [{ id: technicianId, userId: technicianUserId, approvalStatus: options.approval || 'APPROVED' }];
        if (table === 'ServiceRequest') return options.missing ? [] : [staged.request];
        return staged.offers;
      },
      technician: {
        findUnique: async args => { record('technician.lookup', args); return options.missingTech ? null : { id: technicianId, userId: technicianUserId }; },
        findFirst: async args => { record('eligibility', args); return options.eligible === false ? null : { id: technicianId, serviceRequests: options.active ? [{ id: id(90) }] : [] }; },
      },
      serviceRequest: { findFirst: async args => { record('request.lookup', args); return options.missing ? null : staged.request; } },
      serviceOffer: {
        updateMany: async args => { record('offers.expire', args); let count = 0;
          for (const row of staged.offers) if (row.status === 'PENDING' && row.expiresAt <= instant) { row.status = 'EXPIRED'; count++; }
          return { count }; },
        create: async args => { record('offer.create', args); const row = { id: id(100), ...args.data };
          staged.offers.push(row); return Object.fromEntries(Object.keys(args.select).map(key => [key, row[key]])); },
        update: async args => { record('offer.reject', args); const row = staged.offers.find(row => row.id === args.where.id);
          Object.assign(row, args.data); return Object.fromEntries(Object.keys(args.select).map(key => [key, row[key]])); },
      },
    };
    try { const result = await callback(tx); record('commit'); state = staged; return result; }
    catch (error) { record('rollback'); throw error; }
  } };
  return { prisma, actor, calls, databaseDiagnostics: diagnostics, now: () => { record('clock'); return instant; }, state: () => state };
}
const offer = (status, technician = technicianId, offset = 1) => ({ id: id(10), requestId, technicianId: technician,
  status, createdAt: new Date(instant.getTime() - 86400000), expiresAt: new Date(instant.getTime() + offset), acceptedAt: null, unassignedAt: null });
const reselect = f => service.createServiceOffer(requestId, { technicianId }, clientId, f);

test('reselección crea una oferta nueva en 24 h, bloquea cuentas, técnico, solicitud y ofertas antes del único reloj', async () => {
  const f = fixture({ offers: [offer('RELEASED')] }); const before = structuredClone(f.state().request);
  const result = await reselect(f);
  assert.deepEqual(result, { id: id(100), requestId, technicianId, status: 'PENDING', createdAt: instant, expiresAt: new Date(instant.getTime() + 86400000) });
  assert.deepEqual(f.state().request, before); assert.equal(f.state().offers[0].status, 'RELEASED');
  assert.deepEqual(f.calls.filter(c => c.name.startsWith('lock.')).map(c => c.name), ['lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer']);
  assert.equal(f.calls.filter(c => c.name === 'clock').length, 1);
  assert.ok(f.calls.findIndex(c => c.name === 'clock') > f.calls.findIndex(c => c.name === 'lock.ServiceOffer'));
  assert.equal(f.calls[0].args.isolationLevel, 'ReadCommitted');
  assert.deepEqual(f.calls.find(c => c.name === 'request.lookup').args.where, { id: requestId, clientId });
});

for (const offset of [-1, 0, 1]) test(`reselección: oferta anterior ajena con expiresAt ahora ${offset}ms`, async () => {
  const f = fixture({ offers: [offer('PENDING', id(8), offset)] });
  if (offset > 0) await assert.rejects(reselect(f), e => e.status === 409);
  else { await reselect(f); assert.equal(f.state().offers[0].status, 'EXPIRED'); }
});
for (const status of ['REJECTED','EXPIRED','PENDING']) test(`reselección excluye historial ${status} del candidato sin escrituras`, async () => {
  const f = fixture({ offers: [offer(status, technicianId, 0)] }); const before = structuredClone(f.state());
  await assert.rejects(reselect(f), e => e.status === 409 && e.type === '/problems/technician-not-eligible');
  assert.deepEqual(f.state(), before);
});
for (const options of [{ eligible: false }, { active: true }, { missing: true }, { missingTech: true },
  { clientStatus: 'SUSPENDED' }, { request: { status: 'ACCEPTED' } }, { request: { technicianId } }]) {
  test(`reselección rechaza precondición ${JSON.stringify(options)} sin cambios`, async () => {
    const f = fixture(options), before = structuredClone(f.state());
    await assert.rejects(reselect(f), e => [403,404,409].includes(e.status)); assert.deepEqual(f.state(), before);
  });
}
test('reselección revierte la materialización del vencimiento si falla la creación', async () => {
  const f = fixture({ offers: [offer('PENDING', id(8), 0)], failAt: 'offer.create' }), before = structuredClone(f.state());
  await assert.rejects(reselect(f), /private-database-detail/); assert.deepEqual(f.state(), before);
  assert.equal(f.calls.at(-1).name, 'rollback');
});
test('reselección valida UUID y body sin abrir transacción', async () => {
  for (const body of [null, {}, { technicianId: 'bad' }, { technicianId, status: 'ACCEPTED' }]) {
    const f = fixture(); await assert.rejects(service.createServiceOffer(requestId, body, clientId, f), e => e.status === 400); assert.equal(f.calls.length, 0);
  }
});
test('reselección no permite evadir RN-008 usando mayúsculas en el UUID del técnico', async () => {
  const f = fixture({ offers: [offer('REJECTED')] });
  await assert.rejects(service.createServiceOffer(requestId, { technicianId: technicianId.toUpperCase() }, clientId, f),
    e => e.status === 409 && e.type === '/problems/technician-not-eligible');
});

const reject = f => service.rejectServiceOffer(requestId, f.actor, f);
test('rechazo cambia solo el estado de la oferta dirigida y conserva todos los timestamps', async () => {
  const f = fixture({ offers: [offer('PENDING')] }), before = structuredClone(f.state());
  assert.deepEqual(await reject(f), { requestId, offerId: id(10), status: 'REJECTED' });
  before.offers[0].status = 'REJECTED'; assert.deepEqual(f.state(), before);
  assert.equal(f.calls.filter(c => c.name === 'clock').length, 1);
  assert.deepEqual(f.calls.filter(c => c.name.startsWith('lock.')).map(c => c.name), ['lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer']);
  assert.deepEqual(f.calls.find(c => c.name === 'request.lookup').args.where,
    { id: requestId, offers: { some: { technicianId } } });
});
for (const offset of [-1, 0, 1]) test(`rechazo: vigencia expiresAt ahora ${offset}ms`, async () => {
  const f = fixture({ offers: [offer('PENDING', technicianId, offset)] }), before = structuredClone(f.state());
  if (offset > 0) await reject(f);
  else { await assert.rejects(reject(f), e => e.type === '/problems/offer-not-available'); assert.deepEqual(f.state(), before); }
});
test('rechazo idempotente devuelve el rechazo previo aun con otro estado, trabajo activo y ofertas posteriores', async () => {
  const f = fixture({ request: { status: 'ACCEPTED', technicianId: id(8) }, active: true,
    offers: [offer('REJECTED'), { ...offer('PENDING', id(8)), id: id(11) }] });
  const before = structuredClone(f.state()); assert.deepEqual(await reject(f), { requestId, offerId: id(10), status: 'REJECTED' });
  assert.deepEqual(f.state(), before); assert.ok(!f.calls.some(c => c.name === 'eligibility' || c.name === 'offer.reject'));
});
for (const status of ['ACCEPTED','EXPIRED','RELEASED','CANCELLED']) test(`rechazo ${status} devuelve 409 preservando historia`, async () => {
  const f = fixture({ offers: [offer(status)] }), before = structuredClone(f.state());
  await assert.rejects(reject(f), e => e.status === 409); assert.deepEqual(f.state(), before);
});
for (const options of [{ active: true }, { request: { status: 'CANCELLED' } }, { request: { technicianId: id(8) } },
  { approval: 'PENDING' }, { techStatus: 'SUSPENDED' }]) test(`rechazo revalida ${JSON.stringify(options)}`, async () => {
  const f = fixture({ ...options, offers: [offer('PENDING')] }), before = structuredClone(f.state());
  await assert.rejects(reject(f), e => [403,409].includes(e.status)); assert.deepEqual(f.state(), before);
});
test('rechazo sin oferta propia devuelve 404 aunque la solicitud tenga otras ofertas', async () => {
  const f = fixture({ offers: [offer('PENDING', id(8))] });
  await assert.rejects(reject(f), e => e.status === 404);
});
test('rechazo valida rol y aprobación antes del UUID sin transacción', async () => {
  for (const actor of [{ role: 'CLIENT' }, { role: 'TECHNICIAN' }, { role: 'TECHNICIAN', technician: { id: technicianId, approvalStatus: 'PENDING' } }]) {
    const f = fixture(); await assert.rejects(service.rejectServiceOffer('bad', actor, f), e => e.status === 403); assert.equal(f.calls.length, 0);
  }
});
test('rechazo propaga fallo de escritura sin commit y conserva el estado', async () => {
  const f = fixture({ offers: [offer('PENDING')], failAt: 'offer.reject' }), before = structuredClone(f.state());
  await assert.rejects(reject(f), /private-database-detail/); assert.deepEqual(f.state(), before);
});
