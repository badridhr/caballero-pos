const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pos', {
  invoke: (channel, payload) => ipcRenderer.invoke('pos:invoke', channel, payload),
  print: (html, options) => ipcRenderer.invoke('pos:print', html, options),
  printers: () => ipcRenderer.invoke('pos:printers'),
  printLabels: options => ipcRenderer.invoke('pos:print-labels', options),
  backup: () => ipcRenderer.invoke('pos:backup'),
  restore: () => ipcRenderer.invoke('pos:restore'),
  // ── Auto-updater ──────────────────────────────────────────────────────────
  appVersion: () => ipcRenderer.invoke('pos:app-version'),
  checkUpdate: () => ipcRenderer.invoke('pos:check-update'),
  installUpdate: (opts) => ipcRenderer.invoke('pos:install-update', opts),
  onUpdateStatus: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('pos:update-status', listener);
    // Return cleanup function
    return () => ipcRenderer.removeListener('pos:update-status', listener);
  },
  onCloudSyncProgress: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('pos:cloud-sync-progress', listener);
    return () => ipcRenderer.removeListener('pos:cloud-sync-progress', listener);
  },
  onNetworkStatus: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('pos:network-status', listener);
    return () => ipcRenderer.removeListener('pos:network-status', listener);
  },
  onAppNotification: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('pos:app-notification', listener);
    return () => ipcRenderer.removeListener('pos:app-notification', listener);
  }
});
