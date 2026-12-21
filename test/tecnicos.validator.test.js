const test = require('node:test');
const assert = require('node:assert/strict');
const { validateTechnicianSearch } = require('../src/validators/tecnicos.validator');

const neighborhoodId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';

for (const category of ['ELECTRICITY', 'PLUMBING', 'GAS', 'LOCKSMITH', 'MASONRY']) {
  test(`acepta categoría ${category} sin transformar los filtros`, () => {
    const input = { category, neighborhoodId, requestId };
    assert.deepEqual(validateTechnicianSearch(input), input);
    assert.deepEqual(validateTechnicianSearch({ category, neighborhoodId }), { category, neighborhoodId });
  });
}

for (const [field, values] of Object.entries({
  category: [undefined, null, '', 'gas', ' GAS ', 'OTHER', ['GAS', 'GAS'], {}],
  neighborhoodId: [undefined, null, '', 'invalid', ` ${neighborhoodId}`, [neighborhoodId], {}],
  requestId: [null, '', 'invalid', [requestId], {}],
})) {
  for (const value of values) {
    test(`rechaza ${field}=${JSON.stringify(value)} con error de campo`, () => {
      assert.throws(() => validateTechnicianSearch({ category: 'GAS', neighborhoodId, [field]: value }),
        error => error.status === 400 && error.type === '/problems/validation-error' &&
          error.errors.some(item => item.field === field));
    });
  }
}

for (const [field, value] of [['preferredTime', 'MORNING'], ['debug', 'true'], ['debug', '']]) {
  test(`rechaza parámetro desconocido ${field}=${JSON.stringify(value)} junto con filtros válidos`, () => {
    assert.throws(() => validateTechnicianSearch({ category: 'GAS', neighborhoodId, requestId, [field]: value }),
      error => error.status === 400 && error.type === '/problems/validation-error' &&
        error.errors.some(item => item.field === field && typeof item.detail === 'string'));
  });
}
