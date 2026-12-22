'use strict';

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 5000;

const state = {
  config: null,
  authMode: 'login',
  pollTimer: null,
  retryAction: null,
  screen: 'auth',
  serverState: null,
};

function showScreen(name) {
  state.screen = name;
  for (const id of ['auth', 'home', 'settings']) {
    $('screen-' + id).hidden = id !== name;
  }
  $('nav-home').hidden = !(state.config && state.config.signedIn && name !== 'home');
  $('nav-settings').hidden = name === 'settings';
  if (name !== 'home') stopPolling();
  if (name === 'settings') hideOffline();
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function setMessage(id, text, tone = '') {
  const el = $(id);
  el.textContent = text || '';
  el.dataset.tone = tone;
}

const setAuthMessage = (text, tone) => setMessage('auth-message', text, tone);
const setPlayMessage = (text, tone) => setMessage('play-message', text, tone);
const setSettingsMessage = (text, tone) => setMessage('settings-message', text, tone);

function showOffline(message, retryAction) {
  state.retryAction = retryAction;
  $('offline-text').textContent = message || 'The server is offline.';
  $('offline-banner').hidden = false;
}

function hideOffline() {
  $('offline-banner').hidden = true;
  state.retryAction = null;
}

// Shows the lobby server state from the main process: starting, ready or error.
function renderServerState(info) {
  if (!info) return;
  const previous = state.serverState ? state.serverState.state : null;
  state.serverState = info;
  const banner = $('server-banner');

  if (info.state === 'starting') {
    banner.hidden = false;
    $('server-spinner').hidden = false;
    $('server-text').textContent = info.message || 'Server starting...';
    $('server-retry').hidden = true;
    return;
  }

  if (info.state === 'error') {
    banner.hidden = false;
    $('server-spinner').hidden = true;
    $('server-text').textContent = info.message || 'The server did not start.';
    $('server-retry').hidden = false;
    return;
  }

  banner.hidden = true;
  if (previous !== 'ready') {
    hideOffline();
    if (state.screen === 'home') refreshStatus();
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const login = mode === 'login';
  $('auth-title').textContent = login ? 'Sign in' : 'Create account';
  $('auth-hint').textContent = login
    ? 'Use your account on this server.'
    : 'Pick a username and password for this server.';
  $('auth-submit').textContent = login ? 'Sign in' : 'Create account';
  $('auth-switch-text').textContent = login ? 'New here?' : 'Already have an account?';
  $('auth-switch').textContent = login ? 'Create an account' : 'Sign in instead';
  $('auth-password').autocomplete = login ? 'current-password' : 'new-password';
  $('register-fields').hidden = login;
  setAuthMessage('');
}

function showAuth(message = '', tone = '') {
  stopPolling();
  hideOffline();
  setAuthMode(state.authMode);
  $('auth-username').value = (state.config && state.config.username) || '';
  $('auth-password').value = '';
  $('auth-display-name').value = '';
  $('auth-region').value = '';
  showScreen('auth');
  if (message) setAuthMessage(message, tone);
}

async function showHome() {
  const config = state.config;
  $('home-user').textContent = config.username || 'Player';
  $('home-server').textContent = 'Server: ' + config.serverUrl;
  $('game-path-line').textContent = config.gamePath
    ? 'Game folder: ' + config.gamePath
    : 'Game folder: not set. Open Settings to choose it.';
  setPlayMessage('');
  showScreen('home');
  await refreshStatus();
  stopPolling();
  state.pollTimer = setInterval(() => {
    if (state.screen === 'home') refreshStatus();
  }, REFRESH_MS);
}

function renderStatus(status) {
  $('stat-build').textContent = status.build || '8.50';
  $('stat-players').textContent = String(status.onlinePlayers);
  $('stat-lobbies').textContent = String(status.openLobbies);
  $('stat-matches').textContent = String(status.runningMatches);

  const list = $('queue-list');
  list.replaceChildren();
  if (!status.queues.length) {
    const item = document.createElement('li');
    item.className = 'muted';
    item.textContent = 'No queue data.';
    list.append(item);
  } else {
    for (const queue of status.queues) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = queue.name;
      const count = document.createElement('strong');
      count.textContent = String(queue.count);
      item.append(name, count);
      list.append(item);
    }
  }

  $('status-line').textContent = 'Server is online. Updated ' + new Date().toLocaleTimeString() + '.';
}

async function refreshStatus() {
  if (!state.config || !state.config.signedIn) return;
  // The main process sends server:state when the server is ready.
  if (state.serverState && state.serverState.state === 'starting') {
    $('status-line').textContent = 'Server starting...';
    return;
  }
  const result = await window.launcher.getStatus();
  if (state.screen !== 'home') return;
  if (result.ok) {
    hideOffline();
    renderStatus(result.status);
  } else {
    $('status-line').textContent = 'Server offline. Waiting for it to come back...';
    showOffline(result.message, refreshStatus);
  }
}

async function submitAuth() {
  const username = $('auth-username').value.trim();
  const password = $('auth-password').value;
  const button = $('auth-submit');
  const creating = state.authMode === 'register';

  button.disabled = true;
  setAuthMessage(creating ? 'Creating account...' : 'Signing in...', 'muted');

  const credentials = { username, password };
  if (creating) {
    // Optional fields go only when the user filled them in.
    const displayName = $('auth-display-name').value.trim();
    const region = $('auth-region').value;
    if (displayName) credentials.displayName = displayName;
    if (region) credentials.region = region;
  }
  const result = creating
    ? await window.launcher.register(credentials)
    : await window.launcher.login(credentials);
  button.disabled = false;

  if (result.ok) {
    hideOffline();
    state.config = result.config;
    $('auth-password').value = '';
    $('auth-display-name').value = '';
    $('auth-region').value = '';
    setAuthMessage('');
    await showHome();
    return;
  }

  setAuthMessage(result.message, 'error');
  if (result.offline) showOffline(result.message, submitAuth);
}

function openSettings() {
  $('setting-server').value = (state.config && state.config.serverUrl) || '';
  $('setting-server-path').value = (state.config && state.config.serverPath) || '';
  $('setting-game').value = (state.config && state.config.gamePath) || '';
  setSettingsMessage('');
  showScreen('settings');
}

async function init() {
  window.launcher.onServerState(renderServerState);
  const config = await window.launcher.getConfig();
  state.config = config;
  $('config-location').textContent = config.configPath || 'saved in your user data folder';
  renderServerState(await window.launcher.getServerState());

  if (config.signedIn) {
    const check = await window.launcher.verifySession();
    state.config = check.config;
    if (check.signedIn) {
      await showHome();
      return;
    }
    showAuth(check.message || '', 'warn');
    return;
  }
  showAuth();
}

$('auth-form').addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuth();
});

$('auth-switch').addEventListener('click', () => {
  setAuthMode(state.authMode === 'login' ? 'register' : 'login');
  $('auth-password').value = '';
  $('auth-display-name').value = '';
  $('auth-region').value = '';
});

$('logout').addEventListener('click', async () => {
  await window.launcher.logout();
  state.config = await window.launcher.getConfig();
  state.authMode = 'login';
  showAuth();
});

$('play').addEventListener('click', async () => {
  const button = $('play');
  button.disabled = true;
  setPlayMessage('Checking the server and game folder...', 'muted');
  const result = await window.launcher.play();
  button.disabled = false;

  if (result.ok) {
    setPlayMessage(result.message, 'ok');
    return;
  }
  setPlayMessage(result.message, 'error');
  if (result.kind === 'server' && result.offline) {
    showOffline(result.message, refreshStatus);
  }
});

$('settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const serverUrl = $('setting-server').value.trim();
  const gamePath = $('setting-game').value.trim();
  const serverPath = $('setting-server-path').value.trim();
  const wasSignedIn = Boolean(state.config && state.config.signedIn);
  const previousServer = state.config ? state.config.serverUrl : '';

  const result = await window.launcher.saveSettings({ serverUrl, gamePath, serverPath });
  if (!result.ok) {
    setSettingsMessage(result.message, 'error');
    return;
  }

  state.config = result.config;
  if (result.config.signedIn) {
    await showHome();
    return;
  }
  if (wasSignedIn && previousServer !== result.config.serverUrl) {
    showAuth('Server address changed. Sign in again.', 'warn');
    return;
  }
  showAuth();
});

$('browse-game').addEventListener('click', async () => {
  const result = await window.launcher.browseGameFolder();
  if (result.ok) $('setting-game').value = result.path;
});

$('settings-back').addEventListener('click', () => {
  if (state.config && state.config.signedIn) showHome();
  else showAuth();
});

$('nav-settings').addEventListener('click', openSettings);
$('nav-home').addEventListener('click', showHome);

$('server-retry').addEventListener('click', async () => {
  $('server-retry').disabled = true;
  try {
    await window.launcher.retryServer();
  } finally {
    $('server-retry').disabled = false;
  }
});

$('offline-retry').addEventListener('click', async () => {
  const retry = state.retryAction;
  if (!retry) return;
  $('offline-retry').disabled = true;
  try {
    await retry();
  } finally {
    $('offline-retry').disabled = false;
  }
});

init();
