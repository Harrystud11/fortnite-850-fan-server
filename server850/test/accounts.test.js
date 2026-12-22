import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers.js';
import { defaultConfig } from '../src/config.js';
import { createApp } from '../src/app.js';

test('register creates an account, hashes the password and returns a working token', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const res = await s.api('POST', '/api/accounts', {
    body: { username: 'BuildFan', password: 'supersecret1', displayName: 'Build Fan', region: 'EU' },
  });
  assert.equal(res.status, 201);
  assert.equal(typeof res.body.token, 'string');
  assert.ok(res.body.token.length >= 32);

  const acc = res.body.account;
  assert.equal(acc.username, 'BuildFan');
  assert.equal(acc.displayName, 'Build Fan');
  assert.equal(acc.region, 'eu');
  assert.deepEqual(acc.stats, { matchesPlayed: 0, wins: 0, kills: 0, timePlayedSeconds: 0 });
  assert.equal(acc.passwordHash, undefined);
  assert.equal(acc.usernameLower, undefined);

  const dbText = readFileSync(path.join(s.dataDir, 'db.json'), 'utf8');
  assert.ok(!dbText.includes('supersecret1'), 'the plain password must not be in the data file');
  assert.ok(!dbText.includes(res.body.token), 'the plain session token must not be in the data file');
  const stored = JSON.parse(dbText).accounts[acc.id];
  assert.equal(stored.passwordHash.algorithm, 'scrypt');
  assert.notEqual(stored.passwordHash.hash, 'supersecret1');
  assert.ok(stored.passwordHash.salt.length >= 32);

  const me = await s.api('GET', '/api/me', { token: res.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.build, '8.50');
  assert.equal(me.body.account.id, acc.id);
  assert.equal(me.body.lobby, null);
  assert.equal(me.body.queue, null);
  assert.equal(me.body.match, null);
});

test('register defaults display name to username and region to NA', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const res = await s.api('POST', '/api/accounts', { body: { username: 'player_one', password: 'password123' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.account.displayName, 'player_one');
  assert.equal(res.body.account.region, 'na');
});

test('register rejects bad input and duplicate usernames', async (t) => {
  const s = await startServer();
  t.after(() => s.close());

  const cases = [
    [{ username: 'ab', password: 'password123' }, 400],
    [{ username: 'has space', password: 'password123' }, 400],
    [{ username: 'goodname', password: 'short' }, 400],
    [{ username: 'goodname' }, 400],
    [{ password: 'password123' }, 400],
    [{ username: 'goodname', password: 'password123', region: 'mars' }, 400],
    [{ username: 'goodname', password: 'password123', displayName: '<script>' }, 400],
    [{ username: 'goodname', password: 'password123', displayName: 'x'.repeat(25) }, 400],
  ];
  for (const [body, status] of cases) {
    const res = await s.api('POST', '/api/accounts', { body });
    assert.equal(res.status, status, `body ${JSON.stringify(body).slice(0, 60)}`);
    assert.ok(res.body.error.code);
    assert.ok(res.body.error.message);
  }

  const first = await s.register('UniqueName');
  assert.equal(first.account.username, 'UniqueName');
  const dup = await s.api('POST', '/api/accounts', { body: { username: 'uniquename', password: 'password123' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'USERNAME_TAKEN');

  const badJson = await fetch(`${s.base}/api/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"username": "x", ',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, 'INVALID_JSON');
});

test('login, logout and protected routes', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  await s.register('Loginner');

  const login = await s.api('POST', '/api/sessions', { body: { username: 'loginner', password: 'correct-horse-1' } });
  assert.equal(login.status, 200);
  assert.equal(login.body.account.username, 'Loginner');
  const token = login.body.token;

  const wrong = await s.api('POST', '/api/sessions', { body: { username: 'Loginner', password: 'wrong-password' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');
  const unknown = await s.api('POST', '/api/sessions', { body: { username: 'nobody', password: 'whatever123' } });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.error.code, 'INVALID_CREDENTIALS');
  const missing = await s.api('POST', '/api/sessions', { body: { username: 'Loginner' } });
  assert.equal(missing.status, 400);

  assert.equal((await s.api('GET', '/api/me')).status, 401);
  assert.equal((await s.api('GET', '/api/me', { token: 'not-a-real-token' })).status, 401);
  assert.equal((await s.api('GET', '/api/me', { token })).status, 200);

  const out = await s.api('DELETE', '/api/sessions', { token });
  assert.equal(out.status, 200);
  assert.equal((await s.api('GET', '/api/me', { token })).status, 401);
  assert.equal((await s.api('DELETE', '/api/sessions', { token })).status, 401);
});

test('multiple sessions are independent and region can be changed', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const reg = await s.register('Multi', { region: 'na' });
  const second = await s.api('POST', '/api/sessions', { body: { username: 'Multi', password: 'correct-horse-1' } });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.token, reg.token);

  const patched = await s.api('PATCH', '/api/me', { token: reg.token, body: { region: 'EU' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.account.region, 'eu');

  const seenBySecond = await s.api('GET', '/api/me', { token: second.body.token });
  assert.equal(seenBySecond.body.account.region, 'eu');
  assert.equal(seenBySecond.body.account.stats.matchesPlayed, 0);

  assert.equal((await s.api('PATCH', '/api/me', { token: reg.token, body: { region: 'moon' } })).status, 400);
  assert.equal((await s.api('PATCH', '/api/me', { token: reg.token, body: {} })).status, 400);

  // Logging out one session must not log out the other.
  await s.api('DELETE', '/api/sessions', { token: reg.token });
  assert.equal((await s.api('GET', '/api/me', { token: reg.token })).status, 401);
  assert.equal((await s.api('GET', '/api/me', { token: second.body.token })).status, 200);
});

test('accounts and sessions persist across restarts', async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'f850-persist-'));
  const makeApp = () =>
    createApp({
      config: defaultConfig({
        dataDir,
        scrypt: { N: 1024, r: 8, p: 1, keyLength: 64 },
      }),
    });
  const listen = (app) => new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const stop = (app) =>
    new Promise((resolve) => {
      app.close();
      app.server.close(() => resolve());
      app.server.closeAllConnections?.();
    });
  const post = (base, urlPath, body) =>
    fetch(base + urlPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async (res) => ({ status: res.status, body: await res.json() }));

  try {
    const first = makeApp();
    await listen(first);
    const base1 = `http://127.0.0.1:${first.server.address().port}`;
    const created = await post(base1, '/api/accounts', { username: 'Persisted', password: 'password123' });
    assert.equal(created.status, 201);
    const stats = first.store.data.accounts[created.body.account.id].stats;
    stats.matchesPlayed = 3;
    stats.wins = 1;
    stats.kills = 7;
    stats.timePlayedSeconds = 900;
    first.store.save();
    await stop(first);

    const second = makeApp();
    await listen(second);
    const base2 = `http://127.0.0.1:${second.server.address().port}`;
    const login = await post(base2, '/api/sessions', { username: 'Persisted', password: 'password123' });
    assert.equal(login.status, 200);
    assert.equal(login.body.account.id, created.body.account.id);
    assert.deepEqual(login.body.account.stats, { matchesPlayed: 3, wins: 1, kills: 7, timePlayedSeconds: 900 });

    const me = await fetch(`${base2}/api/me`, { headers: { Authorization: `Bearer ${created.body.token}` } });
    assert.equal(me.status, 200);
    const wrong = await post(base2, '/api/sessions', { username: 'Persisted', password: 'password124' });
    assert.equal(wrong.status, 401);
    await stop(second);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
