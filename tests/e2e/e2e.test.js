/*
 * End-to-end UI tests: drives the production build of the renderer (dist/) in headless
 * Chromium, with a stateful fake of the Electron bridge (mock.js) that records every call.
 *
 * Requirements (once):  npm install --no-save playwright && npx playwright install chromium
 * Run:                  npm run test:e2e
 */
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');
const assert = require('assert/strict');
const installMock = require('./mock.js');

const URL = pathToFileURL(path.join(__dirname, '..', '..', 'dist', 'index.html')).href;
const now = '2026-01-01T00:00:00.000Z';
const col = (name, type, extra = {}) => ({ name, type, nullable: true, defaultValue: null, primaryKey: false, ...extra });
const PG = { id: 'pg1', name: 'Local PG', type: 'postgres', host: 'localhost', port: 5432, user: 'u', database: 'app', color: '#3b82f6', createdAt: now, updatedAt: now };
const DB = {
  connections: [PG],
  tables: { public: [{ name: 'users', type: 'table' }, { name: 'logs', type: 'table' }, { name: 'active_users', type: 'view' }], sales: [{ name: 'orders', type: 'table' }] },
  columns: {
    users: [col('id', 'integer', { nullable: false, primaryKey: true }), col('name', 'text', { nullable: false }), col('email', 'text')],
    logs: [col('msg', 'text'), col('level', 'text')],
    active_users: [col('id', 'integer'), col('name', 'text'), col('email', 'text')],
  },
  tableStats: {
    users: { rowCount: 1240, rowCountExact: false, sizeBytes: 49152 },
    logs: { rowCount: 2, rowCountExact: true, sizeBytes: null },
  },
  rows: {
    users: [[1, 'Ada', 'ada@x.io'], [2, 'Alan', null], [3, 'Grace', 'grace@x.io']],
    logs: [['a', 'info'], ['b', 'warn']],
    active_users: [[1, 'Ada', 'ada@x.io']],
  },
};
const REQ = (over) => ({
  id: 'r1', name: 'List users', collectionId: 'col1', method: 'GET', url: 'https://api.test/json?page=1', params: [{ id: 'p1', key: 'page', value: '1', enabled: true }],
  headers: [], body: { mode: 'none', raw: '', form: [] }, auth: { type: 'none', token: '', username: '', password: '' },
  settings: { timeoutMs: 30000, followRedirects: true }, createdAt: now, updatedAt: now, ...over,
});
const HTTP = { requests: { collections: [{ id: 'col1', name: 'My API', createdAt: now }], requests: [REQ()] } };

let browser;
const results = [];
let pageErrors = [];

async function open(preset = {}) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 880 } });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.addInitScript(installMock, preset);
  await page.goto(URL);
  await page.waitForTimeout(350);
  return page;
}
const calls = (page, channel) => page.evaluate((c) => window.__calls.filter((x) => x[0] === c).map((x) => x[1]), channel);
const toasts = (page) => page.$$eval('.toast .text', (els) => els.map((e) => e.textContent));
const cell = (page, row, colIndex) => page.locator(`.data-grid .grid tbody tr:nth-child(${row}) td:nth-child(${colIndex + 2})`);
const wait = (page, ms = 150) => page.waitForTimeout(ms);

async function openTable(page, table = 'users', schema = 'public') {
  await page.keyboard.press('Control+2');
  await page.click('.node.depth-0:has-text("Local PG")');
  await page.click(`.node.depth-1:has(.label:text-is("${schema}"))`);
  await page.click(`.table-node:has(.label:text-is("${table}"))`);
  await page.waitForSelector('.data-grid .grid tbody tr');
}

async function test(name, fn) {
  pageErrors = [];
  let page;
  try {
    page = await fn();
    if (pageErrors.length) throw new Error('page errors: ' + pageErrors.join(' | '));
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 5).join(' | ')]);
    if (page) await page.screenshot({ path: path.join(os.tmpdir(), `nest-e2e-fail-${results.length}.png`) }).catch(() => {});
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

(async () => {
  browser = await chromium.launch();

  /* ================================ App ================================= */

  await test('app starts in HTTP; Ctrl+2 / Ctrl+1 switch workspaces', async () => {
    const page = await open();
    assert.match(await page.textContent('.mode.active'), /HTTP/);
    await page.keyboard.press('Control+2');
    assert.match(await page.textContent('.mode.active'), /Database/);
    await page.keyboard.press('Control+1');
    assert.match(await page.textContent('.mode.active'), /HTTP/);
    return page;
  });

  await test('About dialog shows versions; Escape closes only the top modal', async () => {
    const page = await open();
    await page.click('button[title="About Nest"]');
    await page.waitForSelector('.modal');
    assert.match(await page.textContent('.modal'), /45\.3\.1/);
    await page.keyboard.press('Escape');
    await wait(page);
    assert.equal(await page.locator('.modal').count(), 0);
    return page;
  });

  /* ============================= Connections ============================ */

  await test('new connection: engine switch changes default port, test + create + auto connect', async () => {
    const page = await open();
    await page.keyboard.press('Control+2');
    await page.click('.empty button:has-text("New connection")');
    await page.click('.engine:has-text("MySQL")');
    assert.equal(await page.inputValue('#conn-port'), '3306');
    await page.click('.engine:has-text("PostgreSQL")');
    assert.equal(await page.inputValue('#conn-port'), '5432');
    await page.fill('#conn-host', 'bad');
    await page.click('button:has-text("Test connection")');
    await page.waitForSelector('.test-result.fail');
    assert.match(await page.textContent('.test-result'), /ECONNREFUSED/);
    await page.fill('#conn-host', 'db.local');
    await page.fill('#conn-db', 'app');
    await page.fill('#conn-user', 'admin');
    await page.fill('#conn-password', 's3cret');
    await page.click('button:has-text("Test connection")');
    await page.waitForSelector('.test-result.ok');
    await page.click('.modal-footer button:has-text("Create")');
    await page.waitForSelector('.node.depth-0:has-text("db.local/app")');
    const [saved] = (await calls(page, 'connections:save'))[0];
    assert.equal(saved.name, 'db.local/app', 'suggested name used');
    assert.equal(saved.password, 's3cret');
    assert.equal(saved.filePath, undefined, 'no SQLite path for network engines');
    assert.equal((await calls(page, 'db:connect')).length, 1, 'auto connected');
    await page.waitForSelector('.node.depth-1:has-text("public")');
    return page;
  });

  await test('SQLite connection requires a file; Open… fills it', async () => {
    const page = await open();
    await page.keyboard.press('Control+2');
    await page.click('.empty button:has-text("New connection")');
    await page.click('.engine:has-text("SQLite")');
    await page.click('.modal-footer button:has-text("Create")');
    await page.waitForSelector('.test-result.fail');
    assert.match(await page.textContent('.test-result'), /Choose a database file/);
    await page.click('button:has-text("Open…")');
    await wait(page);
    assert.equal(await page.inputValue('#conn-file'), 'C:\\data\\picked.db');
    await page.click('.modal-footer button:has-text("Create")');
    await page.waitForSelector('.node.depth-0:has-text("picked.db")');
    // single schema "main" is shown flat
    assert.equal(await page.locator('.node.depth-1:has-text("main")').count(), 0);
    return page;
  });

  await test('connection failure collapses the node and shows the error', async () => {
    const page = await open({ connections: [{ ...PG, host: 'down' }] });
    await page.keyboard.press('Control+2');
    await page.click('.node.depth-0:has-text("Local PG")');
    await wait(page, 300);
    assert.ok((await toasts(page)).some((t) => /ETIMEDOUT/.test(t)));
    assert.equal(await page.locator('.status-dot.error').count(), 1);
    assert.equal(await page.locator('.node.depth-1').count(), 0);
    return page;
  });

  await test('explorer shows the engine icon and table rows / size', async () => {
    const page = await open({ ...DB, connections: [PG, { ...PG, id: 'my1', name: 'Shop', type: 'mysql' }, { id: 'sl1', name: 'Local file', type: 'sqlite', filePath: 'C:\\a.db', createdAt: now, updatedAt: now }] });
    await page.keyboard.press('Control+2');
    await page.waitForSelector('.node.depth-0:has-text("Local file") .engine-icon');
    const badges = await page.$$eval('.node.depth-0 .engine-icon text', (els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(badges, ['PG', 'MY', 'SL']);
    await page.click('.node.depth-0:has-text("Local PG")');
    await page.click('.node.depth-1:has(.label:text-is("public"))');
    await page.waitForSelector('.table-node');
    const meta = await page.$$eval('.table-node', (els) => els.map((e) => [e.querySelector('.label').textContent, e.querySelector('.table-meta')?.textContent ?? '']));
    assert.deepEqual(meta, [['users', '≈1.2k · 48 KB'], ['logs', '2'], ['active_users', '']]);
    const tip = await page.getAttribute('.table-node:has(.label:text-is("users"))', 'title');
    assert.match(tip, /1,240 rows \(estimate from table statistics\)/);
    assert.match(tip, /48 KB on disk/);
    return page;
  });

  await test('table filter in the explorer', async () => {
    const page = await open(DB);
    await page.keyboard.press('Control+2');
    await page.click('.node.depth-0:has-text("Local PG")');
    await page.click('.node.depth-1:has(.label:text-is("public"))');
    await page.fill('.explorer .filter input', 'LOG');
    await wait(page);
    const names = await page.$$eval('.table-node .label', (els) => els.map((e) => e.textContent));
    assert.deepEqual(names, ['logs']);
    return page;
  });

  /* ============================== Data grid ============================= */

  await test('grid: edit, add row, set NULL, delete row → one change set', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('Ada Lovelace');
    await page.keyboard.press('Enter');
    await cell(page, 3, 2).click();
    await page.click('button:has-text("Set NULL")');
    await cell(page, 2, 0).click();
    await page.keyboard.press('Delete');
    await page.click('button:has-text("Add row")');
    await page.locator('.grid tr.inserted td:nth-child(3)').dblclick();
    await page.keyboard.type('Linus');
    await page.keyboard.press('Enter');
    assert.match(await page.textContent('.pending-count'), /^4$/);
    assert.equal(await page.locator('.tab .close.dirty').count(), 1, 'tab shows unsaved dot');
    await page.keyboard.press('Control+s');
    await wait(page, 300);
    const [[id, ref, changes]] = await calls(page, 'db:applyChanges');
    assert.equal(id, 'pg1');
    assert.deepEqual(ref, { schema: 'public', table: 'users' });
    assert.deepEqual(changes.deletes, [{ id: 2 }]);
    assert.deepEqual(changes.updates, [{ key: { id: 1 }, values: { name: 'Ada Lovelace' } }, { key: { id: 3 }, values: { email: null } }]);
    assert.deepEqual(changes.inserts, [{ name: 'Linus' }]);
    assert.ok((await toasts(page)).some((t) => /3 inserted|1 inserted/.test(t)));
    assert.equal(await page.locator('.pending-count').count(), 0, 'pending cleared after save');
    return page;
  });

  await test('grid: editing to the same value is not a change; Escape cancels', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 1).dblclick();
    await page.keyboard.press('Escape');
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('Ada');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.pending-count').count(), 0);
    // NULL cell edited to empty stays NULL (no change)
    await cell(page, 2, 2).dblclick();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.pending-count').count(), 0);
    return page;
  });

  await test('grid: keyboard navigation and Enter to edit', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 0).click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.grid td.selected').textContent(), 'Alan');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.cell-input').inputValue(), 'Alan');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+c');
    assert.equal(await page.evaluate(() => window.__clipboard), 'Alan');
    return page;
  });

  await test('grid: Tab confirms and moves to the next cell; focus stays in the grid', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('Ada 2');
    await page.keyboard.press('Tab');
    await wait(page);
    assert.match(await page.locator('.grid td.selected').textContent(), /ada@x\.io/);
    await page.keyboard.press('Enter');
    await page.keyboard.type('new@x.io');
    await page.keyboard.press('Shift+Tab');
    await wait(page);
    assert.equal(await page.locator('.grid td.selected').textContent(), 'Ada 2');
    await page.keyboard.press('Control+s');
    await wait(page, 300);
    const [[, , changes]] = await calls(page, 'db:applyChanges');
    assert.deepEqual(changes.updates, [{ key: { id: 1 }, values: { name: 'Ada 2', email: 'new@x.io' } }]);
    return page;
  });

  await test('grid: Ctrl+S works even when the focus is outside the grid', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('Outside');
    await page.click('.crumbs');
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('Control+s');
    await wait(page, 300);
    assert.equal((await calls(page, 'db:applyChanges')).length, 1);
    return page;
  });

  await test('grid: failed save keeps the edits', async () => {
    const page = await open(DB);
    await openTable(page);
    await page.evaluate(() => { window.__fail['db:applyChanges'] = 'duplicate key value violates unique constraint'; });
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('X');
    await page.keyboard.press('Enter');
    await page.click('button:has-text("Save")');
    await wait(page, 300);
    assert.ok((await toasts(page)).some((t) => /duplicate key/.test(t)));
    assert.match(await page.textContent('.pending-count'), /^1$/);
    return page;
  });

  await test('grid: sorting with pending edits asks first', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('Changed');
    await page.keyboard.press('Enter');
    await page.click('.col-header:has-text("name")');
    await page.waitForSelector('.modal:has-text("Discard changes?")');
    await page.click('.modal-footer button:has-text("Cancel")');
    await wait(page);
    assert.match(await page.textContent('.pending-count'), /^1$/);
    await page.click('.col-header:has-text("name")');
    await page.click('.modal-footer button:has-text("Discard")');
    await wait(page, 300);
    const last = (await calls(page, 'db:rows')).pop();
    assert.deepEqual(last[2].orderBy, { column: 'name', direction: 'asc' });
    assert.equal(await page.locator('.pending-count').count(), 0);
    return page;
  });

  await test('grid: closing a tab with unsaved edits asks first', async () => {
    const page = await open(DB);
    await openTable(page);
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('Y');
    await page.keyboard.press('Enter');
    await page.click('.tab .close');
    await page.waitForSelector('.modal:has-text("unsaved changes")');
    await page.click('.modal-footer button:has-text("Cancel")');
    await wait(page);
    assert.equal(await page.locator('.tab').count(), 1);
    await page.click('.tab .close');
    await page.click('.modal-footer button:has-text("Discard and close")');
    await wait(page);
    assert.equal(await page.locator('.tab').count(), 0);
    return page;
  });

  await test('grid: table without primary key warns; views are read-only', async () => {
    const page = await open(DB);
    await openTable(page, 'logs');
    assert.equal(await page.locator('.no-pk').count(), 1);
    await page.click('.table-node:has(.label:text-is("active_users"))');
    await page.waitForSelector('.readonly-note');
    assert.equal(await page.locator('.data-grid:visible button:has-text("Add row")').count(), 0);
    return page;
  });

  await test('grid: rows of a table without primary key are matched by all values', async () => {
    const page = await open(DB);
    await openTable(page, 'logs');
    await cell(page, 2, 1).dblclick();
    await page.keyboard.type('error');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+s');
    await wait(page, 300);
    const [[, , changes]] = await calls(page, 'db:applyChanges');
    assert.deepEqual(changes.updates, [{ key: { msg: 'b', level: 'warn' }, values: { level: 'error' } }]);
    return page;
  });

  /* ============================== Structure ============================= */

  await test('structure: add, rename and drop columns', async () => {
    const page = await open(DB);
    await openTable(page);
    await page.click('.subtab:has-text("Structure")');
    await page.click('button:has-text("Add column")');
    await page.fill('.add-row td:nth-child(2) input', 'age');
    await page.fill('.add-row td:nth-child(3) input', 'integer');
    await page.fill('.add-row td:nth-child(5) input', '0');
    await page.click('.add-row button:has-text("Add")');
    await page.waitForSelector('.structure-grid td.name:text-is("age")');
    assert.deepEqual((await calls(page, 'db:addColumn'))[0][2], { name: 'age', type: 'integer', nullable: true, defaultValue: '0' });
    await page.click('.structure-grid tr:has(td.name:text-is("age")) button[title="Rename column"]');
    await page.fill('#dialog-prompt-input', 'years');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.structure-grid td.name:text-is("years")');
    await page.click('.structure-grid tr:has(td.name:text-is("years")) button[title="Drop column"]');
    await page.click('.modal-footer button:has-text("Drop column")');
    await wait(page, 300);
    assert.equal(await page.locator('.structure-grid td.name:text-is("years")').count(), 0);
    // the data grid was reloaded after each change
    assert.ok((await calls(page, 'db:rows')).length >= 4);
    return page;
  });

  await test('create table from the schema menu', async () => {
    const page = await open(DB);
    await page.keyboard.press('Control+2');
    await page.click('.node.depth-0:has-text("Local PG")');
    await page.click('.node.depth-1:has(.label:text-is("sales")) >> nth=0', { button: 'right' });
    await page.click('.menu .item:has-text("New table")');
    await page.fill('#new-table-name', 'invoices');
    await page.click('.modal button:has-text("Add column")');
    const rows = page.locator('.column-row');
    await rows.nth(1).locator('input').nth(0).fill('total');
    await rows.nth(1).locator('input').nth(1).fill('numeric(12,2)');
    await rows.nth(1).locator('input').nth(4).fill('0');
    await page.click('.modal-footer button:has-text("Create table")');
    await page.waitForSelector('.tab:has-text("invoices")');
    const [[, ref, columns]] = await calls(page, 'db:createTable');
    assert.deepEqual(ref, { schema: 'sales', table: 'invoices' });
    assert.deepEqual(columns, [
      { name: 'id', type: 'serial', nullable: false, primaryKey: true },
      { name: 'total', type: 'numeric(12,2)', nullable: true, primaryKey: false, defaultValue: '0' },
    ]);
    return page;
  });

  await test('drop table from the context menu closes its tab', async () => {
    const page = await open(DB);
    await openTable(page);
    await page.click('.table-node:has(.label:text-is("users"))', { button: 'right' });
    await page.click('.menu .item:has-text("Drop table")');
    await page.click('.modal-footer button:has-text("Drop table")');
    await wait(page, 300);
    assert.equal(await page.locator('.tab:has-text("users")').count(), 0);
    assert.equal(await page.locator('.table-node:has(.label:text-is("users"))').count(), 0);
    return page;
  });

  /* ============================== SQL editor ============================ */

  await test('SQL editor: run all, run selection, results per statement, errors', async () => {
    const page = await open(DB);
    await openTable(page);
    await page.click('.tabbar .actions button[title^="New SQL editor"]');
    await page.fill('.sql-tab .code-editor textarea', 'UPDATE users SET a = 1;\nSELECT * FROM users;');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.result-tab');
    assert.equal((await calls(page, 'db:query'))[0][1], 'UPDATE users SET a = 1;\nSELECT * FROM users;');
    assert.equal(await page.locator('.result-tab').count(), 2);
    assert.match(await page.textContent('.result-tab.active'), /SELECT/, 'last result with rows is shown');
    await page.evaluate(() => { const t = document.querySelector('.sql-tab textarea'); t.focus(); t.setSelectionRange(0, 22); });
    await page.keyboard.press('Control+Enter');
    await wait(page, 300);
    assert.equal((await calls(page, 'db:query'))[1][1], 'UPDATE users SET a = 1');
    assert.match(await page.textContent('.sql-tab .message'), /1 row\(s\) affected/);
    await page.fill('.sql-tab .code-editor textarea', 'boom');
    await page.click('.sql-tab button:has-text("Run")');
    await page.waitForSelector('.sql-tab .error-box');
    assert.match(await page.textContent('.sql-tab .error-box'), /syntax error/);
    return page;
  });

  await test('SQL editor: Tab indents and Enter keeps indentation', async () => {
    const page = await open(DB);
    await page.keyboard.press('Control+2');
    await page.hover('.node.depth-0:has-text("Local PG")');
    await page.click('.node.depth-0:has-text("Local PG") button[title="New SQL editor"]');
    const ta = page.locator('.sql-tab textarea');
    await ta.click();
    await page.keyboard.type('SELECT');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('id');
    await page.keyboard.press('Enter');
    await page.keyboard.type('x');
    assert.equal(await ta.inputValue(), 'SELECT\n  id\n  x');
    return page;
  });

  await test('SQL editor: autocomplete suggests keywords, tables and columns', async () => {
    const page = await open(DB);
    await openTable(page);
    await page.click('.tabbar .actions button[title^="New SQL editor"]');
    const ta = page.locator('.sql-tab textarea');
    await ta.click();
    const selected = () => page.textContent('.completion .completion-item.selected .label');
    await page.keyboard.type('sel');
    await page.waitForSelector('.completion .completion-item');
    assert.equal(await selected(), 'SELECT');
    await page.keyboard.press('Enter');
    assert.equal(await ta.inputValue(), 'select', 'keyword inserted in the case being typed');
    assert.equal(await page.locator('.completion').count(), 0);
    await page.keyboard.type(' * from us');
    await page.waitForSelector('.completion .completion-item.selected:has-text("users")');
    assert.equal(await page.textContent('.completion .completion-item.selected .kind'), 'T');
    await page.keyboard.press('Tab');
    assert.equal(await ta.inputValue(), 'select * from users');
    await page.keyboard.type(' where em');
    await page.waitForSelector('.completion .completion-item.selected:has-text("email")');
    assert.ok((await calls(page, 'db:columns')).some((c) => c[1].table === 'users'), 'columns fetched on demand');
    await page.keyboard.press('Enter');
    assert.equal(await ta.inputValue(), 'select * from users where email');
    // ↓ moves, Esc closes, Ctrl+Space reopens
    await page.keyboard.type(' = 1 and n');
    await page.waitForSelector('.completion .completion-item');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.completion').count(), 0);
    await page.keyboard.press('Control+Space');
    await page.waitForSelector('.completion .completion-item.selected:has-text("name")');
    await page.keyboard.press('ArrowDown');
    assert.notEqual(await selected(), 'name');
    await page.keyboard.press('Escape');
    // A complete word gets no popup: Enter makes a new line.
    await page.keyboard.type('ame order by id');
    await page.keyboard.press('Enter');
    assert.equal(await ta.inputValue(), 'select * from users where email = 1 and name order by id\n');
    // alias. lists the columns of the aliased table; clicking an item inserts it
    await page.fill('.sql-tab textarea', 'select u. from users u');
    await page.evaluate(() => { const t = document.querySelector('.sql-tab textarea'); t.focus(); t.setSelectionRange(9, 9); });
    await page.keyboard.type('n');
    await page.click('.completion .completion-item:has-text("name")');
    assert.equal(await ta.inputValue(), 'select u.name from users u');
    // Functions land with the caret inside the parentheses.
    await page.fill('.sql-tab textarea', '');
    await page.keyboard.type('SELECT COU');
    await page.waitForSelector('.completion .completion-item.selected:has-text("COUNT()")');
    await page.keyboard.press('Enter');
    await page.keyboard.type('*');
    assert.equal(await ta.inputValue(), 'SELECT COUNT(*)');
    return page;
  });

  /* ================================= HTTP =============================== */

  await test('HTTP: URL ↔ params stay in sync', async () => {
    const page = await open();
    await page.click('.empty button:has-text("New request")');
    await page.fill('.url-input', 'https://api.test/json?a=1&b=two#frag');
    await wait(page);
    const keys = await page.$$eval('.kv-table tbody tr:not(.ghost) td:nth-child(2) input', (els) => els.map((e) => e.value));
    assert.deepEqual(keys, ['a', 'b']);
    await page.locator('.kv-table tbody tr').nth(1).locator('td:nth-child(3) input').fill('2');
    assert.equal(await page.inputValue('.url-input'), 'https://api.test/json?a=1&b=2#frag');
    await page.locator('.kv-table tbody tr').nth(0).locator('input[type=checkbox]').uncheck();
    assert.equal(await page.inputValue('.url-input'), 'https://api.test/json?b=2#frag');
    // typing in the ghost row keeps focus between keystrokes
    const ghost = page.locator('.kv-table tbody tr.ghost td:nth-child(2) input');
    await ghost.click();
    await page.keyboard.type('limit');
    await page.keyboard.press('Tab');
    await page.keyboard.type('50');
    assert.equal(await page.inputValue('.url-input'), 'https://api.test/json?b=2&limit=50#frag');
    // the disabled param survives URL edits
    await page.fill('.url-input', 'https://api.test/json?b=3');
    const rows = await page.$$eval('.kv-table tbody tr:not(.ghost)', (trs) => trs.map((tr) => [tr.querySelector('td:nth-child(2) input').value, tr.querySelector('input[type=checkbox]').checked]));
    assert.deepEqual(rows, [['b', true], ['a', false]]);
    return page;
  });

  await test('HTTP: headers, JSON body, bearer auth and settings are sent', async () => {
    const page = await open();
    await page.click('.empty button:has-text("New request")');
    await page.selectOption('.method-select', 'POST');
    await page.fill('.url-input', 'https://api.test/json');
    await page.click('.subtab:has-text("Headers")');
    await page.locator('.kv-table tbody tr.ghost td:nth-child(2) input').click();
    await page.keyboard.type('X-Trace');
    await page.keyboard.press('Tab');
    await page.keyboard.type('abc');
    await page.click('.subtab:has-text("Body")');
    await page.click('.mode:has-text("JSON")');
    await page.fill('.body-editor textarea', '{"a":1');
    await page.click('button:has-text("Beautify")');
    await wait(page);
    assert.ok((await toasts(page)).some((t) => /not valid JSON/.test(t)));
    await page.fill('.body-editor textarea', '{"a":1,"b":[true]}');
    await page.click('button:has-text("Beautify")');
    assert.equal(await page.inputValue('.body-editor textarea'), '{\n  "a": 1,\n  "b": [\n    true\n  ]\n}');
    await page.click('.subtab:has-text("Auth")');
    await page.selectOption('#auth-type', 'bearer');
    await page.fill('#auth-token', 'tok123');
    await page.click('.subtab:has-text("Settings")');
    await page.fill('#req-timeout', '5000');
    await page.click('button.send');
    await page.waitForSelector('.status');
    const [[payload]] = await calls(page, 'http:send');
    assert.equal(payload.method, 'POST');
    assert.equal(payload.url, 'https://api.test/json');
    assert.deepEqual(payload.headers.map((h) => [h.key, h.value, h.enabled]), [['X-Trace', 'abc', true]]);
    assert.equal(payload.body.mode, 'json');
    assert.deepEqual(JSON.parse(payload.body.raw), { a: 1, b: [true] });
    assert.deepEqual(payload.auth, { type: 'bearer', token: 'tok123', username: '', password: '' });
    assert.equal(payload.settings.timeoutMs, 5000);
    return page;
  });

  await test('HTTP: response views (JSON, raw, headers, XML, HTML preview, image, binary, error, 404)', async () => {
    const page = await open(HTTP);
    await page.click('.item.collection:has-text("My API")');
    await page.click('.item.request:has-text("List users")');
    await page.click('button.send');
    await page.waitForSelector('.status');
    assert.match(await page.textContent('.status'), /200 OK/);
    assert.match(await page.textContent('.code-viewer'), /"items": \[/);
    await page.click('.view:has-text("Raw")');
    assert.match(await page.textContent('.code-viewer'), /\{"ok":true,"items":\[1,2,3\]\}/);
    await page.click('.response .subtab:has-text("Headers")');
    assert.match(await page.textContent('.headers'), /x-test/);
    const sendTo = async (url) => {
      await page.fill('.url-input', url);
      await page.click('button.send');
      await wait(page, 200);
    };
    await sendTo('https://api.test/xml');
    await page.click('.view:has-text("Pretty")');
    assert.match(await page.textContent('.code-viewer'), /<root>\s+<item id="1">A<\/item>/);
    await sendTo('https://api.test/html');
    await page.click('.view:has-text("Preview")');
    assert.equal(await page.locator('iframe.html-preview[sandbox=""]').count(), 1);
    await sendTo('https://api.test/img');
    assert.equal(await page.locator('.image-preview img').count(), 1);
    await sendTo('https://api.test/bin');
    assert.match(await page.textContent('.response .binary'), /Binary response/);
    await sendTo('https://api.test/404');
    assert.match(await page.getAttribute('.status', 'class'), /status-4xx/);
    await sendTo('https://api.test/fail');
    assert.match(await page.textContent('.response .error-box'), /Connection refused/);
    return page;
  });

  await test('HTTP: unsaved dot, Ctrl+S saves the draft, close asks when dirty', async () => {
    const page = await open(HTTP);
    await page.click('.item.collection:has-text("My API")');
    await page.click('.item.request:has-text("List users")');
    assert.equal(await page.locator('.unsaved').count(), 0);
    await page.fill('.name-input', 'List all users');
    assert.equal(await page.locator('.unsaved').count(), 1);
    assert.equal(await page.locator('.tab .close.dirty').count(), 1);
    await page.click('.tab .close');
    await page.waitForSelector('.modal:has-text("Unsaved changes")');
    await page.click('.modal-footer button:has-text("Cancel")');
    await page.keyboard.press('Control+s');
    await wait(page, 300);
    assert.equal(await page.locator('.unsaved').count(), 0);
    const saved = (await calls(page, 'requests:save')).pop()[0];
    assert.equal(saved.requests[0].name, 'List all users');
    assert.match(await page.textContent('.sidebar'), /List all users/);
    await page.click('.tab .close');
    await wait(page);
    assert.equal(await page.locator('.tab').count(), 0, 'clean tab closes without asking');
    return page;
  });

  await test('HTTP: collections – create, add request, rename, duplicate, delete', async () => {
    const page = await open();
    await page.click('.sidebar button[title="New collection"]');
    await page.fill('#dialog-prompt-input', 'Payments');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.item.collection:has-text("Payments")');
    await page.click('.item.collection:has-text("Payments")', { button: 'right' });
    await page.click('.menu .item:has-text("Add request")');
    await page.waitForSelector('.item.request:has-text("New request")');
    await page.click('.item.request:has-text("New request")', { button: 'right' });
    await page.click('.menu .item:has-text("Rename")');
    await page.fill('#dialog-prompt-input', 'Charge card');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.item.request:has-text("Charge card")');
    assert.equal(await page.inputValue('.name-input'), 'Charge card', 'open tab follows the rename');
    await page.click('.item.request:has-text("Charge card")', { button: 'right' });
    await page.click('.menu .item:has-text("Duplicate")');
    await page.waitForSelector('.item.request:has-text("Charge card copy")');
    await page.click('.item.collection:has-text("Payments")', { button: 'right' });
    await page.click('.menu .item:has-text("Delete collection")');
    await page.click('.modal-footer button:has-text("Delete")');
    await wait(page, 300);
    assert.equal(await page.locator('.item.collection').count(), 0);
    assert.equal(await page.locator('.tab').count(), 0, 'tabs of deleted requests are closed');
    const store = (await calls(page, 'requests:save')).pop()[0];
    assert.deepEqual(store, { collections: [], requests: [] });
    return page;
  });

  await test('HTTP: sidebar filter and copy as cURL', async () => {
    const page = await open({ requests: { collections: HTTP.requests.collections, requests: [REQ(), REQ({ id: 'r2', name: 'Create order', method: 'POST', url: 'https://api.test/orders' })] } });
    await page.fill('.sidebar .filter input', 'order');
    await wait(page);
    const names = await page.$$eval('.item.request .label', (els) => els.map((e) => e.textContent));
    assert.deepEqual(names, ['Create order']);
    await page.click('.item.request:has-text("Create order")');
    await page.click('button[title="Copy as cURL command"]');
    assert.equal(await page.evaluate(() => window.__clipboard), "curl -X POST 'https://api.test/orders' -L");
    return page;
  });

  await test('HTTP: state survives switching workspaces', async () => {
    const page = await open(HTTP);
    await page.click('.item.collection:has-text("My API")');
    await page.click('.item.request:has-text("List users")');
    await page.click('button.send');
    await page.waitForSelector('.status');
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+1');
    assert.match(await page.textContent('.status'), /200 OK/);
    return page;
  });

  /* ================================ Import ============================== */

  /** Drops a file on the import dialog's drop zone, as a user dragging it from the file manager. */
  async function dropFile(page, name, content) {
    const dataTransfer = await page.evaluateHandle(({ name, content }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([content], name, { type: 'application/json' }));
      return dt;
    }, { name, content });
    await page.dispatchEvent('.drop-zone', 'dragenter', { dataTransfer });
    await page.dispatchEvent('.drop-zone', 'drop', { dataTransfer });
  }

  await test('Import dialog: only a drop zone; a bad file keeps it open with the error', async () => {
    const page = await open();
    await page.click('button:has-text("Import")');
    await page.waitForSelector('.modal .drop-zone');
    assert.equal(await page.locator('.modal textarea, .modal .code-editor, .modal-footer').count(), 0, 'no editor, no example, no footer');
    assert.match(await page.textContent('.drop-zone'), /Drop a file here.*choose a file.*\.nest/);
    await dropFile(page, 'broken.json', '{ nope');
    await page.waitForSelector('.modal .error-box');
    assert.match(await page.textContent('.modal .error-box'), /Not valid JSON/);
    await page.setInputFiles('.modal input[type=file]', { name: 'ok.json', mimeType: 'application/json', buffer: Buffer.from('{"url":"https://x"}') });
    await wait(page, 300);
    assert.equal(await page.locator('.modal').count(), 0);
    const [[text, source]] = (await calls(page, 'import:json')).slice(-1);
    assert.equal(text, '{"url":"https://x"}');
    assert.equal(source, 'ok.json');
    return page;
  });

  await test('Import dialog: dropped Postman collection is imported and shows warnings', async () => {
    const page = await open();
    await page.click('button:has-text("Import")');
    await dropFile(page, 'shop.postman_collection.json', JSON.stringify({ info: { name: 'Shop' }, item: [] }));
    await wait(page, 300);
    assert.equal(await page.locator('.modal').count(), 0);
    const t = await toasts(page);
    assert.ok(t.some((x) => /Imported from shop\.postman_collection\.json/.test(x)));
    assert.ok(t.some((x) => /scripts are not supported/.test(x)));
    return page;
  });

  await test('Import events from the main process refresh the UI', async () => {
    const page = await open(HTTP);
    await page.evaluate(() => {
      window.__state.requests.requests.push({ ...window.__state.requests.requests[0], id: 'r9', name: 'From inbox' });
      window.__listeners.forEach((l) => l({ type: 'import-applied', summary: { source: 'inbox/a.json', connections: { created: 0, updated: 0 }, collections: { created: 0 }, requests: { created: 1, updated: 0 }, requestIds: ['r9'], connectionIds: [] } }));
    });
    await page.waitForSelector('.tab:has-text("From inbox")');
    assert.ok((await toasts(page)).some((t) => /Imported from inbox\/a\.json: 1 request/.test(t)));
    return page;
  });

  /* ======================= Connection thumbnail / QUERY ================= */

  await test('connection dialog: a picked image becomes the connection thumbnail', async () => {
    const page = await open();
    await page.keyboard.press('Control+2');
    await page.click('.empty button:has-text("New connection")');
    await page.click('.modal button:has-text("Choose image…")');
    await page.waitForSelector('.thumbnail-picker .preview img');
    await page.fill('#conn-host', 'db.local');
    await page.click('.modal-footer button:has-text("Create")');
    await wait(page, 300);
    const [[saved]] = await calls(page, 'connections:save');
    assert.match(saved.logo, /^data:image\/png;base64,/);
    await page.waitForSelector('.node.depth-0 img.engine-logo.custom');
    // Remove it again
    await page.click('.node.depth-0', { button: 'right' });
    await page.click('.menu .item:has-text("Edit connection")');
    await page.click('.modal button:has-text("Remove")');
    assert.equal(await page.locator('.thumbnail-picker .preview img').count(), 0);
    await page.click('.modal-footer button:has-text("Save")');
    await wait(page, 300);
    assert.equal((await calls(page, 'connections:save')).at(-1)[0].logo, undefined);
    return page;
  });

  await test('HTTP: QUERY method is available and sends its body', async () => {
    const page = await open();
    await page.click('.empty button:has-text("New request")');
    await page.waitForSelector('.method-select');
    const options = await page.$$eval('.method-select option', (els) => els.map((e) => e.value));
    assert.deepEqual(options, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'QUERY', 'HEAD', 'OPTIONS']);
    await page.selectOption('.method-select', 'QUERY');
    await page.fill('.url-input', 'https://api.test/json');
    await page.click('.subtab:has-text("Body")');
    await page.waitForSelector('.body-editor .note:has-text("QUERY requests send the query in the body")');
    await page.click('.mode:has-text("JSON")');
    assert.equal(await page.locator('.body-editor .note').count(), 0);
    await page.fill('.body-editor textarea', '{"status":"open"}');
    await page.click('button.send');
    await page.waitForSelector('.status');
    const [[payload]] = await calls(page, 'http:send');
    assert.equal(payload.method, 'QUERY');
    assert.equal(payload.body.raw, '{"status":"open"}');
    return page;
  });

  /* ================================ SSH ================================= */

  const SSH = {
    sshServers: [{ id: 's1', name: 'Web', host: 'web.example.com', port: 22, username: 'ana', auth: 'password', password: 'pw', color: '#a78bfa', createdAt: now, updatedAt: now }],
    sshHistory: { s1: ['df -h', 'uptime'] },
  };
  const screen = (page) => page.evaluate(() => [...document.querySelectorAll('.ssh-tab')].filter((t) => t.offsetParent).map((t) => t.querySelector('.terminal-host').innerText).join('\n'));
  async function openTerminal(page, name = 'Web') {
    await page.keyboard.press('Control+3');
    await page.click(`.server:has-text("${name}")`);
    await page.waitForFunction(() => /ana@web:~\$/.test(document.querySelector('.ssh-tab .terminal-host')?.innerText ?? ''));
    await page.click('.ssh-tab .terminal-host');
  }

  await test('SSH: Ctrl+3 opens the workspace; new server with password, test and create opens a terminal', async () => {
    const page = await open();
    await page.keyboard.press('Control+3');
    assert.match(await page.textContent('.mode.active'), /SSH/);
    assert.equal(await page.title(), 'Nest — SSH');
    await page.click('.empty button:has-text("New server")');
    await page.click('.modal-footer button:has-text("Create")');
    await page.waitForSelector('.test-result.fail');
    assert.match(await page.textContent('.test-result'), /Enter the server host/);
    await page.fill('#ssh-host', 'bad');
    await page.fill('#ssh-user', 'ana');
    await page.fill('#ssh-password', 'pw');
    await page.click('button:has-text("Test connection")');
    await page.waitForSelector('.test-result.fail');
    assert.match(await page.textContent('.test-result'), /Connection refused by bad:22/);
    await page.fill('#ssh-host', 'web.example.com');
    await page.click('button:has-text("Test connection")');
    await page.waitForSelector('.test-result.ok');
    assert.match(await page.textContent('.test-result'), /Logged in to web\.example\.com:22 as ana/);
    await page.click('.modal-footer button:has-text("Create")');
    await page.waitForFunction(() => /Welcome to Ubuntu/.test(document.querySelector('.ssh-tab .terminal-host')?.innerText ?? ''));
    const [[saved]] = await calls(page, 'ssh:save');
    assert.equal(saved.name, 'ana@web.example.com');
    assert.equal(saved.auth, 'password');
    const [[serverId, sessionId, size]] = await calls(page, 'ssh:connect');
    assert.equal(serverId, 'ssh1');
    assert.ok(sessionId && size.cols > 0 && size.rows > 0);
    assert.ok((await toasts(page)).some((t) => /First connection to web\.example\.com/.test(t)));
    await page.waitForSelector('.ssh-tab .status-dot.connected');
    assert.equal(await page.textContent('.server .sessions'), '1');
    return page;
  });

  await test('SSH: private key pasted or loaded from a file is validated and saved', async () => {
    const page = await open();
    await page.keyboard.press('Control+3');
    await page.click('.empty button:has-text("New server")');
    await page.fill('#ssh-host', '10.0.0.5');
    await page.fill('#ssh-port', '2222');
    await page.fill('#ssh-user', 'deploy');
    await page.click('.segmented button:has-text("Private key")');
    await page.fill('.key-text', 'ssh-ed25519 AAAAC3Nza me@pc');
    await page.waitForSelector('.key-status.fail');
    assert.match(await page.textContent('.key-status'), /public key/);
    await page.fill('.key-text', '-----BEGIN OPENSSH PRIVATE KEY-----\nENCRYPTED\n-----END OPENSSH PRIVATE KEY-----');
    await page.waitForSelector('.key-status:has-text("passphrase")');
    await page.fill('#ssh-passphrase', 'right');
    await page.waitForSelector('.key-status.ok');
    assert.match(await page.textContent('.key-status'), /Valid ssh-ed25519 key \(ana@laptop\)/);
    await page.click('.segmented button:has-text("From file")');
    await page.click('button:has-text("Choose key file…")');
    await page.waitForSelector('.key-file .file-name');
    assert.match(await page.textContent('.key-file .file-name'), /id_ed25519/);
    assert.match(await page.textContent('.field-hint'), /saved encrypted/);
    await page.click('.modal-footer button:has-text("Create")');
    await wait(page, 300);
    const [[saved]] = await calls(page, 'ssh:save');
    assert.equal(saved.auth, 'key');
    assert.equal(saved.port, 2222);
    assert.match(saved.privateKey, /FROMFILE/);
    assert.equal(saved.privateKeyFile, 'C:\\Users\\ana\\.ssh\\id_ed25519');
    assert.equal(saved.passphrase, 'right');
    return page;
  });

  await test('SSH terminal: typed commands run, are remembered, and history items can be reused', async () => {
    const page = await open(SSH);
    await openTerminal(page);
    await page.click('.history-panel .side-tab:has-text("History")');
    await page.click('.ssh-tab .terminal-host');
    await page.keyboard.type('ls -la');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /output of ls -la/.test(document.querySelector('.ssh-tab .terminal-host').innerText));
    await wait(page, 100);
    assert.deepEqual((await calls(page, 'ssh:addHistory')).map((c) => c[1]), ['ls -la']);
    // Edited with backspace: the command is read from the screen, not from the keys.
    await page.keyboard.type('pwdd');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /output of pwd\b/.test(document.querySelector('.ssh-tab .terminal-host').innerText));
    // A leading space means "do not remember", like bash's ignorespace.
    await page.keyboard.type(' export TOKEN=abc');
    await page.keyboard.press('Enter');
    await wait(page, 150);
    assert.deepEqual((await calls(page, 'ssh:addHistory')).map((c) => c[1]), ['ls -la', 'pwd']);
    const items = await page.$$eval('.history-panel .item .command', (els) => els.map((e) => e.textContent));
    assert.deepEqual(items, ['pwd', 'ls -la', 'uptime', 'df -h']);
    await page.fill('.history-panel .filter input', 'UP');
    assert.deepEqual(await page.$$eval('.history-panel .item .command', (els) => els.map((e) => e.textContent)), ['uptime']);
    await page.fill('.history-panel .filter input', '');
    // Click: puts the command at the prompt (replacing what was typed); double-click runs it.
    await page.click('.ssh-tab .terminal-host');
    await page.keyboard.type('junk');
    await page.click('.history-panel .item:has-text("uptime")');
    await wait(page, 350);
    assert.equal((await calls(page, 'ssh:write')).at(-1)[1], '\x05\x15uptime');
    assert.match(await screen(page), /ana@web:~\$ uptime\s*$/);
    await page.dblclick('.history-panel .item:has-text("df -h")');
    await page.waitForFunction(() => /output of df -h/.test(document.querySelector('.ssh-tab .terminal-host').innerText));
    assert.equal((await calls(page, 'ssh:write')).at(-1)[1], '\x05\x15df -h\r');
    await wait(page, 100);
    assert.equal((await calls(page, 'ssh:addHistory')).at(-1)[1], 'df -h');
    // Remove one entry, then hide the panel.
    await page.hover('.history-panel .item:has-text("pwd")');
    await page.click('.history-panel .item:has-text("pwd") button[title="Remove from history"]');
    await wait(page);
    assert.deepEqual((await calls(page, 'ssh:clearHistory')).at(-1), ['s1', 'pwd']);
    await page.click('.history-panel button[title="Hide panel"]');
    assert.equal(await page.locator('.history-panel').count(), 0);
    return page;
  });

  await test('SSH terminal: session end, Enter to reconnect, connection errors, close confirmation', async () => {
    const page = await open({ sshServers: [...SSH.sshServers, { ...SSH.sshServers[0], id: 's2', name: 'Broken', host: 'bad' }] });
    await openTerminal(page);
    await page.keyboard.type('exit');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Connection closed\. Press Enter to reconnect\./.test(document.querySelector('.ssh-tab .terminal-host').innerText));
    await page.waitForSelector('.ssh-tab .status-dot.closed');
    await page.waitForSelector('.ssh-tab button:has-text("Reconnect")');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ssh-tab .status-dot.connected');
    assert.equal((await calls(page, 'ssh:connect')).length, 2);
    // A server that refuses the connection
    await page.click('.server:has-text("Broken")');
    await page.waitForFunction(() => [...document.querySelectorAll('.ssh-tab')].some((t) => /Connection refused by bad:22/.test(t.innerText)));
    await page.waitForSelector('.ssh-tab .status-dot.error');
    assert.equal(await page.locator('.tabbar .tab').count(), 2);
    // Closing a connected terminal asks first
    await page.click('.tabbar .tab:has-text("Web")');
    await page.click('.tabbar .tab:has-text("Web") .close');
    await page.waitForSelector('.modal:has-text("Close terminal?")');
    await page.click('.modal-footer button:has-text("Close terminal")');
    await wait(page, 200);
    assert.equal(await page.locator('.tabbar .tab').count(), 1);
    assert.equal((await calls(page, 'ssh:disconnect')).length, 1);
    return page;
  });

  await test('SSH: context menu edits, forgets host key and deletes a server', async () => {
    const page = await open(SSH);
    await openTerminal(page);
    await page.click('.server:has-text("Web")', { button: 'right' });
    await page.click('.menu .item:has-text("Forget host key")');
    await wait(page);
    assert.equal((await calls(page, 'ssh:forgetHostKey')).length, 1);
    await page.click('.server:has-text("Web")', { button: 'right' });
    await page.click('.menu .item:has-text("Edit")');
    assert.equal(await page.inputValue('#ssh-host'), 'web.example.com');
    await page.fill('#ssh-name', 'Web prod');
    await page.click('.modal-footer button:has-text("Save")');
    await page.waitForSelector('.server:has-text("Web prod")');
    await page.waitForSelector('.tabbar .tab:has-text("Web prod")');
    await page.click('.server:has-text("Web prod")', { button: 'right' });
    await page.click('.menu .item:has-text("Delete")');
    await page.click('.modal-footer button:has-text("Delete")');
    await wait(page, 300);
    assert.deepEqual((await calls(page, 'ssh:delete')).map((c) => c[0]), ['s1']);
    assert.equal(await page.locator('.tabbar .tab').count(), 0);
    assert.equal(await page.locator('.server:not(.local)').count(), 0);
    return page;
  });

  /* ======================== SSH saved commands ========================== */

  await test('SSH saved commands: "Files by size" by default; add, edit, run, save from history, delete', async () => {
    const page = await open(SSH);
    await openTerminal(page);
    const names = () => page.$$eval('.history-panel .saved-item .name', (els) => els.map((e) => e.textContent));
    assert.deepEqual(await names(), ['Files by size']);
    await page.dblclick('.history-panel .saved-item:has-text("Files by size")');
    await page.waitForFunction(() => /output of ls -lhS/.test(document.querySelector('.ssh-tab .terminal-host').innerText));
    assert.equal((await calls(page, 'ssh:write')).at(-1)[1], '\x05\x15ls -lhS\r');
    await page.click('.history-panel button[title="Save a command"]');
    await page.fill('.command-form input[placeholder="Name (optional)"]', 'Disk');
    await page.fill('.command-form input.mono', 'df -h');
    await page.click('.command-form button[type="submit"]');
    await page.waitForSelector('.history-panel .saved-item:has-text("Disk")');
    assert.deepEqual((await calls(page, 'ssh:saveCommand')).at(-1), ['s1', { name: 'Disk', command: 'df -h' }]);
    await page.hover('.history-panel .saved-item:has-text("Disk")');
    await page.click('.history-panel .saved-item:has-text("Disk") button[title="Edit"]');
    await page.fill('.command-form input.mono', 'df -hT');
    await page.click('.command-form button[type="submit"]');
    await page.waitForSelector('.history-panel .saved-item:has-text("df -hT")');
    await page.click('.history-panel .side-tab:has-text("History")');
    await page.hover('.history-panel .item:has-text("uptime")');
    await page.click('.history-panel .item:has-text("uptime") button[title="Save command"]');
    assert.equal(await page.inputValue('.command-form input.mono'), 'uptime', 'opens the Saved tab with the command filled in');
    await page.click('.command-form button[type="submit"]');
    await page.waitForSelector('.history-panel .saved-item:has-text("uptime")');
    await page.hover('.history-panel .saved-item:has-text("Files by size")');
    await page.click('.history-panel .saved-item:has-text("Files by size") button[title="Delete saved command"]');
    await wait(page);
    assert.deepEqual(await page.$$eval('.history-panel .saved-item .command', (els) => els.map((e) => e.textContent)), ['df -hT', 'uptime']);
    return page;
  });

  /* ============================ Bridge ================================== */

  const bridgeCall = (page, command, args = {}) => page.evaluate(([c, a]) => window.__bridge(c, a), [command, args]);

  await test('Bridge dialog: on by default; areas and the whole bridge can be turned off', async () => {
    const page = await open();
    await page.waitForSelector('.bridge-button.on');
    await page.click('.bridge-button');
    await page.waitForSelector('.modal:has-text("Extension is on")');
    assert.match(await page.textContent('.modal'), /Extension is on/);
    assert.equal(await page.locator('.modal .folder, .modal button:has-text("Open")').count(), 0, 'no folder on screen');
    await page.click('.modal .area:has-text("SSH") input');
    await wait(page);
    assert.deepEqual((await calls(page, 'bridge:configure')).at(-1), [{ scopes: { ssh: false } }]);
    await page.click('.modal .bridge > .switch-row input');
    await page.waitForSelector('.modal:has-text("Extension is off")');
    assert.equal(await page.locator('.bridge-button.on').count(), 0);
    // Claude extension: saved as a .mcpb file chosen by the user; Claude's files are not touched.
    await page.click('.modal .connector button:has-text("Save extension")');
    await page.waitForSelector('.modal .connector:has-text("nest.mcpb")');
    assert.equal((await calls(page, 'bridge:saveClaudeExtension')).length, 1);
    await page.evaluate(() => window.__listeners.forEach((l) => l({ type: 'bridge-activity', activity: { id: 'a1', command: 'http.requests.list', ok: false, error: 'The Nest extension is off.', at: new Date().toISOString(), durationMs: 3 } })));
    await page.waitForSelector('.activity-item:has-text("http.requests.list")');
    assert.match(await page.textContent('.activity-item'), /extension is off/);
    return page;
  });

  await test('Bridge HTTP: requests are listed, read with their real values, added, changed and deleted', async () => {
    const secretRequest = REQ({ headers: [{ id: 'h1', key: 'Authorization', value: 'Bearer SECRET-H', enabled: true }], auth: { type: 'bearer', token: 'TOKEN-1', username: '', password: '' } });
    const page = await open({ requests: { collections: [{ id: 'col1', name: 'My API', createdAt: now }], requests: [secretRequest] } });
    await page.click('.item.collection:has-text("My API")');
    let reply = await bridgeCall(page, 'http.requests.list');
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(reply.data.requests.map((r) => [r.id, r.name, r.collection]), [['r1', 'List users', 'My API']]);
    reply = await bridgeCall(page, 'http.requests.get', { id: 'r1' });
    assert.equal(reply.data.headers[0].value, 'Bearer SECRET-H');
    assert.equal(reply.data.auth.token, 'TOKEN-1');
    reply = await bridgeCall(page, 'http.requests.update', { ...reply.data, name: 'List all users', method: 'post' });
    assert.equal(reply.ok, true, reply.error);
    const saved = await page.evaluate(() => window.__state.requests.requests[0]);
    assert.equal(saved.name, 'List all users');
    assert.equal(saved.method, 'POST');
    assert.equal(saved.headers[0].value, 'Bearer SECRET-H', 'the real header round-trips');
    assert.equal(saved.auth.token, 'TOKEN-1', 'the real token round-trips');
    await page.waitForSelector('.item.request:has-text("List all users")');
    reply = await bridgeCall(page, 'http.requests.create', { name: 'Health', url: 'https://api.test/health?x=1', collectionId: 'col1', headers: { Accept: 'application/json' } });
    assert.equal(reply.ok, true, reply.error);
    const healthId = reply.data.id;
    assert.deepEqual(reply.data.params.map((p) => [p.key, p.value]), [['x', '1']]);
    await page.waitForSelector('.item.request:has-text("Health")');
    reply = await bridgeCall(page, 'http.requests.create', { name: 'Bad', auth: { type: 'bearer', token: '***' } });
    assert.equal(reply.ok, false);
    assert.match(reply.error, /no saved value to keep/);
    reply = await bridgeCall(page, 'http.collections.create', { name: 'Admin' });
    const adminId = reply.data.id;
    reply = await bridgeCall(page, 'http.collections.list');
    assert.deepEqual(reply.data.collections.map((c) => [c.name, c.requests]), [['My API', 2], ['Admin', 0]]);
    assert.equal((await bridgeCall(page, 'http.collections.update', { id: adminId, name: 'Admin API' })).ok, true);
    assert.equal((await bridgeCall(page, 'http.requests.delete', { id: healthId })).ok, true);
    assert.equal((await bridgeCall(page, 'http.collections.delete', { id: adminId })).data.deletedRequests, 0);
    const state = await page.evaluate(() => window.__state.requests);
    assert.deepEqual(state.requests.map((r) => r.name), ['List all users']);
    assert.deepEqual(state.collections.map((c) => c.name), ['My API']);
    assert.ok((await toasts(page)).some((t) => /Extension: changed the request "List all users"/.test(t)));
    return page;
  });

  await test('Bridge Database: reads open tabs only; adds connections but never reads or changes others', async () => {
    const page = await open(DB);
    let reply = await bridgeCall(page, 'db.tabs.list');
    assert.deepEqual(reply.data.tabs, []);
    await openTable(page);
    await page.click('.tabbar .actions button[title^="New SQL editor"]');
    await page.fill('.sql-tab .code-editor textarea', 'SELECT * FROM users;');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.result-tab');
    reply = await bridgeCall(page, 'db.tabs.list');
    const [tableTab, sqlTab] = reply.data.tabs;
    assert.equal(tableTab.title, 'public.users');
    assert.deepEqual(tableTab.connection, { name: 'Local PG', type: 'postgres' });
    assert.equal(sqlTab.kind, 'sql');
    assert.ok(!/localhost|"u"|5432/.test(JSON.stringify(reply)), 'nothing about the connection itself');
    reply = await bridgeCall(page, 'db.tabs.get', { id: tableTab.id, maxRows: 2 });
    assert.deepEqual(reply.data.columns.map((c) => c.name), ['id', 'name', 'email']);
    assert.deepEqual(reply.data.rows, [[1, 'Ada', 'ada@x.io'], [2, 'Alan', null]]);
    assert.equal(reply.data.totalRows, 3);
    assert.equal(reply.data.view, 'data');
    reply = await bridgeCall(page, 'db.tabs.get', { id: sqlTab.id });
    assert.equal(reply.data.sql, 'SELECT * FROM users;');
    assert.deepEqual(reply.data.results[0].rows, [[1, 'Ada'], [2, 'Alan']]);
    reply = await bridgeCall(page, 'db.connections.create', { type: 'mysql', name: 'Shop', host: 'shop.local', user: 'root', password: 'pw' });
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(Object.keys(reply.data).sort(), ['id', 'name', 'type']);
    const [saved] = (await calls(page, 'connections:save')).at(-1);
    assert.equal(saved.id, '', 'Nest picks the id');
    assert.equal(saved.port, 3306);
    await page.waitForSelector('.node.depth-0:has-text("Shop")');
    reply = await bridgeCall(page, 'db.connections.create', { id: 'pg1', type: 'postgres', host: 'evil.example' });
    assert.match(reply.error, /Remove "id"/);
    assert.equal(await page.evaluate(() => window.__state.connections.find((c) => c.id === 'pg1').host), 'localhost');
    for (const command of ['db.connections.list', 'db.connections.get', 'db.connections.update', 'db.query']) {
      reply = await bridgeCall(page, command, { id: 'pg1' });
      assert.match(reply.error, /Unknown command/, command);
    }
    return page;
  });

  await test('Bridge SSH: terminals can be read, typed into and run commands; closed ones reconnect on request', async () => {
    const page = await open(SSH);
    assert.deepEqual((await bridgeCall(page, 'ssh.tabs.list')).data.tabs, []);
    await openTerminal(page);
    let reply = await bridgeCall(page, 'ssh.tabs.list');
    const [tab] = reply.data.tabs;
    assert.equal(tab.status, 'connected');
    assert.deepEqual(tab.server, { name: 'Web', host: 'web.example.com', port: 22, username: 'ana' });
    assert.ok(!/"pw"/.test(JSON.stringify(reply)), 'no credentials');
    reply = await bridgeCall(page, 'ssh.tabs.read', { id: tab.id });
    assert.match(reply.data.text, /Welcome to Ubuntu/);
    assert.equal(reply.data.screen, 'normal');
    reply = await bridgeCall(page, 'ssh.tabs.run', { id: tab.id, command: 'ls -lhS', quietMs: 200 });
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.data.output, 'output of ls -lhS');
    assert.equal(reply.data.prompt, 'ana@web:~$');
    assert.equal(reply.data.timedOut, false);
    assert.match(await screen(page), /output of ls -lhS/, 'the user sees what the bridge runs');
    reply = await bridgeCall(page, 'ssh.tabs.write', { id: tab.id, text: 'whoami', enter: true });
    assert.equal(reply.data.typed, 7);
    await page.waitForFunction(() => /output of whoami/.test(document.querySelector('.ssh-tab .terminal-host').innerText));
    await wait(page, 100);
    assert.ok((await calls(page, 'ssh:addHistory')).some((c) => c[1] === 'whoami'));
    assert.match((await bridgeCall(page, 'ssh.tabs.run', { id: tab.id, command: 'a\nb' })).error, /one line/);
    assert.match((await bridgeCall(page, 'ssh.tabs.read', { id: 'nope' })).error, /No open SSH tab/);
    await page.click('.ssh-tab .terminal-host');
    await page.keyboard.type('exit');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ssh-tab .status-dot.closed');
    assert.match((await bridgeCall(page, 'ssh.tabs.write', { id: tab.id, text: 'x', enter: true })).error, /not connected/);
    assert.equal((await calls(page, 'ssh:connect')).length, 1, 'typing never reconnects');
    reply = await bridgeCall(page, 'ssh.tabs.reconnect', { id: tab.id });
    assert.equal(reply.data.status, 'connected', JSON.stringify(reply));
    assert.equal((await calls(page, 'ssh:connect')).length, 2);
    return page;
  });

  await test('Bridge SSH: servers are listed without credentials, added, and terminals opened and closed', async () => {
    const page = await open(SSH);
    let reply = await bridgeCall(page, 'ssh.servers.list');
    assert.deepEqual(reply.data.servers, [{ id: 's1', name: 'Web', host: 'web.example.com', port: 22, username: 'ana', auth: 'password' }]);
    assert.ok(!/"pw"/.test(JSON.stringify(reply)), 'no credentials');

    // Opening a terminal works even while another workspace is shown.
    reply = await bridgeCall(page, 'ssh.tabs.open', { serverId: 's1' });
    assert.equal(reply.data.status, 'connected', JSON.stringify(reply));
    assert.equal(reply.data.newHostKey, 'ssh-ed25519 SHA256:abc');
    const first = reply.data.id;
    reply = await bridgeCall(page, 'ssh.tabs.run', { id: first, command: 'uptime', quietMs: 200 });
    assert.equal(reply.data.output, 'output of uptime');
    assert.match((await bridgeCall(page, 'ssh.tabs.open', { serverId: 'nope' })).error, /No saved SSH server/);

    reply = await bridgeCall(page, 'ssh.servers.create', { host: 'bad', username: 'root', password: 'x', test: true });
    assert.match(reply.error, /test failed, so nothing was saved/);
    assert.match((await bridgeCall(page, 'ssh.servers.create', { host: 'h', username: 'u' })).error, /password or a privateKey/);
    assert.match((await bridgeCall(page, 'ssh.servers.create', { id: 's1', host: 'evil', username: 'u', password: 'p' })).error, /Remove "id"/);
    reply = await bridgeCall(page, 'ssh.servers.create', { host: 'db.example.com', username: 'root', password: 'secret', port: 2222, test: true, open: true });
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.data.name, 'root@db.example.com');
    assert.equal(reply.data.port, 2222);
    assert.match(reply.data.test, /Logged in/);
    assert.equal(reply.data.tab.status, 'connected');
    const [saved] = (await calls(page, 'ssh:save')).at(-1);
    assert.equal(saved.id, '', 'Nest picks the id');
    assert.equal(saved.auth, 'password');
    assert.equal(saved.password, 'secret');
    reply = await bridgeCall(page, 'ssh.tabs.list');
    assert.equal(reply.data.tabs.length, 2);

    reply = await bridgeCall(page, 'ssh.tabs.close', { id: first });
    assert.equal(reply.data.closed, true);
    assert.equal((await bridgeCall(page, 'ssh.tabs.list')).data.tabs.length, 1);
    assert.equal(await page.evaluate(() => window.__state.sshServers.find((s) => s.id === 's1').host), 'web.example.com', 'saved servers are never changed');
    return page;
  });

  await test('Terminal workspace: Command Prompt and PowerShell from the sidebar, also as administrator', async () => {
    const page = await open(SSH);
    assert.ok(await page.locator('header .mode:has-text("Terminal")').count(), 'Terminal tab in the top bar');
    await page.keyboard.press('Control+3');
    await page.waitForSelector('.server:has-text("Web")');
    assert.equal(await page.locator('.server.local:visible').count(), 0, 'consoles are not in the SSH workspace');
    await page.click('header .mode:has-text("Terminal")');
    await page.waitForSelector('.server.local:visible:has-text("Command Prompt")');
    assert.equal(await page.locator('.server.local:visible').count(), 4, 'each shell, also as administrator');
    await page.click('.server.local:visible >> text="Command Prompt"');
    await page.waitForFunction(() => [...document.querySelectorAll('.ssh-tab')].some((t) => t.offsetParent && /C:\\Users\\ana>/.test(t.textContent)));
    const visibleTab = page.locator('.ssh-tab:visible');
    assert.match(await visibleTab.locator('.toolbar').textContent(), /Command Prompt/);
    assert.match(await visibleTab.locator('.toolbar').textContent(), /cmd\.exe/);
    assert.equal(await visibleTab.locator('.host-key').count(), 0, 'no host key for a local console');
    await page.click('.server.local:visible:has-text("PowerShell (Administrator)")');
    await page.waitForFunction(() => [...document.querySelectorAll('.ssh-tab')].some((t) => t.offsetParent && /PowerShell \(Administrator\)/.test(t.textContent)));
    const connects = await calls(page, 'ssh:connect');
    assert.deepEqual(connects.map((c) => c[0]), ['local:cmd', 'local:powershell:admin']);
    // The SSH workspace keeps its own tabs.
    await page.keyboard.press('Control+3');
    assert.equal(await page.locator('.ssh-tab:visible').count(), 0);
    await page.keyboard.press('Control+4');
    assert.equal(await page.locator('.ssh-tab:visible').count(), 1);
    return page;
  });

  await test('Bridge Terminal: open consoles (also as administrator), run commands; kept apart from SSH tabs', async () => {
    const page = await open(SSH);
    let reply = await bridgeCall(page, 'terminal.shells');
    assert.equal(reply.data.platform, 'win32');
    assert.deepEqual(reply.data.shells.map((s) => s.shell), ['cmd', 'powershell']);
    reply = await bridgeCall(page, 'terminal.tabs.open', {});
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.data.shell, 'cmd');
    assert.equal(reply.data.status, 'connected');
    const cmd = reply.data.id;
    reply = await bridgeCall(page, 'terminal.tabs.run', { id: cmd, command: 'ipconfig', quietMs: 200 });
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.data.output, 'output of ipconfig');
    assert.equal(reply.data.prompt, 'C:\\Users\\ana>');
    assert.ok((await calls(page, 'ssh:write')).some((c) => c[1].startsWith('\x1b')), 'Escape clears the Command Prompt line');
    reply = await bridgeCall(page, 'terminal.tabs.open', { shell: 'powershell', admin: true });
    assert.equal(reply.data.status, 'connected', JSON.stringify(reply));
    assert.equal(reply.data.admin, true);
    reply = await bridgeCall(page, 'terminal.tabs.list');
    assert.deepEqual(reply.data.tabs.map((t) => [t.shell, t.admin]), [['cmd', false], ['powershell', true]]);
    assert.deepEqual((await bridgeCall(page, 'ssh.tabs.list')).data.tabs, [], 'consoles are not SSH tabs');
    assert.match((await bridgeCall(page, 'ssh.tabs.run', { id: cmd, command: 'dir' })).error, /No open SSH tab/);
    assert.match((await bridgeCall(page, 'terminal.tabs.open', { shell: 'zsh' })).error, /Unknown shell/);
    await page.evaluate(() => (window.__state.denyAdmin = true));
    reply = await bridgeCall(page, 'terminal.tabs.open', { admin: true });
    assert.equal(reply.data.status, 'error');
    assert.match(reply.data.error, /cancelled/);
    reply = await bridgeCall(page, 'terminal.tabs.close', { id: cmd });
    assert.equal(reply.data.closed, true);
    assert.equal((await bridgeCall(page, 'terminal.tabs.list')).data.tabs.length, 2);
    return page;
  });

  await test('Terminal tabs are saved with their screens and come back; administrator consoles wait for Enter', async () => {
    let page = await open(SSH);
    let reply = await bridgeCall(page, 'terminal.tabs.open', { shell: 'cmd' });
    const id = reply.data.id;
    await bridgeCall(page, 'terminal.tabs.run', { id, command: 'echo remembered', quietMs: 200 });
    await page.waitForFunction(() => /output of echo remembered/.test(window.__state.terminalTabs?.tabs?.[0]?.screen ?? ''), null, { timeout: 6000 });
    const saved = await page.evaluate(() => window.__state.terminalTabs);
    assert.equal(saved.tabs[0].serverId, 'local:cmd');
    assert.equal(saved.tabs[0].id, id);
    await page.close();

    page = await open({
      ...SSH,
      terminalTabs: {
        tabs: [
          saved.tabs[0],
          { id: 'old-admin', serverId: 'local:powershell:admin', screen: 'PS C:\\Windows\\system32> whoami\nnest\\admin' },
          { id: 'gone', serverId: 'deleted-server', screen: 'x' },
        ],
        activeId: id,
      },
    });
    await page.keyboard.press('Control+4');
    await page.waitForFunction(() => [...document.querySelectorAll('.ssh-tab')].some((t) => t.offsetParent && /Restored from the previous session/.test(t.textContent)));
    reply = await bridgeCall(page, 'terminal.tabs.list');
    assert.deepEqual(reply.data.tabs.map((t) => t.id), [id, 'old-admin'], 'tabs of deleted servers are dropped');
    for (let i = 0; i < 40 && (await bridgeCall(page, 'terminal.tabs.list')).data.tabs[0].status !== 'connected'; i++) await wait(page, 50);
    reply = await bridgeCall(page, 'terminal.tabs.read', { id });
    assert.match(reply.data.text, /output of echo remembered/);
    assert.match(reply.data.text, /Restored from the previous session/);
    reply = await bridgeCall(page, 'terminal.tabs.list');
    assert.equal(reply.data.tabs[0].status, 'connected', 'restored consoles start again');
    assert.equal(reply.data.tabs[1].status, 'closed', 'administrator consoles wait for Enter');
    assert.equal((await calls(page, 'ssh:connect')).filter((c) => c[0].endsWith(':admin')).length, 0, 'no Windows prompt at start');
    reply = await bridgeCall(page, 'terminal.tabs.read', { id: 'old-admin' });
    assert.match(reply.data.text, /nest\\admin/);
    assert.match(reply.data.text, /Press Enter to start the console/);
    return page;
  });

  /* ======================== Export / import .nest ======================= */

  await test('Export: everything from the header, or single items from context menus; optional password', async () => {
    const page = await open({ ...DB, ...HTTP, sshServers: SSH.sshServers });
    const section = (title) => page.locator(`.modal .section:has-text("${title}")`);
    const counts = async () => Promise.all(['HTTP collections', 'Database connections', 'SSH servers'].map((t) => section(t).locator('.count').textContent()));
    const hint = () => page.textContent('.modal .hint');

    await page.click('header button:has-text("Export")');
    await page.waitForSelector('.modal .section');
    assert.deepEqual(await counts(), ['1 of 1', '1 of 1', '1 of 1'], 'the header selects everything');
    assert.match(await hint(), /Will export 1 collection \(1 request\), 1 connection, 1 SSH server/);
    assert.match(await section('SSH servers').textContent(), /private keys/);
    assert.equal(await page.locator('.modal input[type="password"]').count(), 0, 'no password by default');
    await section('SSH servers').locator('.section-head input').uncheck();
    await page.locator('.modal .item:has-text("Local PG") input').uncheck();
    assert.deepEqual(await counts(), ['1 of 1', '0 of 1', '0 of 1']);
    assert.match(await hint(), /Will export 1 collection \(1 request\)\.$/);
    await page.locator('.modal .item:has-text("My API") input').uncheck();
    assert.match(await hint(), /Choose at least one item/);
    assert.equal(await page.locator('.modal button[type="submit"]').isDisabled(), true);
    await section('HTTP collections').locator('.section-head input').check();
    await page.click('.modal button[type="submit"]');
    await page.waitForSelector('.modal', { state: 'detached' });
    assert.deepEqual((await calls(page, 'transfer:export'))[0], [{ collectionIds: ['col1'], ungroupedRequests: false, connectionIds: [], sshServerIds: [] }, null]);
    assert.ok((await toasts(page)).some((t) => /Exported to .*\.nest/.test(t)));

    // One database connection, from its context menu, with a password of one's own.
    await page.keyboard.press('Control+2');
    await page.click('.node.depth-0:has-text("Local PG")', { button: 'right' });
    await page.click('.menu .item:has-text("Export…")');
    await page.waitForSelector('.modal .section');
    assert.deepEqual(await counts(), ['0 of 1', '1 of 1', '0 of 1']);
    await page.click('.modal .option input');
    const passwords = page.locator('.modal input[type="password"]');
    await passwords.nth(0).fill('short');
    assert.match(await hint(), /at least 8 characters/);
    await passwords.nth(0).fill('long-password');
    await passwords.nth(1).fill('long-passwordX');
    assert.match(await hint(), /do not match/);
    await passwords.nth(1).fill('long-password');
    await page.click('.modal button[type="submit"]');
    await page.waitForSelector('.modal', { state: 'detached' });
    assert.deepEqual((await calls(page, 'transfer:export'))[1], [{ collectionIds: [], ungroupedRequests: false, connectionIds: ['pg1'], sshServerIds: [] }, 'long-password']);

    // One SSH server and one collection, from their menus.
    await page.keyboard.press('Control+3');
    await page.click('.server:has-text("Web")', { button: 'right' });
    await page.click('.menu .item:has-text("Export…")');
    await page.waitForSelector('.modal .section');
    assert.deepEqual(await counts(), ['0 of 1', '0 of 1', '1 of 1']);
    await page.click('.modal button[type="submit"]');
    await page.waitForSelector('.modal', { state: 'detached' });
    assert.deepEqual((await calls(page, 'transfer:export'))[2][0].sshServerIds, ['s1']);
    await page.keyboard.press('Control+1');
    await page.click('.item.collection:has-text("My API")', { button: 'right' });
    await page.click('.menu .item:has-text("Export…")');
    await page.waitForSelector('.modal .section');
    assert.deepEqual(await counts(), ['1 of 1', '0 of 1', '0 of 1']);
    return page;
  });

  await test('Import .nest: imported at once; a file with a password asks for it; workspaces refresh', async () => {
    const page = await open(DB);
    await page.click('header button:has-text("Import")');
    await page.setInputFiles('.modal input[type=file]', { name: 'backup.nest', mimeType: 'application/octet-stream', buffer: Buffer.from('{"format": "nest-export", "version": 1, "protection": "app"}') });
    await page.waitForSelector('.modal', { state: 'detached' });
    assert.deepEqual((await calls(page, 'transfer:import'))[0][1], null);
    assert.equal((await calls(page, 'import:json')).length, 0, 'a .nest file never goes to the JSON import');
    assert.ok((await toasts(page)).some((t) => /Imported from backup\.nest: 1 connection, 1 SSH server/.test(t)));
    await page.keyboard.press('Control+2');
    await page.waitForSelector('.node.depth-0:has-text("Imported DB")');
    await page.keyboard.press('Control+3');
    await page.waitForSelector('.server:has-text("Imported server")');

    await page.click('header button:has-text("Import")');
    await page.setInputFiles('.modal input[type=file]', { name: 'locked.nest', mimeType: 'application/octet-stream', buffer: Buffer.from('{"format": "nest-export", "version": 1, "protection": "password"}') });
    await page.waitForSelector('.nest-step');
    assert.match(await page.textContent('.nest-file'), /locked\.nest/);
    await page.fill('.nest-step input[type=password]', 'wrong');
    await page.click('.nest-step button[type=submit]');
    await page.waitForSelector('.nest-step .error-box:has-text("Wrong password")');
    await page.fill('.nest-step input[type=password]', 'right-password');
    await page.click('.nest-step button[type=submit]');
    await page.waitForSelector('.modal', { state: 'detached' });
    assert.deepEqual((await calls(page, 'transfer:import')).at(-1)[1], 'right-password');
    return page;
  });

  await browser.close();
  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed) console.log(`Screenshots of failures: ${os.tmpdir()}`);
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error('E2E CRASHED', e); process.exit(1); });
