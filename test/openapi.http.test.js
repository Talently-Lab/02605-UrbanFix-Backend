const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../src/index');

test('Swagger y OpenAPI públicos describen solo las operaciones implementadas sin consultar Prisma', async t => {
  const prisma = new Proxy({}, { get() { throw new Error('No database access allowed'); } });
  const server = createApp({ prisma, jwtSecret: 'fixture-secret' }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/openapi.json`);
  assert.equal(response.status, 200);
  const spec = await response.json();
  assert.equal(spec.openapi, '3.0.3');
  assert.deepEqual(Object.entries(spec.paths).flatMap(([path, methods]) => Object.keys(methods).map(method => `${method} ${path}`)).sort(), [
    'get /', 'get /api/admin/solicitudes', 'get /api/admin/stats', 'get /api/admin/tecnicos', 'get /api/admin/tecnicos/{id}', 'get /api/admin/usuarios', 'get /api/barrios', 'get /api/especialidades', 'get /api/solicitudes', 'get /api/solicitudes/mias',
    'get /api/solicitudes/{id}', 'get /api/tecnico/trabajos', 'get /api/tecnicos', 'get /api/usuarios/me',
    'patch /api/admin/tecnicos/{id}/aprobacion', 'patch /api/admin/usuarios/{id}/reactivar', 'patch /api/admin/usuarios/{id}/suspender', 'patch /api/solicitudes/{id}/aceptar', 'patch /api/solicitudes/{id}/cancelar', 'patch /api/solicitudes/{id}/completar', 'patch /api/solicitudes/{id}/iniciar', 'patch /api/solicitudes/{id}/rechazar', 'patch /api/usuarios/me', 'post /api/auth/login', 'post /api/auth/register', 'post /api/solicitudes',
    'post /api/solicitudes/{id}/ofertas',
  ]);
  assert.deepEqual(spec.paths['/api/usuarios/me'].get.security, [{ bearerAuth: [] }]);
  assert.equal(spec.components.securitySchemes.bearerAuth.scheme, 'bearer');
  const page = await fetch(`${base}/docs/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /swagger-ui/);
  const script = await fetch(`${base}/docs/swagger-ui-init.js`);
  const settings = await script.text();
  assert.match(settings, /"validatorUrl": null/);
  assert.match(settings, /"persistAuthorization": false/);
  assert.ok(!settings.includes('passwordHash'));
  const health = await fetch(base);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { message: 'UrbanFix API funcionando' });
});

function schemaAccepts(schema, value, spec) {
  if (schema.$ref) return schemaAccepts(spec.components.schemas[schema.$ref.split('/').at(-1)], value, spec);
  if (schema.oneOf && schema.oneOf.filter(item => schemaAccepts(item, value, spec)).length !== 1) return false;
  if (schema.anyOf && !schema.anyOf.some(item => schemaAccepts(item, value, spec))) return false;
  if (schema.allOf && !schema.allOf.every(item => schemaAccepts(item, value, spec))) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (value === null) return schema.nullable === true;
  if (schema.type === 'object' || schema.properties) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if ((schema.required ?? []).some(key => !Object.hasOwn(value, key))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) return false;
    if (Object.entries(schema.properties ?? {}).some(([key, item]) => Object.hasOwn(value, key) && !schemaAccepts(item, value[key], spec))) return false;
  }
  if (schema.type === 'array') return Array.isArray(value) && value.every(item => schemaAccepts(schema.items, item, spec));
  if (schema.type === 'string') {
    if (typeof value !== 'string') return false;
    if (schema.minLength !== undefined && value.length < schema.minLength) return false;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return false;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return false;
    if (schema.format === 'uuid' && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) return false;
    if (schema.format === 'date-time' && !Number.isFinite(Date.parse(value))) return false;
  }
  return true;
}

test('OpenAPI documenta parámetros, permisos, Location y errores implementados', () => {
  const spec = require('../docs/openapi.json');
  for (const [path, method, statuses] of [
    ['/api/tecnicos', 'get', [200, 400, 401, 403, 404, 409, 500]],
    ['/api/solicitudes', 'post', [201, 400, 401, 403, 404, 409, 413, 415, 500]],
    ['/api/solicitudes/mias', 'get', [200, 401, 403, 500]],
    ['/api/solicitudes/{id}', 'get', [200, 400, 401, 403, 404, 500]],
  ]) {
    const operation = spec.paths[path]?.[method];
    assert.ok(operation, `${method} ${path}`);
    assert.deepEqual(operation.security, [{ bearerAuth: [] }]);
    assert.deepEqual(Object.keys(operation.responses).map(Number), statuses);
    assert.ok(operation.description.includes('CLIENT'));
  }
  const search = spec.paths['/api/tecnicos'].get;
  assert.deepEqual(search.parameters.map(({ name, required, in: location }) => [name, required, location]),
    [['category', true, 'query'], ['neighborhoodId', true, 'query'], ['requestId', false, 'query']]);
  const detail = spec.paths['/api/solicitudes/{id}'].get;
  assert.deepEqual(detail.parameters.map(({ name, required, in: location }) => [name, required, location]), [['id', true, 'path']]);
  assert.match(detail.description, /ADMIN/);
  assert.match(detail.description, /expiresAt/);
  const creation = spec.paths['/api/solicitudes'].post;
  assert.equal(creation.requestBody.required, true);
  assert.equal(creation.responses['201'].headers.Location.schema.type, 'string');
  assert.deepEqual(spec.paths['/api/solicitudes'].get.security, [{ bearerAuth: [] }]);
  assert.equal(spec.paths['/api/solicitudes/mias'].get.parameters, undefined);
  assert.equal(typeof spec.info.description, 'string');
  assert.ok(spec.info.description.trim().length > 0);
});

test('schemas Sprint 5 reflejan validaciones, nullable y omisión de datos restringidos', () => {
  const spec = require('../docs/openapi.json');
  const { schemas } = spec.components;
  const accepts = (name, value) => schemaAccepts(schemas[name], value, spec);
  const id = '00000000-0000-4000-8000-000000000001';
  const time = '2026-11-29T12:00:00.000Z';
  const creation = { category: 'GAS', neighborhoodId: id, technicianId: id, street: 'Ejemplo', streetNumber: 'S/N', description: 'a'.repeat(20) };
  assert.equal(accepts('ServiceRequestCreation', creation), true);
  for (const length of [19, 501]) assert.equal(accepts('ServiceRequestCreation', { ...creation, description: 'a'.repeat(length) }), false);
  assert.equal(accepts('ServiceRequestCreation', { ...creation, description: 'a'.repeat(500) }), true);
  for (const field of ['category', 'neighborhoodId', 'technicianId', 'street', 'streetNumber', 'description']) {
    const missing = { ...creation }; delete missing[field];
    assert.equal(accepts('ServiceRequestCreation', missing), false);
  }
  for (const field of ['floor', 'apartment', 'directions']) {
    for (const value of [null, '', '  ']) assert.equal(accepts('ServiceRequestCreation', { ...creation, [field]: value }), false);
  }
  assert.equal(accepts('ServiceRequestCreation', { ...creation, clientId: id }), false);
  assert.equal(schemas.ServiceRequestCreation.properties.preferredTime.default, 'ANY');
  const technician = { id, specialties: ['GAS'], neighborhoods: [{ id, name: 'Caballito' }] };
  assert.equal(accepts('EligibleTechnician', technician), true);
  for (const field of ['name', 'phone', 'email', 'licenseNumber']) assert.equal(accepts('EligibleTechnician', { ...technician, [field]: 'private' }), false);
  const general = { id, category: 'GAS', description: creation.description, neighborhoodId: id, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'PENDING', technicianId: null, technicianName: null, createdAt: time, acceptedAt: null,
    completedAt: null, cancelledAt: null };
  assert.equal(accepts('ServiceRequestDetail', general), true);
  const contact = { ...general, status: 'ACCEPTED', technicianId: id, technicianName: 'Ejemplo', acceptedAt: time, technicianPhone: '+5491164004700' };
  assert.equal(accepts('ServiceRequestDetail', contact), true);
  assert.equal(accepts('ServiceRequestDetail', { ...general, technicianPhone: contact.technicianPhone }), false);
  const active = { ...contact, address: { street: 'Ejemplo', streetNumber: 'S/N', floor: null, apartment: null, directions: null }, clientPhone: '+5491164004700' };
  delete active.technicianPhone;
  assert.equal(accepts('ServiceRequestDetail', active), true);
  assert.equal(accepts('ServiceRequestDetail', { ...active, technicianPhone: contact.technicianPhone }), false);
  for (const status of ['COMPLETED', 'CANCELLED']) {
    assert.equal(accepts('ServiceRequestDetail', { ...active, status }), false);
    const closed = { ...active, status }; delete closed.address; delete closed.clientPhone;
    assert.equal(accepts('ServiceRequestDetail', closed), true);
    assert.equal(accepts('ServiceRequestDetail', { ...contact, status }), true);
  }
  const list = { ...general, offerExpiresAt: null }; delete list.completedAt; delete list.cancelledAt;
  assert.equal(accepts('ClientServiceRequest', list), true);
  assert.equal(accepts('ClientServiceRequest', { ...list, technicianPhone: contact.technicianPhone }), false);
  assert.equal(accepts('ServiceRequestDetail', { ...general, technicianName: 'Antes de aceptar' }), false);
});

test('OpenAPI exige offerExpiresAt nullable y exclusivo del listado propio PENDING', () => {
  const spec = require('../docs/openapi.json');
  const schema = spec.components.schemas.ClientServiceRequest;
  assert.ok(schema.required.includes('offerExpiresAt'));
  assert.deepEqual(schema.properties.offerExpiresAt, {
    type: 'string', format: 'date-time', nullable: true,
    pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$',
    description: 'Vencimiento de la oferta PENDING vigente si la solicitud está PENDING; null en cualquier otro caso. Vigencia estricta: expiresAt > instante de consulta.',
  });
  const id = '00000000-0000-4000-8000-000000000001';
  const row = { id, category: 'GAS', description: 'a'.repeat(20), neighborhoodId: id, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'PENDING', technicianId: null, technicianName: null,
    createdAt: '2026-11-29T12:00:00.000Z', acceptedAt: null, offerExpiresAt: '2026-11-30T12:00:00.123Z' };
  assert.equal(schemaAccepts(schema, row, spec), true);
  assert.equal(schemaAccepts(schema, { ...row, offerExpiresAt: null }, spec), true);
  const missing = { ...row }; delete missing.offerExpiresAt;
  assert.equal(schemaAccepts(schema, missing, spec), false);
  for (const status of ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
    assert.equal(schemaAccepts(schema, { ...row, status }, spec), false);
    assert.equal(schemaAccepts(schema, { ...row, status, offerExpiresAt: null }, spec), true);
  }
  assert.equal(schemaAccepts(schema, { ...row, offerExpiresAt: 'invalid' }, spec), false);
  for (const offerExpiresAt of ['2026-11-30T12:00:00Z', '2026-11-30T09:00:00.123-03:00']) {
    assert.equal(schemaAccepts(schema, { ...row, offerExpiresAt }, spec), false);
  }
});

test('OpenAPI resuelve referencias y conserva schemas, permisos y errores del contrato vigente', () => {
  const spec = require('../docs/openapi.json');
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.$ref) {
      assert.match(value.$ref, /^#\/components\/schemas\//);
      assert.ok(spec.components.schemas[value.$ref.split('/').at(-1)]);
    }
    for (const item of Object.values(value)) visit(item);
  }
  visit(spec);
  const { schemas } = spec.components;
  assert.deepEqual(schemas.ClientRegistration.properties.role.enum, ['CLIENT']);
  assert.deepEqual(schemas.TechnicianRegistration.properties.role.enum, ['TECHNICIAN']);
  assert.equal(schemas.ClientRegistration.additionalProperties, false);
  assert.equal(schemas.TechnicianRegistration.additionalProperties, false);
  assert.deepEqual(Object.keys(schemas.ProfilePatch.properties).sort(), ['name', 'phone']);
  assert.equal(schemas.Profile.properties.phone.nullable, true);
  assert.equal(schemas.Identity.properties.phone, undefined);
  assert.ok(schemas.TechnicianRegistration.required.includes('neighborhoodIds'));
  assert.ok(schemas.TechnicianRegistration.required.includes('specialties'));
  for (const status of [400, 404, 409, 500]) assert.ok(spec.paths['/api/auth/register'].post.responses[status]);
  for (const status of [400, 401, 403, 500]) assert.ok(spec.paths['/api/usuarios/me'].patch.responses[status]);
  assert.equal(spec.paths['/api/barrios'].get.security, undefined);
  assert.equal(schemas.Neighborhood.properties.comuna, undefined);
});


test('OpenAPI ofertas recibidas define contrato estricto, privacidad, vigencia y errores', () => {
  const spec = require('../docs/openapi.json');const operation = spec.paths['/api/solicitudes'].get;
  assert.ok(operation);assert.equal(operation.parameters, undefined);assert.equal(operation.requestBody, undefined);
  assert.deepEqual(Object.keys(operation.responses).map(Number), [200,401,403,500]);
  assert.match(operation.description, /TECHNICIAN/);assert.match(operation.description, /APPROVED/);
  assert.match(operation.description, /expiresAt/);
  const schema = spec.components.schemas.ReceivedServiceOffer;
  const id = '00000000-0000-4000-8000-000000000001';const date = '2026-11-29T12:00:00.000Z';
  const row = { id, category: 'GAS', description: 'Ejemplo', neighborhoodId: id, neighborhoodName: 'Caballito',
    preferredTime: 'ANY', status: 'PENDING', offer: { id, status: 'PENDING', createdAt: date, expiresAt: date } };
  assert.ok(schemaAccepts(schema,row,spec));
  for (const field of Object.keys(row)) { const missing = { ...row };delete missing[field];assert.equal(schemaAccepts(schema,missing,spec),false); }
  for (const field of ['clientId','technicianId','name','phone','clientPhone','address','street']) assert.equal(schemaAccepts(schema,{ ...row,[field]: 'private' },spec),false);
  for (const status of ['ACCEPTED','IN_PROGRESS','COMPLETED','CANCELLED']) assert.equal(schemaAccepts(schema,{ ...row,status },spec),false);
  for (const status of ['ACCEPTED','REJECTED','EXPIRED','RELEASED','CANCELLED']) assert.equal(schemaAccepts(schema,{ ...row,offer: { ...row.offer,status } },spec),false);
  assert.equal(schemaAccepts(schema,{ ...row,offer: { ...row.offer,technicianId: id } },spec),false);
});
