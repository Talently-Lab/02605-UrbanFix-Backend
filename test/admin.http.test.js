const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const http=require('node:http');
const jwt=require('jsonwebtoken');
const {createApp}=require('../src/index');
const id=n=>`c6410000-0000-4000-8000-${String(n).padStart(12,'0')}`,secret='admin-http-local-fixture';
async function setup(t,options={}){
  const actor={id:id(1),role:'ADMIN',accountStatus:'ACTIVE',...options.actor};let transactions=0,reads=0,authReads=0;
  const prisma={user:{findUnique:async()=>{authReads++;return actor;},findMany:async()=>{reads++;return [];}},serviceRequest:{findMany:async()=>{reads++;return [];}},technician:{findMany:async()=>{reads++;return [];},findUnique:async()=>null},
    $transaction:async()=>{transactions++;if(options.failure)throw Error('private-internal-details');return options.result||{id:id(2),role:'CLIENT',accountStatus:'SUSPENDED'};}};
  const server=createApp({prisma,jwtSecret:secret}).listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const sendFramed=(path,{raw,contentType='application/json',chunked=false,token=jwt.sign({userId:actor.id,role:actor.role},secret,{expiresIn:3600}),headers={}}={})=>new Promise((resolve,reject)=>{
    const body=Buffer.from(raw??'');
    const request=http.request({hostname:'127.0.0.1',port:server.address().port,path:`/api${path}`,method:'PATCH',headers:{
      ...(token!==null&&{Authorization:`Bearer ${token}`}),...(contentType!==null&&{'Content-Type':contentType}),
      ...(chunked?{'Transfer-Encoding':'chunked'}:{'Content-Length':body.length}),...headers,
    }},response=>{
      const chunks=[];
      response.on('data',chunk=>chunks.push(chunk));response.on('error',reject);
      response.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:response.statusCode,headers:response.headers})));
    });
    request.on('error',reject);request.setTimeout(3000,()=>request.destroy(new Error('Local HTTP test timed out')));
    if(chunked&&body.length){request.write(body.subarray(0,1));request.write(body.subarray(1));}
    else if(body.length)request.write(body);
    request.end();
  });
  return {transactions:()=>transactions,reads:()=>reads,authReads:()=>authReads,sendFramed,send:(path,{method='GET',body,raw,token=jwt.sign({userId:actor.id,role:actor.role},secret,{expiresIn:3600}),headers={}}={})=>fetch(`http://127.0.0.1:${server.address().port}/api${path}`,{
    method,headers:{...(token!==null&&{Authorization:`Bearer ${token}`}),...((body!==undefined||raw!==undefined)&&{'Content-Type':'application/json'}),...headers},
    ...(raw!==undefined?{body:raw}:body!==undefined?{body:JSON.stringify(body)}:{}),
  })};
}
const endpoints=[['/admin/usuarios','GET'],['/admin/solicitudes','GET'],['/admin/tecnicos','GET'],[`/admin/tecnicos/${id(2)}`,'GET'],
  [`/admin/tecnicos/${id(2)}/aprobacion`,'PATCH'],[`/admin/usuarios/${id(2)}/suspender`,'PATCH'],[`/admin/usuarios/${id(2)}/reactivar`,'PATCH']];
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
test('ADMIN suspensión: booleano estricto, body opcional y errores sanitizados',async t=>{
  const f=await setup(t),path=`/admin/usuarios/${id(2)}/suspender`;
  for(const body of [undefined,{}, {confirmInProgressCancellation:true},{confirmInProgressCancellation:false}])assert.equal((await f.send(path,{method:'PATCH',body})).status,200);
  for(const body of [null,[],{confirmInProgressCancellation:'true'},{confirmInProgressCancellation:1},{confirmInProgressCancellation:true,accountStatus:'ACTIVE'}])assert.equal((await f.send(path,{method:'PATCH',body})).status,400);
  assert.equal(f.transactions(),4);
  t.mock.method(console,'error',()=>{});const broken=await setup(t,{failure:true});const r=await broken.send(path,{method:'PATCH'});assert.equal(r.status,500);assert.ok(!(await r.text()).includes('private-internal-details'));
});
const jsonMutations=[
  [`/admin/tecnicos/${id(2)}/aprobacion`,{approvalStatus:'APPROVED'}],
  [`/admin/usuarios/${id(2)}/suspender`,{confirmInProgressCancellation:false}],
];
const unsupportedMedia={type:'/problems/unsupported-media-type',title:'Formato no soportado',status:415,
  detail:'El formato o la codificación de la solicitud no están soportados.'};
for(const [path,body]of jsonMutations){
  for(const chunked of [false,true]){
    test(`ADMIN Content-Type rechaza MIME incorrecto en ${path}, chunked=${chunked}`,async t=>{
      const f=await setup(t);
      for(const [index,contentType]of ['text/plain','application/xml','application/problem+json',null].entries()){
        const response=await f.sendFramed(path,{raw:JSON.stringify(body),contentType,chunked});
        assert.equal(response.status,415);assert.match(response.headers.get('content-type'),/^application\/problem\+json\b/);
        assert.deepEqual(await response.json(),unsupportedMedia);
        assert.equal(f.transactions(),0);assert.equal(f.reads(),0);assert.equal(f.authReads(),index+1);
      }
    });
    test(`ADMIN Content-Type admite JSON en ${path}, chunked=${chunked}`,async t=>{
      const f=await setup(t,{result:{id:id(2)}});
      for(const [index,contentType]of ['application/json','application/json; charset=utf-8'].entries()){
        const response=await f.sendFramed(path,{raw:JSON.stringify(body),contentType,chunked});
        assert.equal(response.status,200);assert.deepEqual(await response.json(),{id:id(2)});
        assert.equal(f.transactions(),index+1);assert.equal(f.authReads(),index+1);assert.equal(f.reads(),0);
      }
    });
    test(`ADMIN Content-Type conserva precedencia de acceso en ${path}, chunked=${chunked}`,async t=>{
      for(const [options,token,status,authReads]of [[{},null,401,0],[{},'invalid',401,0],
        [{actor:{role:'CLIENT'}},undefined,403,1],[{actor:{role:'TECHNICIAN'}},undefined,403,1],
        [{actor:{accountStatus:'SUSPENDED'}},undefined,403,1]]){
        const f=await setup(t,options);
        const response=await f.sendFramed(path,{raw:JSON.stringify(body),contentType:'text/plain',chunked,token});
        assert.equal(response.status,status);assert.equal(f.transactions(),0);assert.equal(f.reads(),0);assert.equal(f.authReads(),authReads);
      }
    });
  }
  test(`ADMIN Content-Type conserva Content-Length cero en ${path}`,async t=>{
    const f=await setup(t),suspension=path.endsWith('/suspender');
    for(const [index,contentType]of [null,'text/plain','application/json'].entries()){
      const response=await f.sendFramed(path,{raw:'',contentType});
      assert.equal(response.status,suspension?200:400);assert.equal(f.transactions(),suspension?index+1:0);
      assert.equal(f.authReads(),index+1);assert.equal(f.reads(),0);
    }
  });
  test(`ADMIN Content-Type conserva JSON chunked vacío en ${path}`,async t=>{
    const f=await setup(t),suspension=path.endsWith('/suspender');
    const response=await f.sendFramed(path,{raw:'',chunked:true});
    assert.equal(response.status,suspension?200:400);assert.equal(f.transactions(),suspension?1:0);
    assert.equal(f.authReads(),1);assert.equal(f.reads(),0);
  });
  test(`ADMIN Content-Type preserva errores del parser en ${path}`,async t=>{
    const f=await setup(t);
    for(const [raw,contentType,headers,status,type]of [
      ['{','application/json',{},400,'invalid-json'],
      [JSON.stringify({text:'x'.repeat(110000)}),'application/json',{},413,'payload-too-large'],
      ['{}','application/json; charset=iso-8859-1',{},415,'unsupported-media-type'],
      ['{}','application/json',{'Content-Encoding':'compress'},415,'unsupported-media-type'],
    ]){
      const response=await f.sendFramed(path,{raw,contentType,headers});
      assert.equal(response.status,status);assert.equal((await response.json()).type,`/problems/${type}`);
      assert.equal(f.transactions(),0);assert.equal(f.reads(),0);
    }
    assert.equal(f.authReads(),4);
  });
}
test('ADMIN reactivación: sin body; UUID inválido no abre transacciones',async t=>{
  const f=await setup(t,{result:{id:id(2),role:'TECHNICIAN',accountStatus:'ACTIVE'}}),path=`/admin/usuarios/${id(2)}/reactivar`;
  assert.equal((await f.send(path,{method:'PATCH'})).status,200);assert.equal((await f.send(path,{method:'PATCH',body:{}})).status,400);
  for(const action of ['reactivar','suspender'])assert.equal((await f.send(`/admin/usuarios/bad/${action}`,{method:'PATCH'})).status,400);
  assert.equal(f.transactions(),1);
});
test('cancelación administrativa utiliza la ruta aprobada compartida, conservando permisos del cliente',async t=>{
  const f=await setup(t,{result:{id:id(2),status:'CANCELLED',cancelledAt:new Date().toISOString(),cancelledById:id(1)}});
  const r=await f.send(`/solicitudes/${id(2)}/cancelar`,{method:'PATCH'});assert.equal(r.status,200);assert.equal((await r.json()).cancelledById,id(1));
  assert.equal((await f.send(`/solicitudes/${id(2)}/cancelar`,{method:'PATCH',body:{status:'COMPLETED'}})).status,400);
});
