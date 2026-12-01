const test = require('node:test');
const assert = require('node:assert/strict');
const { validateRequestCreation, validateRequestId } = require('../src/validators/solicitudes.validator');

const input = {
  category: 'GAS', neighborhoodId: '11111111-1111-4111-8111-111111111111',
  technicianId: '22222222-2222-4222-8222-222222222222',
  street: 'Calle de prueba', streetNumber: 'S/N', description: 'a'.repeat(20),
};

test('conserva valores y completa únicamente los defaults aprobados', () => {
  assert.deepEqual(validateRequestCreation(input), { ...input, floor: null, apartment: null, directions: null, preferredTime: 'ANY' });
  for (const preferredTime of ['MORNING', 'AFTERNOON', 'ANY']) {
    const full = { ...input, floor: ' 2 ', apartment: 'B', directions: 'Tocar timbre', preferredTime };
    assert.deepEqual(validateRequestCreation(full), full);
  }
});

for (const length of [19, 20, 500, 501]) {
  test(`descripción de ${length} caracteres`, () => {
    const run = () => validateRequestCreation({ ...input, description: 'a'.repeat(length) });
    if (length === 20 || length === 500) assert.doesNotThrow(run);
    else assert.throws(run, error => error.errors.some(item => item.field === 'description'));
  });
}

for (const [field, values] of Object.entries({
  category: [undefined, null, '', 'gas', 'OTHER', ['GAS']],
  neighborhoodId: [undefined, null, '', 'bad', ['id']],
  technicianId: [undefined, null, '', 'bad', 12],
  street: [undefined, null, '', '   ', 123],
  streetNumber: [undefined, null, '', '   ', 123],
  description: [undefined, null, '', ' '.repeat(20), 123],
  floor: [null, '', '  ', 2], apartment: [null, '', '  ', {}], directions: [null, '', '  ', []],
  preferredTime: [null, '', 'morning', 'NIGHT', 1],
})) {
  for (const value of values) {
    test(`rechaza ${field}=${JSON.stringify(value)}`, () => {
      assert.throws(() => validateRequestCreation({ ...input, [field]: value }), error =>
        error.status === 400 && error.type === '/problems/validation-error' && error.errors.some(item => item.field === field));
    });
  }
}

for (const body of [null, [], 'text', 123, undefined]) {
  test(`rechaza body no objeto: ${JSON.stringify(body)}`, () => {
    assert.throws(() => validateRequestCreation(body), error => error.status === 400 && error.errors[0].field === 'body');
  });
}

for (const field of ['clientId', 'phone', 'status', 'createdAt', 'addressLine', 'offer', 'requestId']) {
  test(`rechaza campo adicional ${field}`, () => {
    assert.throws(() => validateRequestCreation({ ...input, [field]: 'untrusted' }),
      error => error.status === 400 && error.errors.some(item => item.field === field));
  });
}

for (const category of ['ELECTRICITY', 'PLUMBING', 'GAS', 'LOCKSMITH', 'MASONRY']) {
  test(`acepta ${category}`, () => assert.equal(validateRequestCreation({ ...input, category }).category, category));
}

test('detalle acepta UUID sin convertir el identificador', () => {
  for (const id of ['abcdef12-3456-4789-abcd-123456789abc', 'ABCDEF12-3456-4789-ABCD-123456789ABC']) {
    assert.equal(validateRequestId(id), id);
  }
});

for (const id of [undefined, null, '', 'mias', 'bad', ' abcdef12-3456-4789-abcd-123456789abc', 123, [], {}]) {
  test(`detalle rechaza UUID inválido ${JSON.stringify(id)}`, () => {
    assert.throws(() => validateRequestId(id), error => error.status === 400 &&
      error.type === '/problems/validation-error' && error.errors.some(item => item.field === 'id'));
  });
}
