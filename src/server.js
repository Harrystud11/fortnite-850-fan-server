'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const STATUS_ROUTE = '/api/status';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// True for an http:// address on this computer, such as http://localhost:8500.
function isLocalHttpUrl(serverUrl) {
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function serverPort(serverUrl) {
  try {
    const url = new URL(serverUrl);
    if (url.port) return Number(url.port);
    return url.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
}

// The server850 folder holds package.json and src/index.js.
// A packaged app uses the copy inside resources. In dev mode the folder is
// server850 next to the app, unless the settings give another path.
function serverEntryPath({ isPackaged, appPath, resourcesPath, serverPath }) {
  if (isPackaged) {
    return path.join(resourcesPath, 'server850', 'src', 'index.js');
  }
  const raw = String(serverPath ?? '').trim();
  if (raw) {
    const resolved = path.resolve(appPath, raw);
    return path.extname(resolved).toLowerCase() === '.js'
      ? resolved
      : path.join(resolved, 'src', 'index.js');
  }
  return path.join(appPath, 'server850', 'src', 'index.js');
}

// Starts the bundled lobby server as a child process when nothing answers
// at the local server address, and stops it again when asked.
class ServerManager {
  constructor({
    fetchImpl = globalThis.fetch,
    spawnImpl = spawn,
    execPath = process.execPath,
    env = process.env,
    timeoutMs = 15000,
    pollIntervalMs = 150,
    onExit = () => {},
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.execPath = execPath;
    this.env = env;
    this.timeoutMs = timeoutMs;
    this.pollIntervalMs = pollIntervalMs;
    this.onExit = onExit;
    this.child = null;
    this.ready = false;
    this.stopping = false;
    this.lastExit = null;
  }

  // True when the server answers GET /api/status.
  async ping(serverUrl) {
    try {
      const response = await this.fetchImpl(serverUrl + STATUS_ROUTE, {
        signal: AbortSignal.timeout(1500),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  // Returns { ok: true, alreadyRunning } or { ok: false, message }.
  async start({ serverUrl, entryPath, dataDir, port = serverPort(serverUrl) }) {
    await this.stop();

    if (await this.ping(serverUrl)) {
      return { ok: true, alreadyRunning: true };
    }

    if (!isLocalHttpUrl(serverUrl)) {
      return { ok: false, message: `The server is offline. Could not reach ${serverUrl}.` };
    }

    if (!entryPath || !fs.existsSync(entryPath)) {
      return {
        ok: false,
        message: `Could not find the lobby server at ${entryPath || '(no path)'}. Set the server folder in Settings.`,
      };
    }

    this.stopping = false;
    this.ready = false;
    this.lastExit = null;
    let stderr = '';

    const child = this.spawnImpl(this.execPath, [entryPath], {
      env: {
        ...this.env,
        // Makes Electron's own binary act as plain Node.js.
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(port),
        DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;

    // Keep the pipes flowing so the server never blocks on output.
    child.stdout.on('data', () => {});
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-400);
    });
    child.once('error', (err) => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = false;
      this.lastExit = { error: err };
      if (!this.stopping) this.onExit(this.lastExit);
    });
    child.once('exit', (code, signal) => {
      if (this.child !== child) return;
      const wasReady = this.ready;
      this.child = null;
      this.ready = false;
      this.lastExit = { code, signal };
      if (wasReady && !this.stopping) this.onExit(this.lastExit);
    });

    const deadline = Date.now() + this.timeoutMs;
    while (Date.now() < deadline) {
      if (this.child !== child) break;
      if (await this.ping(serverUrl)) {
        if (this.child === child) {
          this.ready = true;
          return { ok: true, alreadyRunning: false, port };
        }
        break;
      }
      await delay(this.pollIntervalMs);
    }

    if (this.child === child) {
      await this.stop();
      return { ok: false, message: `The lobby server did not start at ${serverUrl} in time.` };
    }

    const exit = this.lastExit || {};
    const detail = exit.error
      ? exit.error.message
      : stderr.trim().split('\n').filter(Boolean).pop() || '';
    return {
      ok: false,
      message: `The lobby server stopped before it was ready.${detail ? ' ' + detail : ''}`,
    };
  }

  // Stops the server this launcher started. Does nothing for a server it did not start.
  async stop() {
    const child = this.child;
    if (!child) {
      this.ready = false;
      return;
    }
    this.stopping = true;
    this.child = null;
    this.ready = false;

    const exited = new Promise((resolve) => child.once('exit', resolve));
    try { child.kill(); } catch { /* already gone */ }
    await Promise.race([exited, delay(2000)]);
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      await Promise.race([exited, delay(1000)]);
    }
    this.stopping = false;
  }
}

module.exports = {
  STATUS_ROUTE,
  isLocalHttpUrl,
  serverPort,
  serverEntryPath,
  ServerManager,
};
