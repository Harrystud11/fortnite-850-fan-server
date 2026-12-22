import { BUILD, NOTICE } from './config.js';

/** JSON shown on GET /api/status and used by the built-in status page. */
export function buildStatus({ config, store, accounts, lobbies, matchmaking, startedAt, now = Date.now() }) {
  const lobbyList = lobbies.listSummaries();
  const matches = matchmaking.runningSummaries();
  const queues = matchmaking.queueCounts();
  return {
    build: BUILD,
    project: {
      name: 'Fortnite Lobby Server',
      build: BUILD,
      fanMade: true,
      notice: NOTICE,
    },
    onlinePlayers: accounts.onlineCount(now),
    accountCount: Object.keys(store.data.accounts).length,
    openLobbies: lobbyList.filter((lobby) => lobby.status === 'open').length,
    queuedLobbies: lobbyList.filter((lobby) => lobby.status === 'queued').length,
    lobbies: lobbyList,
    queues,
    queuedPlayers: Object.values(queues).reduce((sum, count) => sum + count, 0),
    matchesRunning: matches.length,
    matches,
    serverSlots: {
      total: config.serverSlots,
      inUse: matchmaking.slotsInUse(),
    },
    bots: {
      enabled: config.botsEnabled,
      count: config.botsEnabled ? (config.botCount > 0 ? config.botCount : 'fill') : 0,
    },
    matchCapacity: config.matchCapacity,
    queueWaitMs: config.queueWaitMs,
    uptimeSeconds: Math.floor((now - startedAt) / 1000),
    now: new Date(now).toISOString(),
  };
}
