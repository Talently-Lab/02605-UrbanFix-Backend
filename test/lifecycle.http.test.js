const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/index');
const id = n => `c6310000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const client = id(1), tech = id(2), user = id(3), request = id(4), secret = 'lifecycle-http-fixture';

async function setup(t, action, options = {}) {
  const actor = { id: action === 'cancelar' ? client : user, role: action === 'cancelar' ? 'CLIENT' : 'TECHNICIAN',
    accountStatus: 'ACTIVE', technician: { id: tech, approvalStatus: 'APPROVED' }, ...options.actor };
  const row = { id: request, clientId: client, technicianId: action === 'cancelar' ? null : tech,
    status: action === 'completar' ? 'IN_PROGRESS' : action === 'cancelar' ? 'PENDING' : 'ACCEPTED',
    acceptedAt: new Date('2026-12-05T10:00:00.000Z'), updatedAt: new Date('2026-12-05T10:00:00.000Z'),
    completedAt: null, cancelledAt: null, cancelledById: null, ...options.request };
  let transactions = 0;
  const prisma = { user: { findUnique: async () => actor }, serviceRequest: { findMany: async () => [] },
    $transaction: async callback => {
      transactions++;
      if (options.failure) throw new Error('private-database-secret');
      return callback({
        $queryRaw: async strings => {
          const sql = strings.join('');
          if (sql.includes('FROM "User"')) return [{ id: client, role: 'CLIENT', accountStatus: 'ACTIVE' }, { id: user, role: 'TECHNICIAN', accountStatus: 'ACTIVE' }];
          if (sql.includes('FROM "Technician"')) return [{ id: tech, userId: user, approvalStatus: 'APPROVED' }];
          if (sql.includes('FROM "ServiceRequest"')) return options.missing ? [] : [row];
          return [];
        },
        serviceRequest: { findFirst: async () => options.missing ? null : row,
          update: async ({ data, select }) => { Object.assign(row,data); return Object.fromEntries(Object.keys(select).map(k => [k,row[k]])); } },
        serviceOffer: { updateMany: async () => ({ count: 0 }) },
      });
    } };
  const server = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { transactions: () => transactions, send: ({ token = jwt.sign({ userId: actor.id, role: actor.role }, secret, { expiresIn: 3600 }), raw, requestId = request } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/${action === 'trabajos' ? 'tecnico/trabajos' : `solicitudes/${requestId}/${action}`}`, {
      method: action === 'trabajos' ? 'GET' : 'PATCH', headers: { ...(token !== null && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
      ...(raw !== undefined && { body: raw }),
    }) };
}

for (const action of ['iniciar','completar','cancelar','trabajos']) {
  test(`HTTP ${action}: contrato y reintento exactos`, async t => {
    const f = await setup(t,action), response = await f.send(); assert.equal(response.status,200);
    const body = await response.json();
    const timestamp = action === 'iniciar' ? 'updatedAt' : action === 'completar' ? 'completedAt' : 'cancelledAt';
    if (action === 'trabajos') assert.deepEqual(body, []);
    else {
      assert.match(body[timestamp], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.deepEqual(body, { id: request, status: { iniciar: 'IN_PROGRESS', completar: 'COMPLETED', cancelar: 'CANCELLED' }[action],
        ...(action === 'cancelar' ? { cancelledById: client } : { technicianId: tech }), [timestamp]: body[timestamp] });
      assert.deepEqual(await (await f.send()).json(),body);
    }
  });
  for (const [options, token, status] of [
    [{},null,401], [{},'invalid',401], [{ actor: { accountStatus: 'SUSPENDED' } },undefined,403],
    ...(action === 'cancelar' ? [] : [[{ actor: { role: 'ADMIN' } },undefined,403]]),
    [{ actor: { role: action === 'cancelar' ? 'TECHNICIAN' : 'CLIENT' } },undefined,403],
    ...(action === 'cancelar' ? [] : [[{ actor: { technician: { id: tech, approvalStatus: 'PENDING' } } },undefined,403]]),
  ]) test(`HTTP ${action}: acceso ${JSON.stringify(options)} ${token} ${status}`, async t => {
    const f = await setup(t,action,options), response = await f.send({token});
    assert.equal(response.status,status); assert.match(response.headers.get('content-type'), /application\/problem\+json/);
    assert.equal(f.transactions(),0);
  });
  if (action === 'trabajos') continue;
  for (const raw of ['{}','{','null']) test(`HTTP ${action}: rechaza cualquier body ${raw}`, async t => {
    const f = await setup(t,action), response = await f.send({raw}); assert.equal(response.status,400); assert.equal(f.transactions(),0);
  });
  test(`HTTP ${action}: UUID inválido antes de transacción`, async t => {
    const f = await setup(t,action); assert.equal((await f.send({requestId:'bad'})).status,400); assert.equal(f.transactions(),0);
  });
  test(`HTTP ${action}: otra titularidad 404 y estado inválido 409`, async t => {
    for (const [requestData, status] of [[action === 'cancelar' ? {clientId:id(99)} : {technicianId:id(99)},404], [{status:'COMPLETED'},action === 'completar' ? 200 : 409]]) {
      const f = await setup(t,action,{request:requestData}); assert.equal((await f.send()).status,status);
    }
  });
  test(`HTTP ${action}: errores internos sanitizados`, async t => {
    t.mock.method(console,'error',()=>{}); const f = await setup(t,action,{failure:true}); const response = await f.send();
    assert.equal(response.status,500); assert.ok(!(await response.text()).includes('private-database-secret'));
  });
}
