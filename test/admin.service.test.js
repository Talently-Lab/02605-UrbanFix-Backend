const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/admin.service');
const id = n => `c6400000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actor={id:id(1),role:'ADMIN',accountStatus:'ACTIVE'};
const instant=new Date('2026-12-05T18:00:00.000Z'),first=new Date('2026-12-04T18:00:00.000Z');
const request=(status,number=10,technicianId=id(3),clientId=id(6))=>({id:id(number),clientId,technicianId:status==='PENDING'?null:technicianId,status,
  acceptedAt:status==='PENDING'?null:first,updatedAt:first,cancelledAt:null,cancelledById:null});
const offer=(status,requestId=id(10),number=20,offset=1,technicianId=id(3))=>({id:id(number),requestId,technicianId,status,acceptedAt:status==='ACCEPTED'?first:null,unassignedAt:null,expiresAt:new Date(instant.getTime()+offset)});

function fixture(options={}) {
  const target={id:id(2),role:options.role||'TECHNICIAN',accountStatus:'ACTIVE',name:'Nombre',email:'local@example.test',phone:'+5491123456789',...options.target};
  let state={users:[{...actor},target,{id:id(4),role:'TECHNICIAN',accountStatus:'ACTIVE'},{id:id(6),role:'CLIENT',accountStatus:'ACTIVE'},{id:id(8),role:'TECHNICIAN',accountStatus:'ACTIVE'}],
    technicians:[{id:id(3),userId:id(2),approvalStatus:'PENDING',...options.technician},{id:id(5),userId:id(4),approvalStatus:'APPROVED'},{id:id(9),userId:id(8),approvalStatus:'APPROVED'}],
    requests:structuredClone(options.requests||[]),offers:structuredClone(options.offers||[])};
  const calls=[];
  const match=(row,where={})=>Object.entries(where).every(([key,value])=>{
    if(key==='OR')return value.some(clause=>match(row,clause));
    if(key==='offers')return state.offers.some(offer=>offer.requestId===row.id&&match(offer,value.some));
    if(value&&typeof value==='object'&&!(value instanceof Date))return (!value.in||value.in.includes(row[key]))&&(!value.gt||row[key]>value.gt)&&(!value.lte||row[key]<=value.lte);
    return row[key]===value;
  });
  const record=(name,args)=>{calls.push({name,args});if(options.failAt===name)throw new Error('controlled');};
  const prisma={$transaction:async(callback,config)=>{
    record('transaction',config);const previous=state;state=structuredClone(state);
    const user=id=>{const row=state.users.find(row=>row.id===id);return row&&{...row,technician:state.technicians.find(t=>t.userId===id)||null};};
    const profile=tid=>{const row=state.technicians.find(row=>row.id===tid);return row&&{...row,user:user(row.userId),
      specialties:options.specialties??[{category:'GAS',licenseNumber:'MAT'}],neighborhoods:options.neighborhoods??[{neighborhood:{id:id(9),name:'Caballito'}}]};};
    const graph=row=>({...row,technician:row.technicianId?profile(row.technicianId):null,
      offers:state.offers.filter(o=>o.requestId===row.id&&o.status==='PENDING').map(o=>({...o,technician:profile(o.technicianId)}))});
    const flatten=values=>values.flatMap(value=>Array.isArray(value)?flatten(value):value?.values?flatten(value.values):[value]);
    const tx={
      $queryRaw:async(strings,...values)=>{const sql=strings.join('?'),ids=flatten(values);const table=['User','Technician','ServiceRequest','ServiceOffer'].find(name=>sql.includes(`FROM "${name}"`));record('lock.'+table,{sql,ids});
        const rows=table==='User'?state.users:table==='Technician'?state.technicians:table==='ServiceRequest'?state.requests:state.offers;
        return rows.filter(row=>ids.includes(table==='ServiceOffer'?row.requestId:row.id)).toSorted((a,b)=>a.id.localeCompare(b.id));},
      user:{findUnique:async args=>{record('user.lookup',args);return user(args.where.id);},update:async args=>{const row=state.users.find(r=>r.id===args.where.id);Object.assign(row,args.data);record('user.update',args);return row;}},
      technician:{findUnique:async args=>{record('profile',args);return profile(args.where.id);},update:async args=>{const row=state.technicians.find(r=>r.id===args.where.id);Object.assign(row,args.data);record('technician.update',args);return row;}},
      serviceRequest:{findMany:async args=>{record('graph',args);return state.requests.filter(row=>match(row,args.where)).map(graph);},updateMany:async args=>{let count=0;for(const row of state.requests)if(match(row,args.where)){Object.assign(row,args.data);count++;}record('request.updateMany',args);return {count};}},
      serviceOffer:{updateMany:async args=>{let count=0;for(const row of state.offers)if(match(row,args.where)){Object.assign(row,args.data);count++;}record(args.data.unassignedAt?'offer.withdraw':`offer.${args.data.status}`,args);return {count};}},
    };
    try{const result=await callback(tx);record('commit');return result;}catch(error){state=previous;record('rollback');throw error;}
  }};
  return {prisma,actor,now:()=>{record('clock');return instant;},calls,state:()=>state};
}

test('suspensión técnica retira ACCEPTED preservando primera aceptación y clasifica otras ofertas por el reloj posterior a locks',async()=>{
  const f=fixture({requests:[request('ACCEPTED'),request('PENDING',11),request('PENDING',12)],
    offers:[offer('ACCEPTED'),offer('PENDING',id(11),21,1),offer('PENDING',id(12),22,0)]});
  const before=structuredClone(f.state());
  assert.deepEqual(await service.suspendAccount(id(2),undefined,actor,f),{id:id(2),role:'TECHNICIAN',accountStatus:'SUSPENDED'});
  assert.deepEqual(f.state().requests[0],{...before.requests[0],status:'PENDING',technicianId:null,updatedAt:instant});
  assert.deepEqual(f.state().offers[0],{...before.offers[0],unassignedAt:instant});
  assert.deepEqual(f.state().offers.slice(1).map(row=>row.status),['RELEASED','EXPIRED']);
  assert.deepEqual(f.state().requests.slice(1),before.requests.slice(1));
  assert.equal(f.calls.filter(c=>c.name==='clock').length,1);
  assert.ok(f.calls.findIndex(c=>c.name==='clock')>f.calls.findIndex(c=>c.name==='lock.ServiceOffer'));
  const lockOrder=f.calls.filter(c=>c.name.startsWith('lock.')).map(c=>c.name);assert.deepEqual(lockOrder,['lock.User','lock.Technician','lock.ServiceRequest','lock.ServiceOffer']);
  const snapshot=structuredClone(f.state());await service.suspendAccount(id(2),{},actor,f);assert.deepEqual(f.state(),snapshot);
  await service.reactivateAccount(id(2),actor,f);assert.equal(f.state().users[1].accountStatus,'ACTIVE');assert.deepEqual(f.state().requests,snapshot.requests);assert.deepEqual(f.state().offers,snapshot.offers);
  const calls=f.calls.length;await service.reactivateAccount(id(2),actor,f);assert.ok(!f.calls.slice(calls).some(c=>c.name==='user.update'));
});
for(const role of ['TECHNICIAN','CLIENT'])for(const confirm of [undefined,false,true])test(`suspender ${role} con IN_PROGRESS y confirmación ${confirm}`,async()=>{
  const clientId=role==='CLIENT'?id(2):id(6),tid=role==='CLIENT'?id(5):id(3);
  const f=fixture({role,requests:[request('IN_PROGRESS',10,tid,clientId)],offers:[offer('ACCEPTED',id(10),20,1,tid)]});
  const before=structuredClone(f.state()),input=confirm===undefined?undefined:{confirmInProgressCancellation:confirm};
  if(confirm!==true){await assert.rejects(service.suspendAccount(id(2),input,actor,f),e=>e.status===409&&/confirmar/.test(e.message));assert.deepEqual(f.state(),before);assert.ok(!f.calls.some(c=>/update|withdraw|offer\./.test(c.name)));}
  else{await service.suspendAccount(id(2),input,actor,f);assert.equal(f.state().requests[0].status,'CANCELLED');assert.equal(f.state().requests[0].cancelledById,actor.id);assert.deepEqual(f.state().requests[0].cancelledAt,instant);assert.equal(f.state().users[1].accountStatus,'SUSPENDED');assert.deepEqual(f.state().offers,before.offers);}
});
test('suspensión de cliente cancela en conjunto PENDING/ACCEPTED e IN_PROGRESS confirmado y conserva historia',async()=>{
  const f=fixture({role:'CLIENT',requests:[request('PENDING',10,null,id(2)),request('ACCEPTED',11,id(5),id(2)),request('IN_PROGRESS',12,id(9),id(2))],
    offers:[offer('PENDING',id(10),20,0,id(5)),offer('ACCEPTED',id(11),21,1,id(5)),offer('ACCEPTED',id(12),22,1,id(9))]});
  await service.suspendAccount(id(2),{confirmInProgressCancellation:true},actor,f);
  assert.ok(f.state().requests.every(row=>row.status==='CANCELLED'&&row.cancelledById===actor.id&&row.cancelledAt.getTime()===instant.getTime()));
  assert.deepEqual(f.state().offers.map(o=>o.status),['EXPIRED','ACCEPTED','ACCEPTED']);assert.ok(f.state().offers.every(o=>o.unassignedAt===null));
});
for(const status of ['PENDING','ACCEPTED','IN_PROGRESS'])test(`cancelación ADMIN ${status} y reintento sin efectos`,async()=>{
  const f=fixture({requests:[request(status)],offers:[offer(status==='PENDING'?'PENDING':'ACCEPTED')]});
  const result=await service.cancelAdminRequest(id(10),actor,f);assert.deepEqual(result,{id:id(10),status:'CANCELLED',cancelledAt:instant,cancelledById:actor.id});
  const before=structuredClone(f.state());assert.deepEqual(await service.cancelAdminRequest(id(10),actor,f),result);assert.deepEqual(f.state(),before);
});
for(const status of ['COMPLETED','CANCELLED'])test(`cancelación ADMIN rechaza ${status} no aplicado por el mismo actor`,async()=>{
  const f=fixture({requests:[request(status)]});await assert.rejects(service.cancelAdminRequest(id(10),actor,f),e=>e.status===409);
});
for(const name of ['suspendAccount','reactivateAccount'])test(`${name}: no administra ADMIN ni cuentas inexistentes`,async()=>{
  const f=fixture({target:{role:'ADMIN'}});await assert.rejects(name==='suspendAccount'?service[name](id(2),{},actor,f):service[name](id(2),actor,f),e=>e.status===403);
  await assert.rejects(name==='suspendAccount'?service[name](id(99),{},actor,f):service[name](id(99),actor,f),e=>e.status===404);
});
for(const failAt of ['offer.withdraw','request.updateMany','offer.RELEASED','offer.EXPIRED','user.update','commit'])test(`suspensión técnica rollback después de ${failAt}`,async()=>{
  const f=fixture({failAt,requests:[request('ACCEPTED'),request('PENDING',11),request('PENDING',12)],offers:[offer('ACCEPTED'),offer('PENDING',id(11),21),offer('PENDING',id(12),22,0)]}),before=structuredClone(f.state());
  await assert.rejects(service.suspendAccount(id(2),{},actor,f),/controlled/);assert.deepEqual(f.state(),before);
});

test('aprobación inicial valida requisitos, es idempotente y no permite reevaluación',async()=>{
  const f=fixture();assert.deepEqual(await service.reviewTechnician(id(3),{approvalStatus:'APPROVED'},actor,f),{id:id(3),approvalStatus:'APPROVED'});
  const before=structuredClone(f.state());assert.deepEqual(await service.reviewTechnician(id(3),{approvalStatus:'APPROVED'},actor,f),{id:id(3),approvalStatus:'APPROVED'});assert.deepEqual(f.state(),before);
  assert.equal(f.calls.filter(c=>c.name==='technician.update').length,1);
  await assert.rejects(service.reviewTechnician(id(3),{approvalStatus:'REJECTED'},actor,f),e=>e.status===409);
  const rejected=fixture();assert.deepEqual(await service.reviewTechnician(id(3),{approvalStatus:'REJECTED'},actor,rejected),{id:id(3),approvalStatus:'REJECTED'});
  assert.ok(f.calls.findIndex(c=>c.name==='lock.User')<f.calls.findIndex(c=>c.name==='lock.Technician'));
});
for(const options of [{specialties:[]},{specialties:[{category:'GAS',licenseNumber:null}]},{specialties:[{category:'ELECTRICITY',licenseNumber:' '}]},{neighborhoods:[]},{target:{phone:null}}])
  test(`aprobación rechaza requisitos incompletos ${JSON.stringify(options)}`,async()=>{
    const f=fixture(options),before=structuredClone(f.state());await assert.rejects(service.reviewTechnician(id(3),{approvalStatus:'APPROVED'},actor,f),e=>e.status===409);assert.deepEqual(f.state(),before);
  });
test('aprobación revierte escritura ante fallo y revalida ADMIN dentro del lock',async()=>{
  const f=fixture({failAt:'technician.update'}),before=structuredClone(f.state());await assert.rejects(service.reviewTechnician(id(3),{approvalStatus:'APPROVED'},actor,f),/controlled/);assert.deepEqual(f.state(),before);
  const suspended=fixture();suspended.state().users[0].accountStatus='SUSPENDED';await assert.rejects(service.reviewTechnician(id(3),{approvalStatus:'APPROVED'},actor,suspended),e=>e.status===403);
});

test('listados administrativos: filtros y proyecciones explícitas sin N+1',async()=>{
  const calls=[];
  const prisma={user:{findMany:async args=>{calls.push(['user',args]);return [];}},
    serviceRequest:{findMany:async args=>{calls.push(['request',args]);return [{id:id(2),description:'Texto libre íntegro',neighborhood:{name:'Caballito'},client:{name:'Cliente',email:'client@example.test'},technician:null}];}},
    technician:{findMany:async args=>{calls.push(['technician',args]);return [{id:id(3),userId:id(4),approvalStatus:'PENDING',user:{name:'Técnico',email:'tech@example.test',accountStatus:'ACTIVE'},specialties:[],neighborhoods:[]}];},findUnique:async args=>{calls.push(['detail',args]);return null;}}};
  assert.deepEqual(await service.listAdminUsers({role:'CLIENT',accountStatus:'ACTIVE'},actor,{prisma}),[]);
  assert.deepEqual(calls[0][1],{where:{role:'CLIENT',accountStatus:'ACTIVE'},select:{id:true,name:true,email:true,role:true,accountStatus:true,createdAt:true}});
  const requests=await service.listAdminRequests({status:'PENDING'},actor,{prisma});
  assert.equal(requests[0].description,'Texto libre íntegro');assert.equal(requests[0].neighborhoodName,'Caballito');assert.equal(requests[0].clientEmail,'client@example.test');assert.equal(requests[0].technicianName,null);
  assert.deepEqual(calls[1][1].where,{status:'PENDING'});
  assert.equal(await service.listAdminTechnicians(actor,{prisma}).then(rows=>rows[0].name),'Técnico');
  await assert.rejects(service.getAdminTechnician(id(99),actor,{prisma}),e=>e.status===404);
  for(const [,args] of calls){const text=JSON.stringify(args.select);for(const forbidden of ['phone','passwordHash','street','floor','apartment','directions','lastLoginAt'])assert.ok(!text.includes(forbidden));}
  assert.equal(calls.length,4);
});

test('servicios administrativos rechazan rol o cuenta inactiva antes de consultar',async()=>{
  const prisma=new Proxy({},{get(){throw Error('unexpected query');}});
  for(const user of [{...actor,role:'CLIENT'},{...actor,role:'TECHNICIAN'},{...actor,accountStatus:'SUSPENDED'}])
    await assert.rejects(service.listAdminUsers({},user,{prisma}),e=>e.status===403);
});
