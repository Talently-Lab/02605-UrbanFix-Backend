const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const jwt=require('jsonwebtoken');
const {createApp}=require('../src/index');
const id=n=>`c6410000-0000-4000-8000-${String(n).padStart(12,'0')}`,secret='admin-http-local-fixture';
async function setup(t,options={}){
  const actor={id:id(1),role:'ADMIN',accountStatus:'ACTIVE',...options.actor};let transactions=0,reads=0;
  const prisma={user:{findUnique:async()=>actor,findMany:async()=>{reads++;return [];}},serviceRequest:{findMany:async()=>{reads++;return [];}},technician:{findMany:async()=>{reads++;return [];},findUnique:async()=>null},
    $transaction:async()=>{transactions++;if(options.failure)throw Error('private-internal-details');return options.result||{id:id(2),role:'CLIENT',accountStatus:'SUSPENDED'};}};
  const server=createApp({prisma,jwtSecret:secret}).listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {transactions:()=>transactions,reads:()=>reads,send:(path,{method='GET',body,raw,token=jwt.sign({userId:actor.id,role:actor.role},secret,{expiresIn:3600}),headers={}}={})=>fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{
    method,headers:{...(token!==null&&{Authorization:`Bearer ${token}`}),...((body!==undefined||raw!==undefined)&&{'Content-Type':'application/json'}),...headers},
    ...(raw!==undefined?{body:raw}:body!==undefined?{body:JSON.stringify(body)}:{}),
  })};
}
const endpoints=[['/admin/usuarios','GET'],['/admin/solicitudes','GET'],['/admin/tecnicos','GET'],[`/admin/tecnicos/${id(2)}`,'GET'],
  [`/admin/tecnicos/${id(2)}/aprobacion`,'PATCH']];
for(const [path,method]of endpoints){
  for(const [options,token,status]of [[{},null,401],[{},'invalid',401],[{actor:{role:'CLIENT'}},undefined,403],[{actor:{role:'TECHNICIAN'}},undefined,403],[{actor:{accountStatus:'SUSPENDED'}},undefined,403]])
    test(`ADMIN RBAC ${method} ${path}: ${JSON.stringify(options)} ${token}`,async t=>{
      const f=await setup(t,options),response=await f.send(path,{method,token,raw:method==='PATCH'?'{':undefined});assert.equal(response.status,status);assert.match(response.headers.get('content-type'),/application\/problem\+json/);assert.equal(f.transactions(),0);assert.equal(f.reads(),0);
    });
}
test('ADMIN listados y filtros estrictos sin datos adicionales',async t=>{
  const f=await setup(t);for(const path of ['/admin/usuarios','/admin/usuarios?role=CLIENT&accountStatus=ACTIVE','/admin/solicitudes?status=PENDING','/admin/tecnicos']){const r=await f.send(path);assert.equal(r.status,200);assert.deepEqual(await r.json(),[]);}
  for(const path of ['/admin/usuarios?role=client','/admin/usuarios?role=CLIENT&role=ADMIN','/admin/usuarios?phone=x','/admin/solicitudes?status=FINISHED','/admin/solicitudes?category=GAS','/admin/tecnicos?status=PENDING'])assert.equal((await f.send(path)).status,400);
  assert.equal(f.reads(),4);
});
test('ADMIN aprobación: body estricto y respuesta contractual',async t=>{
  const f=await setup(t,{result:{id:id(2),approvalStatus:'APPROVED'}}),path=`/admin/tecnicos/${id(2)}/aprobacion`;
  const response=await f.send(path,{method:'PATCH',body:{approvalStatus:'APPROVED'}});assert.equal(response.status,200);assert.deepEqual(await response.json(),{id:id(2),approvalStatus:'APPROVED'});
  for(const body of [null,{},[],{approvalStatus:'PENDING'},{approvalStatus:'REJECTED',phone:'private'}])assert.equal((await f.send(path,{method:'PATCH',body})).status,400);
  assert.equal((await f.send(path,{method:'PATCH',raw:'{'})).status,400);assert.equal(f.transactions(),1);
});
