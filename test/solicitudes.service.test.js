const test = require('node:test');
const assert = require('node:assert/strict');
const { createServiceRequest, listOwnServiceRequests } = require('../src/services/solicitudes.service');

const clientId = '11111111-1111-4111-8111-111111111111';
const technicianId = '22222222-2222-4222-8222-222222222222';
const technicianUserId = '33333333-3333-4333-8333-333333333333';
const neighborhoodId = '44444444-4444-4444-8444-444444444444';
const requestId = '55555555-5555-4555-8555-555555555555';
const offerId = '66666666-6666-4666-8666-666666666666';
const input = { category: 'GAS', neighborhoodId, technicianId, street: 'Calle', streetNumber: 'S/N', description: 'a'.repeat(20) };
const issuedAt = new Date('2026-11-28T15:00:00.000Z');

function fixture({ missingTechnician = false, deletedAfterLookup = false, accounts, eligible = true,
  active = false, missingNeighborhood = false, failAt } = {}) {
  const calls = [];
  const persisted = [];
  const failure = new Error('private-database-detail');
  const record = async (step, args, result) => {
    calls.push({ step, args });
    if (step === failAt) throw failure;
    return result;
  };
  const tx = {
    technician: {
      findUnique: args => record('lookup', args, missingTechnician ? null : { id: technicianId, userId: technicianUserId }),
      findFirst: args => record('eligibility', args, eligible ? { id: technicianId, serviceRequests: active ? [{ id: 'active' }] : [] } : null),
    },
    neighborhood: { findUnique: args => record('neighborhood', args, missingNeighborhood ? null : { id: neighborhoodId }) },
    $queryRaw: (strings, ...values) => {
      assert.ok(Array.isArray(strings.raw), 'SQL debe ser un tagged template parametrizado');
      const sql = strings.join('?');
      const isAccounts = sql.includes('FROM "User"');
      return record(isAccounts ? 'accounts.lock' : 'technician.lock', { sql, values }, isAccounts
        ? accounts ?? [{ id: clientId, role: 'CLIENT', accountStatus: 'ACTIVE' }, { id: technicianUserId, role: 'TECHNICIAN', accountStatus: 'ACTIVE' }]
        : deletedAfterLookup ? [] : [{ id: technicianId }]);
    },
    serviceRequest: { create: args => record('request.create', args, { ...args.data, id: requestId, name: 'private' }) },
    serviceOffer: { create: args => record('offer.create', args, { ...args.data, id: offerId, phone: 'private' }) },
  };
  const prisma = new Proxy({}, { get(target, key) {
    assert.equal(key, '$transaction', 'Todas las consultas deben usar tx');
    return async (callback, options) => {
      await record('transaction.begin', options);
      try {
        const result = await callback(tx);
        if (failAt === 'transaction.commit') throw failure;
        persisted.push(...calls.filter(call => call.step.endsWith('.create')));
        await record('transaction.commit');
        return result;
      } catch (error) {
        await record('transaction.rollback');
        throw error;
      }
    };
  } });
  const now = () => {
    calls.push({ step: 'clock' });
    return new Date(issuedAt);
  };
  return { prisma, calls, persisted, failure, now };
}

test('bloquea cuentas → técnico, revalida y crea ambos registros con tx en ReadCommitted', async () => {
  const f = fixture();
  const result = await createServiceRequest(input, clientId, f);
  assert.deepEqual(f.calls.map(call => call.step), ['transaction.begin', 'lookup', 'accounts.lock', 'technician.lock',
    'neighborhood', 'eligibility', 'clock', 'request.create', 'offer.create', 'transaction.commit']);
  assert.equal(f.calls[0].args.isolationLevel, 'ReadCommitted');
  const accountsLock = f.calls.find(call => call.step === 'accounts.lock').args;
  assert.match(accountsLock.sql, /ORDER BY "id"\s+FOR SHARE/);
  assert.deepEqual(accountsLock.values, [clientId, technicianUserId]);
  const technicianLock = f.calls.find(call => call.step === 'technician.lock').args;
  assert.match(technicianLock.sql, /FOR UPDATE/);
  assert.deepEqual(technicianLock.values, [technicianId]);
  assert.ok(!accountsLock.sql.includes(clientId));
  assert.ok(!technicianLock.sql.includes(technicianId));
  const eligibility = f.calls.find(call => call.step === 'eligibility').args;
  assert.deepEqual(eligibility.where, {
    id: technicianId, approvalStatus: 'APPROVED', user: { is: { role: 'TECHNICIAN', accountStatus: 'ACTIVE' } },
    specialties: { some: { category: 'GAS' } }, neighborhoods: { some: { neighborhoodId } },
  });
  assert.deepEqual(eligibility.select.serviceRequests, {
    where: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } }, select: { id: true }, take: 1,
  });
  const request = f.calls.find(call => call.step === 'request.create').args;
  assert.deepEqual(request.data, {
    clientId, category: 'GAS', neighborhoodId, street: 'Calle', streetNumber: 'S/N', description: 'a'.repeat(20),
    floor: null, apartment: null, directions: null, preferredTime: 'ANY', status: 'PENDING', technicianId: null,
    createdAt: issuedAt,
  });
  assert.deepEqual(request.select, { id: true, status: true, createdAt: true });
  const offer = f.calls.find(call => call.step === 'offer.create').args;
  assert.deepEqual(offer.data, { requestId, technicianId, status: 'PENDING', createdAt: issuedAt, expiresAt: new Date(issuedAt.getTime() + 86400000) });
  assert.deepEqual(offer.select, { id: true, technicianId: true, status: true, createdAt: true, expiresAt: true });
  assert.deepEqual(result, { id: requestId, status: 'PENDING', createdAt: issuedAt,
    offer: { id: offerId, technicianId, status: 'PENDING', createdAt: issuedAt, expiresAt: new Date('2026-11-29T15:00:00.000Z') } });
  assert.equal(f.persisted.length, 2);
});

for (const [options, status, type] of [
  [{ missingTechnician: true }, 404, 'not-found'], [{ deletedAfterLookup: true }, 404, 'not-found'],
  [{ missingNeighborhood: true }, 404, 'not-found'], [{ eligible: false }, 409, 'technician-not-eligible'],
  [{ active: true }, 409, 'technician-unavailable'],
  [{ accounts: [{ id: clientId, role: 'CLIENT', accountStatus: 'SUSPENDED' }] }, 403, 'account-suspended'],
  [{ accounts: [] }, 401, 'invalid-token'],
  [{ accounts: [{ id: clientId, role: 'ADMIN', accountStatus: 'ACTIVE' }] }, 403, 'forbidden'],
]) {
  test(`rechazo ${type} no deja escrituras: ${JSON.stringify(options)}`, async () => {
    const f = fixture(options);
    await assert.rejects(createServiceRequest(input, clientId, f), error => error.status === status && error.type === `/problems/${type}`);
    assert.equal(f.persisted.length, 0);
    assert.ok(!f.calls.some(call => call.step.endsWith('.create')));
    assert.equal(f.calls.at(-1).step, 'transaction.rollback');
  });
}

for (const failAt of ['lookup', 'accounts.lock', 'technician.lock', 'neighborhood', 'eligibility', 'request.create', 'offer.create', 'transaction.commit']) {
  test(`propaga el fallo ${failAt} sin commit ni registros persistidos en el mock`, async () => {
    const f = fixture({ failAt });
    await assert.rejects(createServiceRequest(input, clientId, f), error => error === f.failure);
    assert.deepEqual(f.persisted, []);
    assert.equal(f.calls.at(-1).step, 'transaction.rollback');
    assert.equal(f.calls.filter(call => call.step === 'transaction.begin').length, 1);
  });
}

test('body inválido se rechaza antes de abrir una transacción', async () => {
  const f = fixture();
  await assert.rejects(createServiceRequest({ ...input, clientId: 'otro' }, clientId, f), error => error.status === 400);
  assert.deepEqual(f.calls, []);
});

test('opciones explícitas se conservan y el horario no interviene en elegibilidad', async () => {
  const f = fixture();
  await createServiceRequest({ ...input, floor: '3', apartment: 'A', directions: 'Timbre', preferredTime: 'AFTERNOON' }, clientId, f);
  const data = f.calls.find(call => call.step === 'request.create').args.data;
  assert.equal(data.preferredTime, 'AFTERNOON');
  assert.equal(data.floor, '3');
  assert.equal(data.apartment, 'A');
  assert.equal(data.directions, 'Timbre');
  assert.ok(!JSON.stringify(f.calls.find(call => call.step === 'eligibility').args).includes('preferredTime'));
});

function listingRow(overrides = {}) {
  return {
    id: requestId, category: 'GAS', description: 'a'.repeat(20), neighborhoodId,
    neighborhood: { name: 'Caballito' }, preferredTime: 'ANY', status: 'ACCEPTED',
    technicianId, technician: { user: { name: 'Técnico aceptado', phone: 'private' } },
    createdAt: issuedAt, acceptedAt: issuedAt,
    street: 'private', phone: 'private', offers: ['private'], clientId,
    ...overrides,
  };
}

test('listado filtra por titular con selección explícita y sin orden, paginación ni filtros de estado', async () => {
  const queries = [];
  const prisma = { serviceRequest: { findMany: async args => { queries.push(args); return [listingRow()]; } } };
  const result = await listOwnServiceRequests(clientId, { prisma });
  assert.deepEqual(queries, [{
    where: { clientId },
    select: {
      id: true, category: true, description: true, neighborhoodId: true,
      neighborhood: { select: { name: true } }, preferredTime: true, status: true,
      technicianId: true, technician: { select: { user: { select: { name: true } } } },
      createdAt: true, acceptedAt: true,
    },
  }]);
  assert.deepEqual(result, [{
    id: requestId, category: 'GAS', description: 'a'.repeat(20), neighborhoodId, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'ACCEPTED', technicianId, technicianName: 'Técnico aceptado',
    createdAt: issuedAt, acceptedAt: issuedAt,
  }]);
});

for (const status of ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
  for (const assigned of [false, true]) {
    for (const accepted of [false, true]) {
      test(`visibilidad del nombre: ${status}, asignado=${assigned}, aceptación=${accepted}`, async () => {
        const row = listingRow({ status, technicianId: assigned ? technicianId : null, acceptedAt: accepted ? issuedAt : null });
        const prisma = { serviceRequest: { findMany: async () => [row] } };
        const [result] = await listOwnServiceRequests(clientId, { prisma });
        assert.equal(result.technicianName, status !== 'PENDING' && assigned && accepted ? 'Técnico aceptado' : null);
        assert.equal(result.technicianId, row.technicianId);
        assert.equal(result.acceptedAt, row.acceptedAt, 'No debe reescribir el historial de acceptedAt');
      });
    }
  }
}

test('sin relación técnica no intenta obtener el nombre ni utiliza el destinatario de una oferta', async () => {
  const prisma = { serviceRequest: { findMany: async () => [listingRow({ technician: null })] } };
  assert.equal((await listOwnServiceRequests(clientId, { prisma }))[0].technicianName, null);
});

test('listado vacío o de muchos registros mantiene una llamada Prisma de lectura', async () => {
  for (const count of [0, 1, 100]) {
    let calls = 0;
    const prisma = new Proxy({}, { get(target, model) {
      assert.equal(model, 'serviceRequest');
      return new Proxy({}, { get(target, operation) {
        assert.equal(operation, 'findMany');
        return async () => { calls++; return Array.from({ length: count }, () => listingRow()); };
      } });
    } });
    const result = await listOwnServiceRequests(clientId, { prisma });
    assert.equal(result.length, count);
    assert.equal(calls, 1);
    if (count === 0) assert.deepEqual(result, []);
  }
});

test('listado propaga el error original con diagnóstico controlado', async () => {
  const failure = new Error('private query');
  const databaseDiagnostics = new Map();
  const prisma = { serviceRequest: { findMany: async () => { throw failure; } } };
  await assert.rejects(listOwnServiceRequests(clientId, { prisma, databaseDiagnostics }), error => error === failure);
  assert.deepEqual(databaseDiagnostics.get(failure), { modelName: 'ServiceRequest', operation: 'findMany' });
});
