const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/index');

const secret = 'routing-test-key';
const userId = '11111111-1111-4111-8111-111111111111';
const sign = () => jwt.sign({ userId, role: 'CLIENT' }, secret, { algorithm: 'HS256', expiresIn: 3600 });

async function setup(t, role = 'CLIENT') {
  let queries = 0;
  const prisma = { user: { findUnique: async () => {
    queries++;
    return { id: userId, role, accountStatus: 'ACTIVE', technician: null };
  } } };
  const app = createApp({ prisma, jwtSecret: secret });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  return {
    get: (path, authorization) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      headers: authorization ? { Authorization: authorization } : {},
    }),
    queries: () => queries,
  };
}

test('routers protegidos montados responden 401 con contrato de autenticación', async t => {
  const fixture = await setup(t);
  for (const path of ['/api/solicitudes', '/api/solicitudes/mias', '/api/admin', '/api/admin/usuarios']) {
    for (const authorization of [undefined, 'Bearer invalid']) {
      const response = await fixture.get(path, authorization);
      assert.equal(response.status, 401);
      assert.match(response.headers.get('content-type'), /^application\/problem\+json/);
      assert.equal(response.headers.get('www-authenticate'), authorization
        ? 'Bearer realm="urbanfix", error="invalid_token"' : 'Bearer realm="urbanfix"');
      assert.equal((await response.json()).type, authorization
        ? '/problems/invalid-token' : '/problems/authentication-required');
    }
  }
  assert.equal(fixture.queries(), 0);
});

test('admin deniega CLIENT y TECHNICIAN, ofertas exige rol técnico y aprobación', async t => {
  for (const role of ['CLIENT', 'TECHNICIAN']) {
    const fixture = await setup(t, role);
    const denied = await fixture.get('/api/admin/usuarios', `Bearer ${sign()}`);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).type, '/problems/forbidden');
    const offersDenied = await fixture.get('/api/solicitudes', `Bearer ${sign()}`);
    assert.equal(offersDenied.status, 403);
    assert.equal((await offersDenied.json()).type, role === 'CLIENT'
      ? '/problems/forbidden' : '/problems/technician-not-approved');
    assert.equal(fixture.queries(), 2);
  }
});

test('ADMIN conserva acceso al montaje administrativo y no puede consultar ofertas', async t => {
  const fixture = await setup(t, 'ADMIN');
  for (const [path, status, type] of [
    ['/api/admin/usuarios', 404, '/problems/not-found'],
    ['/api/solicitudes', 403, '/problems/forbidden'],
  ]) {
    const response = await fixture.get(path, `Bearer ${sign()}`);
    assert.equal(response.status, status);
    assert.equal((await response.json()).type, type);
  }
  assert.equal(fixture.queries(), 2);
});

test('ruta administrativa reservada conserva 404 y ambos listados deniegan ADMIN', async t => {
  const fixture = await setup(t, 'ADMIN');
  for (const path of ['/api/admin/usuarios', '/api/solicitudes']) {
    const response = await fixture.get(path, `Bearer ${sign()}`);
    assert.equal(response.status, path === '/api/admin/usuarios' ? 404 : 403);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json\b/);
    assert.deepEqual(await response.json(), path === '/api/admin/usuarios' ? {
      type: '/problems/not-found', title: 'Recurso no encontrado', status: 404,
      detail: 'El recurso solicitado no está disponible.',
    } : {
      type: '/problems/forbidden', title: 'Acceso prohibido', status: 403,
      detail: 'Tu rol no tiene permiso para realizar esta acción.',
    });
  }
  const ownRequests = await fixture.get('/api/solicitudes/mias', `Bearer ${sign()}`);
  assert.equal(ownRequests.status, 403);
  assert.equal((await ownRequests.json()).type, '/problems/forbidden');
  assert.equal(fixture.queries(), 3);
  const root = await fixture.get('/');
  assert.equal(root.status, 200);
  assert.deepEqual(await root.json(), { message: 'UrbanFix API funcionando' });
});
