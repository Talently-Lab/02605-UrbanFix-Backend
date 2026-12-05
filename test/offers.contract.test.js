const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const spec=require('../docs/openapi.json');
const collection=require('../docs/postman/UrbanFix.postman_collection.json');
test('OpenAPI reselección y rechazo reflejan contratos aprobados sin nuevos campos públicos',()=>{
  for(const [path,method,code,schema] of [
    ['/api/solicitudes/{id}/ofertas','post','201','ServiceOfferCreated'],
    ['/api/solicitudes/{id}/rechazar','patch','200','ServiceOfferRejected'],
  ]){
    const op=spec.paths[path]?.[method];assert.ok(op);assert.deepEqual(op.security,[{bearerAuth:[]}]);
    assert.deepEqual(op.parameters,[{name:'id',in:'path',required:true,schema:{type:'string',format:'uuid'}}]);
    for(const status of [code,'400','401','403','404','409','500'])assert.ok(op.responses[status]);
    assert.equal(op.responses[code].content['application/json'].schema.$ref,`#/components/schemas/${schema}`);
    assert.equal(spec.components.schemas[schema].additionalProperties,false);
    for(const field of ['acceptedAt','unassignedAt','phone','address'])assert.ok(!Object.hasOwn(spec.components.schemas[schema].properties,field));
  }
  assert.equal(spec.paths['/api/solicitudes/{id}/rechazar'].patch.requestBody,undefined);
  assert.deepEqual(spec.components.schemas.ServiceOfferSelection.required,['technicianId']);
  assert.equal(spec.components.schemas.ServiceOfferSelection.additionalProperties,false);
  assert.equal(spec.paths['/api/solicitudes/{id}/aceptar'],undefined);
});
test('Postman contiene únicamente las dos nuevas operaciones dirigidas con Bearer y tests de respuesta',()=>{
  const folder=collection.item.find(f=>f.name==='Sprint 6 - Reseleccion y rechazo');assert.ok(folder);
  assert.deepEqual(folder.item.map(i=>i.request.method),['POST','PATCH']);
  for(const item of folder.item){assert.equal(item.request.auth.type,'bearer');assert.ok(item.event.some(e=>e.listen==='test'));}
  assert.equal(folder.item[1].request.body,undefined);
});
test('scripts Postman verifican proyección, estado, vigencia y fechas sin publicar ni capturar datos',()=>{
  const folder=collection.item.find(f=>f.name==='Sprint 6 - Reseleccion y rechazo');assert.ok(folder);
  const id='00000000-0000-4000-8000-000000000001';
  const created={id,requestId:id,technicianId:id,status:'PENDING',createdAt:'2026-12-05T12:00:00.000Z',expiresAt:'2026-12-06T12:00:00.000Z'};
  const rejected={requestId:id,offerId:id,status:'REJECTED'};
  folder.item.forEach((item,index)=>{
    const run=body=>{let failures=0;const pm={response:{code:index===0?201:200,json:()=>body},environment:{get:()=>id},test:(name,fn)=>{try{fn();}catch{failures++;}}};
      for(const event of item.event)vm.runInNewContext(event.script.exec.join('\n'),{pm});return failures;};
    const body=index===0?created:rejected;assert.equal(run(body),0);assert.ok(run({...body,unassignedAt:null})>0);
    assert.ok(run({...body,status:'ACCEPTED'})>0);
    if(index===0){assert.ok(run({...body,expiresAt:'2026-12-05T12:00:00.000Z'})>0);assert.ok(run({...body,createdAt:'2026-12-05T12:00:00Z'})>0);}
  });
});
