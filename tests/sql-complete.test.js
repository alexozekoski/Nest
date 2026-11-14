/*
 * SQL autocompletion tests (src/shared/sqlComplete.ts, compiled with the main process).
 * Usage: node sql-complete.test.js <compiled-dir>
 */
const path = require('path');
const assert = require('assert/strict');

const { completeSql, quoteIdentifier, tablesInStatement, tableKey } = require(path.join(path.resolve(process.argv[2]), 'src/shared/sqlComplete.js'));

const INFO = {
  dialect: 'postgres',
  defaultSchema: 'public',
  schemas: ['public', 'sales'],
  tables: [
    { schema: 'public', name: 'users', type: 'table' },
    { schema: 'public', name: 'user_roles', type: 'table' },
    { schema: 'public', name: 'active_users', type: 'view' },
    { schema: 'sales', name: 'orders', type: 'table' },
    { schema: 'public', name: 'Audit Log', type: 'table' },
  ],
  columns: {
    [tableKey('public', 'users')]: [{ name: 'id', type: 'integer' }, { name: 'email', type: 'text' }, { name: 'created_at', type: 'timestamp' }],
    [tableKey('sales', 'orders')]: [{ name: 'id', type: 'integer' }, { name: 'user_id', type: 'integer' }, { name: 'total', type: 'numeric' }],
  },
};

/** Runs completion with the caret at "|" in `sql`. */
function at(sql, info = INFO, explicit = false) {
  const cursor = sql.indexOf('|');
  return completeSql(sql.replace('|', ''), cursor, info, explicit);
}
const labels = (result) => result.items.map((i) => i.label);

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 4).join(' | ')]);
  }
}

test('after FROM, tables come first and the word range is the typed prefix', () => {
  const r = at('SELECT * FROM us|');
  assert.deepEqual(labels(r).slice(0, 2), ['user_roles', 'users']);
  assert.equal(r.from, 'SELECT * FROM '.length);
  assert.equal(r.to, 'SELECT * FROM us'.length);
  assert.ok(!labels(r).includes('active_users'), 'while typing, only prefix matches');
  assert.ok(labels(at('SELECT * FROM us|', INFO, true)).includes('active_users'), 'Ctrl+Space also shows matches inside names');
});

test('the whole word around the caret is replaced', () => {
  const r = at('SELECT * FROM us|ers WHERE 1');
  assert.equal(r.to, 'SELECT * FROM users'.length);
});

test('tables of other schemas are inserted qualified; special names are quoted', () => {
  const orders = at('SELECT * FROM ord|').items.find((i) => i.label === 'orders');
  assert.equal(orders.insertText, 'sales.orders');
  assert.equal(orders.detail, 'sales');
  const audit = at('SELECT * FROM aud|').items.find((i) => i.label === 'Audit Log');
  assert.equal(audit.insertText, '"Audit Log"');
});

test('after WHERE, columns of the statement tables come first (with aliases and JOINs)', () => {
  const r = at('SELECT * FROM users u JOIN sales.orders o ON o.user_id = u.id WHERE cr|');
  assert.equal(r.items[0].label, 'created_at');
  assert.equal(r.items[0].kind, 'column');
  const r2 = at('SELECT * FROM users WHERE |', INFO, true);
  assert.deepEqual(r2.items.slice(0, 3).map((i) => i.label), ['created_at', 'email', 'id']);
});

test('alias. and table. list that table columns', () => {
  const r = at('SELECT o.| FROM sales.orders AS o');
  assert.deepEqual(labels(r), ['id', 'total', 'user_id']);
  assert.equal(r.from, 'SELECT o.'.length);
  const r2 = at('SELECT users.em| FROM users');
  assert.deepEqual(labels(r2), ['email']);
});

test('schema. lists the tables of that schema', () => {
  assert.deepEqual(labels(at('SELECT * FROM sales.|')), ['orders']);
});

test('columns not loaded yet are reported so the editor can fetch them', () => {
  const r = at('SELECT * FROM user_roles WHERE |', INFO, true);
  assert.deepEqual(r.missingColumns.map((t) => t.name), ['user_roles']);
});

test('keywords follow the typed case; functions put the caret inside ()', () => {
  const r = at('sel|');
  assert.equal(r.items[0].label, 'SELECT');
  assert.equal(r.items[0].insertText, 'select');
  assert.equal(at('SEL|').items[0].insertText, 'SELECT');
  const count = at('SELECT COU|').items.find((i) => i.kind === 'function');
  assert.equal(count.insertText, 'COUNT()');
  assert.equal(at('select cou|').items.find((i) => i.kind === 'function').insertText, 'count()');
  assert.equal(count.caretOffset, 1);
  assert.ok(labels(at('SELECT * FROM users WHERE email il|')).includes('ILIKE'), 'dialect keywords');
});

test('nothing inside strings or comments, after numbers, or without a word', () => {
  assert.equal(at("SELECT * FROM users WHERE email = 'us|"), null);
  assert.equal(at('-- us|'), null);
  assert.equal(at('SELECT /* us| */'), null);
  assert.equal(at('SELECT 12|'), null);
  assert.equal(at('SELECT |'), null);
  assert.ok(at('SELECT |', INFO, true).items.length > 0, 'Ctrl+Space shows everything');
});

test('only the statement at the caret is considered', () => {
  const r = at('SELECT * FROM sales.orders; SELECT * FROM users WHERE |', INFO, true);
  assert.ok(labels(r).includes('email'));
  assert.ok(!r.items.some((i) => i.label === 'total'));
  const r2 = at("SELECT ';' FROM users WHERE em|");
  assert.equal(r2.items[0].label, 'email', 'a ; inside a string does not split the statement');
});

test('a complete word shows no popup, so Enter makes a new line', () => {
  assert.deepEqual(at('SELECT * FROM users|').items, []);
  assert.deepEqual(at('SELECT|').items, []);
  assert.deepEqual(at('SELECT * FROM users WHERE id|').items, []);
  assert.ok(at('SELECT * FROM users|', INFO, true).items.length > 0, 'Ctrl+Space still lists the others');
});

test('FROM lists and aliases are recognized; keywords are not aliases', () => {
  const found = tablesInStatement('SELECT * FROM users u, sales.orders WHERE x', INFO);
  assert.deepEqual(found.map((f) => [f.table.name, f.alias]), [['users', 'u'], ['orders', undefined]]);
  const found2 = tablesInStatement('UPDATE users SET email = 1', INFO);
  assert.deepEqual(found2.map((f) => [f.table.name, f.alias]), [['users', undefined]]);
});

test('identifier quoting per dialect', () => {
  assert.equal(quoteIdentifier('users', 'postgres'), 'users');
  assert.equal(quoteIdentifier('Users', 'postgres'), '"Users"');
  assert.equal(quoteIdentifier('Users', 'mysql'), 'Users');
  assert.equal(quoteIdentifier('order', 'mysql'), '`order`');
  assert.equal(quoteIdentifier('my table', 'sqlite'), '"my table"');
});

test('SQLite: no schema qualification', () => {
  const info = { dialect: 'sqlite', defaultSchema: 'main', schemas: ['main'], tables: [{ schema: 'main', name: 'notes', type: 'table' }], columns: {} };
  const r = at('SELECT * FROM no|', info);
  assert.equal(r.items[0].insertText, 'notes');
  assert.ok(labels(at('PRA|', info)).includes('PRAGMA'));
});

for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
