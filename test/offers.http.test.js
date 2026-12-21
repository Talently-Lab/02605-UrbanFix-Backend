const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/index');
const id = n => `b6100000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const client = id(1), tech = id(2), techUser = id(3), request = id(4), offer = id(5);
const secret = 'offers-http-local-fixture';
async function setup(t, action, options = {}) {
  const actor = { id: action === 'ofertas' ? client : techUser, role: action === 'ofertas' ? 'CLIENT' : 'TECHNICIAN',
    accountStatus: 'ACTIVE', technician: { id: tech, approvalStatus: 'APPROVED' }, ...options.actor };
  let transactions = 0, writes = 0;
  const row = { id: request, clientId: client, technicianId: null, acceptedAt: null, status: 'PENDING', category: 'GAS', neighborhoodId: id(9), ...options.request };
  const prisma = { user: { findUnique: async () => actor }, $transaction: async callback => {
    transactions++;
    if (options.failure) throw new Error('private-password-sql');
    return callback({
      $queryRaw: async strings => { const sql = strings.join('');
        if (sql.includes('FROM "User"')) return [{ id: client, role: 'CLIENT', accountStatus: 'ACTIVE' }, { id: techUser, role: 'TECHNICIAN', accountStatus: 'ACTIVE' }];
        if (sql.includes('FROM "Technician"')) return [{ id: tech, userId: techUser, approvalStatus: 'APPROVED' }];
        if (sql.includes('FROM "ServiceRequest"')) return [row];
        return action === 'ofertas' ? options.offers ?? [] : [{ id: offer, requestId: request, technicianId: options.foreign ? id(10) : tech,
          status: options.offerStatus || 'PENDING', expiresAt: new Date(Date.now()+3600000), acceptedAt: row.acceptedAt, unassignedAt: null }];
      },
      technician: { findUnique: async () => ({ id: tech, userId: techUser }), findFirst: async () => options.ineligible ? null : { id: tech, serviceRequests: options.active ? [{ id: id(20) }] : [] } },
      serviceRequest: { findFirst: async () => options.missing ? null : row, update: async ({data}) => {writes++;Object.assign(row,data);return row;} },
      serviceOffer: { create: async ({data}) => {writes++;return { id: offer, ...data };}, update: async ({data}) => {writes++;return { id: offer, requestId: request, status: data.status };}, updateMany: async () => {writes++;return {count:0};} },
    });
  } };
  const server = createApp({ prisma, jwtSecret: secret }).listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { transactions: () => transactions, writes: () => writes, send: ({ token = jwt.sign({userId:actor.id,role:actor.role},secret,{expiresIn:3600}), body, raw, requestId=request } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/solicitudes/${requestId}/${action}`, {
      method:action === 'ofertas'?'POST':'PATCH', headers:{'Content-Type':'application/json',...(token!==null&&{Authorization:`Bearer ${token}`})},
      ...(raw!==undefined?{body:raw}:body!==undefined?{body:JSON.stringify(body)}:{}),
    }) };
}
for (const recipient of [tech, id(10)]) test(`HTTP reselección: oferta vigente para ${recipient} conserva el contrato y no escribe`, async t => {
  const f = await setup(t, 'ofertas', { ineligible: true, active: true, offers: [
    { id: offer, requestId: request, technicianId: recipient, status: 'PENDING', expiresAt: new Date(Date.now()+3600000) },
    { id: id(11), requestId: request, technicianId: tech, status: 'REJECTED' },
  ] });
  const response = await f.send({ body: { technicianId: tech } });
  assert.equal(response.status, 409);
  assert.match(response.headers.get('content-type'), /^application\/problem\+json\b/);
  assert.deepEqual(await response.json(), { type: '/problems/active-offer-exists', title: 'Oferta vigente', status: 409,
    detail: 'La solicitud ya tiene una oferta vigente.' });
  assert.equal(f.writes(), 0);
});
for (const [status, offset] of [['REJECTED', 3600000], ['EXPIRED', 3600000], ['PENDING', -3600000]]) {
  test(`HTTP reselección: ${status} excluye al candidato sin escrituras`, async t => {
    const f = await setup(t, 'ofertas', { active: true, offers: [
      { id: offer, requestId: request, technicianId: tech, status, expiresAt: new Date(Date.now()+offset) },
    ] });
    const response = await f.send({ body: { technicianId: tech.toUpperCase() } });
    assert.equal(response.status, 409);
    assert.match(response.headers.get('content-type'), /^application\/problem\+json\b/);
    assert.deepEqual(await response.json(), { type: '/problems/technician-excluded', title: 'Selección no permitida', status: 409,
      detail: 'Ese técnico ya rechazó esta solicitud o dejó vencer su oferta. Elegí otro técnico.' });
    assert.equal(f.writes(), 0);
  });
}
test('HTTP D-054: técnico reactivado excluido conserva 409 y no escribe', async t => {
  const f = await setup(t, 'ofertas', { active: true, offers: [
    { id: offer, requestId: request, technicianId: tech, status: 'ACCEPTED',
      acceptedAt: new Date(Date.now() - 2000), unassignedAt: new Date(Date.now() - 1000) },
  ] });
  const response = await f.send({ body: { technicianId: tech.toUpperCase() } });
  assert.equal(response.status, 409);
  assert.match(response.headers.get('content-type'), /^application\/problem\+json\b/);
  assert.deepEqual(await response.json(), { type: '/problems/technician-excluded', title: 'Selección no permitida', status: 409,
    detail: 'Ese técnico fue desasignado de esta solicitud por suspensión. Elegí otro técnico.' });
  assert.equal(f.transactions(), 1);
  assert.equal(f.writes(), 0);
});

test('HTTP reselección: perfil no elegible precede a exclusión y ocupación sin escrituras', async t => {
  const f = await setup(t, 'ofertas', { ineligible: true, active: true, offers: [
    { id: offer, requestId: request, technicianId: tech, status: 'REJECTED' },
  ] });
  const response = await f.send({ body: { technicianId: tech } });
  assert.equal(response.status, 409);
  assert.match(response.headers.get('content-type'), /^application\/problem\+json\b/);
  assert.deepEqual(await response.json(), { type: '/problems/technician-not-eligible', title: 'Técnico no elegible', status: 409,
    detail: 'El técnico seleccionado ya no cumple los requisitos para recibir esta solicitud.' });
  assert.equal(f.writes(), 0);
});
for (const action of ['ofertas','rechazar','aceptar']) {
  test(`HTTP ${action}: contrato exacto sin datos privados`, async t => {
    const f=await setup(t,action);const response=await f.send({...(action==='ofertas'&&{body:{technicianId:tech}})});
    assert.equal(response.status,action==='ofertas'?201:200);const body=await response.json();
    if(action==='ofertas') {assert.deepEqual(body,{id:offer,requestId:request,technicianId:tech,status:'PENDING',createdAt:body.createdAt,expiresAt:body.expiresAt});assert.equal(Date.parse(body.expiresAt)-Date.parse(body.createdAt),86400000);}
    else if(action==='rechazar') assert.deepEqual(body,{requestId:request,offerId:offer,status:'REJECTED'});
    else {assert.deepEqual(body,{id:request,status:'ACCEPTED',technicianId:tech,acceptedAt:body.acceptedAt,offer:{id:offer,status:'ACCEPTED'}});assert.match(body.acceptedAt,/\.\d{3}Z$/);}
    assert.equal(f.transactions(),1);
  });
  for(const [options,token,status,type] of [
    [{},null,401,'authentication-required'],[{},'invalid',401,'invalid-token'],
    [{actor:{accountStatus:'SUSPENDED'}},undefined,403,'account-suspended'],
    [{actor:{role:'ADMIN'}},undefined,403,'forbidden'],
  ]) test(`HTTP ${action}: ${type} precede a body y UUID inválidos`,async t=>{
    const f=await setup(t,action,options);const response=await f.send({token,raw:'{',requestId:'bad'});
    assert.equal(response.status,status);assert.equal((await response.json()).type,`/problems/${type}`);assert.equal(f.transactions(),0);
  });
  test(`HTTP ${action}: UUID inválido no abre transacción`,async t=>{
    const f=await setup(t,action);const response=await f.send({requestId:'bad',...(action==='ofertas'&&{body:{technicianId:tech}})});
    assert.equal(response.status,400);assert.match(response.headers.get('content-type'),/application\/problem\+json/);assert.equal(f.transactions(),0);
  });
  for(const options of [{missing:true},{active:true},{request:{status:'CANCELLED'}}])test(`HTTP ${action}: conflicto/referencia ${JSON.stringify(options)}`,async t=>{
    const f=await setup(t,action,options);const response=await f.send({...(action==='ofertas'&&{body:{technicianId:tech}})});
    assert.equal(response.status,options.missing?404:409);assert.match(response.headers.get('content-type'),/application\/problem\+json/);
  });
  test(`HTTP ${action}: error inesperado sanitizado`,async t=>{
    const original=console.error,logs=[];console.error=value=>logs.push(value);t.after(()=>{console.error=original;});
    const f=await setup(t,action,{failure:true});const response=await f.send({...(action==='ofertas'&&{body:{technicianId:tech}})});
    assert.equal(response.status,500);const body=await response.json();assert.ok(body.traceId);assert.ok(!JSON.stringify([body,logs]).includes('private-password-sql'));
  });
}
test('HTTP rechazo: aprobación precede a validación y parser',async t=>{
  const f=await setup(t,'rechazar',{actor:{technician:{id:tech,approvalStatus:'PENDING'}}});
  const response=await f.send({requestId:'bad',raw:'{'});assert.equal(response.status,403);assert.equal(f.transactions(),0);
});
for(const body of [null,{}, {technicianId:'bad'},{technicianId:tech,status:'ACCEPTED'}])test(`HTTP reselección: body inválido ${JSON.stringify(body)}`,async t=>{
  const f=await setup(t,'ofertas');assert.equal((await f.send({body})).status,400);assert.equal(f.transactions(),0);
});
test('HTTP reselección: JSON malformado produce invalid-json',async t=>{
  const f=await setup(t,'ofertas');const response=await f.send({raw:'{'});assert.equal(response.status,400);assert.equal((await response.json()).type,'/problems/invalid-json');
});
test('HTTP rechazo: no acepta body ni siquiera un objeto vacío',async t=>{
  const f=await setup(t,'rechazar');assert.equal((await f.send({body:{}})).status,400);assert.equal(f.transactions(),0);
});
test('HTTP aceptación: aprobación precede a validación y parser',async t=>{
  const f=await setup(t,'aceptar',{actor:{technician:{id:tech,approvalStatus:'PENDING'}}});
  assert.equal((await f.send({requestId:'bad',raw:'{'})).status,403);assert.equal(f.transactions(),0);
});
test('HTTP aceptación: no recibe body y destinatario ajeno obtiene 404',async t=>{
  const f=await setup(t,'aceptar');assert.equal((await f.send({body:{}})).status,400);assert.equal(f.transactions(),0);
  const foreign=await setup(t,'aceptar',{foreign:true});assert.equal((await foreign.send()).status,404);
});
test('HTTP aceptación: respuesta idempotente conserva la primera fecha histórica',async t=>{
  const f=await setup(t,'aceptar',{request:{status:'ACCEPTED',technicianId:tech,acceptedAt:new Date('2026-12-01T12:00:00.000Z')},offerStatus:'ACCEPTED',active:true});
  const response=await f.send();assert.equal(response.status,200);assert.equal((await response.json()).acceptedAt,'2026-12-01T12:00:00.000Z');
});
