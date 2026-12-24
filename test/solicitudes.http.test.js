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

async function setupListing(t, { user = { id: clientId, role: 'CLIENT', accountStatus: 'ACTIVE' }, rows = [], fail = false } = {}) {
  const queries = [];
  const prisma = new Proxy({}, { get(target, model) {
    assert.ok(['user', 'serviceRequest'].includes(model), 'El listado solo consulta identidad y solicitudes');
    return new Proxy({}, { get(target, operation) {
      assert.equal(operation, model === 'user' ? 'findUnique' : 'findMany', 'Solo se permiten lecturas');
      return async args => {
        queries.push({ model, operation, args });
        if (model === 'user') return user;
        if (fail) throw new Error('private-password-sql');
        return rows.filter(row => row.clientId === args.where.clientId).map(row => ({ ...row,
          offers: row.offers.filter(offer => offer.status === args.select.offers.where.status &&
            offer.expiresAt > args.select.offers.where.expiresAt.gt).map(offer => ({ expiresAt: offer.expiresAt })),
        }));
      };
    } });
  } });
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  return { queries, get: (token = sign(), suffix = '') => fetch(
    `http://127.0.0.1:${server.address().port}/api/solicitudes/mias${suffix}`,
    { headers: token === null ? {} : { Authorization: `Bearer ${token}` } }) };
}

function ownListingRow(overrides = {}) {
  return {
    id: requestId, clientId, category: 'GAS', description: 'a'.repeat(20), neighborhoodId,
    neighborhood: { name: 'Caballito' }, preferredTime: 'ANY', status: 'ACCEPTED',
    technicianId, technician: { user: { name: 'Técnico aceptado', phone: 'private' } },
    createdAt: new Date('2026-11-28T15:00:00.000Z'), acceptedAt: new Date('2026-11-28T16:00:00.000Z'),
    street: 'private', phone: 'private', passwordHash: 'private', offers: [], ...overrides,
  };
}

test('GET mias devuelve exclusivamente solicitudes propias y campos contractuales con fechas UTC', async t => {
  const f = await setupListing(t, { rows: [ownListingRow(), ownListingRow({ clientId: technicianUserId, id: 'foreign' })] });
  const response = await f.get(sign(), `?clientId=${technicianUserId}&status=CANCELLED&limit=0`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), [{
    id: requestId, category: 'GAS', description: 'a'.repeat(20), neighborhoodId, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'ACCEPTED', technicianId, technicianName: 'Técnico aceptado',
    createdAt: '2026-11-28T15:00:00.000Z', acceptedAt: '2026-11-28T16:00:00.000Z',
    offerExpiresAt: null,
  }]);
  assert.deepEqual(f.queries[1].args.where, { clientId });
  assert.equal(f.queries.length, 2);
});

test('GET mias serializa offerExpiresAt en UTC o null sin exponer la oferta ni su destinatario', async t => {
  const expiresAt = new Date('2100-12-07T15:00:00.123Z');
  const offer = { id: 'private-offer', technicianId: 'private-recipient', status: 'PENDING', expiresAt };
  const rows = [
    ownListingRow({ status: 'PENDING', technicianId: null, technician: null, acceptedAt: null, offers: [offer] }),
    ownListingRow({ status: 'PENDING', offers: [{ ...offer, expiresAt: new Date(0) }] }),
    ownListingRow({ status: 'PENDING', offers: [{ ...offer, status: 'RELEASED' }] }),
    ownListingRow({ status: 'PENDING' }),
    ...['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].map(status => ownListingRow({ status, offers: [offer] })),
  ];
  const f = await setupListing(t, { rows });
  const response = await f.get();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.map(row => row.offerExpiresAt), [expiresAt.toISOString(), ...Array(7).fill(null)]);
  assert.equal(body[0].technicianId, null);
  assert.equal(body[0].technicianName, null);
  for (const row of body) {
    assert.ok(!Object.hasOwn(row, 'offer'));
    assert.ok(!Object.hasOwn(row, 'offers'));
  }
  assert.ok(!JSON.stringify(body).includes('private'));
  assert.equal(f.queries.length, 2);
});

test('GET mias sin solicitudes devuelve 200 []', async t => {
  const f = await setupListing(t);
  const response = await f.get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(f.queries.length, 2);
});

test('GET mias conserva todos los estados y oculta nombre sin aceptación o asignación', async t => {
  const states = ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
  const f = await setupListing(t, { rows: [
    ...states.map(status => ownListingRow({ status })),
    ownListingRow({ status: 'CANCELLED', acceptedAt: null }),
    ownListingRow({ status: 'COMPLETED', technicianId: null, technician: null }),
  ] });
  const response = await f.get();
  assert.equal(response.status, 200);
  const rows = await response.json();
  assert.deepEqual(rows.map(row => row.technicianName), [null, ...Array(4).fill('Técnico aceptado'), null, null]);
  assert.deepEqual(rows.slice(0, 5).map(row => row.status), states);
  assert.equal(rows[0].acceptedAt, '2026-11-28T16:00:00.000Z', 'No se modifica acceptedAt en PENDING');
  for (const row of rows) {
    for (const field of ['phone', 'technicianPhone', 'street', 'clientId', 'offers', 'passwordHash', 'technician']) {
      assert.ok(!Object.hasOwn(row, field));
    }
  }
});

for (const [token, type] of [[null, 'authentication-required'], ['invalid', 'invalid-token'], [sign({ expiresIn: -1 }), 'token-expired']]) {
  test(`GET mias ${type} no consulta Prisma`, async t => {
    const f = await setupListing(t);
    const response = await f.get(token);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.match(response.headers.get('www-authenticate'), /^Bearer realm="urbanfix"/);
    assert.deepEqual(f.queries, []);
  });
}

for (const [user, status, type] of [
  [null, 401, 'invalid-token'],
  [{ id: clientId, role: 'CLIENT', accountStatus: 'SUSPENDED' }, 403, 'account-suspended'],
  [{ id: clientId, role: 'TECHNICIAN', accountStatus: 'ACTIVE', technician: { approvalStatus: 'APPROVED' } }, 403, 'forbidden'],
  [{ id: clientId, role: 'ADMIN', accountStatus: 'ACTIVE' }, 403, 'forbidden'],
]) {
  test(`GET mias deniega identidad persistida ${JSON.stringify(user)}`, async t => {
    const f = await setupListing(t, { user });
    const response = await f.get();
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.equal(f.queries.length, 1);
  });
}

for (const loggerFails of [false, true]) {
  test(`GET mias error sanitizado y contexto GET, loggerFails=${loggerFails}`, async t => {
    const logger = t.mock.method(console, 'error', () => { if (loggerFails) throw new Error('logger failure'); });
    const f = await setupListing(t, { fail: true });
    const response = await f.get();
    assert.equal(response.status, 500);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const body = await response.json();
    assert.equal(body.type, '/problems/internal-error');
    const text = logger.mock.calls[0].arguments[0];
    const log = JSON.parse(text);
    assert.equal(log.traceId, body.traceId);
    assert.match(body.traceId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.equal(log.method, 'GET');
    assert.equal(log.route, '/api/solicitudes/mias');
    assert.equal(log.modelName, 'ServiceRequest');
    assert.equal(log.operation, 'findMany');
    for (const output of [JSON.stringify(body), text]) {
      assert.ok(!output.includes('private-password-sql'));
      assert.ok(!output.includes(clientId));
      assert.ok(!output.includes(__dirname));
    }
  });
}

const detailHttpClient = { id: clientId, role: 'CLIENT', accountStatus: 'ACTIVE' };
const detailHttpTechnician = { id: technicianUserId, role: 'TECHNICIAN', accountStatus: 'ACTIVE',
  technician: { id: technicianId, approvalStatus: 'APPROVED' } };

function detailHttpRow(overrides = {}) {
  return { ...ownListingRow(), completedAt: null, cancelledAt: null,
    street: 'Calle privada', streetNumber: '123', floor: null, apartment: null, directions: null,
    client: { phone: '+5491123456789', email: 'private-client' },
    technician: { user: { name: 'Técnico aceptado', phone: '+5491198765432', email: 'private-tech' } },
    offers: [], ...overrides };
}

function matchesDetailQuery(row, where) {
  return Object.entries(where).every(([field, condition]) => {
    if (field === 'OR') return condition.some(branch => matchesDetailQuery(row, branch));
    if (field === 'offers') return row.offers.some(offer => matchesDetailQuery(offer, condition.some));
    if (condition && typeof condition === 'object') {
      if (Object.hasOwn(condition, 'in')) return condition.in.includes(row[field]);
      if (Object.hasOwn(condition, 'gt')) return row[field] > condition.gt;
      assert.fail(`Operador de consulta no previsto: ${field}`);
    }
    return row[field] === condition;
  });
}

async function setupDetail(t, { user = detailHttpClient, rows = [detailHttpRow()], failAt } = {}) {
  const queries = [];
  const prisma = new Proxy({}, { get(target, model) {
    assert.ok(['user', 'serviceRequest'].includes(model));
    return new Proxy({}, { get(target, operation) {
      assert.equal(operation, model === 'user' ? 'findUnique' : 'findFirst', 'Solo lecturas de identidad y detalle');
      return async args => {
        queries.push({ model, operation, args });
        if (model === failAt) throw Object.assign(new Error('private-db-password Calle privada +5491123456789'),
          { meta: { detail: 'private-db-password' } });
        return model === 'user' ? user : rows.find(row => matchesDetailQuery(row, args.where)) ?? null;
      };
    } });
  } });
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const token = jwt.sign({ userId: user?.id ?? clientId, role: user?.role ?? 'CLIENT' }, secret,
    { algorithm: 'HS256', expiresIn: 3600 });
  return { queries, get: (id = requestId, auth = token) => fetch(
    `http://127.0.0.1:${server.address().port}/api/solicitudes/${id}`,
    { headers: auth === null ? {} : { Authorization: `Bearer ${auth}` } }) };
}

function expectedGeneralDetail(row) {
  return { id: row.id, category: row.category, description: row.description,
    neighborhoodId: row.neighborhoodId, neighborhoodName: row.neighborhood.name,
    preferredTime: row.preferredTime, status: row.status, technicianId: row.technicianId,
    technicianName: row.status === 'PENDING' ? null : 'Técnico aceptado',
    createdAt: row.createdAt.toISOString(), acceptedAt: row.acceptedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null, cancelledAt: row.cancelledAt?.toISOString() ?? null };
}

for (const status of ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
  test(`detalle HTTP CLIENT titular ${status}: contrato y privacidad`, async t => {
    const row = detailHttpRow({ status, technicianId: status === 'PENDING' ? null : technicianId,
      acceptedAt: status === 'PENDING' ? null : new Date('2026-11-28T16:00:00Z') });
    const f = await setupDetail(t, { rows: [row] });
    const response = await f.get();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    const expected = expectedGeneralDetail(row);
    if (status !== 'PENDING') expected.technicianPhone = '+5491198765432';
    assert.deepEqual(await response.json(), expected);
    assert.equal(f.queries.length, 2);
  });
}

for (const status of ['PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
  test(`detalle HTTP TECHNICIAN ${status}: contrato y D-043`, async t => {
    const row = detailHttpRow({ status, technicianId: status === 'PENDING' ? null : technicianId,
      acceptedAt: status === 'PENDING' ? null : new Date('2026-11-28T16:00:00Z'),
      completedAt: status === 'COMPLETED' ? new Date('2026-11-28T17:00:00Z') : null,
      cancelledAt: status === 'CANCELLED' ? new Date('2026-11-28T17:00:00Z') : null,
      offers: [{ technicianId, status: 'PENDING', expiresAt: new Date('2100-01-01T00:00:00Z') }] });
    const f = await setupDetail(t, { user: detailHttpTechnician, rows: [row] });
    const response = await f.get();
    assert.equal(response.status, 200);
    const expected = expectedGeneralDetail(row);
    if (['ACCEPTED', 'IN_PROGRESS'].includes(status)) {
      expected.address = { street: 'Calle privada', streetNumber: '123', floor: null, apartment: null, directions: null };
      expected.clientPhone = '+5491123456789';
    }
    assert.deepEqual(await response.json(), expected);
    assert.equal(f.queries.length, 2);
  });
}

test('detalle HTTP conserva nulls y oculta datos del técnico sin relación técnica o aceptación', async t => {
  for (const row of [detailHttpRow({ technician: null }), detailHttpRow({ acceptedAt: null })]) {
    const f = await setupDetail(t, { rows: [row] });
    const response = await f.get();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.technicianName, null);
    assert.equal(Object.hasOwn(body, 'technicianPhone'), false);
    assert.equal(body.acceptedAt, row.acceptedAt?.toISOString() ?? null);
  }
});

for (const status of ['REJECTED', 'EXPIRED', 'RELEASED', 'CANCELLED', 'ACCEPTED']) {
  test(`detalle HTTP oferta ${status} no habilita acceso`, async t => {
    const row = detailHttpRow({ status: 'PENDING', technicianId: null, acceptedAt: null,
      offers: [{ technicianId, status, expiresAt: new Date('2100-01-01T00:00:00Z') }] });
    const f = await setupDetail(t, { user: detailHttpTechnician, rows: [row] });
    const response = await f.get();
    assert.equal(response.status, 404);
    assert.equal((await response.json()).type, '/problems/not-found');
  });
}

test('detalle HTTP oferta PENDING vencida o dirigida a otro técnico no habilita acceso', async t => {
  for (const offer of [
    { technicianId, status: 'PENDING', expiresAt: new Date('2000-01-01T00:00:00Z') },
    { technicianId: clientId, status: 'PENDING', expiresAt: new Date('2100-01-01T00:00:00Z') },
  ]) {
    const f = await setupDetail(t, { user: detailHttpTechnician,
      rows: [detailHttpRow({ status: 'PENDING', technicianId: null, offers: [offer] })] });
    assert.equal((await f.get()).status, 404);
  }
});

test('detalle HTTP 404 idéntico para inexistente, cliente ajeno y técnico sin relación', async t => {
  const expected = { type: '/problems/not-found', title: 'Recurso no encontrado', status: 404,
    detail: 'El recurso solicitado no está disponible.' };
  for (const options of [{ rows: [] }, { rows: [detailHttpRow({ clientId: technicianUserId })] },
    { user: detailHttpTechnician, rows: [detailHttpRow({ technicianId: clientId })] }]) {
    const f = await setupDetail(t, options);
    const response = await f.get();
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    assert.deepEqual(await response.json(), expected);
  }
});

test('detalle HTTP UUID incorrecto devuelve 400 sin leer solicitudes', async t => {
  const f = await setupDetail(t);
  const response = await f.get('bad');
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.type, '/problems/validation-error');
  assert.ok(body.errors.some(error => error.field === 'id'));
  assert.equal(f.queries.length, 1);
});

for (const [user, type] of [
  [{ id: clientId, role: 'ADMIN', accountStatus: 'ACTIVE' }, 'forbidden'],
  [{ ...detailHttpTechnician, technician: null }, 'technician-not-approved'],
  ...['PENDING', 'REJECTED'].map(approvalStatus => [
    { ...detailHttpTechnician, technician: { id: technicianId, approvalStatus } }, 'technician-not-approved']),
  [{ ...detailHttpClient, accountStatus: 'SUSPENDED' }, 'account-suspended'],
]) {
  test(`detalle HTTP ${type} precede al UUID inválido: ${JSON.stringify(user)}`, async t => {
    const f = await setupDetail(t, { user });
    const response = await f.get('bad');
    assert.equal(response.status, 403);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.equal(f.queries.length, 1);
  });
}

for (const [token, type] of [[null, 'authentication-required'], ['bad', 'invalid-token'], [sign({ expiresIn: -1 }), 'token-expired']]) {
  test(`detalle HTTP ${type} no consulta Prisma`, async t => {
    const f = await setupDetail(t);
    const response = await f.get('bad', token);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.match(response.headers.get('www-authenticate'), /^Bearer realm="urbanfix"/);
    assert.deepEqual(f.queries, []);
  });
}

for (const failAt of ['user', 'serviceRequest']) {
  test(`detalle HTTP fallo ${failAt} no filtra datos en respuesta ni diagnóstico`, async t => {
    const logger = t.mock.method(console, 'error', () => {});
    const f = await setupDetail(t, { failAt });
    const response = await f.get();
    assert.equal(response.status, 500);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const body = await response.json();
    assert.equal(body.type, '/problems/internal-error');
    const text = logger.mock.calls[0].arguments[0];
    const log = JSON.parse(text);
    assert.equal(log.traceId, body.traceId);
    assert.match(body.traceId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    if (failAt === 'serviceRequest') {
      assert.equal(log.route, '/api/solicitudes/:id');
      assert.equal(log.method, 'GET');
      assert.equal(log.modelName, 'ServiceRequest');
      assert.equal(log.operation, 'findFirst');
    }
    for (const output of [JSON.stringify(body), text]) {
      for (const secret of ['private-db-password', 'Calle privada', '+5491123456789', clientId, requestId, __dirname]) {
        assert.ok(!output.includes(secret));
      }
    }
  });
}


function receivedOfferRow(overrides = {}) {
  return { id: offerId, technicianId, status: 'PENDING', createdAt: new Date('2026-11-28T12:00:00.000Z'),
    expiresAt: new Date(Date.now()+86400000), request: detailHttpRow({ status: 'PENDING', technicianId: null }), ...overrides };
}

async function setupReceivedOffers(t, { user = detailHttpTechnician, rows = [receivedOfferRow()], failAt } = {}) {
  const queries = [];
  const prisma = new Proxy({}, { get(target, model) {
    assert.ok(['user', 'serviceOffer'].includes(model), 'Solo identidad y ofertas');
    return new Proxy({}, { get(target, operation) {
      assert.equal(operation, model === 'user' ? 'findUnique' : 'findMany', 'GET solo lee');
      return async args => {
        queries.push({ model, operation, args });
        if (model === failAt) throw new Error('private-db-password Calle privada +5491123456789');
        if (model === 'user') return user;
        const where = args.where;
        return rows.filter(row => row.technicianId === where.technicianId && row.status === where.status &&
          row.expiresAt > where.expiresAt.gt && row.request.status === where.request.is.status);
      };
    } });
  } });
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const token = jwt.sign({ userId: user?.id ?? clientId, role: 'CLIENT' }, secret, { algorithm: 'HS256', expiresIn: 3600 });
  return { queries, get: (auth = token) => fetch('http://127.0.0.1:' + server.address().port + '/api/solicitudes',
    { headers: auth === null ? {} : { Authorization: 'Bearer ' + auth } }) };
}

test('ofertas HTTP devuelve únicamente contrato y destinatario PENDING vigente', async t => {
  const valid = receivedOfferRow();
  const rows = [valid, receivedOfferRow({ technicianId: technicianUserId }), receivedOfferRow({ expiresAt: new Date(0) })];
  for (const status of ['ACCEPTED','REJECTED','EXPIRED','RELEASED','CANCELLED']) rows.push(receivedOfferRow({ status }));
  for (const status of ['ACCEPTED','IN_PROGRESS','COMPLETED','CANCELLED']) rows.push(receivedOfferRow({ request: detailHttpRow({ status }) }));
  const f = await setupReceivedOffers(t, { rows }); const response = await f.get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ id: requestId, category: 'GAS', description: input.description, neighborhoodId,
    neighborhoodName: 'Caballito', preferredTime: 'ANY', status: 'PENDING', offer: {
      id: offerId, status: 'PENDING', createdAt: valid.createdAt.toISOString(), expiresAt: valid.expiresAt.toISOString(),
    } }]);
  assert.equal(f.queries.length, 2);
});

test('ofertas HTTP sin coincidencias devuelve 200 []', async t => {
  const f = await setupReceivedOffers(t, { rows: [] });const response = await f.get();
  assert.equal(response.status, 200);assert.deepEqual(await response.json(), []);
});

for (const [user, type] of [[{ ...detailHttpTechnician, accountStatus: 'SUSPENDED' }, 'account-suspended'],
  [detailHttpClient, 'forbidden'], [{ ...detailHttpClient, role: 'ADMIN' }, 'forbidden'],
  [{ ...detailHttpTechnician, technician: null }, 'technician-not-approved'],
  ...['PENDING','REJECTED'].map(approvalStatus => [{ ...detailHttpTechnician, technician: { id: technicianId, approvalStatus } }, 'technician-not-approved'])]) {
  test('ofertas HTTP deniega ' + type + ': ' + JSON.stringify(user), async t => {
    const f = await setupReceivedOffers(t, { user }); const response = await f.get();
    assert.equal(response.status, 403); assert.equal((await response.json()).type, '/problems/' + type);
    assert.equal(f.queries.length, 1);
  });
}

for (const [token, type] of [[null,'authentication-required'],['bad','invalid-token'],
  [jwt.sign({ userId: technicianUserId, role: 'TECHNICIAN' }, secret, { expiresIn: -1 }),'token-expired']]) {
  test('ofertas HTTP autentica antes de consultar: ' + type, async t => {
    const f = await setupReceivedOffers(t);const response = await f.get(token);
    assert.equal(response.status, 401);assert.equal((await response.json()).type, '/problems/' + type);
    assert.match(response.headers.get('www-authenticate'), /^Bearer/);assert.deepEqual(f.queries, []);
  });
}

test('ofertas HTTP usuario eliminado devuelve 401', async t => {
  const f = await setupReceivedOffers(t, { user: null });const response = await f.get();
  assert.equal(response.status, 401);assert.equal((await response.json()).type, '/problems/invalid-token');
  assert.equal(f.queries.length, 1);
});

for (const failAt of ['user','serviceOffer']) {
  test('ofertas HTTP error sanitizado en ' + failAt, async t => {
    const logger = t.mock.method(console, 'error', () => {});const f = await setupReceivedOffers(t, { failAt });
    const response = await f.get(); assert.equal(response.status, 500);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const body = await response.json();assert.equal(body.type, '/problems/internal-error');
    const text = logger.mock.calls[0].arguments[0];const log = JSON.parse(text);
    assert.equal(log.traceId, body.traceId);assert.equal(log.route, '/api/solicitudes');
    assert.equal(log.method, 'GET');assert.equal(log.modelName, failAt === 'user' ? 'User' : 'ServiceOffer');
    assert.equal(log.operation, failAt === 'user' ? 'findUnique' : 'findMany');
    for (const output of [JSON.stringify(body),text]) for (const value of ['private-db-password','Calle privada','+5491123456789',technicianUserId,__dirname]) assert.ok(!output.includes(value));
  });
}
