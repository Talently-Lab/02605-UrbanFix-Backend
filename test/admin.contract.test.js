const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const spec=require('../docs/openapi.json');
const collection=require('../docs/postman/UrbanFix.postman_collection.json');
const { ServiceCategory } = require('@prisma/client');

for (const [name, definition] of [
  ['solicitudes', spec.components.schemas.AdminServiceRequest.properties.category],
  ['especialidades técnicas', spec.components.schemas.AdminTechnician.properties.specialties.items.properties.category],
]) test(`OpenAPI ADMIN ${name}: categorías idénticas a ServiceCategory vigente`, () => {
  const categories = Object.values(ServiceCategory).toSorted();
  assert.ok(categories.includes('LOCKSMITH') && categories.includes('MASONRY'));
  assert.deepEqual(definition.enum.toSorted(), categories);
});

for (const name of ['Solicitudes administrativas', 'Perfiles tecnicos', 'Detalle tecnico']) {
  test(`Postman ADMIN ${name}: acepta todas las categorías vigentes y rechaza categorías ajenas`, () => {
    const item = collection.item.find(folder => folder.name === 'Sprint 6 - Administracion').item.find(row => row.name === name);
    const uuid = 'c6410000-0000-4000-8000-000000000002', date = '2026-12-05T18:00:00.000Z';
    const execute = category => {
      const row = name === 'Solicitudes administrativas'
        ? { id: uuid, category, description: 'Solicitud independiente de contrato.', neighborhoodId: uuid,
          neighborhoodName: 'Caballito', preferredTime: 'ANY', status: 'PENDING', clientId: uuid,
          clientName: 'Cliente', clientEmail: 'client@example.test', technicianId: null, technicianName: null,
          createdAt: date, acceptedAt: null, completedAt: null, cancelledAt: null }
        : { id: uuid, userId: uuid, name: 'Técnico', email: 'tech@example.test', accountStatus: 'ACTIVE',
          approvalStatus: 'APPROVED', specialties: [{ category, licenseNumber: ['GAS', 'ELECTRICITY'].includes(category) ? 'MAT-CONTRACT' : null }], neighborhoods: [{ id: uuid, name: 'Caballito' }] };
      const failures = [];
      vm.runInNewContext(item.event.find(event => event.listen === 'test').script.exec.join('\n'), {
        pm: { response: { code: 200, json: () => name === 'Detalle tecnico' ? row : [row] },
          test: (label, check) => { try { check(); } catch { failures.push(label); } } },
      });
      return failures;
    };
    for (const category of Object.values(ServiceCategory)) assert.deepEqual(execute(category), [], category);
    assert.ok(execute('NOT_A_SERVICE').length > 0);
  });
}
test('OpenAPI ADMIN: siete operaciones, Bearer y proyecciones estrictas autorizadas',()=>{
  for(const [path,method]of [['/api/admin/usuarios','get'],['/api/admin/solicitudes','get'],['/api/admin/tecnicos','get'],['/api/admin/tecnicos/{id}','get'],['/api/admin/tecnicos/{id}/aprobacion','patch'],['/api/admin/usuarios/{id}/suspender','patch'],['/api/admin/usuarios/{id}/reactivar','patch']]){
    const op=spec.paths[path]?.[method];assert.ok(op);assert.deepEqual(op.security,[{bearerAuth:[]}]);assert.match(op.description,/ADMIN/);assert.ok(op.responses[200]);assert.ok(op.responses[403]);
  }
  for(const name of ['AdminUser','AdminServiceRequest','AdminTechnician']){
    const schema=spec.components.schemas[name];assert.equal(schema.additionalProperties,false);
    const text=JSON.stringify(schema);for(const key of ['phone','passwordHash','street','streetNumber','floor','apartment','directions','lastLoginAt'])assert.ok(!text.includes(`"${key}"`));
  }
  assert.ok(spec.components.schemas.AdminServiceRequest.required.includes('description'));
  assert.deepEqual(spec.paths['/api/admin/usuarios'].get.parameters.map(p=>p.name),['role','accountStatus']);
  assert.deepEqual(spec.paths['/api/admin/solicitudes'].get.parameters.map(p=>p.name),['status']);
});
test('OpenAPI suspensión: body opcional booleano estricto, 409 sin efectos e idempotencia',()=>{
  const op=spec.paths['/api/admin/usuarios/{id}/suspender']?.patch;assert.ok(op);
  assert.equal(op.requestBody.required,false);assert.ok(op.responses[409]);
  const schema=spec.components.schemas.AdminSuspensionInput;
  assert.equal(schema.additionalProperties,false);assert.deepEqual(Object.keys(schema.properties),['confirmInProgressCancellation']);assert.equal(schema.properties.confirmInProgressCancellation.type,'boolean');
  assert.match(op.description,/IN_PROGRESS/);assert.match(op.description,/409/);assert.match(op.description,/D-053/);
  assert.match(spec.paths['/api/solicitudes/{id}/cancelar'].patch.description,/ADMIN/);
  assert.equal(spec.paths['/api/admin/solicitudes/{id}/estado'],undefined);
});
test('Postman administración conserva guardas y verifica contratos, enums y privacidad sin peticiones',()=>{
  const folder=collection.item.find(row=>row.name==='Sprint 6 - Administracion');assert.ok(folder);assert.equal(folder.item.length,9);
  const uuid='c6410000-0000-4000-8000-000000000002',date='2026-12-05T18:00:00.000Z';
  for(const item of folder.item){
    assert.equal(item.request.auth.type,'bearer');
    const event=item.event.find(e=>e.listen==='test'),script=event.script.exec.join('\n');assert.doesNotThrow(()=>new vm.Script(script));
    const url=item.request.url,schemaName=url.includes('/aprobacion')?'AdminApprovalResult':url.endsWith('/suspender')?'AdminAccountSuspended':url.endsWith('/reactivar')?'AdminAccountReactivated':url.endsWith('/cancelar')?'ServiceRequestCancelled':url.includes('/solicitudes')?'AdminServiceRequest':url.includes('/tecnicos')?'AdminTechnician':'AdminUser';const schema=spec.components.schemas[schemaName];assert.ok(schema);
    const value=(definition)=>definition.$ref?value(spec.components.schemas[definition.$ref.split('/').at(-1)]):definition.enum?.[0]??(definition.type==='array'?[]:definition.type==='object'?Object.fromEntries(Object.entries(definition.properties).map(([k,p])=>[k,value(p)])):definition.format==='uuid'?uuid:definition.format==='date-time'?date:'fixture');
    const row=value(schema),run=body=>{let failures=0;vm.runInNewContext(script,{pm:{response:{code:200,json:()=>body},test:(_name,fn)=>{try{fn();}catch{failures++;}}}});return failures;};
    const array=item.request.method==='GET'&&!item.request.url.endsWith('{{technicianId}}');
    assert.equal(run(array?[row]:row),0);
    assert.ok(run(array?[{...row,phone:'private'}]:{...row,phone:'private'})>0);
    if(item.request.method==='PATCH'&&!item.request.url.endsWith('aprobacion')&&!item.request.url.endsWith('suspender'))assert.equal(item.request.body,undefined);
  }
  const before=fs.readFileSync('docs/postman/UrbanFix.postman_environment.json','utf8');assert.ok(before.includes('allowWrites'));
});
