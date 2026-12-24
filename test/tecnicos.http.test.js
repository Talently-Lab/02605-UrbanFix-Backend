const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/index');

const secret = 'technician-search-test-key';
const clientId = '11111111-1111-4111-8111-111111111111';
const neighborhoodId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const technicianId = '44444444-4444-4444-8444-444444444444';
const query = `category=GAS&neighborhoodId=${neighborhoodId}`;
const sign = options => jwt.sign({ userId: clientId, role: 'CLIENT' }, secret, { algorithm: 'HS256', expiresIn: 3600, ...options });

async function setup(t, {
  user = { id: clientId, role: 'CLIENT', accountStatus: 'ACTIVE' },
  neighborhood = { id: neighborhoodId },
  request = { clientId, status: 'PENDING', category: 'GAS', neighborhoodId },
  rows = [], failModel,
} = {}) {
  const calls = [];
  const models = { user, neighborhood, serviceRequest: request, technician: rows };
  const prisma = new Proxy({}, { get(target, model) {
    assert.ok(Object.hasOwn(models, model), 'Solo se permiten los modelos de búsqueda');
    const operation = model === 'technician' ? 'findMany' : 'findUnique';
    return new Proxy({}, { get(target, method) {
      assert.equal(method, operation, 'GET solo puede realizar lecturas');
      return async args => {
        calls.push({ model, operation, args });
        if (model === failModel) throw new Error('private-password-email-sql');
        return models[model];
      };
    } });
  } });
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  return {
    calls,
    get: (search = query, token = sign()) => fetch(`http://127.0.0.1:${server.address().port}/api/tecnicos?${search}`, {
      headers: token === null ? {} : { Authorization: `Bearer ${token}` },
    }),
  };
}

test('CLIENT activo recibe únicamente Technician.id, specialties y barrios públicos', async t => {
  const f = await setup(t, { rows: [{
    id: technicianId, name: 'privado', phone: 'privado', email: 'privado', userId: 'privado', passwordHash: 'privado',
    specialties: [{ category: 'GAS', licenseNumber: 'privado' }],
    neighborhoods: [{ neighborhood: { id: neighborhoodId, name: 'Caballito', comuna: 6 } }],
  }] });
  const response = await f.get();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), [{ id: technicianId, specialties: ['GAS'], neighborhoods: [{ id: neighborhoodId, name: 'Caballito' }] }]);
  assert.equal(f.calls.length, 3);
});

test('sin coincidencias devuelve 200 []', async t => {
  const f = await setup(t);
  const response = await f.get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
});

for (const [token, type] of [[null, 'authentication-required'], ['invalid', 'invalid-token'], [sign({ expiresIn: -1 }), 'token-expired']]) {
  test(`autenticación ${type} detiene el acceso antes de Prisma`, async t => {
    const f = await setup(t);
    const response = await f.get(`${query}&preferredTime=MORNING`, token);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    assert.equal((await response.json()).type, `/problems/${type}`);
    assert.match(response.headers.get('www-authenticate'), /^Bearer realm="urbanfix"/);
    assert.equal(f.calls.length, 0);
  });
}

for (const role of ['TECHNICIAN', 'ADMIN']) {
  test(`rol persistido ${role} no puede buscar aunque el JWT diga CLIENT`, async t => {
    const f = await setup(t, { user: { id: clientId, role, accountStatus: 'ACTIVE', technician: { approvalStatus: 'APPROVED' } } });
    const response = await f.get(`${query}&preferredTime=MORNING`);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).type, '/problems/forbidden');
    assert.deepEqual(f.calls.map(call => call.model), ['user']);
  });
}

test('CLIENT suspendido con JWT vigente recibe 403', async t => {
  const f = await setup(t, { user: { id: clientId, role: 'CLIENT', accountStatus: 'SUSPENDED' } });
  const response = await f.get(`${query}&preferredTime=MORNING`);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).type, '/problems/account-suspended');
  assert.equal(f.calls.length, 1);
});

test('cuenta eliminada recibe 401', async t => {
  const f = await setup(t, { user: null });
  const response = await f.get(`${query}&preferredTime=MORNING`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).type, '/problems/invalid-token');
  assert.equal(f.calls.length, 1);
});

for (const [search, field] of [
  ['', 'category'], [`neighborhoodId=${neighborhoodId}`, 'category'], ['category=GAS', 'neighborhoodId'],
  [`category=gas&neighborhoodId=${neighborhoodId}`, 'category'], ['category=GAS&neighborhoodId=bad', 'neighborhoodId'],
  [`${query}&requestId=bad`, 'requestId'], [`${query}&category=GAS`, 'category'],
  [`${query}&neighborhoodId=${neighborhoodId}`, 'neighborhoodId'], [`${query}&requestId=${requestId}&requestId=${requestId}`, 'requestId'],
  [`${query}&requestId=${requestId}&preferredTime=MORNING`, 'preferredTime'],
  [`${query}&debug=true`, 'debug'], [`${query}&debug=`, 'debug'],
]) {
  test(`query inválida identifica ${field}: ${search}`, async t => {
    const f = await setup(t);
    const response = await f.get(search);
    assert.equal(response.status, 400);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const problem = await response.json();
    assert.equal(problem.type, '/problems/validation-error');
    assert.equal(problem.title, 'Datos inválidos');
    assert.equal(problem.status, 400);
    assert.equal(problem.detail, 'Revisá los campos indicados.');
    assert.ok(problem.errors.some(error => error.field === field && typeof error.detail === 'string'));
    assert.deepEqual(f.calls.map(call => call.model), ['user']);
  });
}

for (const [options, search, status, type, field] of [
  [{ neighborhood: null }, query, 404, 'not-found'],
  [{ request: null }, `${query}&requestId=${requestId}`, 404, 'not-found'],
  [{ request: { clientId: 'otro' } }, `${query}&requestId=${requestId}`, 404, 'not-found'],
  [{ request: { clientId, status: 'ACCEPTED' } }, `${query}&requestId=${requestId}`, 409, 'invalid-state'],
  [{ request: { clientId, status: 'PENDING', category: 'PLUMBING', neighborhoodId } }, `${query}&requestId=${requestId}`, 400, 'validation-error', 'category'],
]) {
  test(`error funcional HTTP ${status}: ${JSON.stringify(options)}`, async t => {
    const f = await setup(t, options);
    const response = await f.get(search);
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const body = await response.json();
    assert.equal(body.type, `/problems/${type}`);
    if (field) assert.ok(body.errors.some(error => error.field === field));
    assert.ok(!f.calls.some(call => call.model === 'technician'));
  });
}

test('requestId válido llega al servicio con únicamente los parámetros permitidos', async t => {
  const f = await setup(t);
  const response = await f.get(`${query}&requestId=${requestId}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls.at(-1).args.where.offers.none.requestId, requestId);
});

for (const failModel of ['user', 'neighborhood', 'serviceRequest', 'technician']) {
  test(`fallo de ${failModel} devuelve 500 sanitizado con traceId`, async t => {
    const logger = t.mock.method(console, 'error', () => {});
    const f = await setup(t, { failModel });
    const response = await f.get(`${query}&requestId=${requestId}`);
    assert.equal(response.status, 500);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
    const body = await response.json();
    assert.equal(body.type, '/problems/internal-error');
    assert.match(body.traceId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.equal(logger.mock.callCount(), 1);
    const log = logger.mock.calls[0].arguments[0];
    assert.equal(JSON.parse(log).traceId, body.traceId);
    for (const value of [JSON.stringify(body), log]) {
      assert.ok(!value.includes('private-password-email-sql'));
      assert.ok(!value.includes(__dirname));
      assert.ok(!value.includes(neighborhoodId));
    }
  });
}
