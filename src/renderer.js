const api = window.desky;
const get = (id) => document.getElementById(id);
const library = get('library');
const browser = get('browser');
const editor = get('editor');
const viewport = get('viewport');
const address = get('address');
const labels = { static: 'Static site', command: 'Local server', link: 'Local shortcut' };
const statuses = { stopped: 'Stopped', starting: 'Starting', running: 'Running', stopping: 'Stopping', error: 'Needs attention' };

let entries = [];
const runtimes = new Map();
let active = null;
let editing = null;
let consoleOpen = false;
let pageError = '';
let search = '';
let navigation = null;
let toastTimer;
let busy = false;
let hostingChosen = false;

function activeEntry() {
  return entries.find((entry) => entry.id === active);
}

function runtime(entry) {
  return runtimes.get(entry.id) || { status: 'stopped', text: '', error: '' };
}

function running(entry) {
  return entry.kind === 'link' || runtime(entry).status === 'running';
}

function mark(node, entry) {
  node.textContent = Array.from(entry.name)[0]?.toLocaleUpperCase() || '•';
  node.dataset.tone = [...entry.name].reduce((value, char) => value + char.codePointAt(0), 0) % 5;
}

function status(node, entry) {
  const state = runtime(entry).status;
  node.dataset.status = entry.kind === 'link' ? 'link' : state;
  node.textContent = entry.kind === 'link' ? 'Shortcut' : statuses[state];
}

function notify(message) {
  const toast = get('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
}

function errorText(error) {
  return String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function renderSide() {
  const side = get('side-apps');
  side.replaceChildren();
  get('library-link').classList.toggle('selected', !active);
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'side-app';
    button.classList.toggle('selected', entry.id === active);
    button.title = entry.name;
    const badge = document.createElement('span');
    badge.className = 'app-mark';
    mark(badge, entry);
    const name = document.createElement('span');
    name.className = 'side-name';
    name.textContent = entry.name;
    button.append(badge, name);
    if (runtime(entry).status === 'running') {
      const dot = document.createElement('span');
      dot.className = 'local-dot';
      dot.title = 'Running';
      button.append(dot);
    }
    button.onclick = () => void select(entry.id, true);
    side.append(button);
  }
}

function renderCards(grid) {
  grid.replaceChildren();
  const matching = entries.filter((entry) => (entry.name + ' ' + entry.url).toLowerCase().includes(search.toLowerCase()));
  if (!matching.length) {
    const message = document.createElement('p');
    message.className = 'no-results';
    message.textContent = 'No apps match your search.';
    grid.append(message);
    return;
  }
  for (const entry of matching) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'app-card';
    card.innerHTML = '<span class="card-top"><span class="app-mark"></span><span class="pill"></span></span><strong></strong><small></small>';
    mark(card.querySelector('.app-mark'), entry);
    status(card.querySelector('.pill'), entry);
    card.querySelector('strong').textContent = entry.name;
    card.querySelector('small').textContent = labels[entry.kind] + ' · ' + new URL(entry.url).host;
    card.onclick = () => void select(entry.id, true);
    grid.append(card);
  }
}

function renderLibrary() {
  const content = get('library-content');
  const count = entries.filter((entry) => runtime(entry).status === 'running').length;
  get('library-count').textContent = count + (count === 1 ? ' app running' : ' apps running');
  if (!entries.length) {
    search = '';
    if (content.querySelector('.empty-card')) return;
    content.replaceChildren(get('empty-template').content.cloneNode(true));
    content.querySelector('[data-add]').onclick = () => showEditor();
    content.querySelector('[data-sample]').onclick = async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.sample();
        await refresh();
        const example = entries.find((entry) => entry.name === 'Scratchpad');
        if (example) await select(example.id, true);
      } catch (error) {
        notify(errorText(error));
      } finally {
        button.disabled = false;
      }
    };
    return;
  }

  if (!get('app-grid')) {
    content.innerHTML = '<div class="collection-top"><h2>Your apps</h2><input id="search" type="search" placeholder="Search apps" aria-label="Search apps"></div><div class="app-grid" id="app-grid"></div>';
    get('search').value = search;
    get('search').oninput = (event) => {
      search = event.target.value;
      renderCards(get('app-grid'));
    };
  }
  renderCards(get('app-grid'));
}

function updateBounds() {
  if (!active) return;
  const entry = activeEntry();
  if (!entry || editor.open || !running(entry) || pageError) {
    void api.bounds(active, null);
    return;
  }
  const { x, y, width, height } = viewport.getBoundingClientRect();
  void api.bounds(active, { x, y, width, height });
}

function renderNavigation() {
  const entry = activeEntry();
  if (!entry) return;
  if (document.activeElement !== address) address.value = navigation?.url || entry.url;
  address.disabled = !running(entry);
  get('back').disabled = !running(entry) || !navigation?.back;
  get('forward').disabled = !running(entry) || !navigation?.forward;
  get('reload').disabled = !running(entry);
  get('external').disabled = !running(entry);
}

function renderMessage(title, description, action, callback) {
  const container = get('browser-message');
  container.replaceChildren();
  const heading = document.createElement('h2');
  const text = document.createElement('p');
  heading.textContent = title;
  text.textContent = description;
  container.append(heading, text);
  if (action) {
    const button = document.createElement('button');
    button.className = 'button primary';
    button.textContent = action;
    button.onclick = callback;
    container.append(button);
  }
}

function renderBrowser() {
  const entry = activeEntry();
  if (!entry) return;
  const state = runtime(entry);
  get('app-title').textContent = entry.name;
  mark(get('browser-mark'), entry);
  status(get('app-status'), entry);
  const control = get('runtime-button');
  control.hidden = entry.kind === 'link';
  control.disabled = state.status === 'stopping';
  control.textContent = ['running', 'starting'].includes(state.status) ? 'Stop app' :
    state.status === 'stopping' ? 'Stopping…' : 'Start app';
  get('logs-button').hidden = entry.kind === 'link';
  get('logs-button').setAttribute('aria-pressed', String(consoleOpen));
  get('console').hidden = !consoleOpen || entry.kind === 'link';
  const logs = get('logs');
  const atBottom = logs.scrollHeight - logs.scrollTop <= logs.clientHeight + 20;
  logs.textContent = state.text || 'Output will appear here when the app starts.';
  if (atBottom) logs.scrollTop = logs.scrollHeight;
  if (pageError && running(entry)) {
    renderMessage('Couldn’t open this page', pageError, 'Reload', () => void browserAction('reload'));
  } else if (running(entry)) {
    renderMessage('Opening app…', entry.url);
  } else if (state.status === 'starting' || state.status === 'stopping') {
    renderMessage(state.status === 'starting' ? 'Starting app…' : 'Stopping app…', entry.url);
  } else if (state.status === 'error') {
    renderMessage('The app couldn’t start', state.error, 'Try again', () => void toggleRuntime());
  } else {
    renderMessage('This app is stopped', 'Start it to open it here.', 'Start app', () => void toggleRuntime());
  }
  renderNavigation();
  updateBounds();
}

async function syncView() {
  const id = active;
  try {
    const state = await api.show(id);
    if (id !== active) return;
    navigation = state;
    renderNavigation();
    updateBounds();
  } catch (error) {
    if (id === active) notify(errorText(error));
  }
}

async function select(id, start = false) {
  if (id === active && start && running(activeEntry())) return;
  active = id;
  pageError = '';
  navigation = null;
  consoleOpen = false;
  const entry = activeEntry();
  get('crumb').textContent = entry?.name || 'Library';
  library.hidden = !!entry;
  browser.hidden = !entry;
  renderSide();
  renderLibrary();
  renderBrowser();
  await syncView();
  if (entry && active === id && start && ['stopped', 'error'].includes(runtime(entry).status) && entry.kind !== 'link') {
    await toggleRuntime();
  }
}

async function refresh() {
  entries = (await api.library()).map(({ runtime: state, ...entry }) => {
    runtimes.set(entry.id, state);
    return entry;
  });
  renderSide();
  renderLibrary();
  renderBrowser();
}

async function toggleRuntime() {
  const entry = activeEntry();
  if (!entry || entry.kind === 'link') return;
  const state = runtime(entry).status;
  try {
    if (state === 'running' || state === 'starting') await api.stop(entry.id);
    else if (state !== 'stopping') {
      pageError = '';
      await api.start(entry.id);
    }
  } catch (error) {
    notify(errorText(error));
  }
}

async function browserAction(action, input) {
  if (!active) return;
  if (action === 'reload' || action === 'go') {
    pageError = '';
    renderBrowser();
  }
  try {
    await api.action(active, action, input);
    updateBounds();
  } catch (error) {
    notify(errorText(error));
    address.value = navigation?.url || activeEntry()?.url || '';
  }
}

function renderFields() {
  const kind = get('kind').value;
  get('folder-field').hidden = kind === 'link';
  get('command-field').hidden = kind !== 'command';
  get('url-field').hidden = kind === 'static';
  get('command').required = kind === 'command';
  get('entry-url').required = kind !== 'static';
  get('folder-hint').textContent = kind === 'static' ? 'Choose the folder containing index.html.' :
    'The start command runs from this folder. Install the project dependencies first.';
}

function showEditor(entry = null) {
  if (editor.open) return;
  editing = entry?.id || null;
  hostingChosen = !!entry;
  get('editor-title').textContent = entry ? 'App settings' : 'Add an app';
  get('save-entry').textContent = entry ? 'Save changes' : 'Add app';
  get('name').value = entry?.name || '';
  get('kind').value = entry?.kind || 'static';
  get('folder').value = entry?.folder || '';
  get('command').value = entry?.command || '';
  get('entry-url').value = entry?.kind !== 'static' ? entry?.url || '' : '';
  get('remove-entry').hidden = !entry;
  get('reveal-entry').hidden = !entry?.folder;
  get('form-error').hidden = true;
  renderFields();
  editor.showModal();
  updateBounds();
  get('name').focus();
}

function formError(error) {
  get('form-error').textContent = errorText(error);
  get('form-error').hidden = false;
}

function setBusy(value) {
  busy = value;
  for (const id of ['save-entry', 'remove-entry', 'close-editor', 'pick-folder']) get(id).disabled = value;
}

get('library-link').onclick = () => void select(null);
get('top-add').onclick = () => showEditor();
get('side-add').onclick = () => showEditor();
get('edit-button').onclick = () => showEditor(activeEntry());
get('runtime-button').onclick = () => void toggleRuntime();
get('logs-button').onclick = () => { consoleOpen = !consoleOpen; renderBrowser(); };
get('copy-logs').onclick = () => {
  const entry = activeEntry();
  if (entry) void api.copy(runtime(entry).text).then(() => {
    get('copy-logs').textContent = 'Copied';
    setTimeout(() => { get('copy-logs').textContent = 'Copy'; }, 1200);
  });
};
get('kind').onchange = () => {
  hostingChosen = true;
  renderFields();
};
get('close-editor').onclick = () => { if (!busy) editor.close(); };
editor.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
editor.addEventListener('close', updateBounds);
get('reveal-entry').onclick = () => { if (editing) void api.reveal(editing); };

get('pick-folder').onclick = async () => {
  try {
    const result = await api.pickFolder();
    if (!result || !editor.open) return;
    get('folder').value = result.folder;
    if (!editing) {
      if (!get('name').value.trim()) get('name').value = result.name;
      if (!hostingChosen) get('kind').value = result.kind;
      if (!get('command').value.trim()) get('command').value = result.command;
      if (!get('entry-url').value.trim()) get('entry-url').value = result.url;
    }
    get('form-error').hidden = true;
    renderFields();
  } catch (error) {
    formError(error);
  }
};

get('entry-form').onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  try {
    const previous = new Set(entries.map((entry) => entry.id));
    const saved = await api.save({
      id: editing, name: get('name').value, kind: get('kind').value,
      folder: get('folder').value, command: get('command').value, url: get('entry-url').value,
    });
    const id = editing || saved.find((entry) => !previous.has(entry.id))?.id;
    await refresh();
    editor.close();
    if (id) await select(id);
  } catch (error) {
    formError(error);
  } finally {
    setBusy(false);
  }
};

get('remove-entry').onclick = async () => {
  if (!editing || busy) return;
  setBusy(true);
  try {
    await api.remove(editing);
    await refresh();
    editor.close();
    await select(null);
    notify('Removed from your library.');
  } catch (error) {
    formError(error);
  } finally {
    setBusy(false);
  }
};

for (const action of ['back', 'forward', 'reload', 'external']) {
  get(action).onclick = () => void browserAction(action);
}
get('address-form').onsubmit = (event) => {
  event.preventDefault();
  const input = address.value;
  address.blur();
  void browserAction('go', input);
};
address.addEventListener('blur', renderNavigation);
const observer = new ResizeObserver(updateBounds);
observer.observe(viewport);
api.on('runtime', (id, state) => {
  const previous = runtimes.get(id)?.status;
  runtimes.set(id, state);
  if (previous !== state.status) {
    renderSide();
    renderLibrary();
  }
  if (id !== active) return;
  renderBrowser();
  if (previous !== state.status) void syncView();
});
api.on('navigation', (id, state) => {
  if (id !== active) return;
  navigation = state;
  renderNavigation();
});
api.on('page-error', (id, error) => {
  if (id !== active) return;
  pageError = error;
  renderBrowser();
});
function runShortcut(command) {
  if (command === 'add') showEditor();
  if (editor.open || !active) return;
  if (command === 'address') { address.focus(); address.select(); }
  if (command === 'reload') void browserAction('reload');
}
api.on('shortcut', (command) => {
  if (command === 'library') void select(null);
  else runShortcut(command);
});
document.addEventListener('keydown', (event) => {
  if (!(event.metaKey || event.ctrlKey) || editor.open || !active) return;
  const command = { l: 'address', r: 'reload' }[event.key.toLowerCase()];
  if (command && !event.shiftKey) { event.preventDefault(); runShortcut(command); }
});

refresh().catch((error) => notify(errorText(error)));
