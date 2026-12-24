const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/solicitudes.service');
const id = n => `b6000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const clientId = id(1), technicianId = id(2), technicianUserId = id(3), requestId = id(4);
const instant = new Date('2026-12-05T12:00:00.000Z');

function fixture(options = {}) {
  let state = { request: { id: requestId, clientId, status: 'PENDING', technicianId: null,
    category: 'GAS', neighborhoodId: id(5), acceptedAt: instant, ...options.request }, offers: structuredClone(options.offers || []) };
  const calls = [], diagnostics = new Map();
  const actor = { id: technicianUserId, role: 'TECHNICIAN', technician: { id: technicianId, approvalStatus: 'APPROVED' } };
  const record = (name, args) => { calls.push({ name, args }); if (name === options.failAt) throw new Error('private-database-detail'); };
  const prisma = { $transaction: async (callback, config) => {
    record('transaction', config); const staged = structuredClone(state);
    const tx = {
      $queryRaw: async (strings, ...values) => {
        assert.ok(strings.raw); const sql = strings.join('?');
        const table = ['User', 'Technician', 'ServiceRequest', 'ServiceOffer'].find(table => sql.includes(`FROM "${table}"`));
        record(`lock.${table}`, { sql, values });
        if (table === 'User') return [{ id: clientId, role: 'CLIENT', accountStatus: options.clientStatus || 'ACTIVE' },
          { id: technicianUserId, role: 'TECHNICIAN', accountStatus: options.techStatus || 'ACTIVE' }];
        if (table === 'Technician') return [{ id: technicianId, userId: technicianUserId, approvalStatus: options.approval || 'APPROVED' }];
        if (table === 'ServiceRequest') return options.missing ? [] : [staged.request];
        return staged.offers;
      },
      technician: {
        findUnique: async args => { record('technician.lookup', args); return options.missingTech ? null : { id: technicianId, userId: technicianUserId }; },
        findFirst: async args => { record('eligibility', args); return options.eligible === false ? null : { id: technicianId, serviceRequests: options.active ? [{ id: id(90) }] : [] }; },
      },
      serviceRequest: {
        findFirst: async args => { record('request.lookup', args); return options.missing ? null : staged.request; },
        update: async args => { record('request.accept', args); assert.equal(args.where.id, requestId);
          Object.assign(staged.request, args.data);return Object.fromEntries(Object.keys(args.select).map(key => [key, staged.request[key]])); },
      },
      serviceOffer: {
        updateMany: async args => { record(args.data.status === 'RELEASED' ? 'offers.release' : 'offers.expire', args); let count = 0;
          const where = args.where;
          for (const row of staged.offers) if (row.status === where.status &&
            (!where.requestId || row.requestId === where.requestId) && (!where.technicianId || row.technicianId === where.technicianId) &&
            (!where.id?.not || row.id !== where.id.not) &&
            (!where.expiresAt?.lte || row.expiresAt <= where.expiresAt.lte) && (!where.expiresAt?.gt || row.expiresAt > where.expiresAt.gt)) {
            Object.assign(row, args.data); count++;
          }
          return { count }; },
        create: async args => { record('offer.create', args); const row = { id: id(100), ...args.data };
          staged.offers.push(row); return Object.fromEntries(Object.keys(args.select).map(key => [key, row[key]])); },
        update: async args => { record(args.data.status === 'ACCEPTED' ? 'offer.accept' : 'offer.reject', args); const row = staged.offers.find(row => row.id === args.where.id);
          Object.assign(row, args.data); return Object.fromEntries(Object.keys(args.select).map(key => [key, row[key]])); },
      },
    };
    try { const result = await callback(tx); record('commit'); state = staged; return result; }
    catch (error) { record('rollback'); throw error; }
  } };
  return { prisma, actor, calls, databaseDiagnostics: diagnostics, now: () => { record('clock'); return instant; }, state: () => state };
}
const offer = (status, technician = technicianId, offset = 1) => ({ id: id(10), requestId, technicianId: technician,
  status, createdAt: new Date(instant.getTime() - 86400000), expiresAt: new Date(instant.getTime() + offset), acceptedAt: null, unassignedAt: null });
const reselect = f => service.createServiceOffer(requestId, { technicianId }, clientId, f);

test('reselección crea una oferta nueva en 24 h, bloquea cuentas, técnico, solicitud y ofertas antes del único reloj', async () => {
  const f = fixture({ offers: [offer('RELEASED')] }); const before = structuredClone(f.state().request);
  const result = await reselect(f);
  assert.deepEqual(result, { id: id(100), requestId, technicianId, status: 'PENDING', createdAt: instant, expiresAt: new Date(instant.getTime() + 86400000) });
  assert.deepEqual(f.state().request, before); assert.equal(f.state().offers[0].status, 'RELEASED');
  assert.deepEqual(f.calls.filter(c => c.name.startsWith('lock.')).map(c => c.name), ['lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer']);
  assert.equal(f.calls.filter(c => c.name === 'clock').length, 1);
  assert.ok(f.calls.findIndex(c => c.name === 'clock') > f.calls.findIndex(c => c.name === 'lock.ServiceOffer'));
  assert.equal(f.calls[0].args.isolationLevel, 'ReadCommitted');
  assert.deepEqual(f.calls.find(c => c.name === 'request.lookup').args.where, { id: requestId, clientId });
});

for (const offset of [-1, 0, 1]) test(`reselección: oferta anterior ajena con expiresAt ahora ${offset}ms`, async () => {
  const f = fixture({ offers: [offer('PENDING', id(8), offset)] });
  if (offset > 0) {
    const before = structuredClone(f.state());
    await assert.rejects(reselect(f), e => e.status === 409 && e.type === '/problems/active-offer-exists');
    assert.deepEqual(f.state(), before);
    assert.ok(!f.calls.some(c => ['offer.create', 'offers.expire'].includes(c.name)));
  }
  else { await reselect(f); assert.equal(f.state().offers[0].status, 'EXPIRED'); }
});
for (const recipient of [technicianId, id(8)]) test(`reselección: oferta vigente para ${recipient} precede a otros conflictos`, async () => {
  const f = fixture({ eligible: false, active: true, offers: [offer('PENDING', recipient),
    { ...offer('REJECTED'), id: id(11) }] });
  const before = structuredClone(f.state());
  await assert.rejects(reselect(f), e => e.status === 409 && e.type === '/problems/active-offer-exists' &&
    e.message === 'La solicitud ya tiene una oferta vigente.');
  assert.deepEqual(f.state(), before);
  assert.ok(!f.calls.some(c => ['eligibility', 'offer.create', 'offers.expire'].includes(c.name)));
});
for (const [status, offset] of [['REJECTED', 1], ['EXPIRED', 1], ['PENDING', -1], ['PENDING', 0]]) test(`reselección excluye historial ${status} a ${offset}ms sin escrituras`, async () => {
  const f = fixture({ offers: [offer(status, technicianId, offset)] }); const before = structuredClone(f.state());
  await assert.rejects(reselect(f), e => e.status === 409 && e.type === '/problems/technician-excluded' &&
    e.message === 'Ese técnico ya rechazó esta solicitud o dejó vencer su oferta. Elegí otro técnico.');
  assert.deepEqual(f.state(), before);
  assert.ok(!f.calls.some(c => ['offer.create', 'offers.expire'].includes(c.name)));
});
for (const options of [{}, { active: true }]) test(`D-054 excluye al técnico reactivado sin escrituras ${JSON.stringify(options)}`, async () => {
  const withdrawn = { ...offer('ACCEPTED'), acceptedAt: new Date(instant.getTime() - 1000), unassignedAt: instant };
  const f = fixture({ ...options, offers: [withdrawn] }), before = structuredClone(f.state());
  await assert.rejects(service.createServiceOffer(requestId, { technicianId: technicianId.toUpperCase() }, clientId, f),
    error => error.status === 409 && error.type === '/problems/technician-excluded' &&
      error.message === 'Ese técnico fue desasignado de esta solicitud por suspensión. Elegí otro técnico.');
  assert.deepEqual(f.state(), before);
  assert.equal(f.calls.filter(call => call.name === 'eligibility').length, 1);
  assert.equal(f.calls.filter(call => call.name === 'lock.ServiceOffer').length, 1);
  assert.ok(!f.calls.some(call => ['offer.create', 'offers.expire'].includes(call.name)));
});

for (const [options, type] of [
  [{ eligible: false, active: true }, 'technician-not-eligible'],
  [{ active: true }, 'technician-excluded'],
]) test(`reselección: historial excluido conserva precedencia ${type}`, async () => {
  const f = fixture({ ...options, offers: [offer('REJECTED')] }), before = structuredClone(f.state());
  await assert.rejects(reselect(f), e => e.status === 409 && e.type === `/problems/${type}`);
  assert.deepEqual(f.state(), before);
  assert.equal(f.calls.filter(c => c.name === 'eligibility').length, 1);
  assert.ok(!f.calls.some(c => ['offer.create', 'offers.expire'].includes(c.name)));
});
for (const [options, type] of [
  [{ request: { status: 'ACCEPTED' } }, 'invalid-state'],
  [{ eligible: false, active: true }, 'technician-not-eligible'],
  [{ live: true, eligible: false }, 'active-offer-exists'],
]) test(`D-054 conserva precedencia ${type}`, async () => {
  const withdrawn = { ...offer('ACCEPTED'), acceptedAt: instant, unassignedAt: instant };
  const f = fixture({ ...options, offers: [withdrawn, ...(options.live ? [{ ...offer('PENDING', id(8)), id: id(11) }] : [])] });
  const before = structuredClone(f.state());
  await assert.rejects(reselect(f), error => error.status === 409 && error.type === `/problems/${type}`);
  assert.deepEqual(f.state(), before);
  assert.ok(!f.calls.some(call => ['offer.create', 'offers.expire'].includes(call.name)));
});

test('reselección: estado incompatible precede a oferta vigente y exclusión', async () => {
  const f = fixture({ request: { status: 'ACCEPTED' }, offers: [offer('PENDING'),
    { ...offer('REJECTED'), id: id(11) }] }), before = structuredClone(f.state());
  await assert.rejects(reselect(f), e => e.status === 409 && e.type === '/problems/invalid-state');
  assert.deepEqual(f.state(), before);
  assert.ok(!f.calls.some(c => ['eligibility', 'offer.create', 'offers.expire'].includes(c.name)));
});
for (const options of [{ eligible: false }, { active: true }, { missing: true }, { missingTech: true },
  { clientStatus: 'SUSPENDED' }, { request: { status: 'ACCEPTED' } }, { request: { technicianId } }]) {
  test(`reselección rechaza precondición ${JSON.stringify(options)} sin cambios`, async () => {
    const f = fixture(options), before = structuredClone(f.state());
    await assert.rejects(reselect(f), e => [403,404,409].includes(e.status)); assert.deepEqual(f.state(), before);
  });
}
test('reselección revierte la materialización del vencimiento si falla la creación', async () => {
  const f = fixture({ offers: [offer('PENDING', id(8), 0)], failAt: 'offer.create' }), before = structuredClone(f.state());
  await assert.rejects(reselect(f), /private-database-detail/); assert.deepEqual(f.state(), before);
  assert.equal(f.calls.at(-1).name, 'rollback');
});
test('reselección valida UUID y body sin abrir transacción', async () => {
  for (const body of [null, {}, { technicianId: 'bad' }, { technicianId, status: 'ACCEPTED' }]) {
    const f = fixture(); await assert.rejects(service.createServiceOffer(requestId, body, clientId, f), e => e.status === 400); assert.equal(f.calls.length, 0);
  }
});
test('reselección no permite evadir RN-008 usando mayúsculas en el UUID del técnico', async () => {
  const f = fixture({ offers: [offer('REJECTED')] });
  const before = structuredClone(f.state());
  await assert.rejects(service.createServiceOffer(requestId, { technicianId: technicianId.toUpperCase() }, clientId, f),
    e => e.status === 409 && e.type === '/problems/technician-excluded');
  assert.deepEqual(f.state(), before);
  assert.ok(!f.calls.some(c => ['offer.create', 'offers.expire'].includes(c.name)));
});

const reject = f => service.rejectServiceOffer(requestId, f.actor, f);
test('rechazo cambia solo el estado de la oferta dirigida y conserva todos los timestamps', async () => {
  const f = fixture({ offers: [offer('PENDING')] }), before = structuredClone(f.state());
  assert.deepEqual(await reject(f), { requestId, offerId: id(10), status: 'REJECTED' });
  before.offers[0].status = 'REJECTED'; assert.deepEqual(f.state(), before);
  assert.equal(f.calls.filter(c => c.name === 'clock').length, 1);
  assert.deepEqual(f.calls.filter(c => c.name.startsWith('lock.')).map(c => c.name), ['lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer']);
  assert.deepEqual(f.calls.find(c => c.name === 'request.lookup').args.where,
    { id: requestId, offers: { some: { technicianId } } });
});
for (const offset of [-1, 0, 1]) test(`rechazo: vigencia expiresAt ahora ${offset}ms`, async () => {
  const f = fixture({ offers: [offer('PENDING', technicianId, offset)] }), before = structuredClone(f.state());
  if (offset > 0) await reject(f);
  else { await assert.rejects(reject(f), e => e.type === '/problems/offer-not-available'); assert.deepEqual(f.state(), before); }
});
test('rechazo idempotente devuelve el rechazo previo aun con otro estado, trabajo activo y ofertas posteriores', async () => {
  const f = fixture({ request: { status: 'ACCEPTED', technicianId: id(8) }, active: true,
    offers: [offer('REJECTED'), { ...offer('PENDING', id(8)), id: id(11) }] });
  const before = structuredClone(f.state()); assert.deepEqual(await reject(f), { requestId, offerId: id(10), status: 'REJECTED' });
  assert.deepEqual(f.state(), before); assert.ok(!f.calls.some(c => c.name === 'eligibility' || c.name === 'offer.reject'));
});
for (const status of ['ACCEPTED','EXPIRED','RELEASED','CANCELLED']) test(`rechazo ${status} devuelve 409 preservando historia`, async () => {
  const f = fixture({ offers: [offer(status)] }), before = structuredClone(f.state());
  await assert.rejects(reject(f), e => e.status === 409); assert.deepEqual(f.state(), before);
});
for (const options of [{ active: true }, { request: { status: 'CANCELLED' } }, { request: { technicianId: id(8) } },
  { approval: 'PENDING' }, { techStatus: 'SUSPENDED' }]) test(`rechazo revalida ${JSON.stringify(options)}`, async () => {
  const f = fixture({ ...options, offers: [offer('PENDING')] }), before = structuredClone(f.state());
  await assert.rejects(reject(f), e => [403,409].includes(e.status)); assert.deepEqual(f.state(), before);
});
test('rechazo sin oferta propia devuelve 404 aunque la solicitud tenga otras ofertas', async () => {
  const f = fixture({ offers: [offer('PENDING', id(8))] });
  await assert.rejects(reject(f), e => e.status === 404);
});
test('rechazo valida rol y aprobación antes del UUID sin transacción', async () => {
  for (const actor of [{ role: 'CLIENT' }, { role: 'TECHNICIAN' }, { role: 'TECHNICIAN', technician: { id: technicianId, approvalStatus: 'PENDING' } }]) {
    const f = fixture(); await assert.rejects(service.rejectServiceOffer('bad', actor, f), e => e.status === 403); assert.equal(f.calls.length, 0);
  }
});
test('rechazo propaga fallo de escritura sin commit y conserva el estado', async () => {
  const f = fixture({ offers: [offer('PENDING')], failAt: 'offer.reject' }), before = structuredClone(f.state());
  await assert.rejects(reject(f), /private-database-detail/); assert.deepEqual(f.state(), before);
});

const accept = f => service.acceptServiceOffer(requestId, f.actor, f);
const acceptanceFixture = (options = {}) => fixture({ request: { acceptedAt: null }, offers: [offer('PENDING')], ...options });
test('aceptación asigna y libera por lotes usando el único instante posterior a todos los locks', async () => {
  const extras = [
    { ...offer('PENDING'), id: id(11), requestId: id(8) },
    { ...offer('PENDING', technicianId, 0), id: id(12), requestId: id(9) },
    { ...offer('PENDING', technicianId, -1), id: id(13), requestId: id(9) },
    { ...offer('PENDING', id(77)), id: id(14), requestId: id(9) },
    { ...offer('REJECTED'), id: id(15), requestId: id(9) },
  ];
  const f = acceptanceFixture({ offers: [offer('PENDING'), ...extras] });
  assert.deepEqual(await accept(f), { id: requestId, status: 'ACCEPTED', technicianId, acceptedAt: instant, offer: { id: id(10), status: 'ACCEPTED' } });
  assert.deepEqual(f.state().offers.map(o => o.status), ['ACCEPTED','RELEASED','EXPIRED','EXPIRED','PENDING','REJECTED']);
  assert.equal(f.state().offers[0].acceptedAt.getTime(), instant.getTime());assert.equal(f.state().offers[0].unassignedAt, null);
  assert.deepEqual(f.calls.filter(c => c.name.startsWith('lock.')).map(c => c.name), ['lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer']);
  assert.equal(f.calls.filter(c => c.name === 'clock').length, 1);
  assert.ok(f.calls.findIndex(c => c.name === 'clock') > f.calls.findIndex(c => c.name === 'lock.ServiceOffer'));
  const lock = f.calls.find(c => c.name === 'lock.ServiceOffer');assert.match(lock.args.sql, /ORDER BY "id" FOR UPDATE/);assert.ok(lock.args.values.includes(technicianId));
  assert.equal(f.calls.filter(c => c.name === 'offers.release').length, 1);assert.equal(f.calls.filter(c => c.name === 'offers.expire').length, 1);
});
test('aceptación sucesiva conserva primera fecha y oferta histórica retirada de otro técnico', async () => {
  const first = new Date(instant.getTime() - 3600000);
  const previous = { ...offer('ACCEPTED',id(77)), id:id(11), acceptedAt:first, unassignedAt:first };
  const f = acceptanceFixture({ request:{acceptedAt:first}, offers:[previous,offer('PENDING')] });
  const response=await accept(f);assert.equal(response.acceptedAt.getTime(),first.getTime());assert.deepEqual(f.state().offers[0],previous);
  assert.ok(!Object.hasOwn(f.calls.find(c=>c.name==='request.accept').args.data,'acceptedAt'));
});
test('aceptación idempotente ignora vencimiento posterior y no repite efectos ni exige disponibilidad de un trabajo nuevo', async () => {
  const first = new Date(instant.getTime()-3600000);
  const f=acceptanceFixture({request:{status:'ACCEPTED',technicianId,acceptedAt:first},active:true,
    offers:[{...offer('ACCEPTED',technicianId,-1),acceptedAt:first}, {...offer('PENDING'),id:id(11),requestId:id(8)}]});
  const before=structuredClone(f.state());assert.deepEqual(await accept(f),{id:requestId,status:'ACCEPTED',technicianId,acceptedAt:first,offer:{id:id(10),status:'ACCEPTED'}});
  assert.deepEqual(f.state(),before);assert.ok(!f.calls.some(c=>['offer.accept','request.accept','offers.release','offers.expire','eligibility'].includes(c.name)));
});
for (const offset of [-1,0,1]) test(`aceptación: expiresAt ahora ${offset}ms`,async()=>{
  const f=acceptanceFixture({offers:[offer('PENDING',technicianId,offset)]}),before=structuredClone(f.state());
  if(offset>0)await accept(f);else {await assert.rejects(accept(f),e=>e.type==='/problems/offer-not-available');assert.deepEqual(f.state(),before);}
});
for(const state of ['IN_PROGRESS','COMPLETED','CANCELLED'])test(`aceptación repetida con solicitud ${state} devuelve conflicto`,async()=>{
  const f=acceptanceFixture({request:{status:state,technicianId,acceptedAt:instant},offers:[{...offer('ACCEPTED'),acceptedAt:instant}]});
  await assert.rejects(accept(f),e=>e.status===409);
});
for(const state of ['REJECTED','EXPIRED','RELEASED','CANCELLED'])test(`aceptación no sobrescribe oferta ${state}`,async()=>{
  const f=acceptanceFixture({offers:[offer(state)]}),before=structuredClone(f.state());await assert.rejects(accept(f),e=>e.status===409);assert.deepEqual(f.state(),before);
});
for(const options of [{eligible:false},{active:true},{missing:true},{approval:'PENDING'},{techStatus:'SUSPENDED'},
  {request:{status:'ACCEPTED',technicianId:id(77)}},{offers:[offer('PENDING',id(77))]}])test(`aceptación revalida ${JSON.stringify(options)}`,async()=>{
  const f=acceptanceFixture(options),before=structuredClone(f.state());await assert.rejects(accept(f),e=>[403,404,409].includes(e.status));assert.deepEqual(f.state(),before);
});
for(const failAt of ['offer.accept','request.accept','offers.release','offers.expire','commit'])test(`aceptación revierte todo ante fallo en ${failAt}`,async()=>{
  const f=acceptanceFixture({offers:[offer('PENDING'),{...offer('PENDING'),id:id(11),requestId:id(8)}],failAt}),before=structuredClone(f.state());
  await assert.rejects(accept(f),/private-database-detail/);assert.deepEqual(f.state(),before);
});
test('aceptación no toma una oferta vigente de otra solicitud para sustituir la oferta vencida del recurso pedido',async()=>{
  const f=acceptanceFixture({offers:[offer('PENDING',technicianId,0),{...offer('PENDING'),id:id(11),requestId:id(8)}]});
  await assert.rejects(accept(f),e=>e.type==='/problems/offer-not-available');
});
