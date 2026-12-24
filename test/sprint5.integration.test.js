const test = require('node:test');
const assert = require('node:assert/strict');

const S5_DATABASE = 'urbanfix_s5_integration_test';
const S5_USER = 'urbanfix_s5_integration';

function isWriteQuery(query) {
  const withoutRowLocks = query.replace(/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/gi, '');
  return /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP)\b/i.test(withoutRowLocks);
}

test('instrumentación SQL distingue bloqueos de escrituras, CTE y sentencias combinadas', () => {
  for (const query of [
    'SELECT * FROM "User"',
    'SELECT * FROM "Technician" FOR UPDATE',
    'SELECT * FROM "Technician" FOR\nNO KEY\nUPDATE SKIP LOCKED',
    'SELECT * FROM "User" FOR SHARE',
    'WITH locked AS (SELECT * FROM "User" FOR UPDATE) SELECT * FROM locked',
  ]) assert.equal(isWriteQuery(query), false, query);
  for (const query of [
    'INSERT INTO "User" DEFAULT VALUES', 'UPDATE "User" SET name = $1',
    'DELETE FROM "User" WHERE id = $1', 'MERGE INTO "User" USING source ON false',
    'TRUNCATE "User"', 'CREATE TABLE fixture (id int)', 'ALTER TABLE fixture ADD name text', 'DROP TABLE fixture',
    'WITH locked AS (SELECT * FROM "User" FOR UPDATE) UPDATE "User" SET name = $1',
    'WITH changed AS (DELETE FROM "User" RETURNING id) SELECT * FROM changed',
    'SELECT * FROM "User" FOR UPDATE; INSERT INTO "User" DEFAULT VALUES',
  ]) assert.equal(isWriteQuery(query), true, query);
});

function validateS5Target(env) {
  const invalid = () => new Error('Destino o habilitación S5 no autorizado');
  const value = env.URBANFIX_S5_DATABASE_URL;
  if (env.URBANFIX_RUN_S5_DB_TESTS !== '1' || env.URBANFIX_RUN_DB_TESTS === '1' ||
      env.URBANFIX_RUN_SEED_DB_TESTS === '1' || typeof value !== 'string' ||
      !/^postgres(?:ql)?:\/\/[^@/?#\\\s]+@127\.0\.0\.1:55435\/urbanfix_s5_integration_test$/.test(value)) {
    throw invalid();
  }
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      url.port !== '55435' || url.pathname !== `/${S5_DATABASE}` || url.username !== S5_USER ||
      !url.password || url.search || url.hash) throw invalid();
  return value;
}

test('guardas S5: acepta exclusivamente el destino independiente aprobado', () => {
  const url = `postgresql://${S5_USER}:fixture@127.0.0.1:55435/${S5_DATABASE}`;
  assert.equal(validateS5Target({ URBANFIX_RUN_S5_DB_TESTS: '1', URBANFIX_S5_DATABASE_URL: url,
    DATABASE_URL: 'postgresql://untrusted.invalid/other' }), url);
});

test('guardas S5: rechaza destino, habilitación o integraciones incompatibles sin revelar la URL', () => {
  const url = `postgresql://${S5_USER}:fixture@127.0.0.1:55435/${S5_DATABASE}`;
  const base = { URBANFIX_RUN_S5_DB_TESTS: '1', URBANFIX_S5_DATABASE_URL: url };
  const cases = [
    {}, { DATABASE_URL: url, URBANFIX_RUN_S5_DB_TESTS: '1' },
    { ...base, URBANFIX_RUN_S5_DB_TESTS: '0' },
    { ...base, URBANFIX_RUN_DB_TESTS: '1' }, { ...base, URBANFIX_RUN_SEED_DB_TESTS: '1' },
    ...[undefined, '', 'invalid', url.replace('127.0.0.1', 'localhost'),
      ...['55432', '55434', '55436'].map(port => url.replace('55435', port)),
      url.replace(S5_DATABASE, 'urbanfix_s3_test'), url.replace(S5_DATABASE, 'urbanfix_seed_cp3_golden_test'),
      url.replace(S5_DATABASE, 'urbanfix_seed_cp4_volume_test'), url.replace(S5_USER, 'urbanfix_test'),
      url.replace('postgresql:', 'https:'), `${url}?host=elsewhere`, `${url}#fragment`,
    ].map(value => ({ ...base, URBANFIX_S5_DATABASE_URL: value })),
  ];
  for (const env of cases) {
    assert.throws(() => validateS5Target(env), error => error.message === 'Destino o habilitación S5 no autorizado');
  }
});

test('integración PostgreSQL S5: HTTP, transacciones, privacidad y concurrencia', {
  skip: process.env.URBANFIX_RUN_S5_DB_TESTS !== '1', timeout: 120000,
}, async t => {
  const { randomUUID, createHash } = require('node:crypto');
  const { readFileSync, readdirSync } = require('node:fs');
  const { join } = require('node:path');
  const { once } = require('node:events');
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  const { Client } = require('pg');
  const jwt = require('jsonwebtoken');
  const { createApp } = require('../src/index');
  const connectionString = validateS5Target(process.env);
  const writer = new PrismaClient({ adapter: new PrismaPg({ connectionString }),
    log: [{ emit: 'event', level: 'query' }] });
  const observer = new PrismaClient({ adapter: new PrismaPg({ connectionString,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000' }) });
  let queryCount = 0;
  let writeCount = 0;
  writer.$on('query', event => {
    queryCount++;
    if (isWriteQuery(event.query)) writeCount++;
  });
  const tables = ['user', 'technician', 'technicianSpecialty', 'neighborhood',
    'technicianNeighborhood', 'serviceRequest', 'serviceOffer'];
  const secret = randomUUID();
  let server;
  let fixturesCommitted = false;
  const clients = Array.from({ length: 3 }, () => ({ id: randomUUID(), role: 'CLIENT' }));
  const admin = { id: randomUUID(), role: 'ADMIN' };
  const suspendedClient = { id: randomUUID(), role: 'CLIENT', accountStatus: 'SUSPENDED' };
  const technicians = Array.from({ length: 9 }, (_, index) => ({ id: randomUUID(), userId: randomUUID(), index }));
  const users = [...clients, admin, suspendedClient,
    ...technicians.map(({ userId }) => ({ id: userId, role: 'TECHNICIAN' }))].map(user => ({
    ...user, name: `S5 ${user.role}`, email: `s5-${user.id}@example.test`,
    phone: user.role === 'ADMIN' ? null : '+5491123456789', passwordHash: 's5-integration-fixture',
    accountStatus: user.accountStatus ?? 'ACTIVE', isTestUser: true,
  }));
  users.find(user => user.id === technicians[3].userId).accountStatus = 'SUSPENDED';
  const userIds = users.map(user => user.id);
  const neighborhoods = [{ id: randomUUID(), name: 'Caballito', comuna: 6 }, { id: randomUUID(), name: 'Almagro', comuna: 5 }];
  const historical = new Date('2026-11-20T12:00:00.000Z');
  const requestData = (overrides = {}) => ({
    id: randomUUID(), clientId: clients[0].id, technicianId: null, neighborhoodId: neighborhoods[0].id,
    category: 'GAS', street: 'Calle exclusiva S5', streetNumber: 'S/N', description: 'Solicitud exclusiva de integración S5.',
    floor: null, apartment: null, directions: null, preferredTime: 'ANY', status: 'PENDING',
    createdAt: historical, ...overrides,
  });
  const pending = requestData();
  const accepted = requestData({ technicianId: technicians[4].id, status: 'ACCEPTED', acceptedAt: historical });
  const inProgress = requestData({ clientId: clients[1].id, technicianId: technicians[5].id,
    status: 'IN_PROGRESS', acceptedAt: historical });
  const completed = requestData({ technicianId: technicians[0].id, status: 'COMPLETED',
    acceptedAt: historical, completedAt: historical });
  const cancelled = requestData({ technicianId: technicians[0].id, status: 'CANCELLED',
    acceptedAt: historical, cancelledAt: historical });
  const unaccepted = requestData({ status: 'CANCELLED', cancelledAt: historical });
  const expired = requestData();
  const rejected = requestData();
  const released = requestData();
  const requests = [pending, accepted, inProgress, completed, cancelled, unaccepted, expired, rejected, released];
  const offerData = (request, technician, status, expiresAt) => {
    const createdAt = status === 'PENDING' && !expiresAt ? new Date(Date.now() - 60000) : historical;
    return { id: randomUUID(), requestId: request.id, technicianId: technician.id, status, createdAt,
      expiresAt: expiresAt ?? new Date(createdAt.getTime() + 86400000),
      acceptedAt: status === 'ACCEPTED' ? request.acceptedAt : null, unassignedAt: null };
  };
  const offers = [offerData(pending, technicians[0], 'PENDING'), offerData(accepted, technicians[4], 'ACCEPTED'),
    offerData(inProgress, technicians[5], 'ACCEPTED'), offerData(completed, technicians[0], 'ACCEPTED'),
    offerData(cancelled, technicians[0], 'ACCEPTED'),
    offerData(expired, technicians[0], 'PENDING', new Date('2026-11-21T12:00:00Z')),
    offerData(rejected, technicians[0], 'REJECTED'), offerData(released, technicians[0], 'RELEASED')];
  const payload = { category: 'GAS', neighborhoodId: neighborhoods[0].id, technicianId: technicians[0].id,
    street: 'Calle exclusiva S5', streetNumber: 'S/N', description: 'Nueva solicitud de integración S5.' };
  const techActor = index => ({ id: technicians[index].userId, role: 'TECHNICIAN' });
  const fingerprint = async () => observer.$transaction(async tx => {
    const data = await Promise.all(tables.map(async model => {
      const orderBy = model === 'technicianSpecialty' ? [{ technicianId: 'asc' }, { category: 'asc' }]
        : model === 'technicianNeighborhood' ? [{ technicianId: 'asc' }, { neighborhoodId: 'asc' }] : { id: 'asc' };
      return [model, await tx[model].findMany({ orderBy })];
    }));
    return createHash('sha256').update(JSON.stringify(data)).digest('hex');
  }, { isolationLevel: 'RepeatableRead' });
  const startServer = async prisma => {
    const instance = createApp({ prisma, jwtSecret: secret }).listen(0, '127.0.0.1');
    await once(instance, 'listening');
    return instance;
  };
  const closeServer = instance => new Promise((resolve, reject) => instance.close(error => error ? reject(error) : resolve()));
  const send = (path, { actor = clients[0], method = 'GET', body, token, instance = server } = {}) => {
    const authorization = token === undefined ? jwt.sign({ userId: actor.id, role: actor.role }, secret,
      { algorithm: 'HS256', expiresIn: 3600 }) : token;
    return fetch(`http://127.0.0.1:${instance.address().port}/api${path}`, {
      method, signal: AbortSignal.timeout(10000),
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(authorization !== null && { Authorization: `Bearer ${authorization}` }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  };
  const read = async (path, options, status = 200) => {
    const response = await send(path, options);
    assert.equal(response.status, status);
    return response.json();
  };
  let failed = false;
  const caseTest = (name, action) => t.test(name, { skip: failed }, async st => {
    try { await action(st); } catch (error) {
      failed = true;
      const code = ['ERR_ASSERTION', 'P2002', 'P2003', 'P2028', 'P2034', '55P03'].includes(error?.code) ? error.code : 'UNEXPECTED';
      if (code === 'ERR_ASSERTION') {
        const frame = error.stack?.split('\n').find(line => /^\s+at /.test(line) && /sprint5\.integration\.test\.js:\d+:\d+\)?$/.test(line));
        const location = frame?.match(/sprint5\.integration\.test\.js:(\d+):(\d+)\)?$/);
        console.error(JSON.stringify({ code, file: 'test/sprint5.integration.test.js',
          line: location ? Number(location[1]) : undefined, column: location ? Number(location[2]) : undefined,
          operator: ['strictEqual', 'deepStrictEqual', 'match', 'ok', 'rejects', 'throws'].includes(error.operator) ? error.operator : undefined }));
      }
      if (/^(S6-02\.[BC]|S6-03|S6-04):/.test(name) && code === 'ERR_ASSERTION') {
        const numeric = value => typeof value === 'number' || (Array.isArray(value) && value.every(item => typeof item === 'number')) ? value : undefined;
        console.error(JSON.stringify({ checkpoint: name.slice(0,7), actual: numeric(error.actual), expected: numeric(error.expected) }));
      }
      throw new Error(`Falló integración S5: ${name} (${code}). No se imprimen datos ni errores originales.`);
    }
  });

  t.after(async () => {
    try {
      if (server) await closeServer(server);
      if (fixturesCommitted) {
        await writer.$transaction(async tx => {
          await tx.serviceOffer.deleteMany({ where: { request: { clientId: { in: userIds } } } });
          await tx.serviceRequest.deleteMany({ where: { clientId: { in: userIds } } });
          await tx.technicianSpecialty.deleteMany({ where: { technicianId: { in: technicians.map(item => item.id) } } });
          await tx.technicianNeighborhood.deleteMany({ where: { technicianId: { in: technicians.map(item => item.id) } } });
          await tx.technician.deleteMany({ where: { id: { in: technicians.map(item => item.id) } } });
          await tx.user.deleteMany({ where: { id: { in: userIds } } });
          await tx.neighborhood.deleteMany({ where: { id: { in: neighborhoods.map(item => item.id) } } });
        });
        for (const model of tables) assert.equal(await observer[model].count(), 0, 'Quedaron fixtures S5');
      }
    } catch {
      throw new Error('Limpieza S5 pendiente: detenerse sin resetear ni borrar la base.');
    } finally {
      await Promise.allSettled([writer.$disconnect(), observer.$disconnect()]);
    }
  });

  let prerequisites = false;
  await caseTest('precondiciones de identidad, aislamiento y migraciones', async () => {
    const [identity] = await observer.$queryRaw`SELECT current_database() AS database, current_user AS username,
      current_schema() AS schema, current_setting('transaction_read_only') AS read_only`;
    assert.deepEqual(identity, { database: S5_DATABASE, username: S5_USER, schema: 'public', read_only: 'on' });
    const [role] = await observer.$queryRaw`SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(role, { rolsuper: false, rolcreatedb: false, rolcreaterole: false });
    const directory = join(__dirname, '../prisma/migrations');
    const expected = readdirSync(directory, { withFileTypes: true }).filter(item => item.isDirectory())
      .map(item => ({ name: item.name, checksum: createHash('sha256')
        .update(readFileSync(join(directory, item.name, 'migration.sql'))).digest('hex') }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const migrations = await observer.$queryRaw`SELECT migration_name, checksum, finished_at, rolled_back_at,
      applied_steps_count FROM "_prisma_migrations" ORDER BY migration_name`;
    assert.deepEqual(migrations.map(row => ({ name: row.migration_name, checksum: row.checksum })), expected);
    assert.ok(migrations.every(row => row.finished_at && !row.rolled_back_at && row.applied_steps_count > 0));
    for (const model of tables) assert.equal(await observer[model].count(), 0, 'La base S5 debe estar vacía');
    prerequisites = true;
  });
  if (!prerequisites) return;
  await caseTest('fixtures exclusivos, sin seeds', async () => {
    await writer.$transaction(async tx => {
      await tx.neighborhood.createMany({ data: neighborhoods });
      await tx.user.createMany({ data: users });
      await tx.technician.createMany({ data: technicians.map(({ id, userId, index }) => ({
        id, userId, approvalStatus: index === 1 ? 'PENDING' : index === 2 ? 'REJECTED' : 'APPROVED',
      })) });
      await tx.technicianSpecialty.createMany({ data: technicians.map(({ id, index }) => ({
        technicianId: id, category: index === 6 ? 'PLUMBING' : 'GAS', licenseNumber: 'S5-FIXTURE',
      })) });
      await tx.technicianNeighborhood.createMany({ data: technicians.map(({ id, index }) => ({
        technicianId: id, neighborhoodId: neighborhoods[index === 7 ? 1 : 0].id,
      })) });
      await tx.serviceRequest.createMany({ data: requests });
      await tx.serviceOffer.createMany({ data: offers });
    });
    fixturesCommitted = true;
    server = await startServer(writer);
  });
  if (!fixturesCommitted || !server) return;

  await caseTest('S6-02.A: restricciones SQL de aceptación, retirada y unicidad', async () => {
    const before = await fingerprint();
    const probe = new Client({ connectionString });
    try {
      await probe.connect();
      await probe.query('BEGIN');
      const requestId = randomUUID();
      const otherRequestId = randomUUID();
      const firstId = randomUUID();
      const start = historical;
      const expiry = new Date(start.getTime() + 86400000);
      const next = new Date(start.getTime() + 1);
      const requestSql = 'INSERT INTO "ServiceRequest" ("id", "clientId", "neighborhoodId", "category", ' +
        '"street", "streetNumber", "description", "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)';
      for (const id of [requestId, otherRequestId]) await probe.query(requestSql,
        [id, clients[0].id, neighborhoods[0].id, 'GAS', 'Fixture aislado de historial', 'S/N', 'Integridad histórica S6-02.A.', start]);
      const offerSql = 'INSERT INTO "ServiceOffer" ("id", "requestId", "technicianId", "status", "createdAt", ' +
        '"expiresAt", "acceptedAt", "unassignedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)';
      const offerValues = (overrides = {}) => {
        const row = { id: randomUUID(), requestId, technicianId: technicians[0].id,
          status: 'ACCEPTED', createdAt: start, expiresAt: expiry, acceptedAt: start, unassignedAt: null, ...overrides };
        return ['id', 'requestId', 'technicianId', 'status', 'createdAt', 'expiresAt', 'acceptedAt', 'unassignedAt'].map(key => row[key]);
      };
      const rejects = async (sql, values, code, constraint) => {
        await probe.query('SAVEPOINT invalid_history');
        await assert.rejects(probe.query(sql, values), error => error.code === code && error.constraint === constraint);
        await probe.query('ROLLBACK TO SAVEPOINT invalid_history');
        await probe.query('RELEASE SAVEPOINT invalid_history');
      };
      for (const [changes, constraint] of [
        [{ acceptedAt: null }, 'ServiceOffer_acceptance_status_check'],
        [{ status: 'PENDING' }, 'ServiceOffer_acceptance_status_check'],
        [{ acceptedAt: new Date(start.getTime() - 1) }, 'ServiceOffer_acceptance_window_check'],
        [{ acceptedAt: expiry }, 'ServiceOffer_acceptance_window_check'],
        [{ unassignedAt: new Date(start.getTime() - 1) }, 'ServiceOffer_unassignment_check'],
        [{ status: 'PENDING', acceptedAt: null, unassignedAt: start }, 'ServiceOffer_unassignment_check'],
      ]) await rejects(offerSql, offerValues(changes), '23514', constraint);
      for (const status of ['REJECTED', 'EXPIRED', 'RELEASED', 'CANCELLED']) {
        await rejects(offerSql, offerValues({ status }), '23514', 'ServiceOffer_acceptance_status_check');
      }
      await probe.query(offerSql, offerValues({ id: firstId }));
      await rejects(offerSql, offerValues(), '23505', 'ServiceOffer_one_accepted_per_request');
      await probe.query('UPDATE "ServiceOffer" SET "unassignedAt" = "acceptedAt" WHERE "id" = $1', [firstId]);
      await probe.query(offerSql, offerValues({ technicianId: technicians[8].id, createdAt: next, acceptedAt: next }));
      await probe.query('UPDATE "ServiceRequest" SET "status" = $1, "technicianId" = $2, "acceptedAt" = $3 WHERE "id" = $4',
        ['ACCEPTED', technicians[8].id, start, requestId]);
      const result = await probe.query('SELECT "status", "acceptedAt", "unassignedAt" FROM "ServiceOffer" WHERE "requestId" = $1 ORDER BY "acceptedAt"', [requestId]);
      assert.deepEqual(result.rows, [
        { status: 'ACCEPTED', acceptedAt: start, unassignedAt: start },
        { status: 'ACCEPTED', acceptedAt: next, unassignedAt: null },
      ]);
      await rejects(offerSql, offerValues({ technicianId: technicians[8].id }), '23505', 'ServiceOffer_one_accepted_per_request');
      const pendingValues = { requestId: otherRequestId, status: 'PENDING', acceptedAt: null };
      await probe.query(offerSql, offerValues(pendingValues));
      await rejects(offerSql, offerValues(pendingValues), '23505', 'ServiceOffer_one_pending_per_request');
      await rejects('UPDATE "ServiceRequest" SET "status" = $1, "technicianId" = $2, "acceptedAt" = $3 WHERE "id" = $4',
        ['IN_PROGRESS', technicians[8].id, next, otherRequestId], '23505', 'ServiceRequest_one_active_per_technician');
    } finally {
      try { await probe.query('ROLLBACK'); } finally { await probe.end(); }
    }
    assert.equal(await fingerprint(), before);
  });

  await caseTest('S6-02.A: historial Prisma, primera aceptación y privacidad de asignación vigente', async () => {
    const { getServiceRequestDetail } = require('../src/services/solicitudes.service');
    const before = await fingerprint();
    const marker = new Error('Rollback intencional del historial S6-02.A');
    await assert.rejects(writer.$transaction(async tx => {
      const request = await tx.serviceRequest.create({ data: requestData({ technicianId: technicians[0].id,
        status: 'ACCEPTED', acceptedAt: historical }) });
      const first = await tx.serviceOffer.create({ data: { ...offerData(request, technicians[0], 'ACCEPTED'),
        unassignedAt: historical } });
      await tx.serviceRequest.update({ where: { id: request.id }, data: { status: 'PENDING', technicianId: null } });
      assert.equal((await tx.serviceRequest.findUnique({ where: { id: request.id } })).acceptedAt.getTime(), historical.getTime());
      const next = new Date(historical.getTime() + 1);
      await tx.serviceOffer.create({ data: { ...offerData(request, technicians[8], 'ACCEPTED'), createdAt: next, acceptedAt: next } });
      await tx.serviceRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED', technicianId: technicians[8].id } });
      const actor = index => ({ ...techActor(index), technician: { id: technicians[index].id, approvalStatus: 'APPROVED' } });
      await assert.rejects(getServiceRequestDetail(request.id, actor(0), { prisma: tx }), error => error.status === 404);
      const current = await getServiceRequestDetail(request.id, actor(8), { prisma: tx });
      assert.ok(current.address && current.clientPhone);
      assert.equal(current.acceptedAt.getTime(), first.acceptedAt.getTime());
      const owner = await getServiceRequestDetail(request.id, clients[0], { prisma: tx });
      assert.equal(owner.technicianId, technicians[8].id);
      for (const row of [current, owner]) for (const key of ['offers', 'offer', 'unassignedAt', 'acceptanceSequence']) {
        assert.equal(Object.hasOwn(row, key), false);
      }
      const history = await tx.serviceOffer.findMany({ where: { requestId: request.id }, orderBy: { acceptedAt: 'asc' } });
      assert.deepEqual(history.map(row => [row.status, row.technicianId, row.acceptedAt, row.unassignedAt]), [
        ['ACCEPTED', technicians[0].id, historical, historical],
        ['ACCEPTED', technicians[8].id, next, null],
      ]);
      throw marker;
    }), error => error === marker);
    assert.equal(await fingerprint(), before);
  });

  await caseTest('S6-02.B: HTTP reselección, rechazo idempotente y preservación histórica', async () => {
    const request = await writer.serviceRequest.create({ data: requestData() });
    const released = await writer.serviceOffer.create({ data: offerData(request, technicians[8], 'RELEASED') });
    const original = await observer.serviceRequest.findUnique({ where: { id: request.id } });
    const selected = await read(`/solicitudes/${request.id}/ofertas`, { method: 'POST', body: { technicianId: technicians[8].id } }, 201);
    assert.deepEqual(Object.keys(selected).sort(), ['createdAt','expiresAt','id','requestId','status','technicianId']);
    assert.equal(selected.requestId, request.id); assert.equal(selected.status, 'PENDING');
    assert.equal(Date.parse(selected.expiresAt) - Date.parse(selected.createdAt), 86400000);
    assert.equal((await observer.serviceOffer.findUnique({ where: { id: released.id } })).status, 'RELEASED');
    const beforeRepeat = await fingerprint(), writesBeforeRepeat = writeCount;
    for (const technician of [technicians[8], technicians[0]]) {
      const conflict = await read(`/solicitudes/${request.id}/ofertas`, { method: 'POST', body: { technicianId: technician.id } }, 409);
      assert.deepEqual(conflict, { type: '/problems/active-offer-exists', title: 'Oferta vigente', status: 409,
        detail: 'La solicitud ya tiene una oferta vigente.' });
    }
    assert.equal(writeCount, writesBeforeRepeat);
    assert.equal(await fingerprint(), beforeRepeat);
    const rejected = await read(`/solicitudes/${request.id}/rechazar`, { method: 'PATCH', actor: techActor(8) });
    assert.deepEqual(rejected, { requestId: request.id, offerId: selected.id, status: 'REJECTED' });
    const next = await read(`/solicitudes/${request.id}/ofertas`, { method: 'POST', body: { technicianId: technicians[0].id } }, 201);
    const before = await fingerprint();
    assert.deepEqual(await read(`/solicitudes/${request.id}/rechazar`, { method: 'PATCH', actor: techActor(8) }), rejected);
    assert.equal(await fingerprint(), before);
    assert.equal((await observer.serviceOffer.findUnique({ where: { id: next.id } })).status, 'PENDING');
    assert.deepEqual(await observer.serviceRequest.findUnique({ where: { id: request.id } }), original);
  });

  await caseTest('S6-02.B: RN-008, vigencia exacta, elegibilidad y rechazo sin efectos parciales', async () => {
    const { createServiceOffer, rejectServiceOffer } = require('../src/services/solicitudes.service');
    for (const state of ['REJECTED','EXPIRED','PENDING']) {
      const request = await writer.serviceRequest.create({ data: requestData() });
      await writer.serviceOffer.create({ data: offerData(request, technicians[8], state, new Date('2026-11-21T12:00:00Z')) });
      const before = await fingerprint(), writesBefore = writeCount;
      const result = await read(`/solicitudes/${request.id}/ofertas`, { method: 'POST', body: { technicianId: technicians[8].id.toUpperCase() } }, 409);
      assert.deepEqual(result, { type: '/problems/technician-excluded', title: 'Selección no permitida', status: 409,
        detail: 'Ese técnico ya rechazó esta solicitud o dejó vencer su oferta. Elegí otro técnico.' });
      assert.equal(writeCount, writesBefore); assert.equal(await fingerprint(), before);
    }
    for (const index of [1,2,3,4,6,7]) {
      const request = await writer.serviceRequest.create({ data: requestData() }); const before = await fingerprint();
      await read(`/solicitudes/${request.id}/ofertas`, { method: 'POST', body: { technicianId: technicians[index].id } }, 409);
      assert.equal(await fingerprint(), before);
    }
    for (const offset of [-1,0,1]) {
      const request = await writer.serviceRequest.create({ data: requestData() });
      const offer = await writer.serviceOffer.create({ data: offerData(request, technicians[0], 'PENDING', new Date('2026-11-21T12:00:00Z')) });
      const before = await fingerprint(); let clockCalls = 0;
      const options = { prisma: writer, now: () => { clockCalls++; return new Date(offer.expiresAt.getTime() + offset); } };
      if (offset < 0) await assert.rejects(createServiceOffer(request.id, { technicianId: technicians[8].id }, clients[0].id, options),
        error => error.status === 409 && error.type === '/problems/active-offer-exists');
      else {
        const created = await createServiceOffer(request.id, { technicianId: technicians[8].id }, clients[0].id, options);
        assert.equal(created.createdAt.getTime(), offer.expiresAt.getTime() + offset);
        assert.equal((await observer.serviceOffer.findUnique({ where: { id: offer.id } })).status, 'EXPIRED');
      }
      assert.equal(clockCalls, 1); if (offset < 0) assert.equal(await fingerprint(), before);
      const rejectRequest = await writer.serviceRequest.create({ data: requestData() });
      const directed = await writer.serviceOffer.create({ data: offerData(rejectRequest, technicians[8], 'PENDING', offer.expiresAt) });
      const rejectBefore = await fingerprint(); const actor = { ...techActor(8), technician: { id: technicians[8].id, approvalStatus: 'APPROVED' } };
      if (offset < 0) await rejectServiceOffer(rejectRequest.id, actor, { prisma: writer, now: () => new Date(directed.expiresAt.getTime() + offset) });
      else { await assert.rejects(rejectServiceOffer(rejectRequest.id, actor, { prisma: writer, now: () => new Date(directed.expiresAt.getTime() + offset) }), error => error.type === '/problems/offer-not-available'); assert.equal(await fingerprint(), rejectBefore); }
    }
  });

  await caseTest('S6-02.B: carreras de reselección, doble rechazo y rechazo contra reselección', async () => {
    let request = await writer.serviceRequest.create({ data: requestData() });
    const responses = await Promise.all([0,8].map(index => send(`/solicitudes/${request.id}/ofertas`, { method:'POST',body:{technicianId:technicians[index].id} })));
    assert.deepEqual(responses.map(r => r.status).sort(), [201,409]);
    assert.deepEqual(await responses.find(response => response.status === 409).json(), {
      type: '/problems/active-offer-exists', title: 'Oferta vigente', status: 409, detail: 'La solicitud ya tiene una oferta vigente.',
    });
    assert.equal(await observer.serviceOffer.count({ where:{requestId:request.id,status:'PENDING'} }),1);
    request = await writer.serviceRequest.create({ data: requestData() });
    const offer = await writer.serviceOffer.create({ data: offerData(request,technicians[8],'PENDING') });
    let mutations = 0;
    writer.$on('query', event => { if (/^\s*(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(event.query)) mutations++; });
    const rejections = await Promise.all([1,2].map(() => send(`/solicitudes/${request.id}/rechazar`,{method:'PATCH',actor:techActor(8)})));
    assert.deepEqual(rejections.map(r=>r.status),[200,200]);
    assert.deepEqual(await rejections[0].json(),await rejections[1].json());
    assert.equal(mutations,1); assert.equal((await observer.serviceOffer.findUnique({where:{id:offer.id}})).status,'REJECTED');
    request = await writer.serviceRequest.create({ data: requestData() });
    const previous = await writer.serviceOffer.create({data:offerData(request,technicians[0],'PENDING')});
    const [reselection,rejection] = await Promise.all([
      send(`/solicitudes/${request.id}/ofertas`,{method:'POST',body:{technicianId:technicians[8].id}}),
      send(`/solicitudes/${request.id}/rechazar`,{method:'PATCH',actor:techActor(0)}),
    ]);
    assert.equal(rejection.status,200);assert.ok([201,409].includes(reselection.status));
    assert.equal((await observer.serviceOffer.findUnique({where:{id:previous.id}})).status,'REJECTED');
    assert.equal(await observer.serviceOffer.count({where:{requestId:request.id,status:'PENDING'}}),reselection.status===201?1:0);
  });

  await caseTest('S6-02.B: atomicidad y consultas constantes con historial creciente', async () => {
    const { createServiceOffer, rejectServiceOffer } = require('../src/services/solicitudes.service');
    const request = await writer.serviceRequest.create({ data: requestData() });
    await writer.serviceOffer.create({ data: offerData(request,technicians[0],'PENDING',new Date('2026-11-21T12:00:00Z')) });
    const marker = new Error('S602B injected failure');const before = await fingerprint();
    const failing = { $transaction:(operation,options)=>writer.$transaction(tx=>operation({
      technician:tx.technician,serviceRequest:tx.serviceRequest,$queryRaw:(...args)=>tx.$queryRaw(...args),
      serviceOffer:{updateMany:args=>tx.serviceOffer.updateMany(args),create:async()=>{throw marker;}},
    }),options) };
    await assert.rejects(createServiceOffer(request.id,{technicianId:technicians[8].id},clients[0].id,{prisma:failing}),error=>error===marker);
    assert.equal(await fingerprint(),before);
    const sized = await writer.serviceRequest.create({data:requestData()});
    queryCount=0;const selected=await createServiceOffer(sized.id,{technicianId:technicians[8].id},clients[0].id,{prisma:writer});const small=queryCount;
    await writer.serviceOffer.update({where:{id:selected.id},data:{status:'RELEASED'}});
    await writer.serviceOffer.createMany({data:Array.from({length:30},()=>offerData(sized,technicians[0],'RELEASED'))});
    queryCount=0;await createServiceOffer(sized.id,{technicianId:technicians[8].id},clients[0].id,{prisma:writer});
    assert.equal(queryCount,small,'El conteo SQL debe permanecer constante sin N+1');
    const plain=await writer.serviceRequest.create({data:requestData()});
    await writer.serviceOffer.create({data:offerData(plain,technicians[8],'PENDING')});
    const actor={...techActor(8),technician:{id:technicians[8].id,approvalStatus:'APPROVED'}};
    queryCount=0;await rejectServiceOffer(plain.id,actor,{prisma:writer});const rejectionSmall=queryCount;
    queryCount=0;await rejectServiceOffer(sized.id,actor,{prisma:writer});assert.equal(queryCount,rejectionSmall);
  });

  await caseTest('S6-02.B: bloqueo de técnico revalida disponibilidad y captura el reloj después de esperar', async () => {
    const { createServiceOffer }=require('../src/services/solicitudes.service');
    const request=await writer.serviceRequest.create({data:requestData()});
    const requestIds=[request.id],offerIds=[];
    let ready,release;const acquired=new Promise(resolve=>{ready=resolve;});const proceed=new Promise(resolve=>{release=resolve;});
    const blocker=writer.$transaction(async tx=>{
      await tx.$queryRaw`SELECT "id" FROM "Technician" WHERE "id"=${technicians[8].id}::uuid FOR UPDATE`;
      ready();await proceed;
      const acceptedAt=new Date();
      const active=await tx.serviceRequest.create({data:requestData({technicianId:technicians[8].id,status:'ACCEPTED',acceptedAt})});
      requestIds.push(active.id);
      const offer=await tx.serviceOffer.create({data:{...offerData(active,technicians[8],'ACCEPTED'),createdAt:acceptedAt,expiresAt:new Date(acceptedAt.getTime()+86400000)}});
      offerIds.push(offer.id);
    },{timeout:10000});
    let attempt;
    try {
      await acquired;let clockCalls=0;
      attempt=createServiceOffer(request.id,{technicianId:technicians[8].id},clients[0].id,{prisma:writer,now:()=>{clockCalls++;return new Date();}})
        .then(value=>({value}),error=>({error}));
      let waiting=false;
      try {
        for(let i=0;i<50;i++){
          const [locks]=await observer.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "Technician"%'`;
          if(locks.n>0){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.ok(waiting,'La operación debe esperar por el lock real');assert.equal(clockCalls,0);
      } finally {release();await blocker;}
      const result=await attempt;assert.equal(result.error?.type,'/problems/technician-unavailable');assert.equal(clockCalls,1);
    } finally {
      release();await Promise.allSettled([blocker,attempt]);
      await writer.$transaction(async tx=>{
        await tx.serviceOffer.deleteMany({where:{requestId:{in:requestIds}}});
        await tx.serviceRequest.deleteMany({where:{id:{in:requestIds}}});
      });
      assert.equal(await observer.serviceOffer.count({where:{id:{in:offerIds}}}),0);
      assert.equal(await observer.serviceRequest.count({where:{id:{in:requestIds}}}),0);
    }
  });

  async function withAcceptanceFixtures(action) {
    const ids = [];
    const make = async (index = 8, offerOverrides = {}, requestOverrides = {}) => {
      const result = await writer.$transaction(async tx => {
        const createdAt = new Date(historical.getTime() - 86400000);
        const request = await tx.serviceRequest.create({ data: requestData({ createdAt, updatedAt: createdAt, ...requestOverrides }) });
        const data = { ...offerData(request, technicians[index], 'PENDING'), ...offerOverrides };
        if (offerOverrides.expiresAt && !offerOverrides.createdAt) data.createdAt = new Date(data.expiresAt.getTime() - 86400000);
        const offer = await tx.serviceOffer.create({ data });return { request, offer };
      });
      ids.push(result.request.id);return result;
    };
    try { await action({ make, ids }); }
    finally {
      if (ids.length) await writer.$transaction(async tx => {
        await tx.serviceOffer.deleteMany({ where: { requestId: { in: ids } } });
        await tx.serviceRequest.deleteMany({ where: { id: { in: ids } } });
      });
    }
  }
  const acceptingActor = index => ({ ...techActor(index), technician: { id: technicians[index].id, approvalStatus: 'APPROVED' } });

  await caseTest('S6-02.C: HTTP aceptación, liberación, vencimiento e idempotencia', async () => withAcceptanceFixtures(async ({ make }) => {
    const selected = await make();const live = await make();const expired = await make(8, { expiresAt: new Date('2026-11-21T12:00:00Z') });
    const foreign = await make(0);const others = [live, expired, foreign];
    const before = await Promise.all(others.map(f => observer.serviceRequest.findUnique({ where: { id: f.request.id } })));
    const accepted = await read(`/solicitudes/${selected.request.id}/aceptar`, { method: 'PATCH', actor: techActor(8) });
    assert.deepEqual(accepted, { id: selected.request.id, status: 'ACCEPTED', technicianId: technicians[8].id,
      acceptedAt: accepted.acceptedAt, offer: { id: selected.offer.id, status: 'ACCEPTED' } });
    assert.match(accepted.acceptedAt, /\.\d{3}Z$/);
    const stored = await observer.serviceOffer.findUnique({ where: { id: selected.offer.id } });
    assert.equal(stored.acceptedAt.toISOString(), accepted.acceptedAt);assert.equal(stored.unassignedAt,null);
    const assigned = await observer.serviceRequest.findUnique({ where: { id: selected.request.id } });
    assert.equal(assigned.updatedAt.toISOString(), accepted.acceptedAt);
    assert.deepEqual(await Promise.all(others.map(f => observer.serviceOffer.findUnique({ where: { id: f.offer.id } }).then(o=>o.status))), ['RELEASED','EXPIRED','PENDING']);
    assert.deepEqual(await Promise.all(others.map(f => observer.serviceRequest.findUnique({ where: { id: f.request.id } }))), before);
    await make();const snapshot = await fingerprint();
    assert.deepEqual(await read(`/solicitudes/${selected.request.id}/aceptar`, { method: 'PATCH', actor: techActor(8) }),accepted);
    assert.equal(await fingerprint(),snapshot);
    for (const state of ['IN_PROGRESS','COMPLETED','CANCELLED']) {
      await writer.serviceRequest.update({ where:{id:selected.request.id},data:{status:state} });
      const current=await fingerprint();await read(`/solicitudes/${selected.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)},409);assert.equal(await fingerprint(),current);
    }
  }));

  await caseTest('S6-02.C: autorización, elegibilidad y límites exactos de vigencia', async () => withAcceptanceFixtures(async ({ make }) => {
    const { acceptServiceOffer }=require('../src/services/solicitudes.service');
    for (const offset of [-1,0,1]) {
      const f=await make(8,{expiresAt:new Date('2026-11-21T12:00:00Z')});let clockCalls=0;
      const options={prisma:writer,now:()=>{clockCalls++;return new Date(f.offer.expiresAt.getTime()+offset);}};
      const before=await fingerprint();
      if(offset<0){const result=await acceptServiceOffer(f.request.id,acceptingActor(8),options);assert.equal(result.acceptedAt.getTime(),f.offer.expiresAt.getTime()+offset);
        await writer.serviceRequest.update({where:{id:f.request.id},data:{status:'COMPLETED',completedAt:new Date(f.offer.expiresAt)}});
      }else{await assert.rejects(acceptServiceOffer(f.request.id,acceptingActor(8),options),e=>e.type==='/problems/offer-not-available');assert.equal(await fingerprint(),before);}
      assert.equal(clockCalls,1);
    }
    const f=await make();
    for(const actor of [clients[0],admin,techActor(1),techActor(2),techActor(3)]) {
      const before=await fingerprint();await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor},403);assert.equal(await fingerprint(),before);
    }
    await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(0)},404);
    await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',token:null},401);
    for(const index of [4,6,7]) {
      const directed=await make(index);const before=await fingerprint();await read(`/solicitudes/${directed.request.id}/aceptar`,{method:'PATCH',actor:techActor(index)},409);assert.equal(await fingerprint(),before);
    }
    for(const status of ['REJECTED','EXPIRED','RELEASED','CANCELLED']) {
      const directed=await make(8,{status});const before=await fingerprint();
      await read(`/solicitudes/${directed.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)},409);assert.equal(await fingerprint(),before);
    }
  }));

  await caseTest('S6-02.C: segunda aceptación preserva historia y privacidad del técnico vigente', async () => withAcceptanceFixtures(async ({ make }) => {
    const first=new Date(historical.getTime()+3600000);
    const f=await make(8,{}, {acceptedAt:first});
    const previous=await writer.serviceOffer.create({data:{...offerData(f.request,technicians[0],'ACCEPTED'),acceptedAt:first,unassignedAt:new Date(first.getTime()+1000)}});
    const result=await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)});
    assert.equal(result.acceptedAt,first.toISOString());assert.equal(result.offer.id,f.offer.id);
    assert.deepEqual(await observer.serviceOffer.findUnique({where:{id:previous.id}}),previous);
    assert.ok((await observer.serviceOffer.findUnique({where:{id:f.offer.id}})).acceptedAt>first);
    await read(`/solicitudes/${f.request.id}`,{actor:techActor(0)},404);
    const current=await read(`/solicitudes/${f.request.id}`,{actor:techActor(8)});assert.ok(current.address&&current.clientPhone);
    const owner=await read(`/solicitudes/${f.request.id}`);assert.equal(owner.technicianId,technicians[8].id);
    for(const row of [result,current,owner]){assert.equal(Object.hasOwn(row,'unassignedAt'),false);assert.equal(Object.hasOwn(row,'offers'),false);}
    const snapshot=await fingerprint();assert.deepEqual(await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)}),result);assert.equal(await fingerprint(),snapshot);
  }));

  await caseTest('S6-02.C: atomicidad real ante fallos posteriores a cada escritura', async () => withAcceptanceFixtures(async ({ make }) => {
    const {acceptServiceOffer}=require('../src/services/solicitudes.service');
    for(const failAt of ['offer','request','release','expire','beforeCommit']) {
      const f=await make();await make();await make(8,{expiresAt:new Date('2026-11-21T12:00:00Z')});
      const before=await fingerprint(),marker=new Error('S602C controlled failure');
      const failing={$transaction:(operation,options)=>writer.$transaction(async tx=>{
        const scoped={$queryRaw:(...args)=>tx.$queryRaw(...args),technician:tx.technician,
          serviceRequest:{findFirst:args=>tx.serviceRequest.findFirst(args),update:async args=>{const r=await tx.serviceRequest.update(args);if(failAt==='request')throw marker;return r;}},
          serviceOffer:{update:async args=>{const r=await tx.serviceOffer.update(args);if(failAt==='offer')throw marker;return r;},
            updateMany:async args=>{const r=await tx.serviceOffer.updateMany(args);if((failAt==='release'&&args.data.status==='RELEASED')||(failAt==='expire'&&args.data.status==='EXPIRED'))throw marker;return r;}},
        };
        const result=await operation(scoped);if(failAt==='beforeCommit')throw marker;return result;
      },options)};
      await assert.rejects(acceptServiceOffer(f.request.id,acceptingActor(8),{prisma:failing}),e=>e===marker);assert.equal(await fingerprint(),before);
    }
  }));

  await caseTest('S6-02.C: conteo SQL constante al liberar cero o treinta ofertas', async () => {
    const {acceptServiceOffer}=require('../src/services/solicitudes.service');const counts=[];
    for(const size of [0,30])await withAcceptanceFixtures(async ({make})=>{
      const f=await make();for(let n=0;n<size;n++)await make(8,n%2?{expiresAt:new Date('2026-11-21T12:00:00Z')}:{});
      queryCount=0;await acceptServiceOffer(f.request.id,acceptingActor(8),{prisma:writer});counts.push(queryCount);
    });
    assert.equal(counts[0],counts[1]);console.log(JSON.stringify({checkpoint:'S6-02.C',acceptanceSqlQueries:counts,otherOffers:[0,30]}));
  });

  await caseTest('S6-02.C: carreras contra aceptación, rechazo, reselección y creación', async () => {
    await withAcceptanceFixtures(async ({make})=>{
      const f=await make();const responses=await Promise.all([1,2].map(()=>send(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)})));
      assert.deepEqual(responses.map(r=>r.status),[200,200]);assert.deepEqual(await responses[0].json(),await responses[1].json());
    });
    await withAcceptanceFixtures(async ({make})=>{
      const f=await make();await writer.serviceOffer.create({data:offerData(f.request,technicians[0],'RELEASED')});
      const responses=await Promise.all([8,0].map(index=>send(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(index)})));
      assert.deepEqual(responses.map(r=>r.status),[200,409]);assert.equal((await observer.serviceRequest.findUnique({where:{id:f.request.id}})).technicianId,technicians[8].id);
    });
    await withAcceptanceFixtures(async ({make})=>{
      const a=await make(),b=await make();const responses=await Promise.all([a,b].map(f=>send(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)})));
      assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);assert.equal(await observer.serviceRequest.count({where:{id:{in:[a.request.id,b.request.id]},status:'ACCEPTED',technicianId:technicians[8].id}}),1);
      const loser=responses[0].status===409?a:b;assert.deepEqual(await observer.serviceRequest.findUnique({where:{id:loser.request.id}}),loser.request);
      assert.equal((await observer.serviceOffer.findUnique({where:{id:loser.offer.id}})).status,'RELEASED');
    });
    await withAcceptanceFixtures(async ({make})=>{
      const f=await make();const responses=await Promise.all(['aceptar','rechazar'].map(action=>send(`/solicitudes/${f.request.id}/${action}`,{method:'PATCH',actor:techActor(8)})));
      assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
      const stored=await observer.serviceOffer.findUnique({where:{id:f.offer.id}}),request=await observer.serviceRequest.findUnique({where:{id:f.request.id}});
      assert.equal(request.status,stored.status==='ACCEPTED'?'ACCEPTED':'PENDING');assert.equal(request.technicianId,stored.status==='ACCEPTED'?technicians[8].id:null);
    });
    await withAcceptanceFixtures(async ({make})=>{
      const f=await make();const [accepted,reselected]=await Promise.all([
        send(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)}),
        send(`/solicitudes/${f.request.id}/ofertas`,{method:'POST',body:{technicianId:technicians[0].id}}),
      ]);assert.equal(accepted.status,200);assert.equal(reselected.status,409);assert.equal(await observer.serviceOffer.count({where:{requestId:f.request.id}}),1);
    });
    await withAcceptanceFixtures(async ({make,ids})=>{
      const f=await make();const [accepted,created]=await Promise.all([
        send(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)}),
        send('/solicitudes',{method:'POST',body:{...payload,technicianId:technicians[8].id}}),
      ]);assert.equal(accepted.status,200);assert.ok([201,409].includes(created.status));
      if(created.status===201){const body=await created.json();ids.push(body.id);assert.equal((await observer.serviceOffer.findUnique({where:{id:body.offer.id}})).status,'RELEASED');}
      else assert.equal((await created.json()).type,'/problems/technician-unavailable');
    });
  });

  await caseTest('S6-02.C: reloj posterior al bloqueo de otra oferta y expiración durante la espera', async () => withAcceptanceFixtures(async ({make})=>{
    const {acceptServiceOffer}=require('../src/services/solicitudes.service');const f=await make();
    const other=await make(8,{expiresAt:new Date(Date.now()+200)});const blocker=new Client({connectionString});
    let operation,clockCalls=0;
    try{
      await blocker.connect();await blocker.query('BEGIN');await blocker.query('SELECT id FROM "ServiceOffer" WHERE id=$1 FOR UPDATE',[other.offer.id]);
      operation=acceptServiceOffer(f.request.id,acceptingActor(8),{prisma:writer,now:()=>{clockCalls++;return new Date();}}).then(value=>({value}),error=>({error}));
      let waiting=false;for(let i=0;i<50;i++){
        const [locks]=await observer.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "ServiceOffer"%'`;
        if(locks.n){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(waiting);assert.equal(clockCalls,0);await new Promise(resolve=>setTimeout(resolve,Math.max(0,other.offer.expiresAt.getTime()-Date.now()+2)));
      await blocker.query('COMMIT');const result=await operation;assert.equal(result.error,undefined);assert.equal(clockCalls,1);
      assert.ok(result.value.acceptedAt>=other.offer.expiresAt);assert.equal((await observer.serviceOffer.findUnique({where:{id:other.offer.id}})).status,'EXPIRED');
      assert.deepEqual(await observer.serviceRequest.findUnique({where:{id:other.request.id}}),other.request);
    }finally{try{await blocker.query('ROLLBACK');}finally{await blocker.end();if(operation)await operation;}}
  }));

  await caseTest('S6-03: ciclo HTTP, reintentos, disponibilidad y privacidad por estado', async () => withAcceptanceFixtures(async ({make,ids}) => {
    const f=await make(),actor=techActor(8),path=`/solicitudes/${f.request.id}`;
    await read(`${path}/aceptar`,{method:'PATCH',actor});
    const original=await observer.serviceRequest.findUnique({where:{id:f.request.id}});
    const offersBefore=await observer.serviceOffer.findMany({where:{requestId:f.request.id}});
    const search=`/tecnicos?category=GAS&neighborhoodId=${neighborhoods[0].id}`;
    assert.ok(!(await read(search)).some(row=>row.id===technicians[8].id));
    const started=await read(`${path}/iniciar`,{method:'PATCH',actor});
    assert.equal(started.status,'IN_PROGRESS');assert.match(started.updatedAt,/\.\d{3}Z$/);
    let before=await fingerprint();assert.deepEqual(await read(`${path}/iniciar`,{method:'PATCH',actor}),started);assert.equal(await fingerprint(),before);
    const detail=await read(path,{actor});assert.ok(detail.address);assert.ok(detail.clientPhone);
    const completed=await read(`${path}/completar`,{method:'PATCH',actor});assert.equal(completed.status,'COMPLETED');assert.match(completed.completedAt,/\.\d{3}Z$/);
    before=await fingerprint();assert.deepEqual(await read(`${path}/completar`,{method:'PATCH',actor}),completed);assert.equal(await fingerprint(),before);
    const stored=await observer.serviceRequest.findUnique({where:{id:f.request.id}});
    assert.deepEqual(stored.acceptedAt,original.acceptedAt);assert.equal(stored.technicianId,technicians[8].id);
    assert.deepEqual(await observer.serviceOffer.findMany({where:{requestId:f.request.id}}),offersBefore);
    for(const row of [await read(path,{actor}),...(await read('/tecnico/trabajos',{actor}))]){
      assert.equal(Object.hasOwn(row,'address'),false);assert.equal(Object.hasOwn(row,'clientPhone'),false);assert.equal(Object.hasOwn(row,'offers'),false);
    }
    const jobs=await read('/tecnico/trabajos',{actor});assert.equal(jobs.filter(row=>row.id===f.request.id).length,1);
    assert.equal(jobs.find(row=>row.id===f.request.id).completedAt,completed.completedAt);
    assert.ok((await read(search)).some(row=>row.id===technicians[8].id));
    const created=await read('/solicitudes',{method:'POST',body:{...payload,technicianId:technicians[8].id}},201);ids.push(created.id);
    assert.equal(created.status,'PENDING');
  }));

  await caseTest('S6-03: cancelacion, limites exactos y primera aceptacion retirada D-041', async () => {
    const {cancelOwnServiceRequest}=require('../src/services/solicitudes.service');
    for(const offset of [-1,0,1])await withAcceptanceFixtures(async ({make})=>{
      const instant=new Date(),f=await make(8,{expiresAt:new Date(instant.getTime()+offset)},{acceptedAt:historical});
      const history=await writer.serviceOffer.create({data:offerData({...f.request,acceptedAt:historical},technicians[0],'ACCEPTED')});
      await writer.serviceOffer.update({where:{id:history.id},data:{unassignedAt:historical}});
      const preserved=await observer.serviceOffer.findUnique({where:{id:history.id}});
      const result=await cancelOwnServiceRequest(f.request.id,clients[0],{prisma:writer,now:()=>instant});
      assert.deepEqual(result,{id:f.request.id,status:'CANCELLED',cancelledAt:instant,cancelledById:clients[0].id});
      const row=await observer.serviceRequest.findUnique({where:{id:f.request.id}});assert.deepEqual(row.acceptedAt,historical);assert.equal(row.technicianId,null);
      assert.equal((await observer.serviceOffer.findUnique({where:{id:f.offer.id}})).status,offset>0?'CANCELLED':'EXPIRED');
      assert.deepEqual(await observer.serviceOffer.findUnique({where:{id:history.id}}),preserved);
      const before=await fingerprint();assert.deepEqual(await read(`/solicitudes/${f.request.id}/cancelar`,{method:'PATCH'}),{...result,cancelledAt:instant.toISOString()});assert.equal(await fingerprint(),before);
      await read(`/solicitudes/${f.request.id}`,{actor:techActor(0)},404);
      await read(`/solicitudes/${f.request.id}`,{actor:techActor(8)},404);
      assert.ok(!(await read('/tecnico/trabajos',{actor:techActor(0)})).some(r=>r.id===f.request.id));
    });
    await withAcceptanceFixtures(async ({make})=>{const f=await make();assert.equal((await read(`/solicitudes/${f.request.id}/cancelar`,{method:'PATCH'})).status,'CANCELLED');});
  });

  await caseTest('S6-03: autenticacion, titularidad, estados y solicitudes ajenas sin cambios', async () => withAcceptanceFixtures(async ({make})=>{
    const f=await make(),path=`/solicitudes/${f.request.id}`,before=await fingerprint();
    for(const action of ['iniciar','completar','cancelar']){
      const actor=action==='cancelar'?clients[0]:techActor(8);
      await read(`${path}/${action}`,{method:'PATCH',token:null},401);
      if(action!=='cancelar')await read(`${path}/${action}`,{method:'PATCH',actor:admin},403);
      await read(`${path}/${action}`,{method:'PATCH',actor:action==='cancelar'?techActor(8):clients[0]},403);
      await read(`${path}/${action}`,{method:'PATCH',actor:action==='cancelar'?suspendedClient:techActor(3)},403);
      await read(`${path}/${action}`,{method:'PATCH',actor:action==='cancelar'?clients[1]:techActor(0)},404);
      await read(`${path}/${action}`,{method:'PATCH',actor,body:{}},400);
      await read(`/solicitudes/bad/${action}`,{method:'PATCH',actor},400);
      await read(`/solicitudes/${randomUUID()}/${action}`,{method:'PATCH',actor},404);
      if(action!=='cancelar'){
        await read(`${path}/${action}`,{method:'PATCH',actor:techActor(2)},403);
        await read(`${path}/${action}`,{method:'PATCH',actor},404);
      }
    }
    for(const actor of [clients[0],admin,techActor(2),techActor(3)])await read('/tecnico/trabajos',{actor},403);
    await read('/tecnico/trabajos',{token:null},401);
    assert.equal(await fingerprint(),before);
    await read(`${path}/aceptar`,{method:'PATCH',actor:techActor(8)});
    await read(`${path}/completar`,{method:'PATCH',actor:techActor(8)},409);
    await read(`${path}/cancelar`,{method:'PATCH'},409);
    await read(`${path}/iniciar`,{method:'PATCH',actor:techActor(8)});
    await read(`${path}/cancelar`,{method:'PATCH'},409);
    await read(`${path}/completar`,{method:'PATCH',actor:techActor(8)});
    await read(`${path}/iniciar`,{method:'PATCH',actor:techActor(8)},409);
    await read(`${path}/cancelar`,{method:'PATCH'},409);
  }));

  await caseTest('S6-03: rollback real posterior a escrituras y antes del commit', async () => {
    const service=require('../src/services/solicitudes.service');
    for(const [operation,phase] of [['startServiceRequest','request'],['completeServiceRequest','request'],['cancelOwnServiceRequest','request'],['cancelOwnServiceRequest','CANCELLED'],['cancelOwnServiceRequest','EXPIRED'],['cancelOwnServiceRequest','commit']])await withAcceptanceFixtures(async ({make})=>{
      const f=await make();
      if(operation!=='cancelOwnServiceRequest')await service.acceptServiceOffer(f.request.id,acceptingActor(8),{prisma:writer});
      if(operation==='completeServiceRequest')await service.startServiceRequest(f.request.id,acceptingActor(8),{prisma:writer});
      const before=await fingerprint(),marker=new Error('S603 controlled');
      const failing={$transaction:(callback,options)=>writer.$transaction(async tx=>{
        const scoped={$queryRaw:(...args)=>tx.$queryRaw(...args),serviceRequest:{findFirst:args=>tx.serviceRequest.findFirst(args),update:async args=>{const result=await tx.serviceRequest.update(args);if(phase==='request')throw marker;return result;}},
          serviceOffer:{updateMany:async args=>{const result=await tx.serviceOffer.updateMany(args);if(phase===args.data.status)throw marker;return result;}}};
        const result=await callback(scoped);if(phase==='commit')throw marker;return result;
      },options)};
      await assert.rejects(service[operation](f.request.id,operation==='cancelOwnServiceRequest'?clients[0]:acceptingActor(8),{prisma:failing}),e=>e===marker);
      assert.equal(await fingerprint(),before);
    });
  });

  await caseTest('S6-03: SQL constante, proyeccion minima y GET sin escrituras', async () => {
    const {cancelOwnServiceRequest,listAssignedServiceRequests}=require('../src/services/solicitudes.service');const cancellation=[],listing=[];
    for(const size of [1,31])await withAcceptanceFixtures(async ({make})=>{
      const f=await make();
      for(let i=1;i<size;i++)await writer.serviceOffer.create({data:offerData(f.request,technicians[8],'RELEASED')});
      queryCount=0;await cancelOwnServiceRequest(f.request.id,clients[0],{prisma:writer});cancellation.push(queryCount);
      for(let i=0;i<size;i++)await make(8,{status:'ACCEPTED',acceptedAt:historical,createdAt:historical,expiresAt:new Date(historical.getTime()+86400000)},{technicianId:technicians[8].id,status:'COMPLETED',acceptedAt:historical,completedAt:historical});
      const before=await fingerprint();queryCount=0;writeCount=0;
      const jobs=await listAssignedServiceRequests(acceptingActor(8),{prisma:writer});listing.push(queryCount);assert.equal(writeCount,0);assert.equal(jobs.length,size);
      for(const row of jobs)assert.deepEqual(Object.keys(row).sort(),['id','category','description','neighborhoodId','neighborhoodName','preferredTime','status','acceptedAt','completedAt','cancelledAt'].sort());
      assert.equal(await fingerprint(),before);
      const response=await read('/tecnico/trabajos',{actor:techActor(8)});assert.equal(response.length,size);
      for(const row of response)assert.ok(!Object.hasOwn(row,'clientPhone')&&!Object.hasOwn(row,'address')&&!Object.hasOwn(row,'technicianId'));
    });
    assert.equal(cancellation[0],cancellation[1]);assert.equal(listing[0],listing[1]);
    console.log(JSON.stringify({checkpoint:'S6-03',cardinalities:[1,31],cancellationSqlQueries:cancellation,jobsSqlQueries:listing}));
  });

  await caseTest('S6-03: carreras entre transiciones, aceptacion, rechazo y reseleccion', async () => {
    for(const action of ['iniciar','completar','cancelar'])await withAcceptanceFixtures(async ({make})=>{
      const f=await make(),path=`/solicitudes/${f.request.id}`,actor=action==='cancelar'?clients[0]:techActor(8);
      if(action!=='cancelar')await read(`${path}/aceptar`,{method:'PATCH',actor});
      if(action==='completar')await read(`${path}/iniciar`,{method:'PATCH',actor});
      const responses=await Promise.all([1,2].map(()=>send(`${path}/${action}`,{method:'PATCH',actor})));
      assert.deepEqual(responses.map(r=>r.status),[200,200]);assert.deepEqual(await responses[0].json(),await responses[1].json());
    });
    for(const action of ['aceptar','rechazar','ofertas'])await withAcceptanceFixtures(async ({make})=>{
      const f=await make(8,action==='ofertas'?{expiresAt:new Date('2026-11-21T12:00:00Z')}:{}) ,path=`/solicitudes/${f.request.id}`;
      const [cancelled,other]=await Promise.all([send(`${path}/cancelar`,{method:'PATCH'}),send(`${path}/${action}`,action==='ofertas'?{method:'POST',body:{technicianId:technicians[0].id}}:{method:'PATCH',actor:techActor(8)})]);
      assert.ok([200,409].includes(cancelled.status));assert.ok([200,201,409].includes(other.status));
      if(action==='aceptar')assert.deepEqual([cancelled.status,other.status].sort(),[200,409]);else assert.equal(cancelled.status,200);
      const stored=await observer.serviceRequest.findUnique({where:{id:f.request.id}}),offers=await observer.serviceOffer.findMany({where:{requestId:f.request.id}});
      assert.equal(stored.status,cancelled.status===200?'CANCELLED':'ACCEPTED');assert.ok(offers.every(o=>o.status!=='PENDING'));
    });
    await withAcceptanceFixtures(async ({make})=>{
      const f=await make(),path=`/solicitudes/${f.request.id}`,actor=techActor(8);await read(`${path}/aceptar`,{method:'PATCH',actor});
      const [start,complete]=await Promise.all(['iniciar','completar'].map(action=>send(`${path}/${action}`,{method:'PATCH',actor})));
      assert.equal(start.status,200);assert.ok([200,409].includes(complete.status));
    });
    await withAcceptanceFixtures(async ({make})=>{
      const a=await make(),actor=techActor(8);await read(`/solicitudes/${a.request.id}/aceptar`,{method:'PATCH',actor});await read(`/solicitudes/${a.request.id}/iniciar`,{method:'PATCH',actor});const b=await make();
      const [complete,accept]=await Promise.all([send(`/solicitudes/${a.request.id}/completar`,{method:'PATCH',actor}),send(`/solicitudes/${b.request.id}/aceptar`,{method:'PATCH',actor})]);
      assert.equal(complete.status,200);assert.ok([200,409].includes(accept.status));
      assert.equal(await observer.serviceRequest.count({where:{technicianId:technicians[8].id,status:{in:['ACCEPTED','IN_PROGRESS']}}}),accept.status===200?1:0);
    });
  });

  await caseTest('S6-03: reloj de cancelacion posterior a espera real por oferta', async () => withAcceptanceFixtures(async ({make})=>{
    const {cancelOwnServiceRequest}=require('../src/services/solicitudes.service');const f=await make(8,{expiresAt:new Date(Date.now()+250)}),blocker=new Client({connectionString});
    let operation,calls=0;
    try{
      await blocker.connect();await blocker.query('BEGIN');await blocker.query('SELECT id FROM "ServiceOffer" WHERE id=$1 FOR UPDATE',[f.offer.id]);
      operation=cancelOwnServiceRequest(f.request.id,clients[0],{prisma:writer,now:()=>{calls++;return new Date();}}).then(value=>({value}),error=>({error}));
      let waiting=false;for(let i=0;i<60;i++){
        const [locks]=await observer.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "ServiceOffer"%'`;
        if(locks.n){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(waiting);assert.equal(calls,0);await new Promise(resolve=>setTimeout(resolve,Math.max(0,f.offer.expiresAt.getTime()-Date.now()+2)));
      await blocker.query('COMMIT');const result=await operation;assert.equal(result.error,undefined);assert.equal(calls,1);assert.ok(result.value.cancelledAt>=f.offer.expiresAt);
      assert.equal((await observer.serviceOffer.findUnique({where:{id:f.offer.id}})).status,'EXPIRED');
    }finally{try{await blocker.query('ROLLBACK');}finally{await blocker.end();if(operation)await operation;}}
  }));

  const moderation = require('../src/services/admin.service');
  const adminActor = { ...admin, accountStatus: 'ACTIVE' };
  async function withAdminFixtures(action) {
    const extraUsers = [];
    try {
      await withAcceptanceFixtures(async context => {
        const newClient = async () => {
          const id = randomUUID(); extraUsers.push(id); userIds.push(id);
          await writer.user.create({ data: { id, name: 'S604 Cliente', email: `s604-${id}@example.test`,
            role: 'CLIENT', accountStatus: 'ACTIVE', phone: '+5491123456789', passwordHash: 's604-fixture', isTestUser: true } });
          return { id, role: 'CLIENT' };
        };
        await action({ ...context, newClient });
      });
    } finally {
      await writer.$transaction(async tx => {
        await tx.user.updateMany({ where: { id: { in: [admin.id, technicians[1].userId, technicians[8].userId] } }, data: { accountStatus: 'ACTIVE' } });
        await tx.user.updateMany({ where: { id: technicians[8].userId }, data: { passwordHash: 's5-integration-fixture' } });
        await tx.technician.updateMany({ where: { id: technicians[1].id }, data: { approvalStatus: 'PENDING' } });
        await tx.technician.updateMany({ where: { id: technicians[8].id }, data: { approvalStatus: 'APPROVED' } });
        await tx.technicianSpecialty.updateMany({ where: { technicianId: technicians[8].id }, data: { licenseNumber: 'S5-FIXTURE' } });
        if (extraUsers.length) await tx.user.deleteMany({ where: { id: { in: extraUsers } } });
      });
    }
  }

  await caseTest('S6-04: listados, filtros, RBAC y privacidad administrativa', async () => withAdminFixtures(async ({ make }) => {
    const description = 'Texto libre autorizado: llamar al +5491123456789 en Calle ejemplo 123.';
    const f = await make(8, {}, { description });
    const before = await fingerprint(); writeCount = 0;
    const accounts = await read('/admin/usuarios?role=TECHNICIAN&accountStatus=ACTIVE', { actor: admin });
    assert.ok(accounts.length > 0); assert.ok(accounts.every(row => row.role === 'TECHNICIAN' && row.accountStatus === 'ACTIVE'));
    for (const row of accounts) assert.deepEqual(Object.keys(row).sort(), ['id','name','email','role','accountStatus','createdAt'].sort());
    const rows = await read('/admin/solicitudes?status=PENDING', { actor: admin });
    assert.ok(rows.every(row => row.status === 'PENDING')); assert.equal(rows.find(row => row.id === f.request.id).description, description);
    for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['id','category','description','neighborhoodId','neighborhoodName','preferredTime','status','clientId','clientName','clientEmail','technicianId','technicianName','createdAt','acceptedAt','completedAt','cancelledAt'].sort());
    const profiles = await read('/admin/tecnicos', { actor: admin }); assert.equal(profiles.length, technicians.length);
    const detail = await read(`/admin/tecnicos/${technicians[8].id}`, { actor: admin });
    assert.deepEqual(detail, profiles.find(row => row.id === technicians[8].id));
    assert.deepEqual(Object.keys(detail).sort(), ['id','userId','name','email','accountStatus','approvalStatus','specialties','neighborhoods'].sort());
    for (const row of [...rows, ...accounts, ...profiles]) for (const key of ['phone','clientPhone','passwordHash','street','streetNumber','floor','apartment','directions','address','lastLoginAt']) assert.equal(Object.hasOwn(row,key), false);
    for (const path of ['/admin/usuarios?role=client','/admin/usuarios?role=CLIENT&role=ADMIN','/admin/usuarios?accountStatus=invalid','/admin/solicitudes?category=GAS','/admin/tecnicos?status=PENDING']) await read(path,{actor:admin},400);
    for (const path of ['/admin/usuarios','/admin/solicitudes','/admin/tecnicos']) {
      await read(path,{token:null},401);await read(path,{actor:clients[0]},403);await read(path,{actor:techActor(8)},403);
    }
    await read(`/admin/tecnicos/${randomUUID()}`,{actor:admin},404);
    assert.equal(writeCount,0);assert.equal(await fingerprint(),before);
  }));

  await caseTest('S6-04: aprobacion inicial, requisitos, rechazo y reintentos', async () => withAdminFixtures(async () => {
    const path=`/admin/tecnicos/${technicians[1].id}/aprobacion`;
    const approved=await read(path,{actor:admin,method:'PATCH',body:{approvalStatus:'APPROVED'}});
    assert.deepEqual(approved,{id:technicians[1].id,approvalStatus:'APPROVED'});
    let before=await fingerprint();assert.deepEqual(await read(path,{actor:admin,method:'PATCH',body:{approvalStatus:'APPROVED'}}),approved);assert.equal(await fingerprint(),before);
    await read(path,{actor:admin,method:'PATCH',body:{approvalStatus:'REJECTED'}},409);assert.equal(await fingerprint(),before);
    await writer.technician.update({where:{id:technicians[8].id},data:{approvalStatus:'PENDING'}});
    await writer.technicianSpecialty.updateMany({where:{technicianId:technicians[8].id},data:{licenseNumber:null}});
    const other=`/admin/tecnicos/${technicians[8].id}/aprobacion`;before=await fingerprint();
    await read(other,{actor:admin,method:'PATCH',body:{approvalStatus:'APPROVED'}},409);assert.equal(await fingerprint(),before);
    const rejected=await read(other,{actor:admin,method:'PATCH',body:{approvalStatus:'REJECTED'}});assert.equal(rejected.approvalStatus,'REJECTED');
    before=await fingerprint();assert.deepEqual(await read(other,{actor:admin,method:'PATCH',body:{approvalStatus:'REJECTED'}}),rejected);assert.equal(await fingerprint(),before);
    await read(other,{actor:admin,method:'PATCH',body:{approvalStatus:'APPROVED'}},409);
    await read(other,{actor:admin,method:'PATCH',body:{approvalStatus:'PENDING'}},400);
  }));

  await caseTest('S6-04: D-041 y D-049, historial y reactivacion sin restauracion', async () => withAdminFixtures(async ({ make }) => {
    const f=await make(8,{}, {acceptedAt:historical});
    const old=await writer.serviceOffer.create({data:{...offerData({...f.request,acceptedAt:historical},technicians[4],'ACCEPTED'),unassignedAt:historical}});
    await read(`/solicitudes/${f.request.id}/aceptar`,{actor:techActor(8),method:'PATCH'});
    const live=await make(),expired=await make(8,{expiresAt:historical});
    const acceptedBefore=await observer.serviceOffer.findUnique({where:{id:f.offer.id}});
    const suspended=await read(`/admin/usuarios/${technicians[8].userId}/suspender`,{actor:admin,method:'PATCH'});
    assert.deepEqual(suspended,{id:technicians[8].userId,role:'TECHNICIAN',accountStatus:'SUSPENDED'});
    const row=await observer.serviceRequest.findUnique({where:{id:f.request.id}}),stored=await observer.serviceOffer.findUnique({where:{id:f.offer.id}});
    assert.equal(row.status,'PENDING');assert.equal(row.technicianId,null);assert.deepEqual(row.acceptedAt,historical);
    assert.equal(stored.status,'ACCEPTED');assert.deepEqual(stored.acceptedAt,acceptedBefore.acceptedAt);assert.ok(stored.unassignedAt>=stored.acceptedAt);
    assert.deepEqual(await observer.serviceOffer.findUnique({where:{id:old.id}}),old);
    assert.equal((await observer.serviceOffer.findUnique({where:{id:live.offer.id}})).status,'RELEASED');
    assert.equal((await observer.serviceOffer.findUnique({where:{id:expired.offer.id}})).status,'EXPIRED');
    assert.deepEqual(await observer.serviceRequest.findUnique({where:{id:live.request.id}}),live.request);
    let before=await fingerprint();assert.deepEqual(await read(`/admin/usuarios/${technicians[8].userId}/suspender`,{actor:admin,method:'PATCH'}),suspended);assert.equal(await fingerprint(),before);
    await read('/tecnico/trabajos',{actor:techActor(8)},403);
    const history=await observer.serviceOffer.findMany({where:{requestId:{in:[f.request.id,live.request.id,expired.request.id]}},orderBy:{id:'asc'}});
    await read(`/admin/usuarios/${technicians[8].userId}/reactivar`,{actor:admin,method:'PATCH'});
    assert.deepEqual(await observer.serviceRequest.findUnique({where:{id:f.request.id}}),row);
    assert.deepEqual(await observer.serviceOffer.findMany({where:{requestId:{in:[f.request.id,live.request.id,expired.request.id]}},orderBy:{id:'asc'}}),history);
    before=await fingerprint();await read(`/admin/usuarios/${technicians[8].userId}/reactivar`,{actor:admin,method:'PATCH'});assert.equal(await fingerprint(),before);
    await read(`/solicitudes/${f.request.id}`,{actor:techActor(8)},404);
    queryCount=0;
    const candidates=await read(`/tecnicos?category=GAS&neighborhoodId=${f.request.neighborhoodId}&requestId=${f.request.id}`);
    const excludedQueries=queryCount;
    assert.ok(!candidates.some(technician=>technician.id===technicians[8].id));
    queryCount=0;
    const releasedCandidates=await read(`/tecnicos?category=GAS&neighborhoodId=${live.request.neighborhoodId}&requestId=${live.request.id}`);
    assert.ok(releasedCandidates.some(technician=>technician.id===technicians[8].id));
    assert.equal(queryCount,excludedQueries,'D-054 mantiene consultas constantes con distintos historiales');
    const generalCandidates=await read(`/tecnicos?category=GAS&neighborhoodId=${f.request.neighborhoodId}`);
    assert.ok(generalCandidates.some(technician=>technician.id===technicians[8].id));
    before=await fingerprint();
    const excluded=await read(`/solicitudes/${f.request.id}/ofertas`,{method:'POST',body:{technicianId:technicians[8].id}},409);
    assert.deepEqual(excluded,{type:'/problems/technician-excluded',title:'Selección no permitida',status:409,
      detail:'Ese técnico fue desasignado de esta solicitud por suspensión. Elegí otro técnico.'});
    assert.equal(await fingerprint(),before);
    await read(`/solicitudes/${live.request.id}/ofertas`,{method:'POST',body:{technicianId:technicians[8].id}},201);
    assert.equal((await observer.serviceOffer.findUnique({where:{id:live.offer.id}})).status,'RELEASED');
    await read(`/solicitudes/${f.request.id}/ofertas`,{method:'POST',body:{technicianId:technicians[0].id}},201);
    await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(0)});
    assert.deepEqual((await observer.serviceRequest.findUnique({where:{id:f.request.id}})).acceptedAt,historical);
    assert.ok((await read(`/solicitudes/${f.request.id}`,{actor:techActor(0)})).address);
    await read(`/solicitudes/${f.request.id}`,{actor:techActor(8)},404);
  }));

  await caseTest('S6-04: IN_PROGRESS exige booleano true y suspende atomicamente ambos roles', async () => {
    for(const role of ['TECHNICIAN','CLIENT'])await withAdminFixtures(async ({make,newClient})=>{
      const client=await newClient(),f=await make(8,{}, {clientId:client.id});
      await read(`/solicitudes/${f.request.id}/aceptar`,{actor:techActor(8),method:'PATCH'});
      await read(`/solicitudes/${f.request.id}/iniciar`,{actor:techActor(8),method:'PATCH'});
      const target=role==='TECHNICIAN'?technicians[8].userId:client.id,path=`/admin/usuarios/${target}/suspender`;
      const before=await fingerprint();
      for(const body of [undefined,{}, {confirmInProgressCancellation:false}])await read(path,{actor:admin,method:'PATCH',body},409);
      for(const body of [null,{confirmInProgressCancellation:'true'},{confirmInProgressCancellation:1},{confirmInProgressCancellation:true,role:'ADMIN'}])await read(path,{actor:admin,method:'PATCH',body},400);
      assert.equal(await fingerprint(),before);
      const accepted=await observer.serviceOffer.findUnique({where:{id:f.offer.id}});
      await read(path,{actor:admin,method:'PATCH',body:{confirmInProgressCancellation:true}});
      const request=await observer.serviceRequest.findUnique({where:{id:f.request.id}});
      assert.equal(request.status,'CANCELLED');assert.equal(request.technicianId,technicians[8].id);assert.equal(request.cancelledById,admin.id);assert.ok(request.cancelledAt);
      assert.deepEqual(await observer.serviceOffer.findUnique({where:{id:f.offer.id}}),accepted);
      assert.equal((await observer.user.findUnique({where:{id:target}})).accountStatus,'SUSPENDED');
      if(role==='TECHNICIAN')await read('/tecnico/trabajos',{actor:techActor(8)},403);
      else{await read('/solicitudes/mias',{actor:client},403);const detail=await read(`/solicitudes/${f.request.id}`,{actor:techActor(8)});assert.equal(Object.hasOwn(detail,'address'),false);assert.equal(Object.hasOwn(detail,'clientPhone'),false);}
    });
  });

  await caseTest('S6-04: D-052 cancela solicitudes del cliente y conserva historiales', async () => withAdminFixtures(async ({make,newClient})=>{
    const client=await newClient(),pending=await make(8,{}, {clientId:client.id}),expired=await make(0,{expiresAt:historical},{clientId:client.id});
    const assigned=await make(8,{}, {clientId:client.id});await read(`/solicitudes/${assigned.request.id}/aceptar`,{actor:techActor(8),method:'PATCH'});
    const current=await make(0,{}, {clientId:client.id});
    const accepted=await observer.serviceOffer.findUnique({where:{id:assigned.offer.id}}),requestBefore=await observer.serviceRequest.findUnique({where:{id:assigned.request.id}});
    await read(`/admin/usuarios/${client.id}/suspender`,{actor:admin,method:'PATCH'});
    const rows=await observer.serviceRequest.findMany({where:{id:{in:[pending.request.id,expired.request.id,assigned.request.id,current.request.id]}}});
    assert.ok(rows.every(row=>row.status==='CANCELLED'&&row.cancelledById===admin.id));assert.equal(new Set(rows.map(row=>row.cancelledAt.getTime())).size,1);
    assert.deepEqual(await observer.serviceOffer.findUnique({where:{id:assigned.offer.id}}),accepted);
    const cancelled=rows.find(row=>row.id===assigned.request.id);assert.deepEqual(cancelled.acceptedAt,requestBefore.acceptedAt);assert.equal(cancelled.technicianId,technicians[8].id);
    assert.equal((await observer.serviceOffer.findUnique({where:{id:current.offer.id}})).status,'CANCELLED');
    const snapshot=await observer.serviceRequest.findMany({where:{clientId:client.id},orderBy:{id:'asc'}});
    await read(`/admin/usuarios/${client.id}/reactivar`,{actor:admin,method:'PATCH'});assert.deepEqual(await observer.serviceRequest.findMany({where:{clientId:client.id},orderBy:{id:'asc'}}),snapshot);
  }));

  await caseTest('S6-04: cancelacion administrativa, estados, historial e idempotencia', async () => {
    for(const state of ['PENDING','ACCEPTED','IN_PROGRESS'])await withAdminFixtures(async ({make})=>{
      const f=await make(),path=`/solicitudes/${f.request.id}`;
      if(state!=='PENDING')await read(`${path}/aceptar`,{method:'PATCH',actor:techActor(8)});
      if(state==='IN_PROGRESS')await read(`${path}/iniciar`,{method:'PATCH',actor:techActor(8)});
      const offersBefore=await observer.serviceOffer.findMany({where:{requestId:f.request.id}});
      const result=await read(`${path}/cancelar`,{actor:admin,method:'PATCH'});assert.equal(result.cancelledById,admin.id);
      const before=await fingerprint();assert.deepEqual(await read(`${path}/cancelar`,{actor:admin,method:'PATCH'}),result);assert.equal(await fingerprint(),before);
      if(state!=='PENDING')assert.deepEqual(await observer.serviceOffer.findMany({where:{requestId:f.request.id}}),offersBefore);
      const request=await observer.serviceRequest.findUnique({where:{id:f.request.id}});assert.equal(request.technicianId,state==='PENDING'?null:technicians[8].id);
    });
    await withAdminFixtures(async ({make})=>{const f=await make();await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)});await read(`/solicitudes/${f.request.id}/iniciar`,{method:'PATCH',actor:techActor(8)});await read(`/solicitudes/${f.request.id}/completar`,{method:'PATCH',actor:techActor(8)});const before=await fingerprint();await read(`/solicitudes/${f.request.id}/cancelar`,{method:'PATCH',actor:admin},409);assert.equal(await fingerprint(),before);});
    await read(`/admin/usuarios/${admin.id}/suspender`,{actor:admin,method:'PATCH'},403);
    await read(`/admin/usuarios/${admin.id}/reactivar`,{actor:admin,method:'PATCH'},403);
  });

  await caseTest('S6-04: atomicidad PostgreSQL despues de cada efecto de moderacion', async () => {
    const scenarios=[...['withdraw','request','RELEASED','EXPIRED','user','commit'].map(point=>['TECHNICIAN',point]),...['request','CANCELLED','EXPIRED','user','commit'].map(point=>['CLIENT',point]),...['request','CANCELLED','EXPIRED','commit'].map(point=>['CANCEL',point]),['REACTIVATE','user'],['APPROVE','technician']];
    for(const [kind,point]of scenarios)await withAdminFixtures(async ({make,newClient})=>{
      const client=await newClient(),f=await make(8,{}, {clientId:client.id});
      if(kind==='TECHNICIAN'){await read(`/solicitudes/${f.request.id}/aceptar`,{method:'PATCH',actor:techActor(8)});await make(8,{}, {clientId:client.id});await make(8,{expiresAt:historical},{clientId:client.id});}
      if(kind==='REACTIVATE')await writer.user.update({where:{id:technicians[8].userId},data:{accountStatus:'SUSPENDED'}});
      const before=await fingerprint(),marker=new Error('S604 controlled rollback');
      const failing={$transaction:(operation,options)=>writer.$transaction(async tx=>{
        const scoped={$queryRaw:(...args)=>tx.$queryRaw(...args),
          user:{findUnique:args=>tx.user.findUnique(args),update:async args=>{const row=await tx.user.update(args);if(point==='user')throw marker;return row;}},
          technician:{findUnique:args=>tx.technician.findUnique(args),update:async args=>{const row=await tx.technician.update(args);if(point==='technician')throw marker;return row;}},
          serviceRequest:{findMany:args=>tx.serviceRequest.findMany(args),updateMany:async args=>{const row=await tx.serviceRequest.updateMany(args);if(point==='request')throw marker;return row;}},
          serviceOffer:{updateMany:async args=>{const row=await tx.serviceOffer.updateMany(args);if((point==='withdraw'&&args.data.unassignedAt)||point===args.data.status)throw marker;return row;}},
        };const result=await operation(scoped);if(point==='commit')throw marker;return result;
      },options)};
      const options={prisma:failing};const operation=kind==='CANCEL'?()=>moderation.cancelAdminRequest(f.request.id,adminActor,options):kind==='REACTIVATE'?()=>moderation.reactivateAccount(technicians[8].userId,adminActor,options):kind==='APPROVE'?()=>moderation.reviewTechnician(technicians[1].id,{approvalStatus:'APPROVED'},adminActor,options):()=>moderation.suspendAccount(kind==='CLIENT'?client.id:technicians[8].userId,{},adminActor,options);
      await assert.rejects(operation(),error=>error===marker);assert.equal(await fingerprint(),before);
    });
  });

  await caseTest('S6-04: carreras con aceptacion, rechazo, reseleccion, creacion e inicio', async () => {
    for(const action of ['aceptar','rechazar','ofertas','crear','iniciar','completar'])await withAdminFixtures(async ({make,ids})=>{
      const f=await make(8,action==='ofertas'?{expiresAt:historical}:{}),path=`/solicitudes/${f.request.id}`;
      if(['iniciar','completar'].includes(action))await read(`${path}/aceptar`,{method:'PATCH',actor:techActor(8)});
      if(action==='completar')await read(`${path}/iniciar`,{method:'PATCH',actor:techActor(8)});
      const target=`/admin/usuarios/${technicians[8].userId}/suspender`;
      const other=()=>action==='ofertas'?send(`${path}/ofertas`,{method:'POST',body:{technicianId:technicians[0].id}}):action==='crear'?send('/solicitudes',{method:'POST',body:{...payload,technicianId:technicians[8].id}}):send(`${path}/${action}`,{method:'PATCH',actor:techActor(8)});
      const [suspension,result]=await Promise.all([send(target,{method:'PATCH',actor:admin,body:{confirmInProgressCancellation:true}}),other()]);
      assert.equal(suspension.status,200);assert.ok([200,201,403,409].includes(result.status));
      if(action==='crear'&&result.status===201){const created=await result.json();ids.push(created.id);assert.equal((await observer.serviceOffer.findUnique({where:{id:created.offer.id}})).status,'RELEASED');}
      assert.equal((await observer.user.findUnique({where:{id:technicians[8].userId}})).accountStatus,'SUSPENDED');
      assert.equal(await observer.serviceRequest.count({where:{technicianId:technicians[8].id,status:{in:['ACCEPTED','IN_PROGRESS']}}}),0);
      assert.equal(await observer.serviceOffer.count({where:{technicianId:technicians[8].id,status:'PENDING'}}),0);
      const request=await observer.serviceRequest.findUnique({where:{id:f.request.id}});
      if(action==='aceptar'&&result.status===200){assert.equal(request.status,'PENDING');const accepted=await observer.serviceOffer.findUnique({where:{id:f.offer.id}});assert.equal(accepted.status,'ACCEPTED');assert.ok(accepted.unassignedAt);}
    });
    await withAdminFixtures(async ({make})=>{const f=await make(),responses=await Promise.all([send(`/solicitudes/${f.request.id}/aceptar`,{actor:techActor(8),method:'PATCH'}),send(`/solicitudes/${f.request.id}/cancelar`,{actor:admin,method:'PATCH'})]);assert.ok([200,409].includes(responses[0].status));assert.equal(responses[1].status,200);assert.equal((await observer.serviceRequest.findUnique({where:{id:f.request.id}})).status,'CANCELLED');});
    await withAdminFixtures(async ({make,newClient})=>{const client=await newClient(),f=await make(8,{}, {clientId:client.id});const [suspended,cancelled]=await Promise.all([send(`/admin/usuarios/${client.id}/suspender`,{actor:admin,method:'PATCH'}),send(`/solicitudes/${f.request.id}/cancelar`,{actor:client,method:'PATCH'})]);assert.equal(suspended.status,200);assert.ok([200,403].includes(cancelled.status));assert.equal((await observer.serviceRequest.findUnique({where:{id:f.request.id}})).status,'CANCELLED');});
  });

  await caseTest('S6-04: idempotencia concurrente y decisiones iniciales contrapuestas', async () => withAdminFixtures(async () => {
    for(const action of ['suspender','reactivar']){
      const responses=await Promise.all([1,2].map(()=>send(`/admin/usuarios/${technicians[8].userId}/${action}`,{actor:admin,method:'PATCH'})));
      assert.deepEqual(responses.map(r=>r.status),[200,200]);assert.deepEqual(await responses[0].json(),await responses[1].json());
    }
    const responses=await Promise.all(['APPROVED','REJECTED'].map(approvalStatus=>send(`/admin/tecnicos/${technicians[1].id}/aprobacion`,{actor:admin,method:'PATCH',body:{approvalStatus}})));
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  }));

  await caseTest('S6-04: participantes nuevos no permiten adquirir locks fuera de orden', async () => withAdminFixtures(async ({make,newClient})=>{
    const client=await newClient();let created,discoveries=0,writes=0;
    const controlled={$transaction:(operation,options)=>writer.$transaction(tx=>operation({
      $queryRaw:(...args)=>tx.$queryRaw(...args),user:{findUnique:args=>tx.user.findUnique(args),update:()=>{writes++;throw Error('unexpected write');}},
      serviceRequest:{findMany:async args=>{const rows=await tx.serviceRequest.findMany(args);if(++discoveries===1)created=await make(8,{}, {clientId:client.id});return rows;}},
    }),options)};
    await assert.rejects(moderation.suspendAccount(client.id,{},adminActor,{prisma:controlled}),e=>e.status===409);
    assert.equal(writes,0);assert.equal((await observer.user.findUnique({where:{id:client.id}})).accountStatus,'ACTIVE');
    assert.deepEqual(await observer.serviceRequest.findUnique({where:{id:created.request.id}}),created.request);
    assert.deepEqual(await observer.serviceOffer.findUnique({where:{id:created.offer.id}}),created.offer);
  }));

  await caseTest('S6-04: SQL constante para listados y suspension de clientes', async () => {
    const counts=[];
    for(const size of [1,31])await withAdminFixtures(async ({make,newClient})=>{
      const client=await newClient();for(let i=0;i<size;i++)await make(8,{}, {clientId:client.id});
      const before=await fingerprint(),measured={};
      for(const [name,operation]of [['users',()=>moderation.listAdminUsers({},adminActor,{prisma:writer})],['requests',()=>moderation.listAdminRequests({},adminActor,{prisma:writer})],['profiles',()=>moderation.listAdminTechnicians(adminActor,{prisma:writer})]]){
        queryCount=0;writeCount=0;await operation();measured[name]=queryCount;assert.equal(writeCount,0);
      }
      assert.equal(await fingerprint(),before);queryCount=0;await moderation.suspendAccount(client.id,{},adminActor,{prisma:writer});measured.suspension=queryCount;counts.push(measured);
      assert.equal(await observer.serviceRequest.count({where:{clientId:client.id,status:'CANCELLED'}}),size);
    });
    assert.deepEqual(counts[0],counts[1]);console.log(JSON.stringify({checkpoint:'S6-04',cardinalities:[1,31],sqlQueries:counts}));
  });

  await caseTest('S6-04: reloj posterior al lock de oferta y expiracion durante espera', async () => withAdminFixtures(async ({make})=>{
    const f=await make(8,{expiresAt:new Date(Date.now()+250)}),blocker=new Client({connectionString});let operation,calls=0;
    try{
      await blocker.connect();await blocker.query('BEGIN');await blocker.query('SELECT id FROM "ServiceOffer" WHERE id=$1 FOR UPDATE',[f.offer.id]);
      operation=moderation.suspendAccount(technicians[8].userId,{},adminActor,{prisma:writer,now:()=>{calls++;return new Date();}}).then(value=>({value}),error=>({error}));
      let waiting=false;for(let i=0;i<60;i++){const [locks]=await observer.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "ServiceOffer"%'`;if(locks.n){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,10));}
      assert.ok(waiting);assert.equal(calls,0);await new Promise(resolve=>setTimeout(resolve,Math.max(0,f.offer.expiresAt.getTime()-Date.now()+2)));
      await blocker.query('COMMIT');const result=await operation;assert.equal(result.error,undefined);assert.equal(calls,1);assert.equal((await observer.serviceOffer.findUnique({where:{id:f.offer.id}})).status,'EXPIRED');
    }finally{try{await blocker.query('ROLLBACK');}finally{await blocker.end();if(operation)await operation;}}
  }));

  await caseTest('S6-04: D-051 login concurrente y JWT previo, ADMIN revalidado', async () => withAdminFixtures(async () => {
    const bcrypt=require('bcryptjs'),{loginUser}=require('../src/services/auth.service');
    const password='S604-independent-fixture',user=users.find(row=>row.id===technicians[8].userId);
    await writer.user.update({where:{id:user.id},data:{passwordHash:await bcrypt.hash(password,4)}});
    const before=await observer.user.findUnique({where:{id:user.id},select:{lastLoginAt:true}});
    let notify,release;const compared=new Promise(resolve=>{notify=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    const login=loginUser({email:user.email,password},{prisma:writer,comparePassword:async(value,hash)=>{const ok=await bcrypt.compare(value,hash);notify();await gate;return ok;},signToken:async()=> 'local-fixture-token'}).then(value=>({value}),error=>({error}));
    try{await compared;await read(`/admin/usuarios/${user.id}/suspender`,{actor:admin,method:'PATCH'});}finally{release();}
    const result=await login;assert.equal(result.value,undefined);assert.equal(result.error?.status,403);assert.equal(result.error?.type,'/problems/account-suspended');
    assert.deepEqual(await observer.user.findUnique({where:{id:user.id},select:{lastLoginAt:true}}),before);
    await read('/auth/login',{method:'POST',body:{email:user.email,password}},403);await read('/usuarios/me',{actor:techActor(8)},403);
    await writer.user.update({where:{id:admin.id},data:{accountStatus:'SUSPENDED'}});
    const snapshot=await fingerprint();await assert.rejects(moderation.reactivateAccount(user.id,adminActor,{prisma:writer}),e=>e.status===403);assert.equal(await fingerprint(),snapshot);
  }));

  await caseTest('S6-01: offerExpiresAt, límites, privacidad y consultas sin escrituras', async () => {
    const { listOwnServiceRequests } = require('../src/services/solicitudes.service');
    const clients = Array.from({ length: 3 }, () => ({ id: randomUUID(), role: 'CLIENT' }));
    const technicians = Array.from({ length: 2 }, () => ({ id: randomUUID(), userId: randomUUID(), approvalStatus: 'APPROVED' }));
    const neighborhood = { id: randomUUID(), name: `S6-01 ${randomUUID()}`, comuna: 6 };
    const users = [...clients, ...technicians.map(({ userId }) => ({ id: userId, role: 'TECHNICIAN' }))].map(user => ({
      ...user, name: user.role === 'TECHNICIAN' ? 'S5 TECHNICIAN' : 'S6-01 CLIENT',
      email: `s601-${user.id}@example.test`, phone: '+5491123456789', passwordHash: 's601-fixture',
      accountStatus: 'ACTIVE', isTestUser: true,
    }));
    const makeRequest = (overrides = {}) => requestData({ clientId: clients[0].id, neighborhoodId: neighborhood.id, ...overrides });
    const pending = makeRequest();
    const accepted = makeRequest({ technicianId: technicians[0].id, status: 'ACCEPTED', acceptedAt: historical });
    const inProgress = makeRequest({ clientId: clients[1].id, technicianId: technicians[1].id, status: 'IN_PROGRESS', acceptedAt: historical });
    const completed = makeRequest({ technicianId: technicians[0].id, status: 'COMPLETED', acceptedAt: historical, completedAt: historical });
    const cancelled = makeRequest({ technicianId: technicians[0].id, status: 'CANCELLED', acceptedAt: historical, cancelledAt: historical });
    const unaccepted = makeRequest({ status: 'CANCELLED', cancelledAt: historical });
    const expired = makeRequest(), rejected = makeRequest(), released = makeRequest();
    const requests = [pending, accepted, inProgress, completed, cancelled, unaccepted, expired, rejected, released];
    const offers = [offerData(pending, technicians[0], 'PENDING'), offerData(accepted, technicians[0], 'ACCEPTED'),
      offerData(inProgress, technicians[1], 'ACCEPTED'), offerData(completed, technicians[0], 'ACCEPTED'),
      offerData(cancelled, technicians[0], 'ACCEPTED'),
      offerData(expired, technicians[0], 'PENDING', new Date('2026-11-21T12:00:00Z')),
      offerData(rejected, technicians[0], 'REJECTED'), offerData(released, technicians[0], 'RELEASED')];
    const requestIds = requests.map(row => row.id), offerIds = offers.map(row => row.id), userIds = users.map(row => row.id);
    const technicianIds = technicians.map(row => row.id);
    try {
      await writer.$transaction(async tx => {
        await tx.neighborhood.create({ data: neighborhood });
        await tx.user.createMany({ data: users });
        await tx.technician.createMany({ data: technicians });
        await tx.serviceRequest.createMany({ data: requests });
        await tx.serviceOffer.createMany({ data: offers });
      });
      const before = await fingerprint();
      const writesBeforeGets = writeCount;
      const currentOffer = offers.find(offer => offer.requestId === pending.id);
      const rows = await read('/solicitudes/mias', { actor: clients[0] });
      assert.deepEqual(rows.map(row => row.id).sort(), requests.filter(row => row.clientId === clients[0].id).map(row => row.id).sort());
      for (const row of rows) {
        const source = requests.find(request => request.id === row.id);
        const offerExpiresAt = row.id === pending.id ? currentOffer.expiresAt.toISOString() : null;
        assert.deepEqual(row, {
          id: source.id, category: source.category, description: source.description,
          neighborhoodId: source.neighborhoodId, neighborhoodName: neighborhood.name,
          preferredTime: source.preferredTime, status: source.status, technicianId: source.technicianId,
          technicianName: source.technicianId && source.acceptedAt ? 'S5 TECHNICIAN' : null,
          createdAt: source.createdAt.toISOString(), acceptedAt: source.acceptedAt?.toISOString() ?? null,
          offerExpiresAt,
        });
        if (offerExpiresAt !== null) assert.match(offerExpiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      }
      for (const offset of [-1, 0, 1]) {
        let clockCalls = 0;
        const instant = new Date(currentOffer.expiresAt.getTime() + offset);
        const boundaryRows = await listOwnServiceRequests(clients[0].id, {
          prisma: writer, now: () => { clockCalls++; return instant; },
        });
        assert.equal(clockCalls, 1);
        for (const row of boundaryRows) {
          assert.deepEqual(row.offerExpiresAt, row.id === pending.id && offset < 0 ? currentOffer.expiresAt : null);
        }
      }
      const noOfferRows = await listOwnServiceRequests(clients[0].id, { prisma: writer, now: () => historical });
      assert.equal(noOfferRows.find(row => row.id === unaccepted.id).offerExpiresAt, null);
      for (const status of ['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
        for (const client of clients.slice(0, 2)) {
          const stateRows = await listOwnServiceRequests(client.id, { prisma: writer, now: () => historical });
          for (const row of stateRows.filter(item => item.status === status)) assert.equal(row.offerExpiresAt, null);
        }
      }
      let start = queryCount;
      await writer.neighborhood.count();
      assert.ok(queryCount > start, 'El adapter debe emitir eventos reales de consulta');
      const measurements = [];
      for (const client of [clients[2], clients[1], clients[0]]) {
        start = queryCount;
        const result = await read('/solicitudes/mias', { actor: client });
        measurements.push({ rows: result, count: queryCount - start });
      }
      assert.equal(measurements[0].rows.length, 0);
      assert.equal(measurements[1].rows.length, 1);
      assert.ok(measurements[2].rows.length > 1);
      assert.ok(measurements.every(item => item.count > 0));
      assert.equal(measurements[1].count, measurements[2].count, 'Las consultas SQL no deben crecer por solicitud');
      assert.ok(measurements[0].count <= measurements[1].count);
      assert.equal(writeCount, writesBeforeGets, 'Las lecturas S6-01 no deben emitir escrituras');
      assert.equal(await fingerprint(), before, 'Las lecturas S6-01 deben preservar todos los registros');
    } finally {
      await writer.$transaction(async tx => {
        await tx.serviceOffer.deleteMany({ where: { id: { in: offerIds } } });
        await tx.serviceRequest.deleteMany({ where: { id: { in: requestIds } } });
        await tx.technician.deleteMany({ where: { id: { in: technicianIds } } });
        await tx.user.deleteMany({ where: { id: { in: userIds } } });
        await tx.neighborhood.deleteMany({ where: { id: neighborhood.id } });
      });
      assert.equal(await observer.serviceOffer.count({ where: { id: { in: offerIds } } }), 0);
      assert.equal(await observer.serviceRequest.count({ where: { id: { in: requestIds } } }), 0);
      assert.equal(await observer.technician.count({ where: { id: { in: technicianIds } } }), 0);
      assert.equal(await observer.user.count({ where: { id: { in: userIds } } }), 0);
      assert.equal(await observer.neighborhood.count({ where: { id: neighborhood.id } }), 0);
    }
  });

  await caseTest('GET técnicos: elegibilidad, disponibilidad y exclusiones por solicitud', async () => {
    const path = `/tecnicos?category=GAS&neighborhoodId=${neighborhoods[0].id}`;
    const before = await fingerprint();
    const rows = await read(path);
    assert.deepEqual(rows.map(row => row.id).sort(), [technicians[0].id, technicians[8].id].sort());
    assert.deepEqual(await read(`/tecnicos?category=ELECTRICITY&neighborhoodId=${neighborhoods[0].id}`), []);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), ['id', 'neighborhoods', 'specialties']);
    }
    for (const request of [expired, rejected]) {
      assert.deepEqual((await read(`${path}&requestId=${request.id}`)).map(row => row.id), [technicians[8].id]);
    }
    assert.ok((await read(`${path}&requestId=${released.id}`)).some(row => row.id === technicians[0].id));
    assert.equal(await fingerprint(), before);
  });

  await caseTest('GET propios y detalle: titularidad, estados, ofertas y D-043 sin escrituras', async () => {
    const clients = Array.from({ length: 3 }, () => ({ id: randomUUID(), role: 'CLIENT' }));
    const technicians = Array.from({ length: 3 }, () => ({ id: randomUUID(), userId: randomUUID(), approvalStatus: 'APPROVED' }));
    const neighborhood = { id: randomUUID(), name: `S5 detalle ${randomUUID()}`, comuna: 6 };
    const users = [...clients, ...technicians.map(({ userId }) => ({ id: userId, role: 'TECHNICIAN' }))].map(user => ({
      ...user, name: `S5 detalle ${user.role}`, email: `s5-detail-${user.id}@example.test`,
      phone: '+5491123456789', passwordHash: 's5-detail-fixture', accountStatus: 'ACTIVE', isTestUser: true,
    }));
    const makeRequest = (overrides = {}) => requestData({ clientId: clients[0].id, neighborhoodId: neighborhood.id, ...overrides });
    const pending = makeRequest();
    const accepted = makeRequest({ technicianId: technicians[1].id, status: 'ACCEPTED', acceptedAt: historical });
    const inProgress = makeRequest({ clientId: clients[1].id, technicianId: technicians[2].id, status: 'IN_PROGRESS', acceptedAt: historical });
    const completed = makeRequest({ technicianId: technicians[0].id, status: 'COMPLETED', acceptedAt: historical, completedAt: historical });
    const cancelled = makeRequest({ technicianId: technicians[0].id, status: 'CANCELLED', acceptedAt: historical, cancelledAt: historical });
    const unaccepted = makeRequest({ status: 'CANCELLED', cancelledAt: historical });
    const expired = makeRequest(), rejected = makeRequest(), released = makeRequest();
    const requests = [pending, accepted, inProgress, completed, cancelled, unaccepted, expired, rejected, released];
    const offers = [offerData(pending, technicians[0], 'PENDING'), offerData(accepted, technicians[1], 'ACCEPTED'),
      offerData(inProgress, technicians[2], 'ACCEPTED'), offerData(completed, technicians[0], 'ACCEPTED'),
      offerData(cancelled, technicians[0], 'ACCEPTED'),
      offerData(expired, technicians[0], 'PENDING', new Date('2026-11-21T12:00:00Z')),
      offerData(rejected, technicians[0], 'REJECTED'), offerData(released, technicians[0], 'RELEASED')];
    const requestIds = requests.map(row => row.id), offerIds = offers.map(row => row.id), userIds = users.map(row => row.id);
    const technicianIds = technicians.map(row => row.id);
    const techActor = index => ({ id: technicians[index].userId, role: 'TECHNICIAN' });
    try {
      await writer.$transaction(async tx => {
        await tx.neighborhood.create({ data: neighborhood });
        await tx.user.createMany({ data: users });
        await tx.technician.createMany({ data: technicians });
        await tx.serviceRequest.createMany({ data: requests });
        await tx.serviceOffer.createMany({ data: offers });
      });
      const before = await fingerprint();
      const writesBeforeGets = writeCount;
      const own = await read('/solicitudes/mias', { actor: clients[0] });
      assert.deepEqual(own.map(row => row.id).sort(), requests.filter(row => row.clientId === clients[0].id).map(row => row.id).sort());
      assert.deepEqual(await read('/solicitudes/mias', { actor: clients[2] }), []);
      for (const row of own) assert.equal(Object.hasOwn(row, 'technicianPhone'), false);
      for (const request of [pending, accepted, inProgress, completed, cancelled]) {
        const owner = request.clientId === clients[0].id ? clients[0] : clients[1];
        const clientDetail = await read(`/solicitudes/${request.id}`, { actor: owner });
        assert.equal(Object.hasOwn(clientDetail, 'address'), false);
        assert.equal(Object.hasOwn(clientDetail, 'clientPhone'), false);
        assert.equal(Object.hasOwn(clientDetail, 'technicianPhone'), request.status !== 'PENDING');
        const index = request === accepted ? 1 : request === inProgress ? 2 : 0;
        const detail = await read(`/solicitudes/${request.id}`, { actor: techActor(index) });
        const active = ['ACCEPTED', 'IN_PROGRESS'].includes(request.status);
        assert.equal(Object.hasOwn(detail, 'address'), active);
        assert.equal(Object.hasOwn(detail, 'clientPhone'), active);
        assert.equal(Object.hasOwn(detail, 'technicianPhone'), false);
        if (active) {
          assert.equal(detail.address.floor, null);
          assert.equal(detail.clientPhone, '+5491123456789');
        }
      }
      const notFound = await read(`/solicitudes/${randomUUID()}`, { actor: clients[0] }, 404);
      assert.deepEqual(await read(`/solicitudes/${pending.id}`, { actor: clients[1] }, 404), notFound);
      for (const request of [expired, rejected, released]) {
        assert.deepEqual(await read(`/solicitudes/${request.id}`, { actor: techActor(0) }, 404), notFound);
      }
      assert.equal(await fingerprint(), before);
      assert.equal(writeCount, writesBeforeGets, 'Los GET propios y detalle no deben emitir escrituras');
    } finally {
      await writer.$transaction(async tx => {
        await tx.serviceOffer.deleteMany({ where: { id: { in: offerIds } } });
        await tx.serviceRequest.deleteMany({ where: { id: { in: requestIds } } });
        await tx.technician.deleteMany({ where: { id: { in: technicianIds } } });
        await tx.user.deleteMany({ where: { id: { in: userIds } } });
        await tx.neighborhood.deleteMany({ where: { id: neighborhood.id } });
      });
      assert.equal(await observer.serviceOffer.count({ where: { id: { in: offerIds } } }), 0);
      assert.equal(await observer.serviceRequest.count({ where: { id: { in: requestIds } } }), 0);
      assert.equal(await observer.technician.count({ where: { id: { in: technicianIds } } }), 0);
      assert.equal(await observer.user.count({ where: { id: { in: userIds } } }), 0);
      assert.equal(await observer.neighborhood.count({ where: { id: neighborhood.id } }), 0);
    }
  });

  await caseTest('autenticación, RBAC, validación y ausencia de escrituras en GET', async () => {
    const before = await fingerprint();
    const path = `/tecnicos?category=GAS&neighborhoodId=${neighborhoods[0].id}`;
    for (const endpoint of [path, '/solicitudes/mias', `/solicitudes/${pending.id}`]) {
      await read(endpoint, { token: null }, 401);
      await read(endpoint, { token: 'invalid' }, 401);
      const token = jwt.sign({ userId: clients[0].id, role: 'CLIENT' }, secret, { algorithm: 'HS256', expiresIn: -1 });
      await read(endpoint, { token }, 401);
      await read(endpoint, { actor: suspendedClient }, 403);
      await read(endpoint, { actor: admin }, 403);
    }
    await read(path, { actor: techActor(0) }, 403);
    await read('/solicitudes/mias', { actor: techActor(0) }, 403);
    for (const index of [1, 2]) await read(`/solicitudes/${pending.id}`, { actor: techActor(index) }, 403);
    await read('/solicitudes/bad', undefined, 400);
    await read('/tecnicos?category=invalid', undefined, 400);
    assert.equal(await fingerprint(), before);
  });

  await caseTest('SQL real: límite exacto expiresAt sin persistir EXPIRED', async () => {
    const { searchEligibleTechnicians } = require('../src/services/tecnicos.service');
    const { getServiceRequestDetail } = require('../src/services/solicitudes.service');
    const client = { id: randomUUID(), role: 'CLIENT' };
    const technician = { id: randomUUID(), userId: randomUUID(), approvalStatus: 'APPROVED' };
    const neighborhood = { id: randomUUID(), name: `S5 vencimiento ${randomUUID()}`, comuna: 6 };
    const users = [client, { id: technician.userId, role: 'TECHNICIAN' }].map(user => ({
      ...user, name: `S5 vencimiento ${user.role}`, email: `s5-expiry-${user.id}@example.test`,
      phone: '+5491123456789', passwordHash: 's5-expiry-fixture', accountStatus: 'ACTIVE', isTestUser: true,
    }));
    const request = requestData({ clientId: client.id, neighborhoodId: neighborhood.id });
    const boundary = new Date('2026-11-21T12:00:00.000Z');
    const offer = offerData(request, technician, 'PENDING', boundary);
    const userIds = users.map(user => user.id);
    try {
      await writer.$transaction(async tx => {
        await tx.neighborhood.create({ data: neighborhood });
        await tx.user.createMany({ data: users });
        await tx.technician.create({ data: technician });
        await tx.technicianSpecialty.create({ data: { technicianId: technician.id, category: 'GAS', licenseNumber: 'S5-EXPIRY-FIXTURE' } });
        await tx.technicianNeighborhood.create({ data: { technicianId: technician.id, neighborhoodId: neighborhood.id } });
        await tx.serviceRequest.create({ data: request });
        await tx.serviceOffer.create({ data: offer });
      });
      const before = await fingerprint();
      const writesBeforeReads = writeCount;
      const actor = await writer.user.findUnique({ where: { id: technician.userId },
        select: { id: true, role: true, technician: { select: { id: true, approvalStatus: true } } } });
      assert.equal((await observer.serviceOffer.findUnique({ where: { id: offer.id } })).status, 'PENDING');
      for (const offset of [-1, 0, 1]) {
        const instant = new Date(boundary.getTime() + offset);
        const rows = await searchEligibleTechnicians({ category: 'GAS', neighborhoodId: neighborhood.id,
          requestId: request.id }, client.id, { prisma: writer, now: instant });
        assert.equal(rows.some(row => row.id === technician.id), offset < 0);
        const detail = () => getServiceRequestDetail(request.id, actor, { prisma: writer, now: () => instant });
        if (offset < 0) assert.equal((await detail()).id, request.id);
        else await assert.rejects(detail(), error => error.status === 404 && error.type === '/problems/not-found');
      }
      assert.equal(await fingerprint(), before);
      assert.equal(writeCount, writesBeforeReads, 'Las consultas del límite de vencimiento no deben emitir escrituras');
    } finally {
      await writer.$transaction(async tx => {
        await tx.serviceOffer.deleteMany({ where: { id: offer.id } });
        await tx.serviceRequest.deleteMany({ where: { id: request.id } });
        await tx.technicianNeighborhood.deleteMany({ where: { technicianId: technician.id, neighborhoodId: neighborhood.id } });
        await tx.technicianSpecialty.deleteMany({ where: { technicianId: technician.id, category: 'GAS' } });
        await tx.technician.deleteMany({ where: { id: technician.id } });
        await tx.user.deleteMany({ where: { id: { in: userIds } } });
        await tx.neighborhood.deleteMany({ where: { id: neighborhood.id } });
      });
      assert.equal(await observer.serviceOffer.count({ where: { id: offer.id } }), 0);
      assert.equal(await observer.serviceRequest.count({ where: { id: request.id } }), 0);
      assert.equal(await observer.technicianNeighborhood.count({ where: { technicianId: technician.id } }), 0);
      assert.equal(await observer.technicianSpecialty.count({ where: { technicianId: technician.id } }), 0);
      assert.equal(await observer.technician.count({ where: { id: technician.id } }), 0);
      assert.equal(await observer.user.count({ where: { id: { in: userIds } } }), 0);
      assert.equal(await observer.neighborhood.count({ where: { id: neighborhood.id } }), 0);
    }
  });

  await caseTest('SQL real: instrumentación activa y consultas acotadas para cardinalidades existentes', async () => {
    const before = await fingerprint();
    let start = queryCount;
    await writer.neighborhood.count();
    assert.ok(queryCount > start, 'El adapter debe emitir eventos reales de consulta');
    const measure = async (path, actor) => {
      start = queryCount;
      const rows = await read(path, { actor });
      const count = queryCount - start;
      assert.ok(count > 0);
      return { rows, count };
    };
    const empty = await measure('/solicitudes/mias', clients[2]);
    const one = await measure('/solicitudes/mias', clients[1]);
    const many = await measure('/solicitudes/mias', clients[0]);
    assert.equal(empty.rows.length, 0);
    assert.equal(one.rows.length, 1);
    assert.ok(many.rows.length > one.rows.length);
    assert.equal(one.count, many.count, 'El número de SELECT no debe crecer por cada solicitud');
    assert.ok(empty.count <= many.count);
    const path = `/tecnicos?category=GAS&neighborhoodId=${neighborhoods[0].id}`;
    const singleTechnician = await measure(`${path}&requestId=${rejected.id}`, clients[0]);
    const multipleTechnicians = await measure(`${path}&requestId=${released.id}`, clients[0]);
    assert.equal(singleTechnician.rows.length, 1);
    assert.equal(multipleTechnicians.rows.length, 2);
    assert.equal(singleTechnician.count, multipleTechnicians.count);
    assert.equal(await fingerprint(), before);
  });

  await caseTest('POST real: commit observable, relaciones, defaults y 24 horas exactas', async () => {
    const response = await send('/solicitudes', { method: 'POST', body: payload });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(response.headers.get('location'), `/api/solicitudes/${body.id}`);
    assert.deepEqual(Object.keys(body).sort(), ['createdAt', 'id', 'offer', 'status']);
    assert.deepEqual(Object.keys(body.offer).sort(), ['createdAt', 'expiresAt', 'id', 'status', 'technicianId']);
    const request = await observer.serviceRequest.findUnique({ where: { id: body.id } });
    const offer = await observer.serviceOffer.findUnique({ where: { id: body.offer.id } });
    assert.equal(request.clientId, clients[0].id);
    assert.equal(request.technicianId, null);
    assert.equal(request.status, 'PENDING');
    assert.equal(request.preferredTime, 'ANY');
    for (const key of ['floor', 'apartment', 'directions', 'acceptedAt', 'completedAt', 'cancelledAt']) assert.equal(request[key], null);
    assert.equal(offer.requestId, request.id);
    assert.equal(offer.technicianId, technicians[0].id);
    assert.equal(offer.status, 'PENDING');
    assert.equal(offer.createdAt.getTime(), request.createdAt.getTime());
    assert.equal(offer.expiresAt - offer.createdAt, 86400000);
  });

  await caseTest('POST inválido o técnico no elegible no deja escrituras', async () => {
    const before = await fingerprint();
    for (const [body, status] of [
      [{ ...payload, clientId: clients[1].id }, 400], [{ ...payload, description: 'short' }, 400],
      [{ ...payload, technicianId: randomUUID() }, 404], [{ ...payload, neighborhoodId: randomUUID() }, 404],
      ...[1, 2, 3, 6, 7].map(index => [{ ...payload, technicianId: technicians[index].id }, 409]),
      ...[4, 5].map(index => [{ ...payload, technicianId: technicians[index].id }, 409]),
    ]) await read('/solicitudes', { method: 'POST', body }, status);
    for (const actor of [admin, suspendedClient, techActor(0)]) {
      await read('/solicitudes', { method: 'POST', body: payload, actor }, 403);
    }
    assert.equal(await fingerprint(), before);
  });

  await caseTest('rollback PostgreSQL real tras fallo de aplicación o FK del adapter', async st => {
    const logger = st.mock.method(console, 'error', () => {});
    for (const mode of ['application', 'foreign-key']) {
      const before = await fingerprint();
      let createdId;
      let originalCode;
      const isolated = new Proxy(writer, { get(target, key) {
        if (key === '$transaction') return (callback, options) => target.$transaction(tx => {
          const wrapped = new Proxy(tx, { get(transaction, model) {
            if (model === 'serviceRequest') return { create: async args => {
              const row = await transaction.serviceRequest.create(args);
              createdId = row.id;
              return row;
            } };
            if (model === 'serviceOffer') return { create: async args => {
              if (mode === 'application') throw new Error('S5 controlled rollback');
              try {
                return await transaction.serviceOffer.create({ ...args, data: { ...args.data, technicianId: randomUUID() } });
              } catch (error) {
                originalCode = error.code;
                throw error;
              }
            } };
            const value = Reflect.get(transaction, model, transaction);
            return typeof value === 'function' ? value.bind(transaction) : value;
          } });
          return callback(wrapped);
        }, options);
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
      const instance = await startServer(isolated);
      try {
        const body = await read('/solicitudes', { method: 'POST', body: payload, instance }, 500);
        assert.equal(body.type, '/problems/internal-error');
        assert.match(body.traceId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
        assert.ok(createdId);
        if (mode === 'foreign-key') assert.equal(originalCode, 'P2003');
        assert.equal(await observer.serviceRequest.count({ where: { id: createdId } }), 0);
        assert.equal(await observer.serviceOffer.count({ where: { requestId: createdId } }), 0);
        assert.equal(await fingerprint(), before);
      } finally { await closeServer(instance); }
    }
    for (const call of logger.mock.calls) {
      const log = JSON.parse(call.arguments[0]);
      assert.equal(log.route, '/api/solicitudes');
      for (const value of [connectionString, payload.street, '+5491123456789', clients[0].id]) {
        assert.ok(!call.arguments[0].includes(value));
      }
    }
  });

  await caseTest('dos POST concurrentes pueden crear dos ofertas pendientes para el mismo técnico', async () => {
    const responses = await Promise.all([0, 1].map(() => send('/solicitudes', { method: 'POST', body: payload })));
    assert.ok(responses.every(response => response.status === 201));
    const bodies = await Promise.all(responses.map(response => response.json()));
    assert.notEqual(bodies[0].id, bodies[1].id);
    for (const body of bodies) {
      assert.equal(await observer.serviceRequest.count({ where: { id: body.id, status: 'PENDING', technicianId: null } }), 1);
      assert.equal(await observer.serviceOffer.count({ where: { requestId: body.id, technicianId: technicians[0].id, status: 'PENDING' } }), 1);
    }
  });

  const waitForBlock = async pid => {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const [state] = await observer.$queryRaw`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (state.waiting > 0) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('No se observó el bloqueo esperado dentro del límite');
  };
  const blockedCreation = async mode => {
    const before = await fingerprint();
    const blocker = new Client({ connectionString, application_name: 'urbanfix_s5_blocker', statement_timeout: 3000 });
    let inTransaction = false;
    let pendingResponse;
    let activeId;
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      inTransaction = true;
      if (mode === 'client-suspension') {
        await blocker.query('SELECT "id" FROM "User" WHERE "id" = $1 FOR UPDATE', [clients[0].id]);
      } else {
        await blocker.query('SELECT "id" FROM "Technician" WHERE "id" = $1 FOR UPDATE', [technicians[0].id]);
      }
      const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
      pendingResponse = send('/solicitudes', { method: 'POST', body: payload });
      await waitForBlock(pid);

      if (mode === 'emission') {
        const probe = new Client({ connectionString, application_name: 'urbanfix_s5_probe', statement_timeout: 1000 });
        await probe.connect();
        try {
          await probe.query('BEGIN');
          await probe.query("SET LOCAL lock_timeout = '150ms'");
          await assert.rejects(probe.query('UPDATE "User" SET "name" = "name" WHERE "id" = $1', [clients[0].id]),
            error => error.code === '55P03');
        } finally {
          await probe.query('ROLLBACK');
          await probe.end();
        }
      }

      if (mode === 'active-work') {
        activeId = randomUUID();
        const createdAt = new Date();
        await blocker.query('INSERT INTO "ServiceRequest" ("id", "clientId", "technicianId", "neighborhoodId", "category", ' +
          '"street", "streetNumber", "description", "status", "createdAt", "updatedAt", "acceptedAt") ' +
          'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$10)',
        [activeId, clients[0].id, technicians[0].id, neighborhoods[0].id, 'GAS', 'Trabajo controlado S5', 'S/N',
          'Trabajo activo exclusivo de integración S5.', 'ACCEPTED', createdAt]);
        await blocker.query('INSERT INTO "ServiceOffer" ("id", "requestId", "technicianId", "status", "createdAt", "expiresAt", "acceptedAt") ' +
          'VALUES ($1,$2,$3,$4,$5,$6,$5)', [randomUUID(), activeId, technicians[0].id, 'ACCEPTED', createdAt,
          new Date(createdAt.getTime() + 86400000)]);
      }
      if (mode === 'client-suspension') {
        await blocker.query('UPDATE "User" SET "accountStatus" = $1 WHERE "id" = $2', ['SUSPENDED', clients[0].id]);
      }
      const releasedAt = Date.now();
      await blocker.query('COMMIT');
      inTransaction = false;
      const response = await pendingResponse;
      const body = await response.json();
      if (mode === 'emission') {
        assert.equal(response.status, 201);
        assert.ok(Date.parse(body.offer.createdAt) >= releasedAt, 'La emisión debe calcularse después de esperar');
        assert.equal(Date.parse(body.offer.expiresAt) - Date.parse(body.offer.createdAt), 86400000);
      } else {
        assert.equal(response.status, mode === 'active-work' ? 409 : 403);
        assert.equal(body.type, mode === 'active-work' ? '/problems/technician-unavailable' : '/problems/account-suspended');
      }
    } finally {
      if (inTransaction) await blocker.query('ROLLBACK');
      await blocker.end();
      if (pendingResponse) await pendingResponse.catch(() => {});
      if (activeId) {
        await writer.$transaction(async tx => {
          await tx.serviceOffer.deleteMany({ where: { requestId: activeId } });
          await tx.serviceRequest.deleteMany({ where: { id: activeId } });
        });
      }
      if (mode === 'client-suspension') {
        await writer.user.update({ where: { id: clients[0].id }, data: { accountStatus: 'ACTIVE' } });
      }
    }
    if (mode !== 'emission') assert.equal(await fingerprint(), before, 'El POST rechazado no debe persistir registros');
  };

  await caseTest('bloqueos reales cuentas antes de técnico e instante de emisión después de la espera',
    () => blockedCreation('emission'));
  await caseTest('trabajo activo concurrente controlado obliga a revalidar disponibilidad',
    () => blockedCreation('active-work'));
  await caseTest('suspensión concurrente controlada obliga a revalidar la cuenta',
    () => blockedCreation('client-suspension'));
});


test('integración PostgreSQL S5 ofertas recibidas: contrato, aislamiento y consultas', {
  skip: process.env.URBANFIX_RUN_S5_DB_TESTS !== '1', timeout: 60000,
}, async t => {
  const { randomUUID, createHash } = require('node:crypto');
  const { readFileSync, readdirSync } = require('node:fs');
  const { join } = require('node:path');
  const { once } = require('node:events');
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  const jwt = require('jsonwebtoken');
  const { createApp } = require('../src/index');
  const { listReceivedServiceOffers } = require('../src/services/solicitudes.service');
  const connectionString = validateS5Target(process.env);
  const writer = new PrismaClient({ adapter: new PrismaPg({ connectionString }), log: [{ emit: 'event', level: 'query' }] });
  const observer = new PrismaClient({ adapter: new PrismaPg({ connectionString,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000' }) });
  let queryCount = 0;let writeCount = 0;
  writer.$on('query', event => {
    queryCount++;
    if (isWriteQuery(event.query)) writeCount++;
  });
  const tables = ['user','technician','technicianSpecialty','neighborhood','technicianNeighborhood','serviceRequest','serviceOffer'];
  const secret = randomUUID();const clientId = randomUUID();const adminId = randomUUID();
  const technicians = Array.from({ length: 6 }, (_, index) => ({ id: randomUUID(), userId: randomUUID(),
    approvalStatus: index === 3 ? 'PENDING' : index === 4 ? 'REJECTED' : 'APPROVED' }));
  const userIds = [clientId,adminId,...technicians.map(row=>row.userId)];
  const neighborhoodId = randomUUID();const requests = [];const offers = [];
  const instant = new Date();
  const fixture = (technician, offerStatus = 'PENDING', requestStatus = 'PENDING', expiresAt = new Date(instant.getTime()+3600000)) => {
    const request = { id: randomUUID(),clientId,neighborhoodId,category:'GAS',description:'Solicitud exclusiva de ofertas S5.',
      street:'Calle privada S5',streetNumber:'S/N',preferredTime:'ANY',status:requestStatus,
      technicianId: requestStatus === 'PENDING' ? null : technician.id };
    const offer = { id:randomUUID(),requestId:request.id,technicianId:technician.id,status:offerStatus,
      createdAt:new Date(expiresAt.getTime()-86400000),expiresAt,
      acceptedAt:offerStatus === 'ACCEPTED' ? instant : null,unassignedAt:null };
    requests.push(request);offers.push(offer);return {request,offer};
  };
  const first = fixture(technicians[0]);const second = fixture(technicians[0]);const other = fixture(technicians[1]);
  for(const status of ['ACCEPTED','REJECTED','EXPIRED','RELEASED','CANCELLED']) fixture(technicians[0],status);
  for(const [status,index] of [['ACCEPTED',0],['IN_PROGRESS',1],['COMPLETED',0],['CANCELLED',0]]) fixture(technicians[index],'PENDING',status);
  const expired = fixture(technicians[0],'PENDING','PENDING',new Date(instant.getTime()-3600000));
  const fingerprint = async () => observer.$transaction(async tx => {
    const rows = await Promise.all(tables.map(async model => {
      const orderBy = model === 'technicianSpecialty' ? [{technicianId:'asc'},{category:'asc'}]
        : model === 'technicianNeighborhood' ? [{technicianId:'asc'},{neighborhoodId:'asc'}] : {id:'asc'};
      return [model,await tx[model].findMany({orderBy})];
    }));
    return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  },{isolationLevel:'RepeatableRead'});
  let server;let fixturesCommitted = false;
  const caseTest = (name, action) => t.test(name, async () => {
    try { await action(); } catch { throw new Error('Falló integración de ofertas S5: ' + name); }
  });
  try {
    const [identity] = await observer.$queryRaw`SELECT current_database() AS database, current_user AS username,
      current_schema() AS schema, current_setting('transaction_read_only') AS read_only`;
    assert.deepEqual(identity,{database:S5_DATABASE,username:S5_USER,schema:'public',read_only:'on'});
    const [role] = await observer.$queryRaw`SELECT rolsuper,rolcreatedb,rolcreaterole,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
    assert.deepEqual(role,{rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolbypassrls:false});
    const directory = join(__dirname,'../prisma/migrations');
    const expected = readdirSync(directory,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>({
      name:entry.name,checksum:createHash('sha256').update(readFileSync(join(directory,entry.name,'migration.sql'))).digest('hex'),
    })).sort((a,b)=>a.name.localeCompare(b.name));
    const migrations = await observer.$queryRaw`SELECT migration_name,checksum,finished_at,rolled_back_at,applied_steps_count
      FROM "_prisma_migrations" ORDER BY migration_name`;
    assert.deepEqual(migrations.map(row=>({name:row.migration_name,checksum:row.checksum})),expected);
    assert.ok(migrations.every(row=>row.finished_at && !row.rolled_back_at && row.applied_steps_count>0));
    for(const model of tables) assert.equal(await observer[model].count(),0,'Destino de integración no vacío');
    await writer.$transaction(async tx => {
      await tx.neighborhood.create({data:{id:neighborhoodId,name:'Barrio exclusivo de ofertas S5',comuna:6}});
      await tx.user.createMany({data:[{id:clientId,role:'CLIENT'},{id:adminId,role:'ADMIN'},
        ...technicians.map(row=>({id:row.userId,role:'TECHNICIAN'}))].map(user=>({ ...user,
        name:'Fixture ofertas S5',email:'s5-offers-'+user.id+'@example.test',passwordHash:'fixture-only',
        phone:user.role==='ADMIN'?null:'+5491123456789',isTestUser:true,
        accountStatus:user.id===technicians[5].userId?'SUSPENDED':'ACTIVE',
      }))});
      await tx.technician.createMany({data:technicians});
      await tx.technicianSpecialty.createMany({data:technicians.map(row=>({technicianId:row.id,category:'GAS',licenseNumber:'S5-FIXTURE'}))});
      await tx.technicianNeighborhood.createMany({data:technicians.map(row=>({technicianId:row.id,neighborhoodId}))});
      await tx.serviceRequest.createMany({data:requests});await tx.serviceOffer.createMany({data:offers});
    });
    fixturesCommitted = true;
    server = createApp({prisma:writer,jwtSecret:secret}).listen(0,'127.0.0.1');await once(server,'listening');
    const read = async ({userId=technicians[0].userId,role='TECHNICIAN',token}={}) => {
      const bearer = token === undefined ? jwt.sign({userId,role},secret,{algorithm:'HS256',expiresIn:3600}) : token;
      return fetch('http://127.0.0.1:'+server.address().port+'/api/solicitudes',{
        signal:AbortSignal.timeout(10000),headers:bearer===null?{}:{Authorization:'Bearer '+bearer},
      });
    };
    const before = await fingerprint();
    const writesBeforeGets = writeCount;
    await caseTest('HTTP real: destinatario, estados, privacidad y técnico con trabajo activo',async () => {
      const response = await read();assert.equal(response.status,200);const rows = await response.json();
      assert.deepEqual(rows.map(row=>row.id).sort(),[first.request.id,second.request.id].sort());
      for(const row of rows) {
        const expectedOffer = offers.find(offer=>offer.requestId===row.id);
        assert.deepEqual(row,{id:row.id,category:'GAS',description:'Solicitud exclusiva de ofertas S5.',neighborhoodId,
          neighborhoodName:'Barrio exclusivo de ofertas S5',preferredTime:'ANY',status:'PENDING',offer:{
            id:expectedOffer.id,status:'PENDING',createdAt:expectedOffer.createdAt.toISOString(),expiresAt:expectedOffer.expiresAt.toISOString(),
          }});
      }
      const separate = await read({userId:technicians[1].userId});assert.equal(separate.status,200);
      assert.deepEqual((await separate.json()).map(row=>row.id),[other.request.id]);
    });
    await caseTest('HTTP real: autenticación, RBAC y aprobación',async () => {
      const cases = [[{token:null},401,'authentication-required'],[{token:'invalid'},401,'invalid-token'],
        [{token:jwt.sign({userId:technicians[0].userId,role:'TECHNICIAN'},secret,{expiresIn:-1})},401,'token-expired'],
        [{userId:clientId,role:'CLIENT'},403,'forbidden'],[{userId:adminId,role:'ADMIN'},403,'forbidden'],
        ...[3,4].map(index=>[{userId:technicians[index].userId},403,'technician-not-approved']),
        [{userId:technicians[5].userId},403,'account-suspended']];
      for(const [options,status,type] of cases) {
        const response=await read(options);assert.equal(response.status,status);
        assert.match(response.headers.get('content-type'),/^application\/problem\+json/);
        assert.equal((await response.json()).type,'/problems/'+type);
      }
    });
    await caseTest('SQL real: expiresAt -1ms, exacto y +1ms sin actualizar ofertas',async () => {
      const actor={id:technicians[0].userId,role:'TECHNICIAN',technician:technicians[0]};
      for(const offset of [-1,0,1]) {
        const rows=await listReceivedServiceOffers(actor,{prisma:writer,now:()=>new Date(expired.offer.expiresAt.getTime()+offset)});
        assert.equal(rows.some(row=>row.id===expired.request.id),offset<0);
      }
    });
    await caseTest('SQL real: cero, una y varias ofertas con consultas acotadas',async () => {
      const counts = [];
      for(const [index,length] of [[2,0],[1,1],[0,2]]) {
        const start=queryCount;const response=await read({userId:technicians[index].userId});
        assert.equal(response.status,200);assert.equal((await response.json()).length,length);
        const count=queryCount-start;assert.ok(count>0,'Falta instrumentación real');counts.push(count);
      }
      assert.equal(counts[1],counts[2],'Consultas deben ser constantes para resultados no vacíos');
      assert.ok(counts[0]<=counts[1]);
    });
    await caseTest('conexión independiente confirma ausencia de escrituras en GET',async () => {
      assert.equal(await fingerprint(),before);
      assert.equal(writeCount,writesBeforeGets,'GET no debe emitir sentencias de escritura');
    });
  } catch {
    throw new Error('Falló integración S5 de ofertas recibidas; revisar sin imprimir datos ni errores originales.');
  } finally {
    try {
      if(server) await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
      if(fixturesCommitted) {
        await writer.$transaction(async tx=>{
          await tx.serviceOffer.deleteMany({where:{id:{in:offers.map(row=>row.id)}}});
          await tx.serviceRequest.deleteMany({where:{id:{in:requests.map(row=>row.id)}}});
          await tx.technicianNeighborhood.deleteMany({where:{technicianId:{in:technicians.map(row=>row.id)}}});
          await tx.technicianSpecialty.deleteMany({where:{technicianId:{in:technicians.map(row=>row.id)}}});
          await tx.technician.deleteMany({where:{id:{in:technicians.map(row=>row.id)}}});
          await tx.user.deleteMany({where:{id:{in:userIds}}});
          await tx.neighborhood.deleteMany({where:{id:neighborhoodId}});
        });
        for(const model of tables) assert.equal(await observer[model].count(),0,'Quedaron fixtures de ofertas S5');
      }
    } catch { throw new Error('Limpieza de ofertas S5 pendiente; no resetear ni borrar recursos existentes.'); }
    finally { await Promise.allSettled([writer.$disconnect(),observer.$disconnect()]); }
  }
});
