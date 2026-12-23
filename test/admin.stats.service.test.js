const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/admin.service');

const actor = { role: 'ADMIN', accountStatus: 'ACTIVE' };
const reference = '2026-12-07T15:00:00.000Z';
const counts = { current_total: 13, current_accepted: 10, previous_total: 1, previous_accepted: 1,
  historical_total: 14, historical_accepted: 11, pending_total: 3, pending_active: 1, pending_old: 2,
  approved_active: 5, available_now: 2, pending_approval: 1 };
const goldenExpected = {
  generatedAt: reference, filters: { excludeTestUsers: true, excludeAdminModeration: true },
  matchRate: {
    current: { from: '2026-11-29T15:00:00.000Z', to: '2026-12-06T15:00:00.000Z', accepted: 10, total: 13, value: 76.92 },
    previous: { from: '2026-11-22T15:00:00.000Z', to: '2026-11-29T15:00:00.000Z', accepted: 1, total: 1, value: 100 },
    deltaPp: -23.08,
    historical: { to: '2026-12-06T15:00:00.000Z', accepted: 11, total: 14, value: 78.57 },
  },
  pendingRequests: { total: 3, withActiveOffer: 1, withoutActiveOffer: 2, olderThan24h: 2 },
  technicians: { approvedActive: 5, availableNow: 2, pendingApproval: 1 },
};

test('stats: tres widgets, un reloj y una sola consulta agregada parametrizada', async () => {
  const calls = []; let clocks = 0;
  const prisma = { $queryRaw: async (strings, ...values) => {
    assert.ok(strings.raw); calls.push({ sql: strings.join('?'), values }); return [counts];
  } };
  const result = await service.getAdminStats(actor, { prisma, now: () => { clocks++; return new Date(reference); } });
  assert.deepEqual(result, goldenExpected);
  assert.equal(clocks, 1); assert.equal(calls.length, 1);
  assert.ok(calls[0].values.some(value => value instanceof Date && value.toISOString() === reference));
  assert.match(calls[0].sql, /COALESCE\(uc\.role::text, ''\)/);
  assert.match(calls[0].sql, /"unassignedAt" IS NULL/);
  assert.ok(!/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(calls[0].sql));
});

test('stats: sin datos devuelve porcentajes y comparación null, con conteos cero', async () => {
  const result = await service.getAdminStats(actor, { prisma: { $queryRaw: async () => [
    Object.fromEntries(Object.keys(counts).map(key => [key, 0])),
  ] }, now: () => new Date(reference) });
  for (const period of ['current', 'previous', 'historical']) {
    assert.equal(result.matchRate[period].value, null);
    assert.equal(result.matchRate[period].total, 0);
  }
  assert.equal(result.matchRate.deltaPp, null);
  assert.deepEqual(result.pendingRequests, { total: 0, withActiveOffer: 0, withoutActiveOffer: 0, olderThan24h: 0 });
  assert.deepEqual(result.technicians, { approvedActive: 0, availableNow: 0, pendingApproval: 0 });
});

test('stats: comparación null sin período anterior y redondeo de porcentajes', async () => {
  const result = await service.getAdminStats(actor, { prisma: { $queryRaw: async () => [
    { ...counts, current_total: 4000, current_accepted: 107, previous_total: 0, previous_accepted: 0 },
  ] }, now: () => new Date(reference) });
  assert.equal(result.matchRate.current.value, 2.68);
  assert.equal(result.matchRate.deltaPp, null);
});

for (const user of [{ role: 'CLIENT', accountStatus: 'ACTIVE' }, { role: 'TECHNICIAN', accountStatus: 'ACTIVE' },
  { role: 'ADMIN', accountStatus: 'SUSPENDED' }]) test(`stats: acceso rechazado sin consultar ni leer reloj ${user.role}/${user.accountStatus}`, async () => {
  await assert.rejects(service.getAdminStats(user, { prisma: {}, now: () => { throw Error('clock must not run'); } }),
    error => error.status === 403);
});

test('stats: propaga el fallo con contexto de diagnóstico controlado', async () => {
  const marker = Error('private database details'), diagnostics = new Map();
  await assert.rejects(service.getAdminStats(actor, { prisma: { $queryRaw: async () => { throw marker; } },
    databaseDiagnostics: diagnostics }), error => error === marker);
  assert.deepEqual(diagnostics.get(marker), { modelName: 'ServiceRequest', operation: '$queryRaw' });
});
