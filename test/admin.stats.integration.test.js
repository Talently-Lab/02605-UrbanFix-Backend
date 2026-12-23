const test = require('node:test');
const assert = require('node:assert/strict');
const { createGoldenDataset } = require('../prisma/data/golden');
const { createVolumeDataset } = require('../prisma/data/volume');
const { getAdminStats } = require('../src/services/admin.service');

function referenceStats(data) {
  const now = Date.parse(data.reference), day = 86400000;
  const users = new Map(data.user.map(row => [row.id, row]));
  const technicians = new Map(data.technician.map(row => [row.id, row]));
  const offers = data.serviceOffer.filter(row => !users.get(technicians.get(row.technicianId).userId).isTestUser);
  const clean = data.serviceRequest.filter(row => !users.get(row.clientId).isTestUser);
  const mature = clean.filter(row => Date.parse(row.createdAt) < now - day &&
    !(!row.acceptedAt && users.get(row.cancelledById)?.role === 'ADMIN'));
  const period = rows => {
    const accepted = rows.filter(row => offers.some(offer => offer.requestId === row.id &&
      offer.status === 'ACCEPTED' && offer.unassignedAt === null)).length;
    return { accepted, total: rows.length, value: rows.length ? Number((100 * accepted / rows.length).toFixed(2)) : null };
  };
  const current = period(mature.filter(row => Date.parse(row.createdAt) >= now - 8 * day));
  const previous = period(mature.filter(row => Date.parse(row.createdAt) >= now - 15 * day && Date.parse(row.createdAt) < now - 8 * day));
  const pending = clean.filter(row => row.status === 'PENDING');
  const activeOffers = pending.filter(row => offers.some(offer => offer.requestId === row.id &&
    offer.status === 'PENDING' && Date.parse(offer.expiresAt) > now)).length;
  const active = data.technician.filter(row => {
    const user = users.get(row.userId); return user.accountStatus === 'ACTIVE' && !user.isTestUser;
  });
  const approved = active.filter(row => row.approvalStatus === 'APPROVED');
  return {
    generatedAt: data.reference, filters: { excludeTestUsers: true, excludeAdminModeration: true },
    matchRate: {
      current: { from: new Date(now - 8 * day).toISOString(), to: new Date(now - day).toISOString(), ...current },
      previous: { from: new Date(now - 15 * day).toISOString(), to: new Date(now - 8 * day).toISOString(), ...previous },
      deltaPp: current.value === null || previous.value === null ? null : Number((current.value - previous.value).toFixed(2)),
      historical: { to: new Date(now - day).toISOString(), ...period(mature) },
    },
    pendingRequests: { total: pending.length, withActiveOffer: activeOffers, withoutActiveOffer: pending.length - activeOffers,
      olderThan24h: pending.filter(row => Date.parse(row.createdAt) <= now - day).length },
    technicians: { approvedActive: approved.length,
      availableNow: approved.filter(row => !data.serviceRequest.some(request => request.technicianId === row.id &&
        ['ACCEPTED', 'IN_PROGRESS'].includes(request.status))).length,
      pendingApproval: active.filter(row => row.approvalStatus === 'PENDING').length },
  };
}

test('stats PostgreSQL local: Golden, Volume, DQ-09, D-055, privacidad y rendimiento', {
  skip: process.env.URBANFIX_RUN_S5_DB_TESTS !== '1', timeout: 120000,
}, async t => {
  const { randomUUID, createHash } = require('node:crypto');
  const { readFileSync, readdirSync } = require('node:fs');
  const { join } = require('node:path');
  const { once } = require('node:events');
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  const jwt = require('jsonwebtoken');
  const { createApp } = require('../src/index');
  const service = require('../src/services/admin.service');
  const url = new URL(process.env.URBANFIX_S5_DATABASE_URL);
  assert.equal(url.protocol, 'postgresql:'); assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '55435'); assert.equal(url.pathname, '/urbanfix_s5_integration_test');
  assert.equal(url.username, 'urbanfix_s5_integration'); assert.ok(url.password);
  assert.equal(url.search, ''); assert.equal(url.hash, '');
  assert.notEqual(process.env.URBANFIX_RUN_DB_TESTS, '1');
  assert.notEqual(process.env.URBANFIX_RUN_SEED_DB_TESTS, '1');

  const writer = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  const reader = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString(),
    options: '-c default_transaction_read_only=on -c statement_timeout=5000' }), log: [{ emit: 'event', level: 'query' }] });
  let queries = 0;
  reader.$on('query', () => { queries++; });
  t.after(() => Promise.allSettled([writer.$disconnect(), reader.$disconnect()]));
  const tables = ['user', 'technician', 'technicianSpecialty', 'neighborhood', 'technicianNeighborhood', 'serviceRequest', 'serviceOffer'];
  const actor = { role: 'ADMIN', accountStatus: 'ACTIVE' };
  let failed = false;
  const check = (name, action) => t.test(name, { skip: failed }, async st => {
    try { await action(st); } catch (error) {
      failed = true;
      const line = error.stack?.match(/admin\.stats\.integration\.test\.js:(\d+):(\d+)/);
      console.error(JSON.stringify({ event: 'STATS_LOCAL_TEST_FAILED',
        code: ['ERR_ASSERTION', 'P2002', 'P2003', 'P2010', 'P2028'].includes(error.code) ? error.code : 'UNEXPECTED',
        line: line ? Number(line[1]) : null,
        actual: typeof error.actual === 'number' ? error.actual : undefined,
        expected: typeof error.expected === 'number' ? error.expected : undefined }));
      throw Error(`Falló la prueba local de stats: ${name}; diagnóstico sanitizado`);
    }
  });
  const fingerprint = async () => {
    const rows = [];
    for (const table of tables) {
      const orderBy = table === 'technicianSpecialty' ? [{ technicianId: 'asc' }, { category: 'asc' }]
        : table === 'technicianNeighborhood' ? [{ technicianId: 'asc' }, { neighborhoodId: 'asc' }] : { id: 'asc' };
      rows.push(await reader[table].findMany({ orderBy }));
    }
    return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  };
  const withDataset = async (data, action) => {
    const neighborhoods = [...new Set([...data.serviceRequest, ...data.technicianNeighborhood].map(row => row.neighborhoodName))]
      .map(name => ({ id: randomUUID(), name, comuna: 1 }));
    const ids = new Map(neighborhoods.map(row => [row.name, row.id]));
    let committed = false;
    try {
      await writer.$transaction(async tx => {
        await tx.neighborhood.createMany({ data: neighborhoods });
        await tx.user.createMany({ data: data.user });
        await tx.technician.createMany({ data: data.technician });
        await tx.technicianSpecialty.createMany({ data: data.technicianSpecialty });
        await tx.technicianNeighborhood.createMany({ data: data.technicianNeighborhood.map(({ neighborhoodName, ...row }) =>
          ({ ...row, neighborhoodId: ids.get(neighborhoodName) })) });
        await tx.serviceRequest.createMany({ data: data.serviceRequest.map(({ neighborhoodName, ...row }) =>
          ({ ...row, neighborhoodId: ids.get(neighborhoodName) })) });
        if (data.serviceOffer.length) await tx.serviceOffer.createMany({ data: data.serviceOffer });
      });
      committed = true;
      await action();
    } finally {
      if (committed) {
        await writer.$transaction(async tx => {
          await tx.serviceOffer.deleteMany({ where: { requestId: { in: data.serviceRequest.map(row => row.id) } } });
          await tx.serviceRequest.deleteMany({ where: { id: { in: data.serviceRequest.map(row => row.id) } } });
          await tx.technicianNeighborhood.deleteMany({ where: { technicianId: { in: data.technician.map(row => row.id) } } });
          await tx.technicianSpecialty.deleteMany({ where: { technicianId: { in: data.technician.map(row => row.id) } } });
          await tx.technician.deleteMany({ where: { id: { in: data.technician.map(row => row.id) } } });
          await tx.user.deleteMany({ where: { id: { in: data.user.map(row => row.id) } } });
          await tx.neighborhood.deleteMany({ where: { id: { in: neighborhoods.map(row => row.id) } } });
        });
      }
      for (const table of tables) assert.equal(await reader[table].count(), 0, 'Limpieza de fixtures incompleta');
    }
  };
  const readStats = async data => {
    queries = 0;
    const result = await getAdminStats(actor, { prisma: reader, now: () => new Date(data.reference) });
    assert.equal(queries, 1, 'El servicio debe ejecutar una sola consulta SQL');
    return result;
  };

  await check('preflight: identidad, rol, seis migraciones, permisos y base vacía', async () => {
    const [identity] = await reader.$queryRaw`SELECT current_database() AS db, current_user AS role,
      current_schema() AS schema, current_setting('transaction_read_only') AS read_only`;
    assert.deepEqual(identity, { db: 'urbanfix_s5_integration_test', role: 'urbanfix_s5_integration', schema: 'public', read_only: 'on' });
    const [role] = await reader.$queryRaw`SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(role, { rolsuper: false, rolcreatedb: false, rolcreaterole: false });
    const migrations = await reader.$queryRaw`SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name`;
    const directory = join(__dirname, '../prisma/migrations');
    const expected = readdirSync(directory, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => ({
      name: item.name, checksum: createHash('sha256').update(readFileSync(join(directory, item.name, 'migration.sql'))).digest('hex'),
    })).sort((a, b) => a.name.localeCompare(b.name));
    assert.equal(migrations.length, 6);
    assert.deepEqual(migrations.map(row => ({ name: row.migration_name, checksum: row.checksum })), expected);
    assert.ok(migrations.every(row => row.finished_at && !row.rolled_back_at));
    for (const table of tables) assert.equal(await reader[table].count(), 0);
    for (const table of ['User', 'Technician', 'TechnicianSpecialty', 'Neighborhood', 'TechnicianNeighborhood', 'ServiceRequest', 'ServiceOffer']) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const [permission] = await reader.$queryRaw`SELECT has_table_privilege(current_user, ${`public."${table}"`}, ${privilege}) AS allowed`;
        assert.equal(permission.allowed, true);
      }
    }
  });

  await check('sin datos: conteos cero, tasas null y una consulta', async () => {
    const result = await readStats({ reference: '2026-12-07T15:00:00.000Z' });
    assert.equal(result.matchRate.current.value, null); assert.equal(result.matchRate.previous.value, null);
    assert.equal(result.matchRate.historical.value, null); assert.equal(result.matchRate.deltaPp, null);
    assert.equal(result.pendingRequests.total, 0); assert.equal(result.technicians.approvedActive, 0);
  });

  for (const [name, make] of [['Golden', createGoldenDataset], ['Volume', () => createVolumeDataset('2026-12-07T03:00:00.000Z')]]) {
    await check(`${name}: widgets, KPI 1 D-055, HTTP, privacidad, solo lectura y menos de 500 ms`, async st => {
      const data = make();
      await withDataset(data, async () => {
        const before = await fingerprint(), expected = referenceStats(data);
        const actual = await readStats(data);
        assert.deepEqual(actual, expected);
        if (name === 'Golden') {
          assert.equal(actual.matchRate.current.value, 76.92);
          assert.equal(actual.matchRate.historical.value, 78.57);
          assert.deepEqual(actual.pendingRequests, { total: 3, withActiveOffer: 1, withoutActiveOffer: 2, olderThan24h: 2 });
          assert.deepEqual(actual.technicians, { approvedActive: 5, availableNow: 2, pendingApproval: 1 });
        }
        const original = service.getAdminStats;
        st.mock.method(service, 'getAdminStats', (user, options) => original(user, { ...options, now: () => new Date(data.reference) }));
        const secret = randomUUID(), admin = data.user.find(row => row.role === 'ADMIN');
        const token = jwt.sign({ userId: admin.id, role: 'ADMIN' }, secret, { expiresIn: 3600 });
        const server = createApp({ prisma: reader, jwtSecret: secret }).listen(0, '127.0.0.1');
        await once(server, 'listening');
        const durations = [], queryCounts = [];
        try {
          for (let index = 0; index < 5; index++) {
            queries = 0; const start = performance.now();
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/stats`, {
              headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
            });
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), expected);
            durations.push(performance.now() - start); queryCounts.push(queries);
          }
        } finally { await new Promise(resolve => server.close(resolve)); }
        assert.ok(durations.every(ms => ms < 500));
        assert.ok(queryCounts.every(count => count === queryCounts[0] && count <= 3));
        assert.equal(await fingerprint(), before);
        console.log(JSON.stringify({ dataset: name, stats: actual, httpMs: durations.map(ms => Number(ms.toFixed(2))), sqlQueries: queryCounts }));
      });
    });
  }

  await check('límites UTC: cohortes inclusivas/exclusivas, antigüedad y expiresAt exacto', async () => {
    const data = createGoldenDataset(), now = Date.parse(data.reference), day = 86400000;
    const template = data.serviceRequest[6];
    data.serviceRequest = [-15 * day - 1, -15 * day, -8 * day - 1, -8 * day, -day - 1, -day, -day + 1].map(offset => ({
      ...template, id: randomUUID(), createdAt: new Date(now + offset).toISOString(), updatedAt: new Date(now + offset).toISOString(),
    }));
    data.serviceOffer = [-1, 0, 1].map((offset, index) => ({ ...data.serviceOffer[13], id: randomUUID(),
      requestId: data.serviceRequest[index].id, createdAt: new Date(now + offset - day).toISOString(),
      expiresAt: new Date(now + offset).toISOString(), acceptedAt: null, unassignedAt: null }));
    await withDataset(data, async () => {
      const before = await fingerprint(), actual = await readStats(data);
      assert.deepEqual(actual, referenceStats(data));
      assert.equal(actual.matchRate.current.total, 2); assert.equal(actual.matchRate.previous.total, 2);
      assert.equal(actual.matchRate.historical.total, 5); assert.equal(actual.matchRate.current.value, 0);
      assert.deepEqual(actual.pendingRequests, { total: 7, withActiveOffer: 1, withoutActiveOffer: 6, olderThan24h: 6 });
      assert.equal(await fingerprint(), before);
    });
  });

  await check('D-055: retirada, nueva aceptación sin duplicación y cancelación por Admin', async () => {
    const data = createGoldenDataset();
    await withDataset(data, async () => {
      const request = data.serviceRequest[10], old = data.serviceOffer.find(row => row.requestId === request.id && row.status === 'ACCEPTED');
      const retired = new Date(Date.parse(data.reference) - 7200000);
      await writer.$transaction(async tx => {
        await tx.serviceOffer.update({ where: { id: old.id }, data: { unassignedAt: retired } });
        await tx.serviceRequest.update({ where: { id: request.id }, data: { status: 'PENDING', technicianId: null } });
      });
      const withdrawn = await readStats(data);
      assert.equal(withdrawn.matchRate.current.accepted, 9); assert.equal(withdrawn.matchRate.current.total, 13);
      const newOffer = { ...old, id: randomUUID(), technicianId: data.technician[3].id,
        createdAt: new Date(Date.parse(data.reference) - 3600000), expiresAt: new Date(Date.parse(data.reference) + 3600000),
        acceptedAt: new Date(Date.parse(data.reference) - 1800000), unassignedAt: null };
      await writer.$transaction(async tx => {
        await tx.serviceOffer.create({ data: newOffer });
        await tx.serviceRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED', technicianId: newOffer.technicianId } });
      });
      const renewed = await readStats(data);
      assert.equal(renewed.matchRate.current.accepted, 10); assert.equal(renewed.matchRate.current.total, 13);
      const stored = await reader.serviceRequest.findUnique({ where: { id: request.id }, select: { acceptedAt: true } });
      assert.equal(stored.acceptedAt.toISOString(), request.acceptedAt);
      const history = await reader.serviceOffer.findUnique({ where: { id: old.id }, select: { status: true, acceptedAt: true, unassignedAt: true } });
      assert.deepEqual(history, { status: 'ACCEPTED', acceptedAt: new Date(old.acceptedAt), unassignedAt: retired });
      await writer.serviceRequest.update({ where: { id: request.id }, data: { status: 'CANCELLED',
        cancelledAt: new Date(data.reference), cancelledById: data.user.find(row => row.role === 'ADMIN').id } });
      const cancelled = await readStats(data);
      assert.equal(cancelled.matchRate.current.accepted, 10); assert.equal(cancelled.matchRate.current.total, 13);
      assert.equal(cancelled.matchRate.current.value, 76.92);
    });
  });

  await check('R2: clientes y técnicos de prueba excluidos de conteos y ofertas consideradas', async () => {
    const data = createGoldenDataset();
    for (const technician of [data.technician[0], data.technician[3], data.technician[5]]) {
      data.user.find(row => row.id === technician.userId).isTestUser = true;
    }
    await withDataset(data, async () => {
      const before = await fingerprint(), actual = await readStats(data);
      assert.deepEqual(actual, referenceStats(data));
      assert.equal(actual.matchRate.current.accepted, 7);
      assert.equal(actual.pendingRequests.withActiveOffer, 0);
      assert.equal(actual.technicians.pendingApproval, 0);
      assert.equal(await fingerprint(), before);
    });
  });
});
