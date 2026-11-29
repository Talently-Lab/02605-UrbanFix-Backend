const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/index');

const secret = 'request-creation-test-key';
const clientId = '11111111-1111-4111-8111-111111111111';
const technicianId = '22222222-2222-4222-8222-222222222222';
const technicianUserId = '33333333-3333-4333-8333-333333333333';
const neighborhoodId = '44444444-4444-4444-8444-444444444444';
const requestId = '55555555-5555-4555-8555-555555555555';
const offerId = '66666666-6666-4666-8666-666666666666';
const input = { category: 'GAS', neighborhoodId, technicianId, street: 'Calle privada', streetNumber: 'S/N', description: 'a'.repeat(20) };
const sign = options => jwt.sign({ userId: clientId, role: 'CLIENT' }, secret, { algorithm: 'HS256', expiresIn: 3600, ...options });

async function setup(t, { user = { id: clientId, role: 'CLIENT', accountStatus: 'ACTIVE' },
  lockedClient = user, eligible = true, active = false, missingTechnician = false, missingNeighborhood = false, failAt } = {}) {
  const calls = [];
  const persisted = [];
  const run = async (step, value) => {
    calls.push(step);
    if (step === failAt) throw new Error('private-password-sql');
    return value;
  };
  const tx = {
    technician: {
      findUnique: () => run('lookup', missingTechnician ? null : { id: technicianId, userId: technicianUserId }),
      findFirst: () => run('eligibility', eligible ? { id: technicianId, serviceRequests: active ? [{ id: 'active' }] : [] } : null),
    },
    neighborhood: { findUnique: () => run('neighborhood', missingNeighborhood ? null : { id: neighborhoodId }) },
    $queryRaw: strings => strings.join('').includes('FROM "User"')
      ? run('accounts.lock', [lockedClient, { id: technicianUserId, role: 'TECHNICIAN', accountStatus: 'ACTIVE' }].filter(Boolean))
      : run('technician.lock', [{ id: technicianId }]),
    serviceRequest: { create: ({ data }) => run('request.create', { ...data, id: requestId, name: 'privado', phone: 'privado' }) },
    serviceOffer: { create: ({ data }) => run('offer.create', { ...data, id: offerId, name: 'privado', phone: 'privado' }) },
  };
  const prisma = new Proxy({}, { get(target, model) {
    if (model === 'user') return { findUnique: () => run('authenticate', user) };
    assert.equal(model, '$transaction', 'El cliente externo solo permite autenticación y transacción');
    return async callback => {
      const start = calls.length;
      await run('begin');
      try {
        const result = await callback(tx);
        await run('commit');
        persisted.push(...calls.slice(start).filter(step => step.endsWith('.create')));
        return result;
      } catch (error) {
        await run('rollback');
        throw error;
      }
    };
  } });
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  return { calls, persisted, post: ({ body = input, token = sign(), raw } = {}) => fetch(
    `http://127.0.0.1:${server.address().port}/api/solicitudes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
      body: raw ?? JSON.stringify(body),
    }) };
}

test('creación devuelve 201, Location y proyección exacta después del commit', async t => {
  const f = await setup(t);
  const response = await f.post();
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('location'), `/api/solicitudes/${requestId}`);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  const body = await response.json();
  assert.deepEqual(body, { id: requestId, status: 'PENDING', createdAt: body.createdAt,
    offer: { id: offerId, technicianId, status: 'PENDING', createdAt: body.createdAt, expiresAt: body.offer.expiresAt } });
  assert.match(body.createdAt, /Z$/);
  assert.equal(Date.parse(body.offer.expiresAt) - Date.parse(body.createdAt), 86400000);
  assert.equal(f.calls.at(-1), 'commit');
  assert.equal(f.persisted.length, 2);
});

test('repetir el POST crea nuevamente y no introduce idempotencia', async t => {
  const f = await setup(t);
  assert.equal((await f.post()).status, 201);
  assert.equal((await f.post()).status, 201);
  assert.equal(f.calls.filter(step => step === 'begin').length, 2);
  assert.equal(f.persisted.length, 4);
});

for (const [token, type] of [[null, 'authentication-required'], ['invalid', 'invalid-token'], [sign({ expiresIn: -1 }), 'token-expired']]) {
  test(`autenticación ${type} precede al parser y a la transacción`, async t => {
    const f = await setup(t);
    const response = await f.post({ token, raw: '{' });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.match(response.headers.get('www-authenticate'), /^Bearer realm="urbanfix"/);
    assert.deepEqual(f.calls, []);
  });
}

for (const role of ['TECHNICIAN', 'ADMIN']) {
  test(`${role} no puede crear aunque JWT indique CLIENT`, async t => {
    const f = await setup(t, { user: { id: clientId, role, accountStatus: 'ACTIVE' } });
    const response = await f.post({ raw: '{' });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).type, '/problems/forbidden');
    assert.deepEqual(f.calls, ['authenticate']);
  });
}

test('cuenta suspendida queda bloqueada antes de la transacción', async t => {
  const f = await setup(t, { user: { id: clientId, role: 'CLIENT', accountStatus: 'SUSPENDED' } });
  const response = await f.post();
  assert.equal(response.status, 403);
  assert.equal((await response.json()).type, '/problems/account-suspended');
  assert.deepEqual(f.calls, ['authenticate']);
});

for (const [body, raw, type] of [[{ ...input, clientId: 'otro' }, undefined, 'validation-error'],
  [{ ...input, description: 'short' }, undefined, 'validation-error'], [null, undefined, 'validation-error'],
  [input, '{', 'invalid-json']]) {
  test(`HTTP 400 ${type}: ${raw ?? JSON.stringify(body)}`, async t => {
    const f = await setup(t);
    const response = await f.post({ body, raw });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.deepEqual(f.calls, ['authenticate']);
  });
}

for (const [options, status, type] of [
  [{ missingTechnician: true }, 404, 'not-found'], [{ missingNeighborhood: true }, 404, 'not-found'],
  [{ eligible: false }, 409, 'technician-not-eligible'], [{ active: true }, 409, 'technician-unavailable'],
  [{ lockedClient: { id: clientId, role: 'CLIENT', accountStatus: 'SUSPENDED' } }, 403, 'account-suspended'],
  [{ lockedClient: null }, 401, 'invalid-token'],
]) {
  test(`HTTP ${status} ${type} con rollback simulado`, async t => {
    const f = await setup(t, options);
    const response = await f.post();
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.equal(response.headers.get('location'), null);
    if (status === 401) assert.match(response.headers.get('www-authenticate'), /invalid_token/);
    assert.deepEqual(f.persisted, []);
    assert.equal(f.calls.at(-1), 'rollback');
  });
}

for (const failAt of ['accounts.lock', 'technician.lock', 'request.create', 'offer.create', 'commit']) {
  test(`fallo ${failAt} devuelve 500 seguro, sin Location ni commit exitoso`, async t => {
    const logger = t.mock.method(console, 'error', () => {});
    const f = await setup(t, { failAt });
    const response = await f.post();
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('location'), null);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const body = await response.json();
    assert.equal(body.type, '/problems/internal-error');
    assert.match(body.traceId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.equal(logger.mock.callCount(), 1);
    const log = logger.mock.calls[0].arguments[0];
    assert.equal(JSON.parse(log).traceId, body.traceId);
    for (const text of [JSON.stringify(body), log]) {
      assert.ok(!text.includes('private-password-sql'));
      assert.ok(!text.includes('Calle privada'));
      assert.ok(!text.includes(clientId));
      assert.ok(!text.includes(__dirname));
    }
    assert.deepEqual(f.persisted, []);
  });
}
