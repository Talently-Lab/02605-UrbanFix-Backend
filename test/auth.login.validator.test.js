const test = require('node:test');
const assert = require('node:assert/strict');
const { validateLogin } = require('../src/validators/auth.validator');

test('login acepta email minúsculo y contraseña sin modificarla', () => {
  assert.doesNotThrow(() => validateLogin({ email: 'ana@example.com', password: ' x ' }));
});

test('login rechaza bodies inválidos y señala campos sin revelar valores', () => {
  for (const input of [null, [], {}, { email: 'Ana@example.com', password: 'secret' },
    { email: ' ana@example.com', password: 'secret' }, { email: 'invalid', password: 'secret' },
    { email: 'ana@example.com', password: 123 }, { email: 'ana@example.com', password: '' },
    { email: 'ana@example.com', password: 'secret', role: 'ADMIN' }]) {
    assert.throws(() => validateLogin(input), error => {
      assert.equal(error.status, 400);
      assert.equal(error.type, '/problems/validation-error');
      assert.ok(error.errors.length);
      assert.ok(error.errors.every(item => typeof item.field === 'string' && typeof item.detail === 'string'));
      assert.ok(!JSON.stringify(error.errors).includes('secret'));
      return true;
    });
  }
});

for (const [label, email, detail] of [
  ['ausente', undefined, 'El email es obligatorio.'],
  ['vacío', '', 'El email es obligatorio.'],
  ['solo espacios', ' \t ', 'El email es obligatorio.'],
  ['null', null, 'El formato de email es inválido.'],
  ['número', 123, 'El formato de email es inválido.'],
  ['objeto', {}, 'El formato de email es inválido.'],
  ['array', ['ana@example.com'], 'El formato de email es inválido.'],
  ['sin formato y con mayúsculas', 'INVALID', 'El formato de email es inválido.'],
  ['espacio inicial', ' ana@example.com', 'El formato de email es inválido.'],
  ['espacio final', 'ana@example.com ', 'El formato de email es inválido.'],
  ['formato válido con mayúsculas', 'Ana@Example.com', 'El email debe enviarse únicamente en minúsculas.'],
]) {
  test(`login precisa el mensaje de email ${label} sin cambiar el valor recibido`, () => {
    const input = { ...(email !== undefined && { email }), password: 'password123' };
    const original = structuredClone(input);
    assert.throws(() => validateLogin(input), error => {
      assert.equal(error.status, 400);
      assert.equal(error.type, '/problems/validation-error');
      assert.deepEqual(error.errors, [{ field: 'email', detail }]);
      return true;
    });
    assert.deepEqual(input, original);
  });
}

test('login conserva la aceptación y el rechazo de los casos límite de email', () => {
  for (const email of [undefined, null, false, 123, {}, [], '', ' ', '\t', 'invalid', 'INVALID',
    'a@b', 'a@@b.c', '@b.c', 'a@.c', 'a@b.', 'a@b.c', 'a+b@sub.example.com',
    'Ana@example.com', 'ana@Example.com', ' ana@example.com', 'ana@example.com ',
    'ana @example.com', 'ana@example.com\n', 'ana@example.com\r\n']) {
    const acceptedBefore = typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      email === email.toLowerCase();
    const input = { email, password: 'password123' };
    if (acceptedBefore) assert.doesNotThrow(() => validateLogin(input));
    else assert.throws(() => validateLogin(input), error => error.status === 400);
    assert.equal(input.email, email);
  }
});

test('login acumula email ausente, password inválido y campos adicionales', () => {
  assert.throws(() => validateLogin({ password: '', extra: 'private-value' }), error => {
    assert.deepEqual(error.errors, [
      { field: 'email', detail: 'El email es obligatorio.' },
      { field: 'password', detail: 'La contraseña es obligatoria.' },
      { field: 'extra', detail: 'Campo no permitido.' },
    ]);
    return true;
  });
});
