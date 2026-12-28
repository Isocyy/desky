const { contextBridge, ipcRenderer } = require('electron');

const commands = {
  library: 'library', pickFolder: 'choose-folder', save: 'save-entry', remove: 'remove-entry',
  sample: 'sample', reveal: 'show-folder', copy: 'copy', start: 'start-app', stop: 'stop-app',
  show: 'browser-show', bounds: 'browser-bounds', action: 'browser-action',
};
const events = ['runtime', 'navigation', 'page-error', 'shortcut'];
const bridge = Object.fromEntries(Object.entries(commands).map(([method, channel]) =>
  [method, (...args) => ipcRenderer.invoke(channel, ...args)]));
bridge.on = (channel, callback) => {
  if (events.includes(channel)) ipcRenderer.on(channel, (_event, ...args) => callback(...args));
};
contextBridge.exposeInMainWorld('desky', bridge);
