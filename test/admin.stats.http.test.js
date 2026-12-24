const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/index');
const service = require('../src/services/admin.service');

const secret = 'admin-stats-local-http-fixture';
const reference = '2026-12-07T15:00:00.000Z';
async function setup(t, options = {}) {
  const actor = { id: 'e0550000-0000-4000-8000-000000000001', role: 'ADMIN', accountStatus: 'ACTIVE', ...options.actor };
  let queries = 0;
  const prisma = { user: { findUnique: async () => actor }, $queryRaw: async () => {
    queries++;
    if (options.failure) throw Error('private-connection-password-sql');
    return [{ current_total: 13, current_accepted: 10, previous_total: 1, previous_accepted: 1,
      historical_total: 14, historical_accepted: 11, pending_total: 3, pending_active: 1, pending_old: 2,
      approved_active: 5, available_now: 2, pending_approval: 1 }];
  } };
  const original = service.getAdminStats;
  t.mock.method(service, 'getAdminStats', (user, config) => original(user, { ...config, now: () => new Date(reference) }));
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { queries: () => queries, send: ({ query = '', token = jwt.sign({ userId: actor.id, role: actor.role }, secret, { expiresIn: 3600 }) } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/admin/stats${query}`, {
      headers: token === null ? {} : { Authorization: `Bearer ${token}` },
    }) };
}

test('HTTP stats: contrato agregado exacto, fechas UTC y reloj interno controlado', async t => {
  const f = await setup(t), response = await f.send();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['filters', 'generatedAt', 'matchRate', 'pendingRequests', 'technicians']);
  assert.equal(body.generatedAt, reference);
  assert.deepEqual(body.filters, { excludeTestUsers: true, excludeAdminModeration: true });
  assert.equal(body.matchRate.current.value, 76.92);
  assert.deepEqual(body.pendingRequests, { total: 3, withActiveOffer: 1, withoutActiveOffer: 2, olderThan24h: 2 });
  assert.deepEqual(body.technicians, { approvedActive: 5, availableNow: 2, pendingApproval: 1 });
  assert.ok(!/password|email|phone|street|description|technicianId|clientId/.test(JSON.stringify(body)));
  assert.equal(f.queries(), 1);
});

for (const [actor, token, status, type] of [
  [{}, null, 401, 'authentication-required'], [{}, 'invalid', 401, 'invalid-token'],
  [{ role: 'CLIENT' }, undefined, 403, 'forbidden'], [{ role: 'TECHNICIAN' }, undefined, 403, 'forbidden'],
  [{ accountStatus: 'SUSPENDED' }, undefined, 403, 'account-suspended'],
]) test(`HTTP stats: ${type} precede a parámetros inválidos`, async t => {
  const f = await setup(t, { actor }), response = await f.send({ token, query: '?asOf=invalid' });
  assert.equal(response.status, status);
  assert.equal((await response.json()).type, `/problems/${type}`);
  assert.equal(f.queries(), 0);
});

test('HTTP stats: token vencido no consulta agregados', async t => {
  const f = await setup(t);
  const token = jwt.sign({ userId: 'e0550000-0000-4000-8000-000000000001', role: 'ADMIN' }, secret, { expiresIn: -1 });
  const response = await f.send({ token });
  assert.equal(response.status, 401); assert.equal((await response.json()).type, '/problems/token-expired');
  assert.equal(f.queries(), 0);
});

test('HTTP stats: no admite asOf, filtros ni simulación temporal por HTTP', async t => {
  const f = await setup(t);
  for (const query of ['?asOf=2026-12-07T15:00:00.000Z', '?excludeTestUsers=false', '?role=CLIENT']) {
    const response = await f.send({ query });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).type, '/problems/validation-error');
  }
  assert.equal(f.queries(), 0);
});

test('HTTP stats: fallo inesperado entrega 500 con traceId y sin datos internos', async t => {
  const logs = []; t.mock.method(console, 'error', value => logs.push(value));
  const f = await setup(t, { failure: true }), response = await f.send();
  assert.equal(response.status, 500);
  assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
  const body = await response.json();
  assert.ok(body.traceId); assert.equal(body.type, '/problems/internal-error');
  assert.ok(!JSON.stringify([body, logs]).includes('private-connection-password-sql'));
});
