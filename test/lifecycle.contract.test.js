const test = require('node:test');
const assert = require('node:assert/strict');
const spec = require('../docs/openapi.json');
const collection = require('../docs/postman/UrbanFix.postman_collection.json');
const definitions = [
  ['iniciar','ServiceRequestStarted',['id','status','technicianId','updatedAt'],'IN_PROGRESS'],
  ['completar','ServiceRequestCompleted',['id','status','technicianId','completedAt'],'COMPLETED'],
  ['cancelar','ServiceRequestCancelled',['id','status','cancelledAt','cancelledById'],'CANCELLED'],
];
for (const [action, schemaName, keys, status] of definitions) test(`contrato S6-03 ${action}: autorización, idempotencia y proyección exacta`, () => {
  const op = spec.paths[`/api/solicitudes/{id}/${action}`]?.patch;
  assert.ok(op); assert.deepEqual(op.security,[{bearerAuth:[]}]); assert.equal(op.requestBody,undefined);
  assert.deepEqual(op.parameters.map(p=>[p.name,p.in,p.required]),[['id','path',true]]);
  assert.deepEqual(Object.keys(op.responses),['200','400','401','403','404','409','413','415','500']);
  assert.match(op.description,/reintento/i);
  const schema = spec.components.schemas[schemaName];
  assert.equal(schema.additionalProperties,false); assert.deepEqual(Object.keys(schema.properties).sort(),keys.toSorted());
  assert.deepEqual(schema.required.toSorted(),keys.toSorted()); assert.deepEqual(schema.properties.status.enum,[status]);
  assert.equal(op.responses[200].content['application/json'].schema.$ref,`#/components/schemas/${schemaName}`);
});
test('contrato S6-03 trabajos: proyección mínima, estados y ausencia de contactos', () => {
  const op=spec.paths['/api/tecnico/trabajos']?.get;assert.ok(op);assert.deepEqual(op.security,[{bearerAuth:[]}]);
  const schema=spec.components.schemas.AssignedServiceRequest;
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(Object.keys(schema.properties).sort(),['id','category','description','neighborhoodId','neighborhoodName','preferredTime','status','acceptedAt','completedAt','cancelledAt'].sort());
  assert.deepEqual(schema.properties.status.enum,['ACCEPTED','IN_PROGRESS','COMPLETED','CANCELLED']);
});
test('Postman S6-03: cuatro operaciones sin body, Bearer, scripts y guarda de escritura conservada', () => {
  const walk=items=>items.flatMap(i=>i.item?walk(i.item):[i]);const items=walk(collection.item);
  for(const suffix of ['iniciar','completar','cancelar','trabajos']){
    const item=items.find(i=>String(i.request?.url).endsWith('/'+suffix));assert.ok(item,suffix);
    assert.equal(item.request.method,suffix==='trabajos'?'GET':'PATCH');assert.equal(item.request.body,undefined);
    assert.equal(item.request.auth.type,'bearer');assert.ok(item.event.some(e=>e.listen==='test'));
  }
  assert.ok(collection.event.find(e=>e.listen==='prerequest').script.exec.some(line=>line.includes("pm.environment.get('allowWrites') !== 'true'")));
});

test('scripts Postman S6-03 aceptan respuestas válidas y detectan filtraciones, estados y fechas inválidas sin peticiones', () => {
  const vm=require('node:vm'),items=collection.item.find(i=>i.name==='Sprint 6 - Ciclo de vida').item;
  const uuid='c6310000-0000-4000-8000-000000000004',date='2026-12-05T18:00:00.000Z';
  for(const item of items){
    const action=item.request.url.split('/').at(-1);
    const schemaName=action==='trabajos'?'AssignedServiceRequest':definitions.find(row=>row[0]===action)[1];
    const properties=spec.components.schemas[schemaName].properties;
    const row=Object.fromEntries(Object.entries(properties).map(([key,p])=>[key,p.enum?.[0]??(p.format==='uuid'?uuid:p.format==='date-time'?date:'fixture')]));
    const execute=value=>{const errors=[];vm.runInNewContext(item.event[0].script.exec.join('\n'),{pm:{response:{code:200,json:()=>action==='trabajos'?[value]:value},test:(_name,fn)=>{try{fn();}catch(e){errors.push(e);}}}});return errors;};
    assert.equal(execute(row).length,0);
    assert.ok(execute({...row,clientPhone:'private'}).length>0);
    assert.ok(execute({...row,status:'PENDING'}).length>0);
    const timestamp=Object.keys(properties).find(key=>properties[key].format==='date-time');
    assert.ok(execute({...row,[timestamp]:'2026-12-05T18:00:00Z'}).length>0);
  }
});
