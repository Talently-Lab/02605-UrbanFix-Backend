const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

function read(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/postman', name), 'utf8'));
}

test('colección Postman no exporta credenciales y limita sus requests a operaciones implementadas', () => {
  const collection = read('UrbanFix.postman_collection.json');
  const environment = read('UrbanFix.postman_environment.json');
  for (const key of ['baseUrl', 'approvedBaseUrl', 'email', 'password', 'accessToken', 'registrationEmail', 'requestId', 'technicianId', 'unavailableRequestId']) {
    assert.equal(environment.values.find(item => item.key === key).value, '');
  }
  const spec = require('../docs/openapi.json');
  const operations = new Set(Object.entries(spec.paths)
    .flatMap(([url, methods]) => Object.keys(methods).map(method => `${method.toUpperCase()} ${url}`)));
  for (const folder of collection.item) for (const item of folder.item) {
    const relative = item.request.url.replace('{{baseUrl}}', '');
    const pathname = relative.split('?')[0].replace(/\{\{(?:requestId|unavailableRequestId)\}\}/g, '{id}');
    const parts = pathname.split('/');
    const operationPath = operations.has(`${item.request.method} ${pathname}`) ? pathname : Object.keys(spec.paths).find(template => {
      const segments = template.split('/');
      return segments.length === parts.length && spec.paths[template][item.request.method.toLowerCase()] &&
        segments.every((segment, index) => segment.startsWith('{') && segment.endsWith('}') ? Boolean(parts[index]) : segment === parts[index]);
    });
    assert.ok(operationPath, `${item.request.method} ${pathname}`);
    const query = relative.split('?')[1];
    if (query) {
      const allowed = spec.paths[operationPath][item.request.method.toLowerCase()].parameters
        .filter(parameter => parameter.in === 'query').map(parameter => parameter.name);
      for (const key of new URLSearchParams(query).keys()) assert.ok(allowed.includes(key));
    }
    if (item.request.method === 'POST' && pathname === '/api/solicitudes') {
      assert.equal(item.request.auth.type, 'bearer');
      assert.doesNotThrow(() => JSON.parse(item.request.body.raw));
    }
    for (const event of item.event ?? []) new vm.Script(event.script.exec.join('\n'));
  }
  for (const key of ['allowWrites', 'allowRegistration', 'allowRequestCreation']) {
    assert.equal(environment.values.find(item => item.key === key)?.value, 'false');
  }
});

test('guarda Postman omite requests sin destino aprobado y escrituras sin opt-in', () => {
  const collection = read('UrbanFix.postman_collection.json');
  const script = collection.event.find(event => event.listen === 'prerequest').script.exec.join('\n');
  function run(method, overrides, requestUrl = '{{baseUrl}}/api/barrios') {
    const values = { baseUrl: 'https://backend.example.test', approvedBaseUrl: 'https://backend.example.test', target: 'qa', ...overrides };
    let skipped = false;
    const stop = new Error('skip');
    const pm = { environment: { get: key => values[key] }, request: { method, url: { toString: () => requestUrl } },
      variables: { replaceIn: value => value.replace('{{baseUrl}}', values.baseUrl) },
      execution: { skipRequest: () => { skipped = true; throw stop; } } };
    try { vm.runInNewContext(script, { pm }); } catch (error) { if (error !== stop) throw error; }
    return skipped;
  }
  assert.equal(run('GET'), false);
  assert.equal(run('POST'), true);
  assert.equal(run('PATCH', { allowWrites: 'true' }), false);
  for (const overrides of [{ approvedBaseUrl: '' }, { target: 'preproduction' }, { target: 'golden' }, { target: 'production' },
    { baseUrl: 'http://backend.example.test' }, { baseUrl: 'https://user:password@backend.example.test' }]) {
    assert.equal(run('GET', overrides), true);
  }
  for (const requestUrl of ['{{baseUrl}}/api/solicitudes', '{{baseUrl}}/api/solicitudes/', '{{baseUrl}}/API/SOLICITUDES?test=1']) {
    assert.equal(run('POST', { allowWrites: 'true' }, requestUrl), true);
    assert.equal(run('POST', { allowRequestCreation: 'true' }, requestUrl), true);
    assert.equal(run('POST', { allowWrites: 'false', allowRequestCreation: 'true' }, requestUrl), true);
    assert.equal(run('POST', { allowWrites: 'true', allowRequestCreation: 'false' }, requestUrl), true);
    assert.equal(run('POST', { allowWrites: 'true', allowRequestCreation: 'true' }, requestUrl), false);
  }
});

function sprint5Items() {
  return read('UrbanFix.postman_collection.json').item.find(folder => folder.name === 'Sprint 5 - Solicitudes y técnicos')?.item;
}

function runResponseScript(item, { body, status = 200, headers = {}, values = {} }) {
  const failures = [];
  const writes = [];
  const pm = {
    environment: { get: key => values[key], set: (key, value) => writes.push([key, value]) },
    response: { code: status, json: () => structuredClone(body), headers: { get: name => headers[name.toLowerCase()] } },
    test: (name, action) => { try { action(); } catch { failures.push(name); } },
  };
  try {
    for (const event of item.event ?? []) if (event.listen === 'test') vm.runInNewContext(event.script.exec.join('\n'), { pm });
  } catch { failures.push('script'); }
  return { failures, writes };
}

test('Postman mias exige offerExpiresAt UTC o null sin admitir datos adicionales de oferta', () => {
  const item = sprint5Items().find(entry => entry.request.url === '{{baseUrl}}/api/solicitudes/mias' && entry.request.auth.type === 'bearer');
  const id = '00000000-0000-4000-8000-000000000001';
  const row = { id, category: 'GAS', description: 'a'.repeat(20), neighborhoodId: id, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'PENDING', technicianId: null, technicianName: null,
    createdAt: '2026-11-29T12:00:00.000Z', acceptedAt: null, offerExpiresAt: '2026-11-30T12:00:00.123Z' };
  for (const offerExpiresAt of [row.offerExpiresAt, null]) {
    assert.deepEqual(runResponseScript(item, { body: [{ ...row, offerExpiresAt }] }).failures, []);
  }
  const missing = { ...row }; delete missing.offerExpiresAt;
  for (const invalid of [missing, { ...row, offerExpiresAt: 'invalid' }, { ...row, offerExpiresAt: '2026-11-30T12:00:00Z' },
    { ...row, offerExpiresAt: '2026-11-30T09:00:00.123-03:00' }, { ...row, offer: { id } }, { ...row, offerId: id }]) {
    assert.ok(runResponseScript(item, { body: [invalid] }).failures.length > 0);
  }
  for (const status of ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
    assert.ok(runResponseScript(item, { body: [{ ...row, status }] }).failures.length > 0);
    assert.deepEqual(runResponseScript(item, { body: [{ ...row, status, offerExpiresAt: null }] }).failures, []);
  }
});

test('Postman Sprint 5 cubre las cuatro operaciones y casos negativos de autorización/privacidad', () => {
  const items = sprint5Items();
  assert.ok(items?.length >= 8);
  for (const [method, pathname] of [['GET', '/api/tecnicos'], ['POST', '/api/solicitudes'],
    ['GET', '/api/solicitudes/mias'], ['GET', '/api/solicitudes/{{requestId}}']]) {
    const item = items.find(entry => entry.request.method === method && entry.request.url.split('?')[0] === `{{baseUrl}}${pathname}`);
    assert.ok(item, `${method} ${pathname}`);
    assert.equal(item.request.auth.type, 'bearer');
    assert.ok(item.event.some(event => event.listen === 'test'));
  }
  assert.ok(items.some(item => item.request.auth.type === 'noauth'));
  assert.ok(items.some(item => item.name.includes('Admin')));
});

test('Postman solo captura requestId después de 201 con body y Location válidos', () => {
  const item = sprint5Items()?.find(entry => entry.request.method === 'POST');
  assert.ok(item);
  const id = '00000000-0000-4000-8000-000000000005';
  const technicianId = '00000000-0000-4000-8000-000000000003';
  const body = { id, status: 'PENDING', createdAt: '2026-11-29T12:00:00.000Z',
    offer: { id: '00000000-0000-4000-8000-000000000006', technicianId, status: 'PENDING',
      createdAt: '2026-11-29T12:00:00.000Z', expiresAt: '2026-11-30T12:00:00.000Z' } };
  const options = { status: 201, body, headers: { location: `/api/solicitudes/${id}` }, values: { technicianId } };
  const valid = runResponseScript(item, options);
  assert.deepEqual(valid.failures, []);
  assert.deepEqual(valid.writes, [['requestId', id]]);
  for (const override of [{ status: 400 }, { status: 403 }, { headers: {} }, { body: { ...body, id: 'bad' } },
    { body: { ...body, phone: 'private' } }, { body: { ...body, offer: { ...body.offer, status: 'ACCEPTED' } } },
    { body: { ...body, offer: { ...body.offer, expiresAt: body.createdAt } } }]) {
    const result = runResponseScript(item, { ...options, ...override });
    assert.ok(result.failures.length > 0);
    assert.deepEqual(result.writes, []);
  }
});

test('scripts Postman detectan filtraciones en búsqueda y detalle por rol sin peticiones', () => {
  const items = sprint5Items();
  assert.ok(items);
  const search = items.find(item => item.name === 'Buscar técnicos elegibles');
  const detail = items.find(item => item.name === 'Detalle autorizado');
  const id = '00000000-0000-4000-8000-000000000005';
  const technician = { id, specialties: ['GAS'], neighborhoods: [{ id, name: 'Caballito' }] };
  assert.deepEqual(runResponseScript(search, { body: [technician] }).failures, []);
  assert.ok(runResponseScript(search, { body: [{ ...technician, name: 'privado' }] }).failures.length > 0);
  const general = { id, category: 'GAS', description: 'a'.repeat(20), neighborhoodId: id, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'PENDING', technicianId: null, technicianName: null,
    createdAt: '2026-11-29T12:00:00.000Z', acceptedAt: null, completedAt: null, cancelledAt: null };
  for (const expectedRole of ['CLIENT', 'TECHNICIAN']) {
    assert.deepEqual(runResponseScript(detail, { body: general, values: { expectedRole } }).failures, []);
    assert.ok(runResponseScript(detail, { body: { ...general, clientPhone: '+5491164004700' }, values: { expectedRole } }).failures.length > 0);
  }
  const active = { ...general, status: 'ACCEPTED', technicianId: id, technicianName: 'Ejemplo', acceptedAt: general.createdAt,
    address: { street: 'Ejemplo', streetNumber: 'S/N', floor: null, apartment: null, directions: null }, clientPhone: '+5491164004700' };
  const clientWithoutPhone = { ...general, status: 'ACCEPTED', technicianId: id, technicianName: 'Ejemplo', acceptedAt: general.createdAt };
  assert.deepEqual(runResponseScript(detail, { body: clientWithoutPhone, values: { expectedRole: 'CLIENT' } }).failures, []);
  assert.deepEqual(runResponseScript(detail, { body: active, values: { expectedRole: 'TECHNICIAN' } }).failures, []);
  assert.ok(runResponseScript(detail, { body: { ...active, status: 'COMPLETED' }, values: { expectedRole: 'TECHNICIAN' } }).failures.length > 0);
});


test('Postman ofertas recibidas verifica contrato, roles, privacidad y vigencia sin peticiones', () => {
  const items = sprint5Items();const item=items.find(entry=>entry.request.method==='GET' && entry.request.url==='{{baseUrl}}/api/solicitudes' && entry.request.auth.type==='bearer');
  assert.ok(item);assert.ok(item.event.some(event=>event.listen==='prerequest'));
  assert.ok(items.some(entry=>entry.name==='Ofertas recibidas sin sesión - 401'));
  assert.ok(items.some(entry=>entry.name==='Ofertas recibidas denegadas a otro rol - 403'));
  const id='00000000-0000-4000-8000-000000000001';const date=new Date(Date.now()+3600000).toISOString();
  const row={ id,category:'GAS',description:'Ejemplo',neighborhoodId:id,neighborhoodName:'Caballito',preferredTime:'ANY',status:'PENDING',
    offer:{ id,status:'PENDING',createdAt:'2026-11-29T12:00:00.000Z',expiresAt:date } };
  assert.deepEqual(runResponseScript(item,{body:[row]}).failures,[]);
  assert.deepEqual(runResponseScript(item,{body:[]}).failures,[]);
  for(const body of [[{...row,clientPhone:'private'}],[{...row,status:'ACCEPTED'}],
    [{...row,offer:{...row.offer,status:'RELEASED'}}],[{...row,offer:{...row.offer,expiresAt:'2000-01-01T00:00:00.000Z'}}]])
    assert.ok(runResponseScript(item,{body}).failures.length>0);
});
