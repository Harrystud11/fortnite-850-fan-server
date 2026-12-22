'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULTS,
  loadConfig,
  saveConfig,
  normalizeServerUrl,
  publicConfig,
} = require('../src/config');

function tempConfigFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-config-'));
  return path.join(dir, 'nested', 'config.json');
}

test('loadConfig returns defaults when the file is missing', () => {
  assert.deepEqual(loadConfig(tempConfigFile()), { ...DEFAULTS });
});

test('saveConfig and loadConfig keep settings and the session token', () => {
  const file = tempConfigFile();
  const saved = saveConfig(file, {
    serverUrl: 'http://192.168.1.20:8500/',
    gamePath: 'C:\\Games\\Fortnite 8.50',
    username: 'Landon',
    token: 'token-abc',
  });

  assert.equal(saved.serverUrl, 'http://192.168.1.20:8500');
  assert.deepEqual(loadConfig(file), {
    serverUrl: 'http://192.168.1.20:8500',
    gamePath: 'C:\\Games\\Fortnite 8.50',
    username: 'Landon',
    token: 'token-abc',
  });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'token-abc');
});

test('loadConfig falls back to defaults when the file is damaged', () => {
  const file = tempConfigFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not valid json');
  assert.deepEqual(loadConfig(file), { ...DEFAULTS });
});

test('normalizeServerUrl accepts only http and https addresses', () => {
  assert.equal(normalizeServerUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeServerUrl('  http://localhost:8500  '), 'http://localhost:8500');
  assert.equal(normalizeServerUrl(''), DEFAULTS.serverUrl);
  assert.equal(normalizeServerUrl('localhost:8500'), null);
  assert.equal(normalizeServerUrl('ftp://example.com'), null);
});

test('publicConfig hides the token', () => {
  const view = publicConfig({ serverUrl: 'http://localhost:8500', gamePath: '', username: 'Landon', token: 'secret' });
  assert.deepEqual(view, {
    serverUrl: 'http://localhost:8500',
    gamePath: '',
    username: 'Landon',
    signedIn: true,
  });
  assert.equal('token' in view, false);
});
