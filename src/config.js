'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  serverUrl: 'http://localhost:8500',
  gamePath: '',
  username: '',
  token: '',
});

// Returns a clean server address, or null when the value is not a valid http(s) URL.
function normalizeServerUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return DEFAULTS.serverUrl;
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const clean = {
    serverUrl: normalizeServerUrl(input.serverUrl) || DEFAULTS.serverUrl,
    gamePath: typeof input.gamePath === 'string' ? input.gamePath.trim() : '',
    username: typeof input.username === 'string' ? input.username.trim() : '',
    token: typeof input.token === 'string' ? input.token : '',
  };
  // Dev mode only: the server850 folder to start. Empty means server850 next to the app.
  const serverPath = typeof input.serverPath === 'string' ? input.serverPath.trim() : '';
  if (serverPath) clean.serverPath = serverPath;
  return clean;
}

// A missing or damaged file gives the default settings instead of an error.
function loadConfig(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    return normalizeConfig(JSON.parse(text));
  } catch {
    return { ...DEFAULTS };
  }
}

function saveConfig(filePath, config) {
  const clean = normalizeConfig(config);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  return clean;
}

// The renderer gets the session state but never the token itself.
function publicConfig(config) {
  const view = {
    serverUrl: config.serverUrl,
    gamePath: config.gamePath,
    username: config.username,
    signedIn: Boolean(config.token),
  };
  if (config.serverPath) view.serverPath = config.serverPath;
  return view;
}

module.exports = {
  DEFAULTS,
  normalizeServerUrl,
  normalizeConfig,
  loadConfig,
  saveConfig,
  publicConfig,
};
