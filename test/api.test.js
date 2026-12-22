'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { ApiClient, ApiError, ROUTES, normalizeStatus } = require('../src/api');

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function readBody(request) {
  return new Promise((resolve) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; });
    request.on('end', () => resolve(text ? JSON.parse(text) : null));
  });
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(payload));
}

const STATUS_REPLY = {
  build: '8.50',
  project: {
    name: 'Project 850',
    build: '8.50',
    fanMade: true,
    notice: 'Fan project. Not Epic Games.',
  },
  onlinePlayers: 19,
  accountCount: 42,
  openLobbies: 4,
  queuedLobbies: 2,
  lobbies: [
    { mode: 'solo', region: 'na', members: 1, maxPlayers: 1, status: 'open', createdAt: '2026-01-01T00:00:00.000Z' },
  ],
  queues: { 'solo:na': 3, 'solo:eu': 0, 'duos:na': 2, 'duos:eu': 1, 'squads:na': 0, 'squads:eu': 0 },
  queuedPlayers: 6,
  matchesRunning: 5,
  matches: [
    {
      id: 'm1', mode: 'solo', region: 'na', serverSlot: 1, status: 'running', capacity: 100,
      humanCount: 8, botCount: 92, playerCount: 100, startedAt: '2026-01-01T00:01:00.000Z',
      endedAt: null, durationSeconds: 120,
    },
  ],
  serverSlots: { total: 10, inUse: 5 },
  bots: { enabled: true, count: 92 },
  matchCapacity: 100,
  queueWaitMs: 45000,
  uptimeSeconds: 3600,
  now: '2026-01-01T00:03:00.000Z',
};

test('getStatus calls GET /api/status and maps the real status fields', async () => {
  const server = await startServer((request, response) => {
    assert.equal(request.method, 'GET');
    assert.equal(request.url, ROUTES.status);
    assert.equal(request.headers.authorization, undefined);
    sendJson(response, 200, STATUS_REPLY);
  });

  try {
    const status = await new ApiClient(server.url + '/').getStatus();
    assert.equal(status.build, '8.50');
    assert.deepEqual(status.project, {
      name: 'Project 850',
      build: '8.50',
      fanMade: true,
      notice: 'Fan project. Not Epic Games.',
    });
    assert.equal(status.onlinePlayers, 19);
    assert.equal(status.accountCount, 42);
    assert.equal(status.openLobbies, 4);
    assert.equal(status.queuedLobbies, 2);
    assert.equal(status.queuedPlayers, 6);
    assert.equal(status.runningMatches, 5);
    assert.deepEqual(status.queues, [
      { key: 'solo:na', name: 'Solo NA', count: 3 },
      { key: 'solo:eu', name: 'Solo EU', count: 0 },
      { key: 'duos:na', name: 'Duos NA', count: 2 },
      { key: 'duos:eu', name: 'Duos EU', count: 1 },
      { key: 'squads:na', name: 'Squads NA', count: 0 },
      { key: 'squads:eu', name: 'Squads EU', count: 0 },
    ]);
    assert.deepEqual(status.serverSlots, { total: 10, inUse: 5 });
    assert.deepEqual(status.bots, { enabled: true, count: 92 });
    assert.equal(status.matchCapacity, 100);
    assert.equal(status.queueWaitMs, 45000);
    assert.equal(status.uptimeSeconds, 3600);
    assert.equal(status.lobbies.length, 1);
    assert.equal(status.matches.length, 1);
  } finally {
    await server.close();
  }
});

test('createAccount posts to POST /api/accounts and reads token and account', async () => {
  let seen = null;
  const server = await startServer(async (request, response) => {
    seen = {
      method: request.method,
      url: request.url,
      contentType: request.headers['content-type'],
      body: await readBody(request),
    };
    sendJson(response, 201, {
      token: 'tok_new',
      account: { id: 'a1', username: 'Landon', displayName: 'Landon', region: 'na' },
    });
  });

  try {
    const client = new ApiClient(server.url);
    const session = await client.register('Landon', 'password123', { displayName: 'Landon', region: 'na' });
    assert.deepEqual(seen, {
      method: 'POST',
      url: ROUTES.accounts,
      contentType: 'application/json',
      body: { username: 'Landon', password: 'password123', displayName: 'Landon', region: 'na' },
    });
    assert.equal(session.token, 'tok_new');
    assert.equal(session.username, 'Landon');
    assert.equal(session.account.id, 'a1');
  } finally {
    await server.close();
  }
});

test('createAccount sends only username and password when optional fields are omitted', async () => {
  let seen = null;
  const server = await startServer(async (request, response) => {
    seen = await readBody(request);
    sendJson(response, 201, { token: 'tok_2', account: { id: 'a2', username: 'Landon' } });
  });

  try {
    await new ApiClient(server.url).register('Landon', 'password123');
    assert.deepEqual(seen, { username: 'Landon', password: 'password123' });
  } finally {
    await server.close();
  }
});

test('login posts to POST /api/sessions and returns the session token', async () => {
  let seen = null;
  const server = await startServer(async (request, response) => {
    seen = {
      method: request.method,
      url: request.url,
      body: await readBody(request),
    };
    sendJson(response, 200, {
      token: 'tok_123',
      account: { id: 'a1', username: 'Landon', displayName: 'Landon', region: 'eu' },
    });
  });

  try {
    const session = await new ApiClient(server.url).login('Landon', 'secret-pass');
    assert.deepEqual(seen, {
      method: 'POST',
      url: ROUTES.sessions,
      body: { username: 'Landon', password: 'secret-pass' },
    });
    assert.equal(session.token, 'tok_123');
    assert.equal(session.username, 'Landon');
    assert.equal(session.account.region, 'eu');
  } finally {
    await server.close();
  }
});

test('getMe, updateRegion and logout use the auth header on /api/me and /api/sessions', async () => {
  const calls = [];
  const server = await startServer(async (request, response) => {
    calls.push({
      method: request.method,
      url: request.url,
      auth: request.headers.authorization,
      body: await readBody(request),
    });
    if (request.method === 'GET' && request.url === ROUTES.me) {
      sendJson(response, 200, { build: '8.50', account: { id: 'a1', username: 'Landon' }, lobby: null, queue: null, match: null });
    } else if (request.method === 'PATCH' && request.url === ROUTES.me) {
      sendJson(response, 200, { account: { id: 'a1', username: 'Landon', region: 'eu' } });
    } else if (request.method === 'DELETE' && request.url === ROUTES.sessions) {
      sendJson(response, 200, { ok: true });
    } else {
      sendJson(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
    }
  });

  try {
    const client = new ApiClient(server.url);
    const me = await client.getMe('tok_123');
    assert.equal(me.build, '8.50');
    assert.equal(me.account.username, 'Landon');

    const updated = await client.updateRegion('eu', 'tok_123');
    assert.equal(updated.account.region, 'eu');

    const logout = await client.logout('tok_123');
    assert.deepEqual(logout, { ok: true });

    assert.deepEqual(calls, [
      { method: 'GET', url: '/api/me', auth: 'Bearer tok_123', body: null },
      { method: 'PATCH', url: '/api/me', auth: 'Bearer tok_123', body: { region: 'eu' } },
      { method: 'DELETE', url: '/api/sessions', auth: 'Bearer tok_123', body: null },
    ]);
  } finally {
    await server.close();
  }
});

test('server error objects pass the code and message through', async () => {
  const cases = [
    { status: 401, code: 'UNAUTHORIZED', message: 'Sign in to continue.' },
    { status: 401, code: 'INVALID_CREDENTIALS', message: 'Wrong username or password.' },
    { status: 409, code: 'USERNAME_TAKEN', message: 'That username is already taken.' },
    { status: 400, code: 'VALIDATION_ERROR', message: 'Username must be 3 to 20 characters.' },
    { status: 404, code: 'NOT_FOUND', message: 'That lobby was not found.' },
    { status: 500, code: 'INTERNAL_ERROR', message: 'The server hit an internal error.' },
  ];

  for (const item of cases) {
    const server = await startServer((request, response) => {
      sendJson(response, item.status, { error: { code: item.code, message: item.message } });
    });
    try {
      await assert.rejects(new ApiClient(server.url).login('Landon', 'wrong-pass'), (error) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.code, item.code);
        assert.equal(error.message, item.message);
        assert.equal(error.status, item.status);
        return true;
      });
    } finally {
      await server.close();
    }
  }
});

test('a non-JSON error reply still gives a plain error', async () => {
  const server = await startServer((request, response) => {
    response.writeHead(502, { 'Content-Type': 'text/plain' });
    response.end('Bad Gateway');
  });

  try {
    await assert.rejects(new ApiClient(server.url).getStatus(), (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'HTTP_ERROR');
      assert.equal(error.status, 502);
      assert.equal(error.message, 'Server returned 502.');
      return true;
    });
  } finally {
    await server.close();
  }
});

test('an unreachable server gives a plain OFFLINE error', async () => {
  const server = await startServer((request, response) => response.end());
  const url = server.url;
  await server.close();

  await assert.rejects(new ApiClient(url, { timeoutMs: 1500 }).getStatus(), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'OFFLINE');
    assert.equal(error.status, 0);
    assert.match(error.message, /Cannot reach the server/);
    return true;
  });
});

test('normalizeStatus keeps the "fill" bot count from the real server', () => {
  const status = normalizeStatus({ bots: { enabled: true, count: 'fill' }, queues: {} });
  assert.deepEqual(status.bots, { enabled: true, count: 'fill' });
});

test('normalizeStatus keeps empty or missing data safe', () => {
  const status = normalizeStatus({});
  assert.equal(status.build, '8.50');
  assert.equal(status.onlinePlayers, 0);
  assert.equal(status.openLobbies, 0);
  assert.equal(status.runningMatches, 0);
  assert.deepEqual(status.queues, []);
  assert.deepEqual(status.lobbies, []);
  assert.deepEqual(status.matches, []);
});
