const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.webmanifest': 'application/manifest+json',
};

function loopbackUrl(value) {
  const text = String(value ?? '').trim();
  const message = 'Enter a localhost address, such as http://localhost:3000.';
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : 'http://' + text);
  } catch {
    throw new Error(message);
  }
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password) {
    throw new Error(message);
  }
  return url;
}

function listen(server, port, hostname = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: hostname, exclusive: true }, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

async function availablePort(port = 0, hostname) {
  const probe = await listen(net.createServer(), port, hostname);
  const selected = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return selected;
}

async function findFile(root, parts) {
  let filename = await fs.realpath(path.join(root, ...parts));
  let stat = await fs.stat(filename);
  if (stat.isDirectory()) {
    filename = await fs.realpath(path.join(filename, 'index.html'));
    stat = await fs.stat(filename);
  }
  const relative = path.relative(root, filename);
  if (path.isAbsolute(relative) || relative.split(path.sep).some((part) => part.startsWith('.')) || !stat.isFile()) {
    throw new Error('File outside public directory');
  }
  return { filename, stat };
}

async function serveFile(root, request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-cache');
  if (!['GET', 'HEAD'].includes(request.method)) {
    return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
  }

  try {
    const pathname = decodeURIComponent(request.url.split('?')[0]);
    const parts = pathname.split('/').filter(Boolean);
    if (parts.some((part) => part.startsWith('.') || /[\\\0]/.test(part))) {
      return response.writeHead(404).end('File not found');
    }
    let file;
    try {
      file = await findFile(root, parts);
    } catch (error) {
      const isAppRoute = error.code === 'ENOENT' && !path.extname(pathname) &&
        String(request.headers.accept).includes('text/html');
      if (!isAppRoute) throw error;
      file = await findFile(root, ['index.html']);
    }
    const { filename, stat } = file;
    const range = request.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
    const length = stat.size;
    const start = range ? (range[1] ? Number(range[1]) : Math.max(0, length - Number(range[2]))) : 0;
    const end = range?.[1] && range[2] ? Math.min(Number(range[2]), length - 1) : length - 1;
    if (range && (start > end || start >= length)) {
      return response.writeHead(416, { 'Content-Range': 'bytes */' + length }).end();
    }
    response.setHeader('Content-Type', types[path.extname(filename).toLowerCase()] || 'application/octet-stream');
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Content-Length', end - start + 1);
    if (range) response.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + length);
    response.writeHead(range ? 206 : 200);
    if (request.method === 'HEAD' || length === 0) return response.end();
    const stream = createReadStream(filename, { start, end });
    stream.on('error', () => response.destroy());
    response.on('close', () => stream.destroy());
    stream.pipe(response);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('File not found');
  }
}

async function serveFolder(folder, port) {
  const root = await fs.realpath(folder);
  await findFile(root, ['index.html']);
  const server = http.createServer((request, response) => {
    if (request.headers.host !== '127.0.0.1:' + server.address()?.port) {
      return response.writeHead(421).end();
    }
    void serveFile(root, request, response);
  });
  return listen(server, port);
}

function stopServing(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

function launchProcess(entry, url) {
  const windows = process.platform === 'win32';
  const shell = windows ? true : '/bin/sh';
  const extraPaths = process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [];
  const customPath = [process.env.PATH, ...extraPaths].filter(Boolean).join(path.delimiter);
  return spawn(entry.command, {
    shell, cwd: entry.folder, detached: !windows, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: customPath, PORT: url.port || (url.protocol === 'https:' ? '443' : '80'),
      HOST: url.hostname === '[::1]' ? '::1' : url.hostname, FORCE_COLOR: '0' },
  });
}

function terminate(child, signal) {
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => child.kill());
    } else {
      process.kill(-child.pid, signal);
    }
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function canConnect(url) {
  return new Promise((resolve) => {
    const socket = net.createConnection({
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      host: url.hostname === '[::1]' ? '::1' : url.hostname,
    });
    const finish = (result) => { socket.destroy(); resolve(result); };
    socket.setTimeout(350, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => finish(true));
  });
}

class Hosts {
  constructor(changed) {
    this.changed = changed;
    this.entries = new Map();
  }

  snapshot(id) {
    const state = this.entries.get(id);
    return state ? { status: state.status, text: state.text, error: state.error } :
      { status: 'stopped', text: '', error: '' };
  }

  log(id, state, text) {
    state.text = (state.text + text).slice(-36000);
    this.changed(id);
  }

  async start(entry) {
    const { id } = entry;
    if (entry.kind === 'link' || ['starting', 'running', 'stopping'].includes(this.snapshot(id).status)) return;
    const state = { status: 'starting', text: '', error: '' };
    this.entries.set(id, state);
    this.changed(id);

    try {
      const url = loopbackUrl(entry.url);
      if (entry.kind === 'static') {
        state.pending = serveFolder(entry.folder, Number(url.port)).then(async (server) => {
          if (state.status === 'starting') state.server = server;
          else await stopServing(server);
        });
        await state.pending;
        state.pending = null;
        if (state.status !== 'starting') return;
        this.log(id, state, 'Serving ' + entry.folder + '\nListening at ' + url.href + '\n');
      } else {
        if (await canConnect(url)) throw new Error('This port is already in use. Change the app address or stop the other server.');
        if (state.status !== 'starting') return;
        const child = launchProcess(entry, url);
        state.child = child;
        state.closed = new Promise((resolve) => child.once('close', (code, signal) => {
          if (['starting', 'running'].includes(state.status)) {
            terminate(child, 'SIGTERM');
            state.status = code === 0 ? 'stopped' : 'error';
            state.error = code === 0 ? '' : 'Process exited (' + (signal || code || 'launch failed') + ').';
          }
          this.log(id, state, '\nProcess exited (' + (signal || code) + ').\n');
          resolve();
        }));
        child.once('error', (error) => {
          if (state.status !== 'starting') return;
          state.status = 'error';
          state.error = error.message;
          this.log(id, state, error.message + '\n');
        });
        child.stdout.setEncoding('utf8').on('data', (output) => this.log(id, state, output));
        child.stderr.setEncoding('utf8').on('data', (output) => this.log(id, state, output));
        this.log(id, state, '$ ' + entry.command + '\nWaiting for ' + entry.url + '\n');
        const deadline = Date.now() + 30000;
        while (state.status === 'starting' && !(await canConnect(url))) {
          if (Date.now() >= deadline) {
            state.error = 'The app did not start listening within 30 seconds. Check its command and port.';
            await this.stop(id);
            state.status = 'error';
            this.log(id, state, state.error + '\n');
            return;
          }
          await delay(200);
        }
      }
      if (state.status === 'starting') {
        state.status = 'running';
        this.changed(id);
      }
    } catch (error) {
      if (state.status !== 'starting') return;
      state.status = 'error';
      state.error = error.code === 'EADDRINUSE' ? 'This port is already in use.' :
        error.code === 'ENOENT' && entry.kind === 'static' ? 'No index.html was found in the selected folder.' : error.message;
      this.log(id, state, state.error + '\n');
    }
  }

  async stop(id) {
    const state = this.entries.get(id);
    if (!state) return;
    if (state.stopTask) return state.stopTask;
    if (!['starting', 'running'].includes(state.status)) return;
    state.status = 'stopping';
    state.stopTask = (async () => {
      this.changed(id);
      await state.pending?.catch(() => {});
      if (state.server) await stopServing(state.server);
      if (state.child) {
        terminate(state.child, 'SIGTERM');
        await Promise.race([state.closed, delay(1400)]);
        terminate(state.child, 'SIGKILL');
        await Promise.race([state.closed, delay(500)]);
      }
      state.status = 'stopped';
      this.log(id, state, 'Stopped.\n');
    })();
    try {
      await state.stopTask;
    } finally {
      state.stopTask = null;
    }
  }

  async close() {
    await Promise.allSettled([...this.entries.keys()].map((id) => this.stop(id)));
  }
}

module.exports = { Hosts, availablePort, loopbackUrl, serveFolder };
