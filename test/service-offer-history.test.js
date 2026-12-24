const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const csv = readFileSync(join(__dirname, '../prisma/data/Barrios.csv'), 'utf8');

test('Prisma Client expone únicamente los dos timestamps internos nuevos de ServiceOffer', () => {
  const offer = require('@prisma/client').Prisma.dmmf.datamodel.models.find(model => model.name === 'ServiceOffer');
  for (const name of ['acceptedAt', 'unassignedAt']) {
    const field = offer.fields.find(field => field.name === name);
    assert.ok(field, `Falta ServiceOffer.${name} en Prisma Client`);
    assert.equal(field.type, 'DateTime');
    assert.match(readFileSync(join(__dirname, '../prisma/schema.prisma'), 'utf8'),
      new RegExp(`${name}\\s+DateTime\\?\\s+@db\\.Timestamptz\\(3\\)`));
  }
  assert.equal(offer.fields.some(field => field.name === 'acceptanceSequence'), false);
});

for (const mode of ['golden', 'volume']) {
  const make = () => require(`../prisma/data/${mode}`)[mode === 'golden' ? 'createGoldenDataset' : 'createVolumeDataset']('2026-12-07T03:00:00.000Z');
  const validate = data => require(`../prisma/seed/${mode}`)[mode === 'golden' ? 'validateGoldenDataset' : 'validateVolumeDataset'](data, csv);
  const history = () => {
    const data = make();
    const request = data.serviceRequest.find(row => {
      const offers = data.serviceOffer.filter(offer => offer.requestId === row.id);
      return offers.length === 2 && offers[0].status === 'REJECTED' && offers[1].status === 'ACCEPTED';
    });
    const [first, second] = data.serviceOffer.filter(row => row.requestId === request.id);
    first.status = 'ACCEPTED';
    first.acceptedAt = first.createdAt;
    first.unassignedAt = second.createdAt;
    request.acceptedAt = first.acceptedAt;
    return { data, request, first, second };
  };

  test(`${mode}: historial independiente conserva primera aceptación y atribuye la segunda al técnico vigente`, () => {
    const { data, request, first, second } = history();
    const before = structuredClone(data);
    assert.equal(validate(data), data);
    assert.equal(request.acceptedAt, first.acceptedAt);
    assert.equal(request.technicianId, second.technicianId);
    assert.notEqual(first.technicianId, second.technicianId);
    assert.notEqual(first.acceptedAt, second.acceptedAt);
    assert.deepEqual(data, before);
    assert.equal(make().serviceOffer.some(row => row.unassignedAt !== null), false);
  });

  test(`${mode}: historial independiente admite PENDING después de retirada sin eliminar la primera aceptación`, () => {
    const { data, request, second } = history();
    request.status = 'PENDING';
    request.technicianId = null;
    request.completedAt = null;
    request.cancelledAt = null;
    request.cancelledById = null;
    second.status = 'PENDING';
    second.acceptedAt = null;
    if (mode === 'volume') data.cancellationOrigins = data.cancellationOrigins.filter(row => row.requestId !== request.id);
    assert.equal(validate(data), data);
    assert.ok(request.acceptedAt);
  });

  test(`${mode}: historial independiente admite retirada en el mismo instante que la aceptación`, () => {
    const { data, first } = history();
    first.unassignedAt = first.acceptedAt;
    assert.equal(validate(data), data);
  });

  const cancelledAfterUnassignment = (offset = 0) => {
    const data = make();
    const origin = mode === 'volume' ? data.cancellationOrigins.find(row => row.from === 'ACCEPTED') : null;
    const request = origin ? data.serviceRequest.find(row => row.id === origin.requestId)
      : data.serviceRequest.find(row => row.status === 'CANCELLED' && row.acceptedAt !== null);
    const offers = data.serviceOffer.filter(row => row.requestId === request.id && row.status === 'ACCEPTED');
    for (const offer of offers) offer.unassignedAt = new Date(Date.parse(request.cancelledAt) + offset).toISOString();
    request.technicianId = null;
    request.cancelledById = request.clientId;
    if (origin) origin.from = 'PENDING';
    return { data, request, offers, origin };
  };

  test(`${mode}: cancelación D-041 por titular conserva primera aceptación y ofertas históricas`, () => {
    for (const offset of [-1, 0]) {
      const { data, request, offers, origin } = cancelledAfterUnassignment(offset);
      const before = structuredClone(data);
      assert.ok(request.acceptedAt);
      assert.ok(offers.length > 0);
      assert.equal(request.technicianId, null);
      if (origin) assert.equal(origin.from, 'PENDING');
      assert.equal(validate(data), data);
      assert.deepEqual(data, before);
      assert.equal(request.acceptedAt, offers[0].acceptedAt);
      assert.ok(offers.every(offer => offer.status === 'ACCEPTED' &&
        Date.parse(offer.unassignedAt) <= Date.parse(request.cancelledAt)));
    }
  });

  for (const scenario of ['otro cliente', 'asignación no retirada', 'cancelación anterior a retirada']) {
    test(`${mode}: cancelación D-041 rechaza ${scenario}`, () => {
      const { data, request, offers } = cancelledAfterUnassignment();
      if (scenario === 'otro cliente') request.cancelledById = data.user.find(row => row.role === 'CLIENT' && row.id !== request.clientId).id;
      if (scenario === 'asignación no retirada') {
        offers[0].unassignedAt = null;
        request.technicianId = offers[0].technicianId;
      }
      if (scenario === 'cancelación anterior a retirada') offers[0].unassignedAt = new Date(Date.parse(request.cancelledAt) + 1).toISOString();
      const before = structuredClone(data);
      assert.throws(() => validate(data), /inválido/);
      assert.deepEqual(data, before);
    });
  }

  if (mode === 'volume') {
    test('volume: cancelación D-041 con primera aceptación histórica rechaza origen ACCEPTED sin asignación', () => {
      const { data, origin } = cancelledAfterUnassignment();
      origin.from = 'ACCEPTED';
      assert.throws(() => validate(data), /inválido/);
    });
  }

  test(`${mode}: historial independiente rechaza doble asignación, primera fecha incorrecta y retirada tardía`, () => {
    for (const mutate of [
      ({ first }) => { first.unassignedAt = null; },
      ({ request, second }) => { request.acceptedAt = second.acceptedAt; },
      ({ first, second }) => { first.unassignedAt = new Date(Date.parse(second.createdAt) + 1).toISOString(); },
      ({ request, first }) => { request.technicianId = first.technicianId; },
    ]) {
      const fixture = history(); mutate(fixture);
      assert.throws(() => validate(fixture.data), /inválido/);
    }
  });
}
