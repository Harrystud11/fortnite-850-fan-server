import test from 'node:test';
import assert from 'node:assert/strict';
import { sleep, startServer, waitFor } from './helpers.js';

const BOT_NAMES = (count) => Array.from({ length: count }, (_, i) => `Bot ${String(i + 1).padStart(2, '0')}`);

test('solo queue starts a match at once and bots fill to capacity', async (t) => {
  const s = await startServer({ matchCapacity: 4 });
  t.after(() => s.close());
  const p1 = await s.register('solo1');

  assert.equal((await s.api('POST', '/api/queue', { body: { mode: 'Solo' } })).status, 401);
  assert.equal((await s.api('POST', '/api/queue', { token: p1.token, body: {} })).status, 400);
  assert.equal((await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Quads' } })).status, 400);
  assert.equal((await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo', region: 'mars' } })).status, 400);

  const queued = await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo', region: 'NA' } });
  assert.equal(queued.status, 200);
  assert.equal(queued.body.queued, false);
  assert.equal(queued.body.queue, null);
  const match = queued.body.match;
  assert.ok(match, 'a solo player starts a match straight away');
  assert.equal(match.mode, 'solo');
  assert.equal(match.region, 'na');
  assert.equal(match.status, 'running');
  assert.equal(match.capacity, 4);
  assert.equal(match.teamSize, 1);
  assert.equal(match.serverSlot, 'slot-1');
  assert.equal(match.humanCount, 1);
  assert.equal(match.botCount, 3);
  assert.equal(match.players.length, 4);
  assert.deepEqual(match.humans, [p1.account.id]);
  assert.deepEqual(
    match.players.map((p) => ({ displayName: p.displayName, isBot: p.isBot, teamId: p.teamId })),
    [
      { displayName: 'solo1', isBot: false, teamId: 1 },
      { displayName: 'Bot 01', isBot: true, teamId: 2 },
      { displayName: 'Bot 02', isBot: true, teamId: 3 },
      { displayName: 'Bot 03', isBot: true, teamId: 4 },
    ],
  );
  assert.equal(match.players[0].accountId, p1.account.id);
  assert.equal(match.players[1].accountId, null);
  assert.equal(match.results, null);

  // The player can fetch the match and sees it on /api/me.
  const fetched = await s.api('GET', `/api/matches/${match.id}`, { token: p1.token });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.match.id, match.id);
  const me = await s.api('GET', '/api/me', { token: p1.token });
  assert.equal(me.body.match.id, match.id);
  assert.equal(me.body.queue, null);

  // Events: queue.joined, then match.started.
  const events = await s.api('GET', '/api/events?since=0', { token: p1.token });
  const types = events.body.events.map((event) => event.type);
  assert.deepEqual(types, ['queue.joined', 'match.started']);
  assert.equal(events.body.events[1].data.match.id, match.id);

  // A second solo player gets a second match.
  const p2 = await s.register('solo2');
  const second = await s.api('POST', '/api/queue', { token: p2.token, body: { mode: 'Solo', region: 'NA' } });
  assert.equal(second.status, 200);
  assert.ok(second.body.match);
  assert.notEqual(second.body.match.id, match.id);
  assert.equal(second.body.match.serverSlot, 'slot-2');
  assert.equal((await s.api('GET', `/api/matches/${match.id}`, { token: p2.token })).status, 403);
});

test('bots can be turned off', async (t) => {
  const s = await startServer({ matchCapacity: 4, botsEnabled: false });
  t.after(() => s.close());
  const p1 = await s.register('nobots');

  const queued = await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo' } });
  assert.equal(queued.status, 200);
  const match = queued.body.match;
  assert.equal(match.humanCount, 1);
  assert.equal(match.botCount, 0);
  assert.equal(match.players.length, 1);
  assert.equal(match.players.filter((p) => p.isBot).length, 0);
  assert.equal(match.capacity, 4);

  const status = await s.api('GET', '/api/status');
  assert.equal(status.body.bots.enabled, false);
  assert.equal(status.body.bots.count, 0);
});

test('a fixed bot count is added per match, capped by the empty slots', async (t) => {
  const s = await startServer({ matchCapacity: 10, botCount: 2 });
  t.after(() => s.close());
  const p1 = await s.register('fixedbots1');
  const p2 = await s.register('fixedbots2');

  const one = await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo' } });
  assert.equal(one.body.match.players.length, 3);
  assert.equal(one.body.match.botCount, 2);
  assert.equal(one.body.match.humanCount, 1);
  assert.equal(one.body.match.capacity, 10);
  const status = await s.api('GET', '/api/status');
  assert.equal(status.body.bots.enabled, true);
  assert.equal(status.body.bots.count, 2);

  // Bot count bigger than the empty slots: fill stops at capacity.
  await s.close();

  const small = await startServer({ matchCapacity: 4, botCount: 9 });
  t.after(() => small.close());
  const q1 = await small.register('cap1');
  const q2 = await small.register('cap2');
  const capped = await small.api('POST', '/api/queue', { token: q1.token, body: { mode: 'Solo' } });
  assert.equal(capped.body.match.players.length, 4);
  assert.equal(capped.body.match.botCount, 3);
  assert.equal(q2.account.username, 'cap2');
});

test('duos waits for a short time, then starts with whoever is waiting', async (t) => {
  const s = await startServer({ matchCapacity: 8, queueWaitMs: 90 });
  t.after(() => s.close());
  const p1 = await s.register('duo1');

  const queued = await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Duos', region: 'EU' } });
  assert.equal(queued.status, 200);
  assert.equal(queued.body.queued, true);
  assert.equal(queued.body.match, null);
  assert.equal(queued.body.queue.queueKey, 'duos:eu');
  assert.equal(queued.body.queue.humansWaiting, 1);
  assert.equal(queued.body.queue.groupsWaiting, 1);
  assert.equal(queued.body.queue.position, 1);

  // Too early: the match has not started yet.
  const early = await s.api('GET', '/api/queue', { token: p1.token });
  assert.equal(early.body.you.queueKey, 'duos:eu');
  assert.equal(early.body.queues['duos:eu'], 1);
  assert.equal(early.body.totalWaiting, 1);
  assert.equal((await s.api('GET', '/api/me', { token: p1.token })).body.match, null);

  // Duplicate queueing is rejected.
  const dup = await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Duos', region: 'EU' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'ALREADY_QUEUED');

  const started = await waitFor(async () => {
    const events = await s.api('GET', '/api/events?since=0', { token: p1.token });
    return events.body.events.find((event) => event.type === 'match.started');
  });
  const match = started.data.match;
  assert.equal(match.mode, 'duos');
  assert.equal(match.region, 'eu');
  assert.equal(match.teamSize, 2);
  assert.equal(match.capacity, 8);
  assert.equal(match.humanCount, 1);
  assert.equal(match.botCount, 7);
  assert.equal(match.players.length, 8);
  assert.deepEqual(
    match.players.filter((p) => p.isBot).map((p) => p.displayName),
    BOT_NAMES(7),
  );
  assert.deepEqual(
    match.players.filter((p) => p.isBot).map((p) => p.teamId),
    [1, 2, 2, 3, 3, 4, 4],
  );

  const after = await s.api('GET', '/api/queue', { token: p1.token });
  assert.equal(after.body.you, null);
  assert.equal(after.body.queues['duos:eu'], 0);
  const status = await s.api('GET', '/api/status');
  assert.equal(status.body.matchesRunning, 1);
  assert.equal(status.body.queuedPlayers, 0);
});

test('duos starts at once with two humans; squads needs four', async (t) => {
  const s = await startServer({ matchCapacity: 8, queueWaitMs: 5000 });
  t.after(() => s.close());
  const [a, b, c, d, e, f] = await Promise.all([
    s.register('duoa'),
    s.register('duob'),
    s.register('squada'),
    s.register('squadb'),
    s.register('squadc'),
    s.register('squadd'),
  ]);

  const first = await s.api('POST', '/api/queue', { token: a.token, body: { mode: 'Duos', region: 'NA' } });
  assert.equal(first.body.queued, true);
  const second = await s.api('POST', '/api/queue', { token: b.token, body: { mode: 'Duos', region: 'NA' } });
  assert.equal(second.body.queued, false);
  const duoMatch = second.body.match;
  assert.equal(duoMatch.humanCount, 2);
  assert.equal(duoMatch.botCount, 6);
  assert.equal(duoMatch.players.length, 8);
  assert.deepEqual(duoMatch.players.slice(0, 2).map((p) => p.accountId), [a.account.id, b.account.id]);
  assert.deepEqual(duoMatch.players.slice(0, 2).map((p) => p.teamId), [1, 1]);
  assert.deepEqual(duoMatch.players.slice(2, 4).map((p) => p.teamId), [2, 2]);
  assert.deepEqual(duoMatch.players.slice(6).map((p) => p.teamId), [4, 4]);
  // a was already in the queue, so a gets match.started through events.
  const aEvents = await s.api('GET', '/api/events?since=0', { token: a.token });
  assert.equal(aEvents.body.events.filter((event) => event.type === 'match.started').length, 1);
  assert.equal(aEvents.body.events.find((event) => event.type === 'match.started').data.match.id, duoMatch.id);
  assert.ok(aEvents.body.events.some((event) => event.type === 'queue.updated'));

  // Squads: three humans wait, the fourth starts the match.
  for (const player of [c, d, e]) {
    const r = await s.api('POST', '/api/queue', { token: player.token, body: { mode: 'Squads', region: 'NA' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.queued, true);
  }
  const squadStatus = await s.api('GET', '/api/status');
  assert.equal(squadStatus.body.queues['squads:na'], 3);
  const fourth = await s.api('POST', '/api/queue', { token: f.token, body: { mode: 'Squads', region: 'NA' } });
  assert.equal(fourth.body.queued, false);
  const squadMatch = fourth.body.match;
  assert.equal(squadMatch.humanCount, 4);
  assert.equal(squadMatch.botCount, 4);
  assert.equal(squadMatch.capacity, 8);
  assert.deepEqual(squadMatch.players.slice(0, 4).map((p) => p.teamId), [1, 1, 1, 1]);
  assert.deepEqual(squadMatch.players.slice(0, 4).map((p) => p.accountId), [c.account.id, d.account.id, e.account.id, f.account.id]);
  assert.deepEqual(squadMatch.players.slice(4).map((p) => p.teamId), [2, 2, 2, 2]);
  assert.deepEqual(squadMatch.players.slice(4).map((p) => p.displayName), BOT_NAMES(4));
});

test('queues are separate per mode and region', async (t) => {
  const s = await startServer({ matchCapacity: 8, queueWaitMs: 10000 });
  t.after(() => s.close());
  const na = await s.register('naplayer');
  const eu = await s.register('euplayer');

  const a = await s.api('POST', '/api/queue', { token: na.token, body: { mode: 'Duos', region: 'NA' } });
  const b = await s.api('POST', '/api/queue', { token: eu.token, body: { mode: 'Duos', region: 'EU' } });
  assert.equal(a.body.queued, true);
  assert.equal(b.body.queued, true);
  await sleep(120);
  const status = await s.api('GET', '/api/status');
  assert.equal(status.body.matchesRunning, 0);
  assert.equal(status.body.queues['duos:na'], 1);
  assert.equal(status.body.queues['duos:eu'], 1);
  assert.equal(status.body.queues['solo:na'], 0);
  assert.equal(status.body.queues['squads:eu'], 0);
  assert.equal(status.body.queuedPlayers, 2);
});

test('a solo queue player can leave the queue before the timer fires', async (t) => {
  const s = await startServer({ matchCapacity: 8, queueWaitMs: 90 });
  t.after(() => s.close());
  const p1 = await s.register('leaver');

  const queued = await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Duos', region: 'NA' } });
  assert.equal(queued.body.queued, true);
  const left = await s.api('DELETE', '/api/queue', { token: p1.token });
  assert.equal(left.status, 200);
  assert.deepEqual(left.body, { queued: false, queue: null });
  const again = await s.api('DELETE', '/api/queue', { token: p1.token });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'NOT_IN_QUEUE');

  await sleep(200);
  const status = await s.api('GET', '/api/status');
  assert.equal(status.body.matchesRunning, 0);
  assert.equal(status.body.queues['duos:na'], 0);
  const events = await s.api('GET', '/api/events?since=0', { token: p1.token });
  const types = events.body.events.map((event) => event.type);
  assert.deepEqual(types, ['queue.joined', 'queue.left']);
  assert.equal(events.body.events[1].data.reason, 'left');
});

test('a lobby queues as one group, needs all members ready, and closes when the match starts', async (t) => {
  const s = await startServer({ matchCapacity: 8, queueWaitMs: 10000 });
  t.after(() => s.close());
  const a1 = await s.register('lobbya1');
  const a2 = await s.register('lobbya2');
  const b1 = await s.register('lobbyb1');
  const b2 = await s.register('lobbyb2');

  const lobbyA = (await s.api('POST', '/api/lobbies', { token: a1.token, body: { mode: 'Squads', region: 'EU' } })).body.lobby;
  assert.equal(lobbyA.maxPlayers, 8);
  await s.api('POST', `/api/lobbies/${lobbyA.code}/join`, { token: a2.token });
  await s.api('POST', `/api/lobbies/${lobbyA.code}/ready`, { token: a1.token, body: {} });

  // a2 is not ready yet.
  const notReady = await s.api('POST', `/api/lobbies/${lobbyA.code}/queue`, { token: a1.token });
  assert.equal(notReady.status, 409);
  assert.equal(notReady.body.error.code, 'NOT_ALL_READY');

  await s.api('POST', `/api/lobbies/${lobbyA.code}/ready`, { token: a2.token, body: {} });
  // Only the host can start the queue.
  const notHost = await s.api('POST', `/api/lobbies/${lobbyA.code}/queue`, { token: a2.token });
  assert.equal(notHost.status, 403);
  assert.equal(notHost.body.error.code, 'NOT_HOST');

  const queuedA = await s.api('POST', `/api/lobbies/${lobbyA.code}/queue`, { token: a1.token });
  assert.equal(queuedA.status, 200);
  assert.equal(queuedA.body.match, null);
  assert.equal(queuedA.body.lobby.status, 'queued');
  assert.equal(queuedA.body.lobby.queueKey, 'squads:eu');

  // A queued lobby is locked: no new members, no ready changes, no solo queue.
  const joinLocked = await s.api('POST', `/api/lobbies/${lobbyA.code}/join`, { token: b1.token });
  assert.equal(joinLocked.status, 409);
  assert.equal(joinLocked.body.error.code, 'LOBBY_NOT_OPEN');
  const readyLocked = await s.api('POST', `/api/lobbies/${lobbyA.code}/ready`, { token: a1.token, body: { ready: false } });
  assert.equal(readyLocked.status, 409);
  const soloLocked = await s.api('POST', '/api/queue', { token: a1.token, body: { mode: 'Solo' } });
  assert.equal(soloLocked.status, 409);
  assert.equal(soloLocked.body.error.code, 'IN_LOBBY');
  const leaveQueueByMember = await s.api('DELETE', `/api/lobbies/${lobbyA.code}/queue`, { token: a2.token });
  assert.equal(leaveQueueByMember.status, 403);

  const statusA = await s.api('GET', '/api/status');
  assert.equal(statusA.body.queues['squads:eu'], 2);
  assert.equal(statusA.body.openLobbies, 0);
  assert.equal(statusA.body.queuedLobbies, 1);

  // Lobby B fills squads to four humans, so the match starts at once.
  const lobbyB = (await s.api('POST', '/api/lobbies', { token: b1.token, body: { mode: 'Squads', region: 'EU' } })).body.lobby;
  await s.api('POST', `/api/lobbies/${lobbyB.code}/join`, { token: b2.token });
  await s.api('POST', `/api/lobbies/${lobbyB.code}/ready`, { token: b1.token, body: {} });
  await s.api('POST', `/api/lobbies/${lobbyB.code}/ready`, { token: b2.token, body: {} });
  const started = await s.api('POST', `/api/lobbies/${lobbyB.code}/queue`, { token: b1.token });
  assert.equal(started.status, 200);
  assert.equal(started.body.lobby, null);
  const match = started.body.match;
  assert.ok(match);
  assert.equal(match.mode, 'squads');
  assert.equal(match.region, 'eu');
  assert.equal(match.humanCount, 4);
  assert.equal(match.botCount, 4);
  assert.equal(match.players.length, 8);
  assert.deepEqual(match.humans.sort(), [a1.account.id, a2.account.id, b1.account.id, b2.account.id].sort());
  assert.deepEqual(match.players.slice(0, 4).map((p) => p.teamId), [1, 1, 1, 1]);
  assert.deepEqual(match.players.slice(4).map((p) => p.teamId), [2, 2, 2, 2]);

  // Both lobbies are closed now.
  assert.equal((await s.api('GET', `/api/lobbies/${lobbyA.code}`)).status, 404);
  assert.equal((await s.api('GET', `/api/lobbies/${lobbyB.code}`)).status, 404);
  const meA1 = await s.api('GET', '/api/me', { token: a1.token });
  assert.equal(meA1.body.lobby, null);
  assert.equal(meA1.body.queue, null);
  assert.equal(meA1.body.match.id, match.id);

  const eventsA = (await s.api('GET', '/api/events?since=0', { token: a2.token })).body.events;
  const types = eventsA.map((event) => event.type);
  assert.deepEqual(types, [
    'lobby.updated',
    'lobby.updated',
    'lobby.updated',
    'lobby.updated',
    'queue.joined',
    'queue.updated',
    'lobby.closed',
    'match.started',
  ]);
  assert.equal(eventsA.find((event) => event.type === 'lobby.closed').data.reason, 'match_started');

  const statusB = await s.api('GET', '/api/status');
  assert.equal(statusB.body.matchesRunning, 1);
  assert.equal(statusB.body.queues['squads:eu'], 0);
  assert.equal(statusB.body.queuedLobbies, 0);
});

test('leaving or cancelling a queued lobby removes it from the queue', async (t) => {
  // Duos needs 4 humans here so a 2-person lobby waits in the queue.
  const s = await startServer({ matchCapacity: 8, queueWaitMs: 10000, startHumans: { duos: 4 } });
  t.after(() => s.close());
  const a1 = await s.register('cancelhost');
  const a2 = await s.register('cancelmember');

  const lobby = (await s.api('POST', '/api/lobbies', { token: a1.token, body: { mode: 'Duos', region: 'NA' } })).body.lobby;
  await s.api('POST', `/api/lobbies/${lobby.code}/join`, { token: a2.token });
  await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: a1.token, body: {} });
  await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: a2.token, body: {} });
  await s.api('POST', `/api/lobbies/${lobby.code}/queue`, { token: a1.token });
  assert.equal((await s.api('GET', '/api/status')).body.queues['duos:na'], 2);

  // Host cancels the queue: the lobby reopens and ready flags reset.
  const cancelled = await s.api('DELETE', `/api/lobbies/${lobby.code}/queue`, { token: a1.token });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.lobby.status, 'open');
  assert.equal(cancelled.body.lobby.queueKey, null);
  assert.equal(cancelled.body.lobby.allReady, false);
  assert.equal((await s.api('GET', '/api/status')).body.queues['duos:na'], 0);
  const cancelAgain = await s.api('DELETE', `/api/lobbies/${lobby.code}/queue`, { token: a1.token });
  assert.equal(cancelAgain.status, 409);
  assert.equal(cancelAgain.body.error.code, 'NOT_QUEUED');

  // Queue again, then a member leaves: the whole party leaves the queue.
  await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: a1.token, body: {} });
  await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: a2.token, body: {} });
  await s.api('POST', `/api/lobbies/${lobby.code}/queue`, { token: a1.token });
  assert.equal((await s.api('GET', '/api/status')).body.queues['duos:na'], 2);

  const left = await s.api('POST', `/api/lobbies/${lobby.code}/leave`, { token: a2.token });
  assert.equal(left.status, 200);
  assert.equal(left.body.closed, false);
  assert.equal(left.body.lobby.status, 'open');
  assert.equal(left.body.lobby.memberCount, 1);
  assert.equal(left.body.lobby.allReady, false);
  assert.equal((await s.api('GET', '/api/status')).body.queues['duos:na'], 0);
  assert.equal((await s.api('GET', '/api/me', { token: a2.token })).body.queue, null);

  const hostEvents = (await s.api('GET', '/api/events?since=0', { token: a1.token })).body.events;
  assert.ok(hostEvents.some((event) => event.type === 'queue.left' && event.data.reason === 'member_left'));
  const memberEvents = (await s.api('GET', '/api/events?since=0', { token: a2.token })).body.events;
  assert.ok(memberEvents.some((event) => event.type === 'lobby.left'));

  // The remaining member (now host) can queue the lobby alone and wait.
  await sleep(60);
  assert.equal((await s.api('GET', '/api/status')).body.matchesRunning, 0);
  await s.api('POST', `/api/lobbies/${lobby.code}/ready`, { token: a1.token, body: {} });
  const soloLobbyQueue = await s.api('POST', `/api/lobbies/${lobby.code}/queue`, { token: a1.token });
  assert.equal(soloLobbyQueue.status, 200);
  assert.equal(soloLobbyQueue.body.lobby.status, 'queued');
  const leaveFromLobbyQueue = await s.api('DELETE', '/api/queue', { token: a1.token });
  assert.equal(leaveFromLobbyQueue.status, 409);
  assert.equal(leaveFromLobbyQueue.body.error.code, 'IN_LOBBY_QUEUE');
});

test('server slots are reused when matches finish', async (t) => {
  const s = await startServer({ matchCapacity: 4, botsEnabled: false, serverSlots: 2, queueWaitMs: 10000 });
  t.after(() => s.close());
  const players = [];
  for (let i = 1; i <= 4; i += 1) players.push(await s.register(`slot${i}`));
  const [p1, p2, p3, p4] = players;

  const m1 = (await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo' } })).body.match;
  const m2 = (await s.api('POST', '/api/queue', { token: p2.token, body: { mode: 'Solo' } })).body.match;
  assert.equal(m1.serverSlot, 'slot-1');
  assert.equal(m2.serverSlot, 'slot-2');
  assert.deepEqual((await s.api('GET', '/api/status')).body.serverSlots, { total: 2, inUse: 2 });

  // All slots busy: the third match shares the least busy slot.
  const m3 = (await s.api('POST', '/api/queue', { token: p3.token, body: { mode: 'Solo' } })).body.match;
  assert.equal(m3.serverSlot, 'slot-1');
  assert.deepEqual((await s.api('GET', '/api/status')).body.serverSlots, { total: 2, inUse: 2 });

  // Finish m1: slot-1 is still in use by m3.
  const r1 = await s.api('POST', `/api/matches/${m1.id}/results`, { token: p1.token, body: { durationSeconds: 120 } });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.match.status, 'finished');
  assert.equal((await s.api('GET', '/api/status')).body.serverSlots.inUse, 2);
  assert.equal((await s.api('GET', '/api/status')).body.matchesRunning, 2);

  // Finish m2: slot-2 becomes free and is used next.
  await s.api('POST', `/api/matches/${m2.id}/results`, { token: p2.token, body: { durationSeconds: 120 } });
  const m4 = (await s.api('POST', '/api/queue', { token: p4.token, body: { mode: 'Solo' } })).body.match;
  assert.equal(m4.serverSlot, 'slot-2');

  // Finish m3 and m4: no slots in use.
  await s.api('POST', `/api/matches/${m3.id}/results`, { token: p3.token, body: { durationSeconds: 60 } });
  await s.api('POST', `/api/matches/${m4.id}/results`, { token: p4.token, body: { durationSeconds: 60 } });
  const status = await s.api('GET', '/api/status');
  assert.equal(status.body.serverSlots.inUse, 0);
  assert.equal(status.body.matchesRunning, 0);
});

test('match results update player stats once, and only players in the match can report', async (t) => {
  const s = await startServer({ matchCapacity: 4, queueWaitMs: 10000 });
  t.after(() => s.close());
  const [p1, p2, p3, p4, outsider] = await Promise.all([
    s.register('winner'),
    s.register('quiet'),
    s.register('duo1'),
    s.register('duo2'),
    s.register('outsider'),
  ]);

  // Solo match: 1 human + 3 bots.
  const soloMatch = (await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo', region: 'NA' } })).body.match;
  assert.equal(soloMatch.botCount, 3);

  const byOutsider = await s.api('POST', `/api/matches/${soloMatch.id}/results`, {
    token: outsider.token,
    body: { results: [] },
  });
  assert.equal(byOutsider.status, 403);
  assert.equal(byOutsider.body.error.code, 'NOT_IN_MATCH');
  assert.equal((await s.api('POST', '/api/matches/nope/results', { token: p1.token, body: {} })).status, 404);
  assert.equal((await s.api('POST', '/api/matches/nope/results', { token: p1.token, body: {} })).body.error.code, 'MATCH_NOT_FOUND');

  const badBodies = [
    { results: 'nope' },
    { results: [{ accountId: outsider.account.id, kills: 1 }] },
    { results: [{ kills: 1 }] },
    { results: [{ accountId: p1.account.id, kills: -1 }] },
    { results: [{ accountId: p1.account.id, kills: 1.5 }] },
    { results: [{ accountId: p1.account.id, kills: '3' }] },
    { results: [{ accountId: p1.account.id, placement: 0 }] },
    { results: [{ accountId: p1.account.id, placement: 9 }] },
    { results: [{ accountId: p1.account.id, won: 'yes' }] },
    { results: [{ accountId: p1.account.id, kills: 1 }, { playerId: p1.account.id, kills: 2 }] },
    { results: [{ playerId: 'bot-01', kills: 1 }, { playerId: 'bot-01', kills: 2 }] },
    { durationSeconds: -5 },
    { durationSeconds: 'long' },
    { durationSeconds: 999999999 },
  ];
  for (const body of badBodies) {
    const bad = await s.api('POST', `/api/matches/${soloMatch.id}/results`, { token: p1.token, body });
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.equal(bad.body.error.code !== undefined, true);
  }

  // Valid report: p1 won with 5 kills, 300 seconds played; one bot result is included too.
  const reported = await s.api('POST', `/api/matches/${soloMatch.id}/results`, {
    token: p1.token,
    body: {
      durationSeconds: 300,
      results: [
        { accountId: p1.account.id, kills: 5, placement: 1 },
        { playerId: 'bot-01', kills: 2, placement: 2 },
      ],
    },
  });
  assert.equal(reported.status, 200);
  const finished = reported.body.match;
  assert.equal(finished.status, 'finished');
  assert.equal(finished.durationSeconds, 300);
  assert.ok(finished.endedAt);
  const humanResult = finished.results.find((r) => r.accountId === p1.account.id);
  assert.deepEqual(
    { kills: humanResult.kills, placement: humanResult.placement, won: humanResult.won, isBot: humanResult.isBot },
    { kills: 5, placement: 1, won: true, isBot: false },
  );
  const botResult = finished.results.find((r) => r.playerId === 'bot-01');
  assert.equal(botResult.kills, 2);
  assert.equal(botResult.won, false);
  assert.equal(finished.results.length, 2, 'bots without a result entry are left out');

  // Second report is rejected.
  const twice = await s.api('POST', `/api/matches/${soloMatch.id}/results`, { token: p1.token, body: {} });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'MATCH_NOT_RUNNING');

  const statsMe = await s.api('GET', '/api/stats/me', { token: p1.token });
  assert.equal(statsMe.status, 200);
  assert.deepEqual(statsMe.body.stats, { matchesPlayed: 1, wins: 1, kills: 5, timePlayedSeconds: 300 });
  assert.equal(statsMe.body.recentMatches.length, 1);
  assert.equal(statsMe.body.recentMatches[0].id, soloMatch.id);
  assert.equal(statsMe.body.recentMatches[0].result.kills, 5);

  const statsPublic = await s.api('GET', `/api/stats/${p1.account.id}`);
  assert.equal(statsPublic.status, 200);
  assert.deepEqual(statsPublic.body.stats, { matchesPlayed: 1, wins: 1, kills: 5, timePlayedSeconds: 300 });
  assert.equal((await s.api('GET', '/api/stats/acc_missing')).status, 404);
  assert.equal((await s.api('GET', '/api/stats/me')).status, 401);

  // Duos match: p3 reports p4 as the winner. p3 still played, with 0 kills and 60 seconds.
  const duosStart1 = await s.api('POST', '/api/queue', { token: p3.token, body: { mode: 'Duos', region: 'NA' } });
  assert.equal(duosStart1.body.queued, true);
  const duosStart2 = await s.api('POST', '/api/queue', { token: p4.token, body: { mode: 'Duos', region: 'NA' } });
  const duoMatch = duosStart2.body.match;
  assert.equal(duoMatch.humanCount, 2);
  assert.equal(duoMatch.botCount, 2);

  const duoReport = await s.api('POST', `/api/matches/${duoMatch.id}/results`, {
    token: p3.token,
    body: {
      durationSeconds: 61.4,
      results: [{ accountId: p4.account.id, kills: 2, placement: 1 }],
    },
  });
  assert.equal(duoReport.status, 200);
  assert.equal(duoReport.body.match.durationSeconds, 61);
  assert.equal(duoReport.body.match.results.length, 2);
  const p3Result = duoReport.body.match.results.find((r) => r.accountId === p3.account.id);
  assert.deepEqual({ kills: p3Result.kills, won: p3Result.won, placement: p3Result.placement }, { kills: 0, won: false, placement: null });

  const p4Stats = (await s.api('GET', '/api/stats/me', { token: p4.token })).body.stats;
  assert.deepEqual(p4Stats, { matchesPlayed: 1, wins: 1, kills: 2, timePlayedSeconds: 61 });
  const p3Stats = (await s.api('GET', '/api/stats/me', { token: p3.token })).body.stats;
  assert.deepEqual(p3Stats, { matchesPlayed: 1, wins: 0, kills: 0, timePlayedSeconds: 61 });

  // Match finished events went to both players.
  for (const player of [p3, p4]) {
    const events = (await s.api('GET', '/api/events?since=0', { token: player.token })).body.events;
    const finishedEvent = events.find((event) => event.type === 'match.finished');
    assert.ok(finishedEvent, `${player.username} should get match.finished`);
    assert.equal(finishedEvent.data.match.id, duoMatch.id);
  }
  const p2Events = (await s.api('GET', '/api/events?since=0', { token: p2.token })).body.events;
  assert.equal(p2Events.length, 0);
  assert.deepEqual((await s.api('GET', '/api/stats/me', { token: p2.token })).body.stats, {
    matchesPlayed: 0,
    wins: 0,
    kills: 0,
    timePlayedSeconds: 0,
  });
});

test('default duration is measured from match start when durationSeconds is omitted', async (t) => {
  const s = await startServer({ matchCapacity: 2, botsEnabled: false });
  t.after(() => s.close());
  const p1 = await s.register('elapsed');
  const match = (await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo' } })).body.match;
  await sleep(1100);
  const done = await s.api('POST', `/api/matches/${match.id}/results`, { token: p1.token, body: {} });
  assert.equal(done.status, 200);
  assert.ok(done.body.match.durationSeconds >= 1, `expected at least 1 second, got ${done.body.match.durationSeconds}`);
  const stats = (await s.api('GET', '/api/stats/me', { token: p1.token })).body.stats;
  assert.equal(stats.matchesPlayed, 1);
  assert.equal(stats.wins, 0);
  assert.equal(stats.timePlayedSeconds, done.body.match.durationSeconds);
});

test('matches left running by a previous process are marked abandoned on boot', async (t) => {
  const s = await startServer({ matchCapacity: 2, botsEnabled: false });
  const p1 = await s.register('orphan');
  const match = (await s.api('POST', '/api/queue', { token: p1.token, body: { mode: 'Solo' } })).body.match;
  await s.close({ removeData: false });

  // Reopen the same data file in a new app instance.
  const { createApp } = await import('../src/app.js');
  const { defaultConfig } = await import('../src/config.js');
  const dataDir = s.dataDir;
  const app = createApp({
    config: defaultConfig({ dataDir, scrypt: { N: 1024, r: 8, p: 1, keyLength: 64 } }),
  });
  t.after(async () => {
    app.close();
    await new Promise((resolve) => {
      app.server.close(() => resolve());
      app.server.closeAllConnections?.();
    });
    const { rmSync } = await import('node:fs');
    rmSync(dataDir, { recursive: true, force: true });
  });
  assert.equal(app.store.data.matches[match.id].status, 'abandoned');
});
