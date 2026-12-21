const test = require('node:test');
const assert = require('node:assert/strict');
const spec = require('../docs/openapi.json');

test('OpenAPI stats: ADMIN, sin parámetros y respuesta estricta con los tres widgets', () => {
  const operation = spec.paths['/api/admin/stats']?.get;
  assert.ok(operation);
  assert.deepEqual(operation.security, [{ bearerAuth: [] }]);
  assert.deepEqual(operation.parameters, []);
  for (const status of [200, 400, 401, 403, 500]) assert.ok(operation.responses[status]);
  assert.equal(operation.responses[200].content['application/json'].schema.$ref, '#/components/schemas/AdminStats');
  const schema = spec.components.schemas.AdminStats;
  const expectKeys = (definition, keys) => {
    assert.equal(definition.type, 'object'); assert.equal(definition.additionalProperties, false);
    assert.deepEqual(Object.keys(definition.properties).sort(), keys.slice().sort());
    assert.deepEqual(definition.required.slice().sort(), keys.slice().sort());
  };
  expectKeys(schema, ['generatedAt', 'filters', 'matchRate', 'pendingRequests', 'technicians']);
  expectKeys(schema.properties.filters, ['excludeTestUsers', 'excludeAdminModeration']);
  const rates = schema.properties.matchRate;
  expectKeys(rates, ['current', 'previous', 'deltaPp', 'historical']);
  for (const name of ['current', 'previous']) expectKeys(rates.properties[name], ['from', 'to', 'accepted', 'total', 'value']);
  expectKeys(rates.properties.historical, ['to', 'accepted', 'total', 'value']);
  for (const name of ['current', 'previous', 'historical']) assert.equal(rates.properties[name].properties.value.nullable, true);
  assert.equal(rates.properties.deltaPp.nullable, true);
  expectKeys(schema.properties.pendingRequests, ['total', 'withActiveOffer', 'withoutActiveOffer', 'olderThan24h']);
  expectKeys(schema.properties.technicians, ['approvedActive', 'availableNow', 'pendingApproval']);
  assert.ok(!/"(?:email|phone|passwordHash|street|description|clientId|technicianId)"/.test(JSON.stringify(schema)));
  const example = operation.responses[200].content['application/json'].example;
  assert.equal(example.matchRate.current.value, 76.92);
  assert.equal(example.matchRate.deltaPp, -23.08);
  assert.equal(example.pendingRequests.total, 3);
});
