const test = require('node:test');
const assert = require('node:assert/strict');
const { searchEligibleTechnicians } = require('../src/services/tecnicos.service');

const clientId = '11111111-1111-4111-8111-111111111111';
const neighborhoodId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const filters = { category: 'GAS', neighborhoodId };
const now = new Date('2026-11-28T12:00:00.000Z');

function fixture({ request = { clientId, status: 'PENDING', ...filters }, neighborhood = { id: neighborhoodId }, rows = [] } = {}) {
  const calls = [];
  const prisma = {};
  for (const [model, operation, result] of [
    ['neighborhood', 'findUnique', neighborhood], ['serviceRequest', 'findUnique', request],
    ['technician', 'findMany', rows],
  ]) {
    prisma[model] = { [operation]: async args => { calls.push({ model, operation, args }); return result; } };
  }
  return { prisma, calls };
}

test('consulta elegibilidad, disponibilidad y proyección explícita sin datos de User', async () => {
  const f = fixture();
  assert.deepEqual(await searchEligibleTechnicians(filters, clientId, { prisma: f.prisma, now }), []);
  assert.deepEqual(f.calls, [
    { model: 'neighborhood', operation: 'findUnique', args: { where: { id: neighborhoodId }, select: { id: true } } },
    { model: 'technician', operation: 'findMany', args: {
      where: {
        approvalStatus: 'APPROVED', user: { is: { role: 'TECHNICIAN', accountStatus: 'ACTIVE' } },
        specialties: { some: { category: 'GAS' } }, neighborhoods: { some: { neighborhoodId } },
        serviceRequests: { none: { status: { in: ['ACCEPTED', 'IN_PROGRESS'] } } },
      },
      select: {
        id: true, specialties: { select: { category: true } },
        neighborhoods: { select: { neighborhood: { select: { id: true, name: true } } } },
      },
    } },
  ]);
});

test('con requestId excluye rechazos, vencimientos y asignaciones retiradas de esa solicitud', async () => {
  const f = fixture();
  await searchEligibleTechnicians({ ...filters, requestId }, clientId, { prisma: f.prisma, now });
  assert.deepEqual(f.calls[1].args, {
    where: { id: requestId }, select: { clientId: true, status: true, category: true, neighborhoodId: true },
  });
  assert.deepEqual(f.calls[2].args.where.offers, { none: {
    requestId, OR: [{ status: { in: ['REJECTED', 'EXPIRED'] } }, { status: 'PENDING', expiresAt: { lte: now } },
      { status: 'ACCEPTED', unassignedAt: { not: null } }],
  } });
  const { none } = f.calls[2].args.where.offers;
  const excludes = offer => offer.requestId === none.requestId && none.OR.some(condition =>
    condition.status.in ? condition.status.in.includes(offer.status)
      : offer.status === condition.status && (condition.unassignedAt
        ? offer.unassignedAt !== null : offer.expiresAt <= condition.expiresAt.lte));
  for (const [status, offset, expected, unassignedAt = null] of [
    ['PENDING', -1, true], ['PENDING', 0, true], ['PENDING', 1, false],
    ['REJECTED', 1, true], ['EXPIRED', 1, true], ['RELEASED', -1, false],
    ['CANCELLED', -1, false], ['ACCEPTED', -1, false],
    ['ACCEPTED', -1, true, now],
  ]) {
    const offer = { requestId, status, expiresAt: new Date(now.getTime() + offset), unassignedAt };
    assert.equal(excludes(offer), expected, `${status} a ${offset}ms`);
    assert.equal(excludes({ ...offer, requestId: 'otra-solicitud' }), false);
  }
});

test('disponibilidad no excluye PENDING, COMPLETED ni CANCELLED ni consulta horario', async () => {
  const f = fixture();
  await searchEligibleTechnicians({ ...filters, preferredTime: 'MORNING' }, clientId, { prisma: f.prisma, now });
  const where = f.calls.at(-1).args.where;
  for (const status of ['PENDING', 'COMPLETED', 'CANCELLED']) {
    assert.ok(!where.serviceRequests.none.status.in.includes(status));
  }
  assert.equal(where.offers, undefined);
  assert.ok(!JSON.stringify(where).includes('preferredTime'));
});

for (const request of [null, { clientId: 'otro', status: 'PENDING', ...filters }]) {
  test(`solicitud inexistente o ajena devuelve 404 sin buscar técnicos: ${JSON.stringify(request)}`, async () => {
    const f = fixture({ request });
    await assert.rejects(searchEligibleTechnicians({ ...filters, requestId }, clientId, { prisma: f.prisma, now }),
      error => error.status === 404 && error.type === '/problems/not-found');
    assert.ok(f.calls.every(call => call.model !== 'technician'));
  });
}

for (const status of ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
  test(`solicitud propia ${status} devuelve 409`, async () => {
    const f = fixture({ request: { clientId, status, ...filters } });
    await assert.rejects(searchEligibleTechnicians({ ...filters, requestId }, clientId, { prisma: f.prisma, now }),
      error => error.status === 409 && error.type === '/problems/invalid-state');
    assert.ok(f.calls.every(call => call.model !== 'technician'));
  });
}

for (const field of ['category', 'neighborhoodId']) {
  test(`filtro ${field} distinto de solicitud devuelve 400`, async () => {
    const f = fixture();
    const input = { ...filters, requestId, [field]: field === 'category' ? 'PLUMBING' : '44444444-4444-4444-8444-444444444444' };
    await assert.rejects(searchEligibleTechnicians(input, clientId, { prisma: f.prisma, now }),
      error => error.status === 400 && error.errors.some(item => item.field === field));
    assert.ok(f.calls.every(call => call.model !== 'technician'));
  });
}

test('barrio inexistente devuelve 404', async () => {
  const f = fixture({ neighborhood: null });
  await assert.rejects(searchEligibleTechnicians(filters, clientId, { prisma: f.prisma, now }),
    error => error.status === 404 && error.type === '/problems/not-found');
  assert.equal(f.calls.length, 1);
});

test('proyecta únicamente campos públicos y mantiene consultas constantes con 0, 1 o 100 técnicos', async () => {
  for (const count of [0, 1, 100]) {
    const rows = Array.from({ length: count }, (_, id) => ({
      id: String(id), name: 'privado', phone: 'privado', email: 'privado', user: { passwordHash: 'privado' },
      specialties: [{ category: 'GAS', licenseNumber: 'privado' }, { category: 'PLUMBING' }],
      neighborhoods: [{ neighborhood: { id: neighborhoodId, name: 'Caballito', comuna: 6 } }],
    }));
    for (const input of [filters, { ...filters, requestId }]) {
      const f = fixture({ rows });
      const result = await searchEligibleTechnicians(input, clientId, { prisma: f.prisma, now });
      assert.deepEqual(result, rows.map(({ id }) => ({ id, specialties: ['GAS', 'PLUMBING'], neighborhoods: [{ id: neighborhoodId, name: 'Caballito' }] })));
      assert.equal(f.calls.length, input.requestId ? 3 : 2);
    }
  }
});

test('propaga fallos de cada modelo con diagnóstico controlado', async () => {
  for (const [model, operation] of [['neighborhood', 'findUnique'], ['serviceRequest', 'findUnique'], ['technician', 'findMany']]) {
    const f = fixture();
    const error = new Error('private database detail');
    f.prisma[model][operation] = async () => { throw error; };
    const databaseDiagnostics = new Map();
    await assert.rejects(searchEligibleTechnicians({ ...filters, requestId }, clientId, { prisma: f.prisma, now, databaseDiagnostics }),
      actual => actual === error);
    assert.deepEqual(databaseDiagnostics.get(error), { modelName: { neighborhood: 'Neighborhood', serviceRequest: 'ServiceRequest', technician: 'Technician' }[model], operation });
  }
});
