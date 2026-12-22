import test from 'node:test';
import assert from 'node:assert/strict';
import { sleep, startServer } from './helpers.js';

test('create a lobby, join by code, ready up, change mode and region', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const alice = await s.register('alice');
  const bob = await s.register('bob');

  assert.equal((await s.api('POST', '/api/lobbies', { body: {} })).status, 401);

  const created = await s.api('POST', '/api/lobbies', { token: alice.token, body: {} });
  assert.equal(created.status, 201);
  const lobby = created.body.lobby;
  assert.match(lobby.code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(lobby.hostId, alice.account.id);
  assert.equal(lobby.mode, 'solo');
  assert.equal(lobby.region, 'na');
  assert.equal(lobby.maxPlayers, 100);
  assert.equal(lobby.status, 'open');
  assert.equal(lobby.memberCount, 1);
  assert.equal(lobby.members[0].accountId, alice.account.id);
  assert.equal(lobby.members[0].isHost, true);
  assert.equal(lobby.members[0].ready, false);

  // Creating a second lobby while in one is rejected.
  const again = await s.api('POST', '/api/lobbies', { token: alice.token, body: {} });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'ALREADY_IN_LOBBY');

  // Join with a lowercase code.
  const joined = await s.api('POST', `/api/lobbies/${lobby.code.toLowerCase()}/join`, { token: bob.token });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.lobby.memberCount, 2);
  assert.equal(joined.body.lobby.hostId, alice.account.id);
  assert.equal(joined.body.lobby.allReady, false);

  const unknown = await s.api('POST', '/api/lobbies/ZZZZZZ/join', { token: bob.token });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'LOBBY_NOT_FOUND');

  // Bob is already in a lobby now.
  const twice = await s.api('POST', `/api/lobbies/${lobby.code}/join`, { token: bob.token });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'ALREADY_IN_LOBBY');

  // Ready up.
  const ready = await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: bob.token, body: {} });
  assert.equal(ready.status, 200);
  assert.equal(ready.body.lobby.members.find((m) => m.accountId === bob.account.id).ready, true);
  assert.equal(ready.body.lobby.allReady, false);
  const aliceReady = await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: alice.token, body: { ready: true } });
  assert.equal(aliceReady.body.lobby.allReady, true);
  const unready = await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: bob.token, body: { ready: false } });
  assert.equal(unready.body.lobby.allReady, false);
  const badReady = await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: bob.token, body: { ready: 'yes' } });
  assert.equal(badReady.status, 400);

  // Only the host can change mode and region.
  const forbidden = await s.api('PATCH', `/api/lobbies/${lobby.code}`, { token: bob.token, body: { mode: 'Squads' } });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error.code, 'NOT_HOST');
  const changed = await s.api('PATCH', `/api/lobbies/${lobby.code}`, {
    token: alice.token,
    body: { mode: 'Squads', region: 'EU' },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.lobby.mode, 'squads');
  assert.equal(changed.body.lobby.region, 'eu');
  assert.equal(changed.body.lobby.rev, lobby.rev + 5);

  for (const body of [{}, { mode: 'Quads' }, { region: 'mars' }]) {
    const bad = await s.api('PATCH', `/api/lobbies/${lobby.code}`, { token: alice.token, body });
    assert.equal(bad.status, 400, JSON.stringify(body));
  }

  // /api/me shows the lobby.
  const me = await s.api('GET', '/api/me', { token: bob.token });
  assert.equal(me.body.lobby.code, lobby.code);
  assert.equal(me.body.account.id, bob.account.id);
});

test('lobby polling with since returns unchanged until a change happens', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const alice = await s.register('alice');
  const bob = await s.register('bob');
  const created = await s.api('POST', '/api/lobbies', { token: alice.token, body: { mode: 'Duos' } });
  const code = created.body.lobby.code;

  const first = await s.api('GET', `/api/lobbies/${code}`);
  assert.equal(first.status, 200);
  const rev = first.body.lobby.rev;
  const unchanged = await s.api('GET', `/api/lobbies/${code}?since=${rev}`);
  assert.deepEqual(unchanged.body, { unchanged: true, code, rev });

  await s.api('POST', `/api/lobbies/${code}/join`, { token: bob.token });
  const changed = await s.api('GET', `/api/lobbies/${code}?since=${rev}`);
  assert.equal(changed.body.unchanged, undefined);
  assert.equal(changed.body.lobby.memberCount, 2);
  assert.ok(changed.body.lobby.rev > rev);
});

test('lobby events are delivered through the polling channel', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const alice = await s.register('alice');
  const bob = await s.register('bob');
  const created = await s.api('POST', '/api/lobbies', { token: alice.token, body: {} });
  const code = created.body.lobby.code;

  assert.equal((await s.api('GET', '/api/events')).status, 401);
  assert.equal((await s.api('GET', '/api/events?since=abc', { token: alice.token })).status, 400);

  const first = await s.api('GET', '/api/events?since=0', { token: alice.token });
  assert.equal(first.status, 200);
  assert.ok(first.body.events.some((event) => event.type === 'lobby.created'));
  const cursor = first.body.cursor;
  assert.deepEqual((await s.api('GET', `/api/events?since=${cursor}`, { token: alice.token })).body.events, []);

  // Long poll: resolves as soon as Bob joins.
  const startedAt = Date.now();
  const pending = s.api('GET', `/api/events?since=${cursor}&wait=3000`, { token: alice.token });
  await sleep(50);
  const joined = await s.api('POST', `/api/lobbies/${code}/join`, { token: bob.token });
  assert.equal(joined.status, 200);
  const polled = await pending;
  const elapsed = Date.now() - startedAt;
  assert.equal(polled.status, 200);
  assert.ok(elapsed < 2500, `long poll should resolve before its timeout, took ${elapsed}ms`);
  const update = polled.body.events.find((event) => event.type === 'lobby.updated');
  assert.ok(update, 'expected a lobby.updated event');
  assert.equal(update.data.lobby.memberCount, 2);
  assert.ok(polled.body.cursor > cursor);

  // Bob also sees the lobby.updated event.
  const bobEvents = await s.api('GET', '/api/events?since=0', { token: bob.token });
  assert.ok(bobEvents.body.events.some((event) => event.type === 'lobby.updated'));

  // A long poll with no events waits, then returns empty.
  const idleStart = Date.now();
  const idle = await s.api('GET', `/api/events?since=${polled.body.cursor}&wait=120`, { token: alice.token });
  assert.equal(idle.status, 200);
  assert.deepEqual(idle.body.events, []);
  assert.ok(Date.now() - idleStart >= 100);
});

test('host leaving passes host to the next member; last member closes the lobby', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const alice = await s.register('alice');
  const bob = await s.register('bob');
  const carol = await s.register('carol');
  const created = await s.api('POST', '/api/lobbies', { token: alice.token, body: {} });
  const code = created.body.lobby.code;
  await s.api('POST', `/api/lobbies/${code}/join`, { token: bob.token });
  await s.api('POST', `/api/lobbies/${code}/join`, { token: carol.token });

  assert.equal((await s.api('POST', `/api/lobbies/${code}/leave`, { token: alice.token })).status, 200);
  const afterAlice = await s.api('GET', `/api/lobbies/${code}`);
  assert.equal(afterAlice.body.lobby.memberCount, 2);
  assert.equal(afterAlice.body.lobby.hostId, bob.account.id);
  assert.equal(afterAlice.body.lobby.members.find((m) => m.accountId === bob.account.id).isHost, true);

  // Alice can now create a new lobby; she is no longer in the old one.
  const aliceMe = await s.api('GET', '/api/me', { token: alice.token });
  assert.equal(aliceMe.body.lobby, null);
  const notIn = await s.api('POST', `/api/lobbies/${code}/leave`, { token: alice.token });
  assert.equal(notIn.status, 409);
  assert.equal(notIn.body.error.code, 'NOT_IN_LOBBY');

  const bobLeft = await s.api('POST', `/api/lobbies/${code}/leave`, { token: bob.token });
  assert.equal(bobLeft.status, 200);
  assert.equal(bobLeft.body.closed, false);
  assert.equal(bobLeft.body.lobby.hostId, carol.account.id);

  const carolLeft = await s.api('POST', `/api/lobbies/${code}/leave`, { token: carol.token });
  assert.equal(carolLeft.status, 200);
  assert.equal(carolLeft.body.closed, true);
  assert.equal(carolLeft.body.lobby, null);
  assert.equal((await s.api('GET', `/api/lobbies/${code}`)).status, 404);

  const carolEvents = await s.api('GET', '/api/events?since=0', { token: carol.token });
  const types = carolEvents.body.events.map((event) => event.type);
  assert.ok(types.includes('lobby.left'));
  assert.ok(types.includes('lobby.updated'));
});

test('a lobby cannot take more players than its maxPlayers', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const alice = await s.register('alice');
  const bob = await s.register('bob');
  const carol = await s.register('carol');

  const created = await s.api('POST', '/api/lobbies', { token: alice.token, body: { maxPlayers: 2 } });
  assert.equal(created.status, 201);
  const code = created.body.lobby.code;
  assert.equal(created.body.lobby.maxPlayers, 2);
  await s.api('POST', `/api/lobbies/${code}/join`, { token: bob.token });
  const full = await s.api('POST', `/api/lobbies/${code}/join`, { token: carol.token });
  assert.equal(full.status, 409);
  assert.equal(full.body.error.code, 'LOBBY_FULL');

  for (const maxPlayers of [1, 101, 1000, 2.5, '10', null]) {
    const bad = await s.api('POST', '/api/lobbies', { token: carol.token, body: { maxPlayers } });
    assert.equal(bad.status, 400, `maxPlayers=${JSON.stringify(maxPlayers)}`);
  }
  const badMode = await s.api('POST', '/api/lobbies', { token: carol.token, body: { mode: 'Quads' } });
  assert.equal(badMode.status, 400);
  const badRegion = await s.api('POST', '/api/lobbies', { token: carol.token, body: { region: 'mars' } });
  assert.equal(badRegion.status, 400);
});

test('a lobby holds at most 100 players', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const players = [];
  for (let i = 1; i <= 101; i += 1) {
    players.push(await s.register(`player${String(i).padStart(3, '0')}`));
  }

  const created = await s.api('POST', '/api/lobbies', {
    token: players[0].token,
    body: { mode: 'Solo', region: 'NA' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.lobby.maxPlayers, 100);
  const code = created.body.lobby.code;

  for (let i = 1; i < 100; i += 1) {
    const joined = await s.api('POST', `/api/lobbies/${code}/join`, { token: players[i].token });
    assert.equal(joined.status, 200, `player ${i + 1} should join`);
  }
  const full = await s.api('GET', `/api/lobbies/${code}`);
  assert.equal(full.body.lobby.memberCount, 100);

  const rejected = await s.api('POST', `/api/lobbies/${code}/join`, { token: players[100].token });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error.code, 'LOBBY_FULL');

  const tooBig = await s.api('POST', '/api/lobbies', { token: players[100].token, body: { maxPlayers: 101 } });
  assert.equal(tooBig.status, 400);
});
