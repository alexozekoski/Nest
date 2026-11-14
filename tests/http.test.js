/*
 * HTTP client edge cases against a local server (no internet needed).
 * Usage: node http.test.js <compiled-dir>
 */
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const assert = require('assert/strict');

const { HttpClient } = require(path.join(path.resolve(process.argv[2]), 'electron/http/HttpClient.js'));

const BIG = 'x'.repeat(5 * 1024 * 1024);
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    switch (url.pathname) {
      case '/echo':
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
      case '/gzip':
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Encoding', 'gzip');
        return res.end(zlib.gzipSync(JSON.stringify({ compressed: true, text: 'olá' })));
      case '/empty':
        res.statusCode = 204;
        return res.end();
      case '/latin1':
        res.setHeader('Content-Type', 'text/plain; charset=iso-8859-1');
        return res.end(Buffer.from('ação é ótima', 'latin1'));
      case '/big':
        res.setHeader('Content-Type', 'text/plain');
        return res.end(BIG);
      case '/loop':
        res.statusCode = 302;
        res.setHeader('Location', '/loop');
        return res.end();
      case '/cookies':
        res.setHeader('Set-Cookie', ['a=1; Path=/', 'b=2; Path=/']);
        return res.end('ok');
      case '/notype':
        return res.end(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
      case '/error':
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/problem+json');
        return res.end(JSON.stringify({ title: 'Boom' }));
      default:
        res.statusCode = 404;
        return res.end('not found');
    }
  });
});

const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['PASS', name]); }
  catch (error) { results.push(['FAIL', name, error.message.split('\n').slice(0, 4).join(' | ')]); }
}

server.listen(0, '127.0.0.1', async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = new HttpClient();
  let n = 0;
  const send = (overrides) =>
    client.send({
      executionId: `e${++n}`, method: 'GET', url: `${base}/echo`, headers: [],
      body: { mode: 'none', raw: '', form: [] }, auth: { type: 'none', token: '', username: '', password: '' },
      settings: { timeoutMs: 10000, followRedirects: true }, ...overrides,
    });

  await test('gzip responses are decompressed', async () => {
    const res = await send({ url: `${base}/gzip` });
    assert.deepEqual(JSON.parse(res.body), { compressed: true, text: 'olá' });
  });

  await test('204 No Content', async () => {
    const res = await send({ url: `${base}/empty` });
    assert.equal(res.status, 204);
    assert.equal(res.body, '');
    assert.equal(res.sizeBytes, 0);
  });

  await test('HEAD request', async () => {
    const res = await send({ method: 'HEAD', url: `${base}/echo` });
    assert.equal(res.status, 200);
    assert.equal(res.body, '');
  });

  await test('non UTF-8 charset is decoded correctly', async () => {
    const res = await send({ url: `${base}/latin1` });
    assert.equal(res.body, 'ação é ótima');
  });

  await test('5 MB body', async () => {
    const res = await send({ url: `${base}/big` });
    assert.equal(res.sizeBytes, BIG.length);
    assert.equal(res.body.length, BIG.length);
  });

  await test('redirect loop gives a readable error', async () => {
    await assert.rejects(send({ url: `${base}/loop` }), (e) => /redirect/i.test(e.message));
  });

  await test('multiple Set-Cookie headers are kept separately', async () => {
    const res = await send({ url: `${base}/cookies` });
    const cookies = res.headers.filter(([k]) => k === 'set-cookie').map(([, v]) => v);
    assert.deepEqual(cookies, ['a=1; Path=/', 'b=2; Path=/']);
  });

  await test('binary without content type is base64', async () => {
    const res = await send({ url: `${base}/notype` });
    assert.equal(res.bodyEncoding, 'base64');
  });

  await test('5xx with problem+json is text', async () => {
    const res = await send({ url: `${base}/error` });
    assert.equal(res.status, 500);
    assert.equal(res.bodyEncoding, 'utf8');
  });

  await test('unicode and spaces in URL are encoded', async () => {
    const res = await send({ url: `${base}/echo?q=café com leite&tag=a&tag=b` });
    const echo = JSON.parse(res.body);
    assert.equal(echo.url, '/echo?q=caf%C3%A9%20com%20leite&tag=a&tag=b');
  });

  await test('invalid header name is reported', async () => {
    await assert.rejects(send({ headers: [{ id: '1', key: 'Bad Header', value: 'x', enabled: true }] }), /Invalid header/);
  });

  await test('header value with a line break is reported', async () => {
    await assert.rejects(send({ headers: [{ id: '1', key: 'X-A', value: 'a\nb', enabled: true }] }), /Invalid header/);
  });

  await test('manual Authorization header wins over auth settings', async () => {
    const res = await send({
      headers: [{ id: '1', key: 'authorization', value: 'Token manual', enabled: true }],
      auth: { type: 'basic', token: '', username: 'u', password: 'p' },
    });
    assert.equal(JSON.parse(res.body).headers.authorization, 'Token manual');
  });

  await test('custom Content-Type is respected for JSON bodies', async () => {
    const res = await send({
      method: 'POST',
      headers: [{ id: '1', key: 'Content-Type', value: 'application/vnd.api+json', enabled: true }],
      body: { mode: 'json', raw: '{"a":1}', form: [] },
    });
    assert.equal(JSON.parse(res.body).headers['content-type'], 'application/vnd.api+json');
  });

  await test('DELETE can carry a body', async () => {
    const res = await send({ method: 'DELETE', body: { mode: 'json', raw: '{"ids":[1,2]}', form: [] } });
    const echo = JSON.parse(res.body);
    assert.equal(echo.method, 'DELETE');
    assert.equal(echo.body, '{"ids":[1,2]}');
  });

  await test('QUERY method is sent with its body', async () => {
    const res = await send({ method: 'QUERY', body: { mode: 'json', raw: '{"filter":{"status":"open"}}', form: [] } });
    const echo = JSON.parse(res.body);
    assert.equal(echo.method, 'QUERY');
    assert.equal(echo.body, '{"filter":{"status":"open"}}');
    assert.equal(echo.headers['content-type'], 'application/json');
  });

  await test('disabled form fields and empty keys are skipped', async () => {
    const res = await send({
      method: 'POST',
      body: { mode: 'form-urlencoded', raw: '', form: [
        { id: '1', key: 'a', value: '1', enabled: true },
        { id: '2', key: 'b', value: '2', enabled: false },
        { id: '3', key: '  ', value: '3', enabled: true },
      ] },
    });
    assert.equal(JSON.parse(res.body).body, 'a=1');
  });

  await test('URL without scheme and with port', async () => {
    const res = await send({ url: `127.0.0.1:${server.address().port}/echo` });
    assert.equal(res.status, 200);
  });

  await test('invalid URL is reported', async () => {
    await assert.rejects(send({ url: 'http://' }), /Invalid URL/);
    await assert.rejects(send({ url: 'ftp://files.example.com' }), /Unsupported protocol/);
  });

  await test('cancelling an unknown request does not throw', async () => {
    client.cancel('nope');
  });

  await test('404 is a response, not an error', async () => {
    const res = await send({ url: `${base}/missing` });
    assert.equal(res.status, 404);
    assert.equal(res.statusText, 'Not Found');
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  server.close();
  process.exitCode = failed ? 1 : 0;
});
