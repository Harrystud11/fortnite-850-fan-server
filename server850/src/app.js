import http from 'node:http';
import path from 'node:path';
import { BUILD, defaultConfig, normalizeMode, normalizeRegion } from './config.js';
import { Store } from './store.js';
import { AccountService } from './accounts.js';
import { EventBus } from './events.js';
import { LobbyService } from './lobbies.js';
import { MatchmakingService } from './matchmaking.js';
import { HttpError } from './errors.js';
import { createRouter, parseIntParam, readJsonBody, sendHtml, sendJson } from './http.js';
import { buildStatus } from './status.js';
import { renderStatusPage } from './statusPage.js';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_LONG_POLL_MS = 25000;

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

/**
 * Build the server and all services. The returned `server` is not listening;
 * call server.listen() (index.js does this) and app.close() on shutdown.
 */
export function createApp({ config, store } = {}) {
  const cfg = config || defaultConfig();
  const dataStore = store || new Store(path.join(cfg.dataDir, 'db.json')).load();
  const events = new EventBus();
  const accounts = new AccountService({ store: dataStore, config: cfg });
  const lobbies = new LobbyService({ config: cfg, events, accounts });
  const matchmaking = new MatchmakingService({ store: dataStore, config: cfg, events, lobbies, accounts });
  lobbies.setMatchmaker(matchmaking);
  matchmaking.abandonOrphanedMatches();
  const startedAt = Date.now();
  const router = createRouter();

  const auth = (ctx) => {
    if (!ctx.account) ctx.account = accounts.authenticate(ctx.token).account;
    return ctx.account;
  };

  // --- web status page + status JSON ---------------------------------------

  router.get('/', (ctx) => {
    sendHtml(ctx.res, 200, renderStatusPage());
  });

  router.get('/api/status', () => ({
    body: buildStatus({ config: cfg, store: dataStore, accounts, lobbies, matchmaking, startedAt }),
  }));

  // --- accounts and sessions ------------------------------------------------

  router.post('/api/accounts', (ctx) => ({
    status: 201,
    body: accounts.createAccount(ctx.body),
  }));

  router.post('/api/sessions', (ctx) => ({
    body: accounts.login(ctx.body),
  }));

  router.delete('/api/sessions', (ctx) => {
    const { tokenHash } = accounts.authenticate(ctx.token);
    accounts.logout(tokenHash);
    return { body: { ok: true } };
  });

  router.get('/api/me', (ctx) => {
    const account = auth(ctx);
    return {
      body: {
        build: BUILD,
        account: accounts.publicAccount(account),
        lobby: lobbies.getLobbyForAccount(account.id),
        queue: matchmaking.describeFor(account.id),
        match: matchmaking.activeMatchFor(account.id),
      },
    };
  });

  router.patch('/api/me', (ctx) => {
    const account = auth(ctx);
    const updated = accounts.updateRegion(account.id, ctx.body.region);
    return { body: { account: accounts.publicAccount(updated) } };
  });

  // --- lobbies --------------------------------------------------------------

  router.post('/api/lobbies', (ctx) => {
    const account = auth(ctx);
    return { status: 201, body: { lobby: lobbies.createLobby(account, ctx.body) } };
  });

  router.get('/api/lobbies/:code', (ctx) => {
    const lobby = lobbies.getLobby(ctx.params.code);
    const rawSince = ctx.query.get('since');
    if (rawSince !== null && /^\d+$/.test(rawSince) && Number(rawSince) === lobby.rev) {
      return { body: { unchanged: true, code: lobby.code, rev: lobby.rev } };
    }
    return { body: { lobby } };
  });

  router.post('/api/lobbies/:code/join', (ctx) => {
    const account = auth(ctx);
    return { body: { lobby: lobbies.joinLobby(account, ctx.params.code) } };
  });

  router.post('/api/lobbies/:code/leave', (ctx) => {
    const account = auth(ctx);
    const result = lobbies.leaveLobby(account);
    return { body: { left: true, code: result.code, closed: result.closed, lobby: result.lobby } };
  });

  router.post('/api/lobbies/:code/ready', (ctx) => {
    const account = auth(ctx);
    return { body: { lobby: lobbies.setReady(account, ctx.params.code, ctx.body.ready) } };
  });

  router.patch('/api/lobbies/:code', (ctx) => {
    const account = auth(ctx);
    return { body: { lobby: lobbies.updateLobby(account, ctx.params.code, ctx.body) } };
  });

  router.post('/api/lobbies/:code/queue', (ctx) => {
    const account = auth(ctx);
    return { body: lobbies.queueLobby(account, ctx.params.code) };
  });

  router.delete('/api/lobbies/:code/queue', (ctx) => {
    const account = auth(ctx);
    return { body: { lobby: lobbies.leaveLobbyQueue(account, ctx.params.code) } };
  });

  // --- matchmaking queue ----------------------------------------------------

  router.post('/api/queue', (ctx) => {
    const account = auth(ctx);
    return { body: matchmaking.enqueueSolo(account, ctx.body) };
  });

  router.delete('/api/queue', (ctx) => {
    const account = auth(ctx);
    matchmaking.leaveSoloQueue(account);
    return { body: { queued: false, queue: null } };
  });

  router.get('/api/queue', (ctx) => {
    const account = auth(ctx);
    return {
      body: {
        you: matchmaking.describeFor(account.id),
        queues: matchmaking.queueCounts(),
        totalWaiting: matchmaking.totalWaiting(),
      },
    };
  });

  // --- matches and stats ----------------------------------------------------

  router.get('/api/matches/:id', (ctx) => {
    const account = auth(ctx);
    return { body: { match: matchmaking.getMatchForAccount(ctx.params.id, account) } };
  });

  router.post('/api/matches/:id/results', (ctx) => {
    const account = auth(ctx);
    return { body: { match: matchmaking.submitResults(ctx.params.id, account, ctx.body) } };
  });

  router.get('/api/stats/me', (ctx) => {
    const account = auth(ctx);
    return {
      body: {
        accountId: account.id,
        displayName: account.displayName,
        stats: accounts.publicAccount(account).stats,
        recentMatches: matchmaking.recentMatchesFor(account.id, 10),
      },
    };
  });

  router.get('/api/stats/:accountId', (ctx) => {
    const account = accounts.getAccount(ctx.params.accountId);
    if (!account) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'No account with that id.');
    }
    return {
      body: {
        accountId: account.id,
        displayName: account.displayName,
        stats: accounts.publicAccount(account).stats,
      },
    };
  });

  // --- polling channel ------------------------------------------------------

  router.get('/api/events', async (ctx) => {
    const account = auth(ctx);
    const since = parseIntParam(ctx.query.get('since'), 'since');
    const wait = Math.min(parseIntParam(ctx.query.get('wait'), 'wait'), MAX_LONG_POLL_MS);
    if (wait > 0) await events.waitFor(account.id, since, wait);
    return { body: events.list(account.id, since) };
  });

  // --- request handling -----------------------------------------------------

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      throw new HttpError(400, 'BAD_REQUEST', 'Invalid request URL.');
    }
    const method = (req.method || 'GET').toUpperCase();
    const found = router.match(method, url.pathname);
    if (!found) {
      throw new HttpError(404, 'NOT_FOUND', `No route for ${method} ${url.pathname}.`);
    }
    const body = BODY_METHODS.has(method) ? await readJsonBody(req) : {};
    const ctx = {
      req,
      res,
      params: found.params,
      query: url.searchParams,
      body,
      token: bearerToken(req),
      account: null,
    };
    const result = await found.route.handler(ctx);
    if (result === undefined || res.writableEnded || res.destroyed) return;
    sendJson(res, result.status || 200, result.body === undefined ? {} : result.body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.writableEnded || res.destroyed) return;
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: { code: err.code, message: err.message } });
        return;
      }
      console.error('Unhandled request error:', err);
      sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' } });
    });
  });

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    matchmaking.close();
    events.close();
  }

  return {
    server,
    store: dataStore,
    config: cfg,
    startedAt,
    services: { accounts, lobbies, matchmaking, events },
    close,
  };
}
