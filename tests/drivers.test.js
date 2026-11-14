/*
 * PostgreSQL / MySQL driver tests with fake `pg` and `mysql2/promise` modules.
 * They check how each driver turns the library's result shapes into Nest results,
 * and how transactions and sessions are handled. No database server is needed.
 * Usage: node drivers.test.js <compiled-dir>
 */
const Module = require('module');
const path = require('path');
const assert = require('assert/strict');

const compiled = path.resolve(process.argv[2]);
const log = [];

/* ------------------------------- Fake pg ---------------------------------- */
let pgReply = () => ({ command: 'SELECT', rowCount: 0, fields: [], rows: [] });
class FakePgClient {
  constructor() { this.released = false; this.listeners = {}; }
  async query(config) {
    const text = typeof config === 'string' ? config : config.text;
    log.push(['pg', text, config.values, config.rowMode]);
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { command: text, rowCount: null, fields: [], rows: [] };
    return pgReply(text, config.values);
  }
  on(event, fn) { this.listeners[event] = fn; return this; }
  release(destroy) { this.released = true; log.push(['pg-release', Boolean(destroy)]); }
}
class FakePool {
  constructor(config) { this.config = config; FakePool.last = this; this.handlers = {}; }
  on(event, fn) { this.handlers[event] = fn; return this; }
  async connect() { return new FakePgClient(); }
  async query(config) { return new FakePgClient().query(config); }
  async end() { log.push(['pg-end']); }
}
const fakePg = { Pool: FakePool, types: { setTypeParser: (oid) => log.push(['typeParser', oid]) } };

/* ----------------------------- Fake mysql2 -------------------------------- */
let myReply = () => [[], []];
class FakeMyConnection {
  async query(options, values) { log.push(['my', options.sql, values, options.rowsAsArray]); return myReply(options.sql, values); }
  async beginTransaction() { log.push(['my', 'BEGIN']); }
  async commit() { log.push(['my', 'COMMIT']); }
  async rollback() { log.push(['my', 'ROLLBACK']); }
  async ping() {}
  release() { log.push(['my-release']); }
}
const fakeMysql = {
  createPool: (config) => {
    fakeMysql.lastConfig = config;
    return { query: (o, v) => new FakeMyConnection().query(o, v), getConnection: async () => new FakeMyConnection(), end: async () => log.push(['my-end']) };
  },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'pg') return fakePg;
  if (request === 'mysql2/promise') return fakeMysql;
  return originalLoad.apply(this, arguments);
};

const { PostgresDriver } = require(path.join(compiled, 'electron/database/drivers/PostgresDriver.js'));
const registeredParsers = log.filter((l) => l[0] === 'typeParser').map((l) => l[1]);
const { MysqlDriver } = require(path.join(compiled, 'electron/database/drivers/MysqlDriver.js'));

const results = [];
async function test(name, fn) {
  log.length = 0;
  try { await fn(); results.push(['PASS', name]); }
  catch (error) { results.push(['FAIL', name, error.message.split('\n').slice(0, 6).join(' | ')]); }
}
const config = (type) => ({ id: 'x', name: 'x', type, host: 'db', port: 0, user: 'u', password: 'p', database: 'd', ssl: true, createdAt: '', updatedAt: '' });

(async () => {
  /* ------------------------------ PostgreSQL ------------------------------ */
  await test('pg: date/time types are kept as strings (type parsers registered)', async () => {
    assert.deepEqual(registeredParsers.sort((a, b) => a - b), [1082, 1083, 1114, 1184, 1266]);
  });

  await test('pg: connect options and version', async () => {
    pgReply = () => ({ command: 'SELECT', rowCount: 1, fields: [{ name: 'version' }], rows: [['PostgreSQL 16.2 on x86_64-pc-linux-gnu, compiled by gcc']] });
    const d = new PostgresDriver(config('postgres'));
    assert.equal(await d.connect(), 'PostgreSQL 16.2 on x86_64-pc-linux-gnu');
    const c = FakePool.last.config;
    assert.equal(c.port, 5432, 'default port when 0');
    assert.deepEqual(c.ssl, { rejectUnauthorized: false });
    assert.equal(typeof FakePool.last.handlers.error, 'function', 'pool error handler installed');
  });

  await test('pg: multi-statement script returns one result per statement', async () => {
    const d = new PostgresDriver(config('postgres'));
    pgReply = () => ({ command: 'SELECT', rowCount: 1, fields: [{ name: 'version' }], rows: [['PostgreSQL 16']] });
    await d.connect();
    pgReply = () => [
      { command: 'INSERT', rowCount: 2, fields: [], rows: [] },
      { command: 'SELECT', rowCount: 2, fields: [{ name: 'id' }, { name: 'id' }], rows: [[1, 2], [3, 4]] },
      { command: 'CREATE', rowCount: null, fields: [], rows: [] },
    ];
    const res = await d.executeScript('INSERT ...; SELECT ...; CREATE TABLE t (a int)');
    assert.deepEqual(res.map((r) => [r.command, r.affectedRows, r.columns.length]), [['INSERT', 2, 0], ['SELECT', null, 2], ['CREATE', null, 0]]);
    assert.deepEqual(res[1].columns, ['id', 'id'], 'duplicate column names kept');
    // script runs without bound values (simple protocol)
    const scriptCall = log.find((l) => l[0] === 'pg' && l[1].startsWith('INSERT'));
    assert.equal(scriptCall[2], undefined);
    assert.equal(scriptCall[3], 'array');
  });

  await test('pg: single result and truncation', async () => {
    const d = new PostgresDriver(config('postgres'));
    pgReply = () => ({ command: 'SELECT', rowCount: 1, fields: [{ name: 'v' }], rows: [['PostgreSQL 16']] });
    await d.connect();
    const many = Array.from({ length: 6001 }, (_, i) => [i]);
    pgReply = () => ({ command: 'SELECT', rowCount: 6001, fields: [{ name: 'n' }], rows: many });
    const [res] = await d.executeScript('SELECT n');
    assert.equal(res.rows.length, 5000);
    assert.equal(res.truncated, true);
  });

  await test('pg: transaction commits / rolls back and releases the client', async () => {
    const d = new PostgresDriver(config('postgres'));
    pgReply = () => ({ command: 'SELECT', rowCount: 1, fields: [{ name: 'v' }], rows: [['PostgreSQL 16']] });
    await d.connect();
    log.length = 0;
    pgReply = (text) => ({ command: text.split(' ')[0], rowCount: 1, fields: [], rows: [] });
    await d.applyChanges({ schema: 'public', table: 't' }, { inserts: [{ a: { nested: true } }], updates: [{ key: { id: 1 }, values: { b: new Uint8Array([1]) } }], deletes: [] });
    const statements = log.filter((l) => l[0] === 'pg').map((l) => l[1]);
    assert.deepEqual(statements, ['BEGIN', 'UPDATE "public"."t" SET "b" = $1 WHERE "id" = $2', 'INSERT INTO "public"."t" ("a") VALUES ($1)', 'COMMIT']);
    const insert = log.find((l) => l[1].startsWith('INSERT'));
    assert.equal(insert[2][0], '{"nested":true}', 'objects sent as JSON text');
    const update = log.find((l) => l[1].startsWith('UPDATE'));
    assert.ok(Buffer.isBuffer(update[2][0]), 'Uint8Array converted to Buffer');
    assert.ok(log.some((l) => l[0] === 'pg-release'));

    log.length = 0;
    pgReply = () => ({ command: 'DELETE', rowCount: 0, fields: [], rows: [] });
    await assert.rejects(d.applyChanges({ schema: 'public', table: 't' }, { inserts: [], updates: [], deletes: [{ id: 9 }] }), /no longer matches/);
    assert.deepEqual(log.filter((l) => l[0] === 'pg').map((l) => l[1]).slice(-1), ['ROLLBACK']);
    assert.ok(log.some((l) => l[0] === 'pg-release'));
  });

  await test('pg: listColumns mapping', async () => {
    const d = new PostgresDriver(config('postgres'));
    pgReply = () => ({ command: 'SELECT', rowCount: 1, fields: [{ name: 'v' }], rows: [['PostgreSQL 16']] });
    await d.connect();
    pgReply = () => ({ command: 'SELECT', rowCount: 2, fields: [1, 2, 3, 4, 5, 6].map((n) => ({ name: 'c' + n })),
      rows: [['id', 'integer', false, "nextval('t_id_seq'::regclass)", true, ''], ['tags', 'text[]', true, null, false, 'identity']] });
    const cols = await d.listColumns({ schema: 'public', table: 't' });
    assert.deepEqual(cols, [
      { name: 'id', type: 'integer', nullable: false, defaultValue: "nextval('t_id_seq'::regclass)", primaryKey: true, extra: undefined },
      { name: 'tags', type: 'text[]', nullable: true, defaultValue: null, primaryKey: false, extra: 'identity' },
    ]);
  });

  await test('pg: table list with estimated rows and sizes', async () => {
    const d = new PostgresDriver(config('postgres'));
    pgReply = () => ({ command: 'SELECT', rowCount: 1, fields: [{ name: 'v' }], rows: [['PostgreSQL 16']] });
    await d.connect();
    pgReply = () => ({ command: 'SELECT', rowCount: 3, fields: [1, 2, 3, 4].map((n) => ({ name: 'c' + n })),
      rows: [['orders', 'table', '125000', '41943040'], ['fresh', 'table', null, '8192'], ['v_orders', 'view', null, null]] });
    const tables = await d.listTables('public');
    assert.deepEqual(tables, [
      { name: 'orders', type: 'table', rowCount: 125000, rowCountExact: false, sizeBytes: 41943040 },
      { name: 'fresh', type: 'table', rowCount: null, rowCountExact: false, sizeBytes: 8192 },
      { name: 'v_orders', type: 'view', rowCount: null, rowCountExact: false, sizeBytes: null },
    ]);
    assert.match(log.find((l) => l[0] === 'pg' && /reltuples/.test(l[1]))[1], /pg_total_relation_size/);
  });

  await test('pg: failed connect closes the pool', async () => {
    pgReply = () => { throw new Error('password authentication failed for user "u"'); };
    const d = new PostgresDriver(config('postgres'));
    await assert.rejects(d.connect(), /password authentication failed/);
    assert.ok(log.some((l) => l[0] === 'pg-end'));
  });

  /* -------------------------------- MySQL --------------------------------- */
  const fields = (...names) => names.map((name) => ({ name }));

  await test('mysql: connect options and MariaDB detection', async () => {
    myReply = () => [[['10.11.6-MariaDB-0+deb12u1']], fields('VERSION()')];
    const d = new MysqlDriver(config('mysql'));
    assert.equal(await d.connect(), 'MariaDB 10.11.6-MariaDB-0+deb12u1');
    const c = fakeMysql.lastConfig;
    assert.equal(c.port, 3306);
    assert.equal(c.multipleStatements, true);
    assert.equal(c.dateStrings, true);
    assert.equal(c.bigNumberStrings, true);
  });

  const connectedMysql = async () => {
    myReply = () => [[['8.0.36']], fields('VERSION()')];
    const d = new MysqlDriver(config('mysql'));
    await d.connect();
    return d;
  };

  await test('mysql: single SELECT', async () => {
    const d = await connectedMysql();
    myReply = () => [[[1, 'a'], [2, 'b']], fields('id', 'name')];
    const res = await d.executeScript('SELECT id, name FROM t');
    assert.equal(res.length, 1);
    assert.deepEqual(res[0].columns, ['id', 'name']);
    assert.equal(res[0].rows.length, 2);
    assert.equal(res[0].command, 'SELECT');
  });

  await test('mysql: single SELECT with no rows', async () => {
    const d = await connectedMysql();
    myReply = () => [[], fields('id')];
    const res = await d.executeScript('SELECT id FROM t WHERE 0');
    assert.equal(res.length, 1);
    assert.deepEqual(res[0].columns, ['id']);
    assert.equal(res[0].rows.length, 0);
  });

  await test('mysql: single UPDATE', async () => {
    const d = await connectedMysql();
    myReply = () => [{ affectedRows: 3, insertId: 0 }, undefined];
    const res = await d.executeScript('UPDATE t SET a = 1');
    assert.deepEqual(res.map((r) => [r.command, r.affectedRows, r.columns.length]), [['UPDATE', 3, 0]]);
  });

  await test('mysql: multi-statement script (DML + SELECT + DDL)', async () => {
    const d = await connectedMysql();
    myReply = () => [[{ affectedRows: 1 }, [[1], [2]], { affectedRows: 0 }], [undefined, fields('id'), undefined]];
    const res = await d.executeScript('INSERT ...; SELECT id FROM t; CREATE TABLE x (a int)');
    assert.deepEqual(res.map((r) => [r.command, r.affectedRows, r.rows.length]), [['OK', 1, 0], ['SELECT', null, 2], ['OK', 0, 0]]);
  });

  await test('mysql: multi-statement script of two SELECTs', async () => {
    const d = await connectedMysql();
    myReply = () => [[[[1]], [['x'], ['y']]], [fields('a'), fields('b')]];
    const res = await d.executeScript('SELECT 1 AS a; SELECT b FROM t');
    assert.equal(res.length, 2);
    assert.deepEqual(res[1].columns, ['b']);
    assert.equal(res[1].rows.length, 2);
  });

  await test('mysql: multi-statement script with only DML (fields array of undefined)', async () => {
    const d = await connectedMysql();
    myReply = () => [[{ affectedRows: 1 }, { affectedRows: 2 }], [undefined, undefined]];
    const res = await d.executeScript('UPDATE a ...; UPDATE b ...');
    assert.deepEqual(res.map((r) => r.affectedRows), [1, 2]);
  });

  await test('mysql: stored procedure CALL (rows + OK packet)', async () => {
    const d = await connectedMysql();
    myReply = () => [[[[1, 'a']], { affectedRows: 0 }], [fields('id', 'name'), undefined]];
    const res = await d.executeScript('CALL list_items()');
    assert.equal(res.length, 2);
    assert.deepEqual(res[0].columns, ['id', 'name']);
  });

  await test('mysql: transaction with JSON objects and rollback on error', async () => {
    const d = await connectedMysql();
    log.length = 0;
    myReply = () => [{ affectedRows: 1 }, undefined];
    await d.applyChanges({ schema: 'shop', table: 'items' }, { inserts: [{ meta: { a: 1 } }, {}], updates: [], deletes: [] });
    const sql = log.filter((l) => l[0] === 'my').map((l) => l[1]);
    assert.deepEqual(sql, ['BEGIN', 'INSERT INTO `shop`.`items` (`meta`) VALUES (?)', 'INSERT INTO `shop`.`items` () VALUES ()', 'COMMIT']);
    assert.equal(log.find((l) => l[1].includes('(`meta`)'))[2][0], '{"a":1}', 'object sent as JSON text');

    log.length = 0;
    myReply = () => [{ affectedRows: 2 }, undefined];
    await assert.rejects(d.applyChanges({ schema: 'shop', table: 'items' }, { inserts: [], updates: [{ key: { a: 1 }, values: { b: 2 } }], deletes: [] }), /would affect 2 rows/);
    assert.ok(log.some((l) => l[1] === 'ROLLBACK'));
    assert.ok(log.some((l) => l[0] === 'my-release'));
  });

  await test('mysql: system schemas hidden unless configured', async () => {
    const d = await connectedMysql();
    myReply = () => [[['information_schema'], ['mysql'], ['performance_schema'], ['shop'], ['sys']], fields('SCHEMA_NAME')];
    assert.deepEqual(await d.listSchemas(), ['shop']);
    const d2 = new MysqlDriver({ ...config('mysql'), database: 'mysql' });
    myReply = () => [[['8.0']], fields('v')];
    await d2.connect();
    myReply = () => [[['mysql'], ['shop']], fields('SCHEMA_NAME')];
    assert.deepEqual(await d2.listSchemas(), ['mysql', 'shop']);
  });

  await test('mysql: table list with rows and sizes (exact for MyISAM)', async () => {
    const d = await connectedMysql();
    myReply = () => [[['items', 'BASE TABLE', '1500', '163840', 'InnoDB'], ['logs', 'BASE TABLE', '42', '2048', 'MyISAM'], ['v', 'VIEW', null, null, null]], fields('a', 'b', 'c', 'd', 'e')];
    assert.deepEqual(await d.listTables('shop'), [
      { name: 'items', type: 'table', rowCount: 1500, rowCountExact: false, sizeBytes: 163840 },
      { name: 'logs', type: 'table', rowCount: 42, rowCountExact: true, sizeBytes: 2048 },
      { name: 'v', type: 'view', rowCount: null, rowCountExact: false, sizeBytes: null },
    ]);
  });

  await test('mysql: listColumns mapping', async () => {
    const d = await connectedMysql();
    myReply = () => [[['id', 'int', 'NO', null, 'PRI', 'auto_increment'], ['note', 'varchar(20)', 'YES', 'x', '', '']], fields('a', 'b', 'c', 'd', 'e', 'f')];
    const cols = await d.listColumns({ schema: 'shop', table: 't' });
    assert.deepEqual(cols.map((c) => [c.name, c.nullable, c.primaryKey, c.defaultValue, c.extra]), [['id', false, true, null, 'auto_increment'], ['note', true, false, 'x', undefined]]);
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
