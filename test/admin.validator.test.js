const test = require('node:test');
const assert = require('node:assert/strict');
const validator = require('../src/validators/admin.validator');

test('filtros administrativos conservan enums exactos y combinan únicamente campos aprobados', () => {
  assert.deepEqual(validator.validateUserFilters({role:'TECHNICIAN',accountStatus:'SUSPENDED'}),{role:'TECHNICIAN',accountStatus:'SUSPENDED'});
  assert.deepEqual(validator.validateRequestFilters({status:'IN_PROGRESS'}),{status:'IN_PROGRESS'});
  assert.deepEqual(validator.validateUserFilters({}),{});
});
for(const [name,value] of [
  ['validateUserFilters',{role:'admin'}],['validateUserFilters',{role:['ADMIN','CLIENT']}],['validateUserFilters',{accountStatus:''}],
  ['validateUserFilters',{email:'x'}],['validateRequestFilters',{status:'FINISHED'}],['validateRequestFilters',{category:'GAS'}],
  ['validateRequestFilters',{status:{in:['PENDING']}}],
])test(`${name}: rechaza ${JSON.stringify(value)}`,()=>assert.throws(()=>validator[name](value),e=>e.status===400&&e.type==='/problems/validation-error'));

test('suspensión acepta ausencia de body, objeto vacío y booleanos estrictos',()=>{
  assert.deepEqual(validator.validateSuspension(undefined),{confirmInProgressCancellation:false});
  assert.deepEqual(validator.validateSuspension({}),{confirmInProgressCancellation:false});
  for(const value of [true,false])assert.deepEqual(validator.validateSuspension({confirmInProgressCancellation:value}),{confirmInProgressCancellation:value});
});
for(const input of [null,[],true,'true',{confirmInProgressCancellation:'true'},{confirmInProgressCancellation:1},{confirmInProgressCancellation:null},{confirmInProgressCancellation:true,role:'ADMIN'}])
  test(`suspensión rechaza ${JSON.stringify(input)}`,()=>assert.throws(()=>validator.validateSuspension(input),e=>e.status===400));
test('aprobación permite únicamente APPROVED/REJECTED y no admite campos adicionales',()=>{
  for(const status of ['APPROVED','REJECTED'])assert.deepEqual(validator.validateApproval({approvalStatus:status}),{approvalStatus:status});
  for(const input of [undefined,null,[],{}, {approvalStatus:'PENDING'},{approvalStatus:'APPROVED',accountStatus:'ACTIVE'}])assert.throws(()=>validator.validateApproval(input),e=>e.status===400);
});
