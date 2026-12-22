'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  browseGameFolder: () => ipcRenderer.invoke('settings:browse'),
  login: (credentials) => ipcRenderer.invoke('auth:login', credentials),
  register: (credentials) => ipcRenderer.invoke('auth:register', credentials),
  logout: () => ipcRenderer.invoke('auth:logout'),
  verifySession: () => ipcRenderer.invoke('auth:verify'),
  getStatus: () => ipcRenderer.invoke('status:get'),
  play: () => ipcRenderer.invoke('game:play'),
  getServerState: () => ipcRenderer.invoke('server:get'),
  retryServer: () => ipcRenderer.invoke('server:retry'),
  onServerState: (callback) => {
    ipcRenderer.on('server:state', (_event, info) => callback(info));
  },
});
