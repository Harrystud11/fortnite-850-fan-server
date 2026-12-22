'use strict';

// Routes from the lobby server API contract. The base URL has no path prefix.
const ROUTES = {
  accounts: '/api/accounts',
  sessions: '/api/sessions',
  me: '/api/me',
  status: '/api/status',
};

// Queue keys in the order the server sends them.
const QUEUE_KEYS = ['solo:na', 'solo:eu', 'duos:na', 'duos:eu', 'squads:na', 'squads:eu'];

class ApiError extends Error {
  constructor(message, { status = 0, code = 'ERROR', data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function pickNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return 0;
}

// Every server error is { error: { code, message } }.
function readError(data, status) {
  const error = data && typeof data === 'object' ? data.error : null;
  if (error && typeof error === 'object') {
    return {
      code: String(error.code || 'HTTP_ERROR'),
      message: String(error.message || `Server returned ${status}.`),
    };
  }
  return {
    code: status === 401 ? 'UNAUTHORIZED' : 'HTTP_ERROR',
    message: `Server returned ${status}.`,
  };
}

function formatQueueName(key) {
  const [mode, region] = String(key).split(':');
  const label = mode.charAt(0).toUpperCase() + mode.slice(1);
  return region ? `${label} ${region.toUpperCase()}` : label;
}

// queues is an object such as { "solo:na": 2, "solo:eu": 0, ... }.
function normalizeQueues(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const keys = [
    ...QUEUE_KEYS.filter((key) => key in raw),
    ...Object.keys(raw).filter((key) => !QUEUE_KEYS.includes(key)),
  ];
  return keys.map((key) => ({
    key,
    name: formatQueueName(key),
    count: pickNumber(raw[key]),
  }));
}

// Maps the GET /api/status reply to the shape the window uses.
function normalizeStatus(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const project = data.project && typeof data.project === 'object' ? data.project : {};
  const slots = data.serverSlots && typeof data.serverSlots === 'object' ? data.serverSlots : {};
  const bots = data.bots && typeof data.bots === 'object' ? data.bots : {};

  return {
    build: String(data.build ?? project.build ?? '8.50'),
    project: {
      name: String(project.name ?? ''),
      build: String(project.build ?? data.build ?? '8.50'),
      fanMade: Boolean(project.fanMade),
      notice: String(project.notice ?? ''),
    },
    onlinePlayers: pickNumber(data.onlinePlayers),
    accountCount: pickNumber(data.accountCount),
    openLobbies: pickNumber(data.openLobbies),
    queuedLobbies: pickNumber(data.queuedLobbies),
    queuedPlayers: pickNumber(data.queuedPlayers),
    runningMatches: pickNumber(data.matchesRunning),
    queues: normalizeQueues(data.queues),
    lobbies: Array.isArray(data.lobbies) ? data.lobbies : [],
    matches: Array.isArray(data.matches) ? data.matches : [],
    serverSlots: {
      total: pickNumber(slots.total),
      inUse: pickNumber(slots.inUse),
    },
    bots: {
      enabled: Boolean(bots.enabled),
      // The server sends a number, or the string "fill" when bots fill every slot.
      count: typeof bots.count === 'string' ? bots.count : pickNumber(bots.count),
    },
    matchCapacity: pickNumber(data.matchCapacity),
    queueWaitMs: pickNumber(data.queueWaitMs),
    uptimeSeconds: pickNumber(data.uptimeSeconds),
    now: data.now ?? null,
  };
}

class ApiClient {
  constructor(baseUrl, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(method, route, { body, token } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    let response;
    try {
      response = await this.fetchImpl(this.baseUrl + route, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ApiError(`Cannot reach the server at ${this.baseUrl}.`, { status: 0, code: 'OFFLINE' });
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }

    if (!response.ok) {
      const { code, message } = readError(data, response.status);
      throw new ApiError(message, { status: response.status, code, data });
    }

    if (data === null) {
      throw new ApiError('Server sent an unexpected reply.', {
        status: response.status,
        code: 'BAD_REPLY',
        data: text,
      });
    }
    return data;
  }

  // GET /api/status (no auth)
  async getStatus() {
    return normalizeStatus(await this.request('GET', ROUTES.status));
  }

  // POST /api/accounts
  async register(username, password, { displayName, region } = {}) {
    const body = { username, password };
    if (displayName !== undefined) body.displayName = displayName;
    if (region !== undefined) body.region = region;
    const data = await this.request('POST', ROUTES.accounts, { body });
    return this.readSession(data, username);
  }

  // POST /api/sessions
  async login(username, password) {
    const data = await this.request('POST', ROUTES.sessions, { body: { username, password } });
    return this.readSession(data, username);
  }

  // DELETE /api/sessions (auth)
  async logout(token) {
    return this.request('DELETE', ROUTES.sessions, { token });
  }

  // GET /api/me (auth): used to restore a saved session.
  async getMe(token) {
    return this.request('GET', ROUTES.me, { token });
  }

  // PATCH /api/me (auth)
  async updateRegion(region, token) {
    return this.request('PATCH', ROUTES.me, { body: { region }, token });
  }

  readSession(data, fallbackName) {
    const token = data?.token;
    if (!token || typeof token !== 'string') {
      throw new ApiError('Server reply did not include a session token.', {
        status: 200,
        code: 'BAD_REPLY',
        data,
      });
    }
    const account = data?.account && typeof data.account === 'object' ? data.account : {};
    return {
      token,
      username: String(account.username ?? account.displayName ?? fallbackName),
      account,
    };
  }
}

module.exports = { ApiClient, ApiError, ROUTES, QUEUE_KEYS, normalizeStatus, normalizeQueues };
