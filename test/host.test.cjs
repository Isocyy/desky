const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { availablePort, Hosts, loopbackUrl, serveFolder } = require('../src/host.cjs');

test('static hosting serves assets, deep links and byte ranges from a loopback address', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'desky-static-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'public');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'index.html'), '<main>App</main>');
  await fs.writeFile(path.join(root, 'app.js'), 'const greeting = "hello";');
  await fs.writeFile(path.join(folder, 'other.txt'), 'private');
  await fs.writeFile(path.join(root, '.env'), 'private');
  await fs.symlink(path.join(folder, 'other.txt'), path.join(root, 'other.txt'));

  const server = await serveFolder(root, 0);
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.equal(await (await fetch(origin)).text(), '<main>App</main>');
  assert.equal(await (await fetch(origin + '/routes/example', { headers: { Accept: 'text/html' } })).text(), '<main>App</main>');
  const asset = await fetch(origin + '/app.js', { headers: { Range: 'bytes=0-4' } });
  assert.equal(asset.status, 206);
  assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await asset.text(), 'const');
  for (const requested of ['/missing.js', '/.env', '/other.txt']) {
    assert.equal((await fetch(origin + requested)).status, 404);
  }
});

test('a hosted command can listen, produce logs, and release its port when stopped', async (t) => {
  const port = await availablePort();
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'desky-command-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.writeFile(path.join(folder, 'server.cjs'), `
    const server = require('node:http').createServer((_request, response) => response.end('ready'));
    server.listen(process.env.PORT, process.env.HOST, () => console.log('Listening from project'));
  `);
  const hosts = new Hosts(() => {});
  t.after(() => hosts.close());
  const url = 'http://127.0.0.1:' + port;
  await hosts.start({ id: 'command', kind: 'command', command: '"' + process.execPath + '" server.cjs', folder, url });
  assert.equal(hosts.snapshot('command').status, 'running');
  assert.match(hosts.snapshot('command').text, /Listening from project/);
  assert.equal(await (await fetch(url)).text(), 'ready');
  await hosts.stop('command');
  assert.equal(hosts.snapshot('command').status, 'stopped');
  assert.equal(await availablePort(port), port);
});

test('local app addresses accept loopback HTTP and HTTPS', () => {
  assert.equal(loopbackUrl('localhost:5173/notes').href, 'http://localhost:5173/notes');
  assert.equal(loopbackUrl('https://[::1]:5173/').origin, 'https://[::1]:5173');
  for (const address of ['https://example.com', 'https://localhost@example.com', 'https://me@localhost']) {
    assert.throws(() => loopbackUrl(address));
  }
});
