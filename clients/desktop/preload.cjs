const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('azureReUpperDesktop', {
  platform: process.platform,
  toggleAlwaysOnTop: () => ipcRenderer.invoke('azurereupper:toggle-always-on-top'),
  setCompactBounds: (compact) => ipcRenderer.invoke('azurereupper:set-compact-bounds', Boolean(compact)),
  saveHudConnection: (hudUrl) => ipcRenderer.invoke('azurereupper:save-hud-connection', String(hudUrl || '')),
  httpRequest: (opts) => ipcRenderer.invoke('azurereupper:http-request', opts),
});
