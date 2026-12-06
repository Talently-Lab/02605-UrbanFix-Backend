const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/solicitudes.service');
const id = n => `c6300000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const client = id(1), tech = id(2), user = id(3), request = id(4);
const now = new Date('2026-12-05T18:00:00.000Z');
const first = new Date('2026-12-04T18:00:00.000Z');

test('trabajos: una consulta por asignación vigente, estados autorizados y proyección mínima sin contactos ni ofertas', async () => {
  const calls = [], actor = { role: 'TECHNICIAN', technician: { id: tech, approvalStatus: 'APPROVED' } };
  const row = { id: request, category: 'GAS', description: 'Trabajo asignado al técnico.', neighborhoodId: id(5),
    neighborhood: { name: 'Caballito' }, preferredTime: 'ANY', status: 'COMPLETED', acceptedAt: first, completedAt: now, cancelledAt: null };
  const prisma = { serviceRequest: { findMany: async args => { calls.push(args); return [row]; } } };
  const result = await service.listAssignedServiceRequests(actor, { prisma });
  const { neighborhood, ...fields } = row;
  assert.deepEqual(result, [{ ...fields, neighborhoodName: neighborhood.name }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].where, { technicianId: tech, status: { in: ['ACCEPTED','IN_PROGRESS','COMPLETED','CANCELLED'] } });
  assert.deepEqual(Object.keys(calls[0].select).sort(), Object.keys(row).sort());
  for (const invalid of [{ role: 'CLIENT' }, { role: 'TECHNICIAN' }, { role: 'TECHNICIAN', technician: { id: tech, approvalStatus: 'PENDING' } }]) {
    await assert.rejects(service.listAssignedServiceRequests(invalid, { prisma }), e => e.status === 403);
  }
  assert.equal(calls.length, 1);
});

function fixture(options = {}) {
  let state = { request: { id: request, clientId: client, technicianId: tech, status: 'ACCEPTED',
    acceptedAt: first, updatedAt: first, completedAt: null, cancelledAt: null, cancelledById: null, ...options.request },
  offers: ['PENDING', 'PENDING', 'PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'RELEASED'].map((status, i) => ({
    id: id(10 + i), requestId: request, technicianId: tech, status,
    acceptedAt: status === 'ACCEPTED' ? first : null, unassignedAt: status === 'ACCEPTED' ? first : null,
    expiresAt: new Date(now.getTime() + i - 1),
  })) };
  const calls = [];
  const actor = options.client ? { id: client, role: 'CLIENT' } : {
    id: user, role: 'TECHNICIAN', technician: { id: tech, approvalStatus: 'APPROVED' },
  };
  const record = (name, args) => { calls.push({ name, args }); if (options.failAt === name) throw new Error('controlled'); };
  const prisma = { $transaction: async (callback, config) => {
    record('transaction', config); const staged = structuredClone(state);
    const tx = {
      $queryRaw: async (strings, ...values) => {
        const sql = strings.join('?'); const table = ['User', 'Technician', 'ServiceRequest', 'ServiceOffer'].find(x => sql.includes(`FROM "${x}"`));
        assert.ok(strings.raw); record(`lock.${table}`, { sql, values });
        if (table === 'User') return [{ id: client, role: 'CLIENT', accountStatus: options.accountStatus || 'ACTIVE' },
          { id: user, role: 'TECHNICIAN', accountStatus: options.accountStatus || 'ACTIVE' }];
        if (table === 'Technician') return [{ id: tech, userId: user, approvalStatus: options.approval || 'APPROVED' }];
        if (table === 'ServiceRequest') return options.missing ? [] : [staged.request];
        return staged.offers;
      },
      serviceRequest: {
        findFirst: async args => { record('lookup', args); return options.missing ? null : staged.request; },
        update: async args => { Object.assign(staged.request, args.data); record('update', args);
          return Object.fromEntries(Object.keys(args.select).map(k => [k, staged.request[k]])); },
      },
      serviceOffer: { updateMany: async args => {
        for (const offer of staged.offers) if (offer.status === 'PENDING' &&
          (args.where.expiresAt.gt ? offer.expiresAt > args.where.expiresAt.gt : offer.expiresAt <= args.where.expiresAt.lte)) Object.assign(offer, args.data);
        record(args.data.status, args); return { count: 1 };
      } },
    };
    try { const result = await callback(tx); record('commit'); state = staged; return result; }
    catch (e) { record('rollback'); throw e; }
  } };
  return { prisma, actor, now: () => { record('clock'); return now; }, calls, state: () => state };
}

test('cancelar: PENDING tras D-041 conserva historia y cierra ofertas según un único instante posterior a locks', async () => {
  const f = fixture({ client: true, request: { status: 'PENDING', technicianId: null } });
  const before = structuredClone(f.state());
  const result = await service.cancelOwnServiceRequest(request, f.actor, f);
  assert.deepEqual(result, { id: request, status: 'CANCELLED', cancelledAt: now, cancelledById: client });
  assert.equal(f.state().request.acceptedAt.getTime(), first.getTime());
  assert.equal(f.state().request.technicianId, null);
  assert.deepEqual(f.state().offers.slice(3), before.offers.slice(3));
  assert.deepEqual(f.state().offers.slice(0, 3).map(o => o.status), ['EXPIRED','EXPIRED','CANCELLED']);
  assert.equal(f.calls.filter(c => c.name === 'clock').length, 1);
  assert.ok(f.calls.findIndex(c => c.name === 'clock') > f.calls.findIndex(c => c.name === 'lock.ServiceOffer'));
  const snapshot = structuredClone(f.state());
  assert.deepEqual(await service.cancelOwnServiceRequest(request, f.actor, f), result);
  assert.deepEqual(f.state(), snapshot);
  assert.equal(f.calls.filter(c => c.name === 'update').length, 1);
});
for (const requestData of [
  { status: 'ACCEPTED' }, { status: 'IN_PROGRESS' }, { status: 'COMPLETED' },
  { status: 'PENDING', technicianId: tech }, { status: 'CANCELLED', cancelledById: id(99) },
]) test(`cancelar: estado incompatible ${JSON.stringify(requestData)}`, async () => {
  const f = fixture({ client: true, request: requestData });
  await assert.rejects(service.cancelOwnServiceRequest(request, f.actor, f), e => e.status === 409);
});
for (const [options, status] of [
  [{ request: { clientId: id(99) } },404], [{ missing: true },404], [{ accountStatus: 'SUSPENDED' },403],
]) test(`cancelar: protege titularidad y cuenta ${JSON.stringify(options)}`, async () => {
  const f = fixture({ client: true, ...options });
  await assert.rejects(service.cancelOwnServiceRequest(request, f.actor, f), e => e.status === status);
});
for (const failAt of ['update','CANCELLED','EXPIRED','commit']) test(`cancelar: rollback tras ${failAt}`, async () => {
  const f = fixture({ client: true, failAt, request: { status: 'PENDING', technicianId: null } }), before = structuredClone(f.state());
  await assert.rejects(service.cancelOwnServiceRequest(request, f.actor, f), /controlled/);
  assert.deepEqual(f.state(), before);
});

test('iniciar: transición y reintento preservan primera aceptación, ofertas y updatedAt original', async () => {
  const f = fixture(); const before = structuredClone(f.state());
  const result = await service.startServiceRequest(request, f.actor, f);
  assert.deepEqual(result, { id: request, status: 'IN_PROGRESS', technicianId: tech, updatedAt: now });
  assert.equal(f.state().request.acceptedAt.getTime(), first.getTime());
  assert.deepEqual(f.state().offers, before.offers);
  const writes = f.calls.filter(c => c.name === 'update').length;
  assert.deepEqual(await service.startServiceRequest(request, f.actor, { ...f, now: () => new Date(now.getTime() + 1) }), result);
  assert.equal(f.calls.filter(c => c.name === 'update').length, writes);
  assert.deepEqual(f.calls.slice(1, 7).map(c => c.name), ['lookup','lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer','clock']);
});

for (const status of ['PENDING', 'COMPLETED', 'CANCELLED']) test(`iniciar: ${status} produce conflicto sin cambios`, async () => {
  const f = fixture({ request: { status } }), before = structuredClone(f.state());
  await assert.rejects(service.startServiceRequest(request, f.actor, f), e => e.status === 409);
  assert.deepEqual(f.state(), before);
});

test('completar: registra completedAt una vez, conserva asignación, primera aceptación y ofertas', async () => {
  const f = fixture({ request: { status: 'IN_PROGRESS' } }), before = structuredClone(f.state());
  const result = await service.completeServiceRequest(request, f.actor, f);
  assert.deepEqual(result, { id: request, status: 'COMPLETED', technicianId: tech, completedAt: now });
  assert.deepEqual(f.state().offers, before.offers);
  assert.equal(f.state().request.acceptedAt.getTime(), first.getTime());
  assert.deepEqual(await service.completeServiceRequest(request, f.actor, { ...f, now: () => new Date(now.getTime() + 1) }), result);
  assert.equal(f.calls.filter(c => c.name === 'update').length, 1);
});
for (const status of ['PENDING','ACCEPTED','CANCELLED']) test(`completar: rechaza ${status}`, async () => {
  const f = fixture({ request: { status } });
  await assert.rejects(service.completeServiceRequest(request, f.actor, f), e => e.status === 409);
  assert.equal(f.calls.filter(c => c.name === 'update').length, 0);
});
for (const name of ['startServiceRequest','completeServiceRequest']) {
  for (const [options, actor, status] of [
    [{}, { role: 'CLIENT' }, 403], [{}, { technician: { id: tech, approvalStatus: 'PENDING' } }, 403],
    [{ accountStatus: 'SUSPENDED' }, {}, 403], [{ approval: 'REJECTED' }, {}, 403],
    [{ missing: true }, {}, 404], [{ request: { technicianId: id(99) } }, {}, 404],
    [{ request: { status: 'PENDING', technicianId: null } }, {}, 404],
  ]) test(`${name}: protege rol, aprobación, cuenta y asignación ${JSON.stringify(options)} ${JSON.stringify(actor)}`, async () => {
    const f = fixture(options), before = structuredClone(f.state());
    await assert.rejects(service[name](request, { ...f.actor, ...actor }, f), e => e.status === status);
    assert.deepEqual(f.state(), before);
  });
  for (const failAt of ['update','commit']) test(`${name}: rollback ${failAt}`, async () => {
    const f = fixture({ failAt, request: { status: name === 'startServiceRequest' ? 'ACCEPTED' : 'IN_PROGRESS' } });
    const before = structuredClone(f.state());
    await assert.rejects(service[name](request, f.actor, f), /controlled/);
    assert.deepEqual(f.state(), before);
  });
}
