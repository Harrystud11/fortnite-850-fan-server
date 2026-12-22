'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');

const { loadConfig, saveConfig, normalizeServerUrl, publicConfig } = require('./config');
const { ApiClient, ApiError } = require('./api');
const { findGameExe } = require('./game');
const { ServerManager, serverEntryPath } = require('./server');

let mainWindow = null;
let serverManager = null;
let serverState = { state: 'starting', message: 'Server starting...', serverUrl: '' };
let serverAttempt = 0;

function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function describeError(err, serverUrl) {
  if (err instanceof ApiError && err.code === 'OFFLINE') {
    return `The server is offline. Could not reach ${serverUrl}.`;
  }
  return (err && err.message) || 'Something went wrong.';
}

function setServerState(next) {
  serverState = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('server:state', serverState);
  }
}

// Uses the server at the configured address when it answers. Otherwise starts
// the bundled lobby server, but only for a local http address.
async function startLobbyServer() {
  const attempt = ++serverAttempt;
  const current = loadConfig(configPath());
  const serverUrl = current.serverUrl;
  setServerState({ state: 'starting', message: 'Server starting...', serverUrl });

  const entryPath = serverEntryPath({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    serverPath: current.serverPath,
  });
  const dataDir = path.join(app.getPath('userData'), 'server-data');
  let result;
  try {
    result = await serverManager.start({ serverUrl, entryPath, dataDir });
  } catch (err) {
    result = { ok: false, message: `Could not start the lobby server: ${(err && err.message) || 'unknown error'}` };
  }

  // A newer start (for example after a settings change) takes over.
  if (attempt !== serverAttempt) return serverState;

  if (result.ok) {
    setServerState({ state: 'ready', message: '', serverUrl });
  } else {
    setServerState({ state: 'error', message: result.message, serverUrl });
  }
  return serverState;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 840,
    minHeight: 620,
    backgroundColor: '#0e1320',
    title: 'Fortnite 8.50 Fan Launcher',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

function registerHandlers() {
  ipcMain.handle('config:get', () => ({
    ...publicConfig(loadConfig(configPath())),
    configPath: configPath(),
  }));

  ipcMain.handle('settings:save', (_event, settings = {}) => {
    const serverUrl = normalizeServerUrl(settings.serverUrl);
    if (!serverUrl) {
      return { ok: false, message: 'Server address must start with http:// or https://.' };
    }
    const current = loadConfig(configPath());
    const serverChanged = serverUrl !== current.serverUrl;
    const serverPath = settings.serverPath === undefined
      ? (current.serverPath || '')
      : String(settings.serverPath).trim();
    const serverPathChanged = serverPath !== (current.serverPath || '');
    const saved = saveConfig(configPath(), {
      serverUrl,
      gamePath: String(settings.gamePath ?? '').trim(),
      serverPath,
      // A token from one server is not valid on another server.
      username: serverChanged ? '' : current.username,
      token: serverChanged ? '' : current.token,
    });
    if (serverChanged || serverPathChanged) {
      // Re-check the new address in the background. The window follows server:state.
      startLobbyServer();
    }
    return { ok: true, config: publicConfig(saved) };
  });

  ipcMain.handle('settings:browse', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose your Fortnite 8.50 folder',
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    return { ok: true, path: result.filePaths[0] };
  });

  const handleAuth = (kind) => async (_event, credentials = {}) => {
    const username = String(credentials.username ?? '').trim();
    const password = String(credentials.password ?? '');
    if (!username || !password) {
      return { ok: false, message: 'Enter a username and password.' };
    }
    const current = loadConfig(configPath());
    try {
      const client = new ApiClient(current.serverUrl);
      let session;
      if (kind === 'register') {
        // Optional fields are sent only when the user filled them in.
        const options = {};
        const displayName = String(credentials.displayName ?? '').trim();
        if (displayName) options.displayName = displayName;
        const region = String(credentials.region ?? '').trim().toLowerCase();
        if (region === 'na' || region === 'eu') options.region = region;
        session = await client.register(username, password, options);
      } else {
        session = await client.login(username, password);
      }
      const saved = saveConfig(configPath(), {
        ...current,
        username: session.username || username,
        token: session.token,
      });
      return { ok: true, config: publicConfig(saved) };
    } catch (err) {
      return {
        ok: false,
        offline: err instanceof ApiError && err.code === 'OFFLINE',
        message: describeError(err, current.serverUrl),
      };
    }
  };

  ipcMain.handle('auth:login', handleAuth('login'));
  ipcMain.handle('auth:register', handleAuth('register'));

  ipcMain.handle('auth:logout', async () => {
    const current = loadConfig(configPath());
    if (current.token) {
      try {
        // Tell the server, but always clear the local session even if this fails.
        await new ApiClient(current.serverUrl, { timeoutMs: 3000 }).logout(current.token);
      } catch {
        // Offline or expired token: clear the local token anyway.
      }
    }
    const saved = saveConfig(configPath(), { ...current, token: '' });
    return { ok: true, config: publicConfig(saved) };
  });

  // Checks a saved token on startup without dropping the session when the server is offline.
  ipcMain.handle('auth:verify', async () => {
    const current = loadConfig(configPath());
    if (!current.token) {
      return { ok: true, signedIn: false, config: publicConfig(current) };
    }
    try {
      await new ApiClient(current.serverUrl).getMe(current.token);
      return { ok: true, signedIn: true, config: publicConfig(current) };
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHORIZED') {
        const saved = saveConfig(configPath(), { ...current, token: '' });
        return {
          ok: true,
          signedIn: false,
          config: publicConfig(saved),
          message: 'Your session expired. Sign in again.',
        };
      }
      const offline = err instanceof ApiError && err.code === 'OFFLINE';
      return {
        ok: true,
        signedIn: true,
        offline,
        config: publicConfig(current),
        message: offline ? describeError(err, current.serverUrl) : undefined,
      };
    }
  });

  ipcMain.handle('server:get', () => serverState);

  ipcMain.handle('server:retry', () => startLobbyServer());

  ipcMain.handle('status:get', async () => {
    const current = loadConfig(configPath());
    try {
      const status = await new ApiClient(current.serverUrl).getStatus();
      return { ok: true, status };
    } catch (err) {
      return {
        ok: false,
        offline: err instanceof ApiError && err.code === 'OFFLINE',
        message: describeError(err, current.serverUrl),
      };
    }
  });

  ipcMain.handle('game:play', async () => {
    const current = loadConfig(configPath());
    if (!current.token) {
      return { ok: false, kind: 'auth', message: 'Sign in before you press Play.' };
    }

    const game = findGameExe(current.gamePath);
    if (!game.ok) {
      return { ok: false, kind: 'game', message: game.message };
    }

    try {
      await new ApiClient(current.serverUrl).getStatus();
    } catch (err) {
      return {
        ok: false,
        kind: 'server',
        offline: err instanceof ApiError && err.code === 'OFFLINE',
        message: describeError(err, current.serverUrl),
      };
    }

    try {
      const child = spawn(game.exePath, [], {
        cwd: path.dirname(game.exePath),
        detached: true,
        stdio: 'ignore',
      });
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', resolve);
      });
      child.unref();
      return { ok: true, message: 'Fortnite is starting. Watch for the game window.' };
    } catch (err) {
      return { ok: false, kind: 'game', message: `Could not start the game: ${err.message}` };
    }
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  serverManager = new ServerManager({
    onExit: () => {
      setServerState({
        state: 'error',
        message: 'The lobby server stopped. Press Retry to start it again.',
        serverUrl: serverState.serverUrl,
      });
    },
  });
  registerHandlers();
  createWindow();
  startLobbyServer();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', (event) => {
  // Stop the lobby server this launcher started before the app closes.
  if (!serverManager || !serverManager.child) return;
  event.preventDefault();
  const manager = serverManager;
  manager.stop().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
