const { app, BrowserWindow, WebContentsView, Menu, clipboard, dialog, ipcMain, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Hosts, availablePort, loopbackUrl } = require('./host.cjs');

app.setName('Desky');
if (process.env.DESKY_DATA_DIR) app.setPath('userData', process.env.DESKY_DATA_DIR);

let window;
let quitting = false;
let entries = [];
let registry;
let saveQueue = Promise.resolve();
let activeId = null;
const views = new Map();
const hosts = new Hosts((id) => send('runtime', id, hosts.snapshot(id)));

function send(event, ...args) {
  if (window && !window.isDestroyed()) window.webContents.send(event, ...args);
}

async function readLibrary() {
  try {
    entries = JSON.parse(await fs.readFile(registry, 'utf8'));
    if (!Array.isArray(entries)) throw new Error('Expected a list of apps.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function updateLibrary(change) {
  const operation = saveQueue.then(async () => {
    const next = await change(entries);
    await fs.mkdir(path.dirname(registry), { recursive: true });
    const temporary = registry + '.tmp';
    await fs.writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(temporary, registry);
    entries = next;
    return entries;
  });
  saveQueue = operation.catch(() => {});
  return operation;
}

function getEntry(id) {
  const entry = entries.find((item) => item.id === id);
  if (!entry) throw new Error('This app is no longer in the library.');
  return entry;
}

async function folderPath(input) {
  const folder = await fs.realpath(String(input || ''));
  if (!(await fs.stat(folder)).isDirectory()) throw new Error('Choose a project folder.');
  return folder;
}

async function saveEntry(input) {
  return updateLibrary(async (items) => {
    const previous = input.id ? getEntry(input.id) : null;
    const id = previous?.id || randomUUID();
    const kind = input.kind;
    if (!['static', 'command', 'link'].includes(kind)) throw new Error('Choose how the app is hosted.');
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 80) throw new Error('Enter an app name of up to 80 characters.');
    const folder = kind === 'link' ? '' : await folderPath(input.folder);
    const command = kind === 'command' ? String(input.command ?? '').trim() : '';
    if (kind === 'command' && !command) throw new Error('Enter a start command.');
    let url = input.url;
    if (kind === 'static') {
      let port = previous?.kind === 'static' ? Number(new URL(previous.url).port) : 0;
      while (!port || items.some((item) => item.id !== id && new URL(item.url).port === String(port))) {
        port = await availablePort();
      }
      url = 'http://127.0.0.1:' + port;
    }
    url = loopbackUrl(url).href;
    if (kind !== 'link' && items.some((item) => item.id !== id && item.kind !== 'link' &&
        new URL(item.url).port === new URL(url).port)) {
      throw new Error('Another hosted app uses that port. Enter a different port.');
    }
    const changedRuntime = previous && [kind, folder, command, url].some((value, index) =>
      value !== [previous.kind, previous.folder, previous.command, previous.url][index]);
    if (changedRuntime) {
      await hosts.stop(id);
      destroyView(id);
    }
    const entry = { id, name, kind, folder, command, url };
    return previous ? items.map((item) => item.id === id ? entry : item) : [...items, entry];
  });
}

function locateView(id) {
  const entry = getEntry(id);
  let view = views.get(id);
  if (view) return view;

  const target = loopbackUrl(entry.url);
  const appSession = session.fromPartition('persist:desky-app-' + id);
  appSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  appSession.setPermissionCheckHandler(() => false);
  view = new WebContentsView({
    webPreferences: { session: appSession, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  view.setVisible(false);
  view.setBackgroundColor('#f6f6ef');
  window.contentView.addChildView(view);
  views.set(id, view);

  const contents = view.webContents;
  const allowNavigation = (event, url) => {
    try {
      if (loopbackUrl(url).origin === target.origin) return;
    } catch {}
    event.preventDefault();
    send('page-error', id, 'This app tried to open a different address. Open it in your system browser if needed.');
  };
  const publish = () => send('navigation', id, navigation(id));
  contents.on('will-navigate', (event, legacyUrl) => allowNavigation(event, event.url || legacyUrl));
  contents.on('will-redirect', (event, legacyUrl) => {
    if (event.isMainFrame === false) return;
    allowNavigation(event, event.url || legacyUrl);
  });
  contents.on('did-navigate', publish);
  contents.on('did-navigate-in-page', publish);
  contents.on('did-finish-load', publish);
  contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (code === -3 || !isMainFrame) return;
    send('page-error', id, description);
  });
  contents.on('render-process-gone', () => {
    destroyView(id);
    send('page-error', id, 'The app page closed unexpectedly. Reload to open it again.');
  });
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.meta || input.control)) return;
    if (['l', 'r'].includes(input.key.toLowerCase())) {
      event.preventDefault();
      send('shortcut', input.key.toLowerCase() === 'l' ? 'address' : 'reload');
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    try {
      if (loopbackUrl(url).origin === target.origin) void contents.loadURL(url).catch(() => {});
    } catch {}
    return { action: 'deny' };
  });
  void contents.loadURL(target.href).catch(() => {});
  return view;
}

function navigation(id) {
  const contents = views.get(id)?.webContents;
  return {
    url: contents?.getURL() || entries.find((entry) => entry.id === id)?.url || '',
    back: contents?.navigationHistory.canGoBack() ?? false,
    forward: contents?.navigationHistory.canGoForward() ?? false,
  };
}

function destroyView(id) {
  const view = views.get(id);
  if (!view) return;
  views.delete(id);
  if (window && !window.isDestroyed()) window.contentView.removeChildView(view);
  if (!view.webContents.isDestroyed()) view.webContents.close();
}

function handle(name, callback) {
  ipcMain.handle(name, (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('This action is available from the Desky window.');
    }
    return callback(...args);
  });
}

function registerActions() {
  handle('library', () => entries.map((entry) => ({ ...entry, runtime: hosts.snapshot(entry.id) })));
  handle('choose-folder', async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    if (result.canceled) return null;
    const folder = await folderPath(result.filePaths[0]);
    let manifest = {};
    try {
      const source = await fs.readFile(path.join(folder, 'desky.json'), 'utf8');
      manifest = JSON.parse(source);
      if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object') throw new Error();
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('The folder has a desky.json that could not be read.');
    }
    const hasIndex = await fs.access(path.join(folder, 'index.html')).then(() => true, () => false);
    const kind = manifest.command || (!manifest.root && !hasIndex) ? 'command' : 'static';
    const publicFolder = kind === 'static' && manifest.root ? path.resolve(folder, String(manifest.root)) : folder;
    if (path.relative(folder, publicFolder).split(path.sep)[0] === '..' || path.isAbsolute(path.relative(folder, publicFolder))) {
      throw new Error('The web folder in desky.json must be inside the project.');
    }
    return { folder: publicFolder, name: typeof manifest.name === 'string' ? manifest.name : path.basename(folder),
      kind,
      command: typeof manifest.command === 'string' ? manifest.command : '',
      url: typeof manifest.url === 'string' ? manifest.url : '' };
  });
  handle('save-entry', saveEntry);
  handle('sample', async () => {
    const folder = path.join(app.getPath('userData'), 'sample-app');
    if (entries.some((entry) => entry.folder === folder)) return entries;
    await fs.mkdir(folder, { recursive: true });
    await fs.cp(path.join(__dirname, 'starter'), folder, { recursive: true, force: false });
    return saveEntry({ name: 'Scratchpad', kind: 'static', folder });
  });
  handle('remove-entry', (id) => updateLibrary(async (items) => {
    getEntry(id);
    await hosts.stop(id);
    destroyView(id);
    return items.filter((entry) => entry.id !== id);
  }));
  handle('show-folder', (id) => {
    const { folder } = getEntry(id);
    if (folder) shell.showItemInFolder(folder);
  });
  handle('copy', (text) => clipboard.writeText(String(text)));
  handle('start-app', (id) => {
    void hosts.start(getEntry(id));
    return hosts.snapshot(id);
  });
  handle('stop-app', async (id) => {
    await hosts.stop(getEntry(id).id);
    destroyView(id);
    return hosts.snapshot(id);
  });
  handle('browser-show', (id) => {
    activeId = id;
    for (const [otherId, view] of views) {
      if (otherId !== id) view.setVisible(false);
    }
    if (id === null) return null;
    const entry = getEntry(id);
    if (entry.kind === 'link' || hosts.snapshot(id).status === 'running') locateView(id);
    else views.get(id)?.setVisible(false);
    return navigation(id);
  });
  handle('browser-bounds', (id, rect) => {
    const view = views.get(id);
    if (!view || activeId !== id) return;
    if (!rect) return view.setVisible(false);
    const [width, height] = window.getContentSize();
    const x = Math.max(0, Math.min(width, Math.round(rect.x)));
    const y = Math.max(0, Math.min(height, Math.round(rect.y)));
    view.setBounds({ x, y, width: Math.max(0, Math.min(width - x, Math.round(rect.width))),
      height: Math.max(0, Math.min(height - y, Math.round(rect.height))) });
    view.setVisible(true);
  });
  handle('browser-action', async (id, action, input) => {
    const entry = getEntry(id);
    if (action === 'external') {
      const currentUrl = navigation(id).url;
      const target = loopbackUrl(entry.url);
      try {
        const current = loopbackUrl(currentUrl);
        if (current.origin === target.origin) return shell.openExternal(current.href);
      } catch {}
      return shell.openExternal(target.href);
    }
    if (activeId !== id || (entry.kind !== 'link' && hosts.snapshot(id).status !== 'running')) return;
    const contents = locateView(id).webContents;
    if (action === 'back' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
    if (action === 'forward' && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
    if (action === 'reload') {
      if (contents.getURL() && contents.getURL() !== 'about:blank') contents.reload();
      else void contents.loadURL(entry.url).catch(() => {});
    }
    if (action === 'go') {
      const target = loopbackUrl(input);
      if (target.origin !== new URL(entry.url).origin) {
        throw new Error('Use the Add app menu to open another local service.');
      }
      void contents.loadURL(target.href).catch(() => {});
    }
    return navigation(id);
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1220, height: 810, minWidth: 780, minHeight: 590, show: false,
    backgroundColor: '#141613', title: 'Desky',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 21, y: 20 } } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('close', () => {
    for (const id of [...views.keys()]) destroyView(id);
    activeId = null;
  });
  window.on('closed', () => { window = null; });
  void window.loadFile(path.join(__dirname, 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  registry = path.join(app.getPath('userData'), 'apps.json');
  try { await readLibrary(); } catch (error) {
    dialog.showErrorBox('Could not open your Desky library', error.message);
    app.quit();
    return;
  }
  registerActions();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'Add app', accelerator: 'CmdOrCtrl+N', click: () => send('shortcut', 'add') },
      { label: 'Library', accelerator: 'CmdOrCtrl+Shift+L', click: () => send('shortcut', 'library') }, { role: 'close' }] },
    { role: 'editMenu' }, { role: 'windowMenu' },
  ]));
  createWindow();
  app.on('second-instance', () => { if (window) window.focus(); else createWindow(); });
  app.on('activate', () => { if (!window) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  hosts.close().finally(() => app.quit());
});
