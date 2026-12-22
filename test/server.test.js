'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const {
  ServerManager,
  isLocalHttpUrl,
  serverPort,
  serverEntryPath,
} = require('../src/server');

const SERVER_ENTRY = path.join(__dirname, '..', 'server850', 'src', 'index.js');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('isLocalHttpUrl and serverPort read the server address', () => {
  assert.equal(isLocalHttpUrl('http://localhost:8500'), true);
  assert.equal(isLocalHttpUrl('http://127.0.0.1:8500'), true);
  assert.equal(isLocalHttpUrl('https://localhost:8500'), false);
  assert.equal(isLocalHttpUrl('http://192.168.1.20:8500'), false);
  assert.equal(serverPort('http://localhost:8500'), 8500);
  assert.equal(serverPort('http://localhost'), 80);
});

test('serverEntryPath uses resources when packaged and server850 next to the app in dev', () => {
  assert.equal(
    serverEntryPath({ isPackaged: true, appPath: '/app', resourcesPath: '/res' }),
    path.join('/res', 'server850', 'src', 'index.js'),
  );
  assert.equal(
    serverEntryPath({ isPackaged: false, appPath: '/app', resourcesPath: '/res' }),
    path.join('/app', 'server850', 'src', 'index.js'),
  );
  assert.equal(
    serverEntryPath({ isPackaged: false, appPath: '/app', resourcesPath: '/res', serverPath: 'custom/server850' }),
    path.join(path.resolve('/app'), 'custom', 'server850', 'src', 'index.js'),
  );
  assert.equal(
    serverEntryPath({ isPackaged: false, appPath: '/app', resourcesPath: '/res', serverPath: '/tmp/entry.js' }),
    path.resolve('/tmp/entry.js'),
  );
});

test('an already running server is used and no second server starts', async () => {
  let spawns = 0;
  const server = http.createServer((request, response) => {
    if (request.url === '/api/status') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"build":"8.50"}');
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const serverUrl = `http://127.0.0.1:${server.address().port}`;
  const manager = new ServerManager({
    spawnImpl: () => {
      spawns += 1;
      throw new Error('The launcher must not start a second server.');
    },
  });

  try {
    const result = await manager.start({
      serverUrl,
      entryPath: SERVER_ENTRY,
      dataDir: tempDir('launcher-server-'),
    });
    assert.deepEqual(result, { ok: true, alreadyRunning: true });
    assert.equal(spawns, 0);
    assert.equal(manager.child, null);
  } finally {
    await manager.stop();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a non-local address is not started locally', async () => {
  let spawns = 0;
  const manager = new ServerManager({
    spawnImpl: () => {
      spawns += 1;
      throw new Error('The launcher must not start a server for a remote address.');
    },
  });

  const result = await manager.start({
    serverUrl: 'http://192.0.2.1:8500',
    entryPath: SERVER_ENTRY,
    dataDir: tempDir('launcher-server-'),
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /Could not reach http:\/\/192\.0\.2\.1:8500/);
  assert.equal(spawns, 0);
});

test('a missing server file gives a clear message', async () => {
  const manager = new ServerManager();
  const port = await getFreePort();
  const result = await manager.start({
    serverUrl: `http://127.0.0.1:${port}`,
    entryPath: path.join(tempDir('launcher-server-'), 'missing', 'index.js'),
    dataDir: tempDir('launcher-server-'),
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /Could not find the lobby server/);
  assert.equal(manager.child, null);
});

test('start runs the bundled server on the given port with the given data folder, and stop kills it', async () => {
  const port = await getFreePort();
  const dataDir = path.join(tempDir('launcher-server-'), 'data');
  const serverUrl = `http://127.0.0.1:${port}`;
  const exits = [];
  const manager = new ServerManager({ onExit: (info) => exits.push(info) });

  try {
    const result = await manager.start({ serverUrl, entryPath: SERVER_ENTRY, dataDir });
    assert.equal(result.ok, true);
    assert.equal(result.alreadyRunning, false);
    assert.equal(result.port, port);
    assert.ok(manager.child);

    const response = await fetch(serverUrl + '/api/status');
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.build, '8.50');
    assert.ok(fs.existsSync(path.join(dataDir, 'db.json')));
    // The server was told to store its data in the temp folder, not next to the app.
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'server850', 'data')), false);

    const child = manager.child;
    await manager.stop();
    assert.equal(manager.child, null);
    assert.notEqual(child.exitCode === null && child.signalCode === null, true);
    assert.equal(exits.length, 0);
    await assert.rejects(fetch(serverUrl + '/api/status', { signal: AbortSignal.timeout(1000) }));
  } finally {
    await manager.stop();
  }
});

test('start passes the port, data folder and ELECTRON_RUN_AS_NODE to the child process', async () => {
  let seen = null;
  class FakeChild extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.signalCode = null;
    }

    kill() {
      this.signalCode = 'SIGTERM';
      this.emit('exit', null, 'SIGTERM');
    }
  }
  const dataDir = tempDir('launcher-server-');
  const port = await getFreePort();
  const manager = new ServerManager({
    execPath: '/fake/electron',
    env: { PATH: '/bin' },
    timeoutMs: 120,
    pollIntervalMs: 20,
    spawnImpl: (command, args, options) => {
      seen = { command, args, options };
      return new FakeChild();
    },
  });

  const result = await manager.start({
    serverUrl: `http://localhost:${port}`,
    entryPath: SERVER_ENTRY,
    dataDir,
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /did not start/);
  assert.deepEqual(seen.command, '/fake/electron');
  assert.deepEqual(seen.args, [SERVER_ENTRY]);
  assert.equal(seen.options.windowsHide, true);
  assert.equal(seen.options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(seen.options.env.PORT, String(port));
  assert.equal(seen.options.env.DATA_DIR, dataDir);
  assert.equal(seen.options.env.PATH, '/bin');
  assert.equal(manager.child, null);
});
