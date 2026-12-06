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
  assert.equal(spec.paths['/api/solicitudes/{id}/aceptar'].patch.operationId,'acceptServiceOffer');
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
test('OpenAPI aceptación define el contrato existente, sin body ni timestamps internos de oferta',()=>{
  const op=spec.paths['/api/solicitudes/{id}/aceptar']?.patch;assert.ok(op);
  assert.deepEqual(op.security,[{bearerAuth:[]}]);assert.equal(op.requestBody,undefined);
  assert.deepEqual(op.parameters,[{name:'id',in:'path',required:true,schema:{type:'string',format:'uuid'}}]);
  for(const code of ['200','400','401','403','404','409','500'])assert.ok(op.responses[code]);
  const schema=spec.components.schemas.ServiceOfferAccepted;assert.ok(schema);assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.required,['id','status','technicianId','acceptedAt','offer']);
  assert.deepEqual(Object.keys(schema.properties.offer.properties).sort(),['id','status']);assert.equal(schema.properties.offer.additionalProperties,false);
  assert.equal(schema.properties.acceptedAt.format,'date-time');
  assert.match(op.description,/RELEASED/);assert.match(op.description,/EXPIRED/);
});
test('Postman aceptación comprueba respuesta e historial público sin capturar datos sensibles',()=>{
  const item=collection.item.find(f=>f.name==='Sprint 6 - Aceptacion')?.item[0];assert.ok(item);
  assert.equal(item.request.method,'PATCH');assert.equal(item.request.url,'{{baseUrl}}/api/solicitudes/{{requestId}}/aceptar');assert.equal(item.request.body,undefined);
  assert.equal(item.request.auth.type,'bearer');const id='00000000-0000-4000-8000-000000000001';
  const run=body=>{let failures=0;const pm={response:{code:200,json:()=>body},environment:{get:()=>id},test:(name,fn)=>{try{fn();}catch{failures++;}}};for(const e of item.event)vm.runInNewContext(e.script.exec.join('\n'),{pm});return failures;};
  const body={id,status:'ACCEPTED',technicianId:id,acceptedAt:'2026-12-01T12:00:00.000Z',offer:{id,status:'ACCEPTED'}};
  assert.equal(run(body),0);assert.ok(run({...body,unassignedAt:null})>0);assert.ok(run({...body,acceptedAt:'2026-12-01T12:00:00Z'})>0);
  assert.ok(run({...body,offer:{...body.offer,acceptedAt:body.acceptedAt}})>0);assert.ok(run({...body,status:'IN_PROGRESS'})>0);
});
