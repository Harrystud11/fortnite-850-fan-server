import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';
import { NOTICE } from '../src/config.js';

test('the status page labels itself as a fan project for build 8.50', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const res = await s.api('GET', '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.ok(res.text.includes('8.50'));
  assert.ok(res.text.includes('Fan project'));
  assert.ok(res.text.includes('Fan-made project for Fortnite build 8.50'));
  assert.ok(res.text.includes('Not affiliated with Epic Games'));
  assert.ok(res.text.includes('Contains no Epic Games code or assets'));
  assert.ok(res.text.includes('/api/status'), 'the page polls the status endpoint');
  assert.ok(res.text.includes('Online players'));
  assert.ok(res.text.includes('Open lobbies'));
  assert.ok(res.text.includes('Queues'));
  assert.ok(res.text.includes('Matches running'));
});

test('status JSON reports build, online players, lobbies, queues and matches', async (t) => {
  const s = await startServer({ queueWaitMs: 5000 });
  t.after(() => s.close());

  const initial = await s.api('GET', '/api/status');
  assert.equal(initial.status, 200);
  const st = initial.body;
  assert.equal(st.build, '8.50');
  assert.equal(st.project.build, '8.50');
  assert.equal(st.project.fanMade, true);
  assert.equal(st.project.notice, NOTICE);
  assert.equal(st.onlinePlayers, 0);
  assert.equal(st.accountCount, 0);
  assert.equal(st.openLobbies, 0);
  assert.equal(st.queuedLobbies, 0);
  assert.deepEqual(st.lobbies, []);
  assert.deepEqual(st.queues, {
    'solo:na': 0,
    'solo:eu': 0,
    'duos:na': 0,
    'duos:eu': 0,
    'squads:na': 0,
    'squads:eu': 0,
  });
  assert.equal(st.queuedPlayers, 0);
  assert.equal(st.matchesRunning, 0);
  assert.deepEqual(st.matches, []);
  assert.deepEqual(st.serverSlots, { total: 8, inUse: 0 });
  assert.equal(st.bots.enabled, true);
  assert.equal(st.bots.count, 'fill');
  assert.equal(st.matchCapacity, 100);
  assert.equal(typeof st.uptimeSeconds, 'number');
  assert.ok(st.now);

  const alice = await s.register('status_alice');
  const bob = await s.register('status_bob');
  const carol = await s.register('status_carol');

  const oneOnline = (await s.api('GET', '/api/status')).body;
  assert.equal(oneOnline.onlinePlayers, 3);
  assert.equal(oneOnline.accountCount, 3);

  // Alice opens a lobby. The public status must not leak the lobby code.
  const lobby = (await s.api('POST', '/api/lobbies', { token: alice.token, body: { mode: 'Squads', region: 'EU' } })).body.lobby;
  const withLobby = (await s.api('GET', '/api/status')).body;
  assert.equal(withLobby.openLobbies, 1);
  assert.equal(withLobby.lobbies.length, 1);
  assert.deepEqual(Object.keys(withLobby.lobbies[0]).sort(), ['createdAt', 'maxPlayers', 'members', 'mode', 'region', 'status']);
  assert.equal(withLobby.lobbies[0].mode, 'squads');
  assert.equal(withLobby.lobbies[0].region, 'eu');
  assert.equal(withLobby.lobbies[0].members, 1);
  assert.equal(withLobby.lobbies[0].maxPlayers, 100);
  assert.ok(!JSON.stringify(withLobby).includes(lobby.code), 'lobby code must stay private');

  // Bob waits in the Duos queue.
  await s.api('POST', '/api/queue', { token: bob.token, body: { mode: 'Duos', region: 'EU' } });
  // Carol starts a Solo match straight away.
  const match = (await s.api('POST', '/api/queue', { token: carol.token, body: { mode: 'Solo', region: 'NA' } })).body.match;
  assert.ok(match);

  const busy = (await s.api('GET', '/api/status')).body;
  assert.equal(busy.openLobbies, 1);
  assert.equal(busy.queues['duos:eu'], 1);
  assert.equal(busy.queuedPlayers, 1);
  assert.equal(busy.matchesRunning, 1);
  assert.equal(busy.matches.length, 1);
  assert.deepEqual(busy.matches[0], {
    id: match.id,
    mode: 'solo',
    region: 'na',
    serverSlot: 'slot-1',
    status: 'running',
    capacity: 100,
    humanCount: 1,
    botCount: 99,
    playerCount: 100,
    startedAt: match.startedAt,
    endedAt: null,
    durationSeconds: null,
  });
  assert.deepEqual(busy.serverSlots, { total: 8, inUse: 1 });

  // Logging out removes a player from the online count.
  await s.api('DELETE', '/api/sessions', { token: alice.token });
  assert.equal((await s.api('GET', '/api/status')).body.onlinePlayers, 2);
});

test('unknown routes, bad methods and trailing slashes', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const missing = await s.api('GET', '/api/does-not-exist');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');

  const wrongMethod = await s.api('PUT', '/api/status', { body: {} });
  assert.equal(wrongMethod.status, 404);
  assert.equal(wrongMethod.body.error.code, 'NOT_FOUND');

  const trailing = await s.api('GET', '/api/status/');
  assert.equal(trailing.status, 200);
  assert.equal(trailing.body.build, '8.50');

  const badJson = await fetch(`${s.base}/api/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'not json',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, 'INVALID_JSON');

  const arrayBody = await fetch(`${s.base}/api/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '[]',
  });
  assert.equal(arrayBody.status, 400);
  assert.equal((await arrayBody.json()).error.code, 'INVALID_BODY');
});
