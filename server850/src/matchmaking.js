import { newId } from './auth.js';
import { MODES, REGIONS, normalizeMode, normalizeRegion } from './config.js';
import { HttpError } from './errors.js';

const MAX_KILLS = 500;
const MAX_DURATION_SECONDS = 7 * 24 * 60 * 60;

function nowIso() {
  return new Date().toISOString();
}

/**
 * Queues per mode + region, match creation, bot fill, server slots and results.
 *
 * A queue starts a match as soon as it holds enough humans for the mode
 * (config.startHumans), or when the short wait timer (config.queueWaitMs)
 * fires after the first group joined. Bots then fill empty slots.
 */
export class MatchmakingService {
  constructor({ store, config, events, lobbies, accounts }) {
    this.store = store;
    this.config = config;
    this.events = events;
    this.lobbies = lobbies;
    this.accounts = accounts;
    this.queues = new Map(); // key -> { mode, region, entries: [], timer }
    this.running = new Map(); // matchId -> match
    this.slotUse = new Map(); // slot number -> Set of matchIds
  }

  queueKey(mode, region) {
    return `${mode}:${region}`;
  }

  // --- solo queue ----------------------------------------------------------

  enqueueSolo(account, input = {}) {
    if (this.lobbies.getLobbyForAccount(account.id)) {
      throw new HttpError(409, 'IN_LOBBY', 'You are in a lobby. Queue from the lobby, or leave it first.');
    }
    const mode = normalizeMode(input.mode);
    if (!mode) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'mode is required and must be one of: Solo, Duos, Squads.');
    }
    const region = input.region === undefined ? account.region : normalizeRegion(input.region);
    if (!region) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'region must be NA or EU.');
    }
    if (this.findEntry(account.id)) {
      throw new HttpError(409, 'ALREADY_QUEUED', 'You are already in a queue.');
    }
    const entry = {
      id: `solo:${account.id}`,
      kind: 'solo',
      lobbyCode: null,
      accountIds: [account.id],
      joinedAt: Date.now(),
      mode,
      region,
    };
    const result = this.addEntry(entry);
    return { queued: result.match === null, queue: result.queue, match: result.match };
  }

  leaveSoloQueue(account) {
    const found = this.findEntry(account.id);
    if (!found) {
      throw new HttpError(409, 'NOT_IN_QUEUE', 'You are not in a queue.');
    }
    if (found.entry.kind !== 'solo') {
      throw new HttpError(
        409,
        'IN_LOBBY_QUEUE',
        'You queued with a lobby. The lobby host must cancel the lobby queue.',
      );
    }
    this.removeEntry(found.queue, found.index, 'left');
  }

  /** Queue state for one account, or null if it is not waiting. */
  describeFor(accountId) {
    const found = this.findEntry(accountId);
    if (!found) return null;
    const { queue, entry, index } = found;
    return {
      queued: true,
      kind: entry.kind,
      lobbyCode: entry.lobbyCode ?? null,
      ...this.queuePayload(queue),
      position: index + 1,
      joinedAt: new Date(entry.joinedAt).toISOString(),
    };
  }

  queueCounts() {
    const counts = {};
    for (const mode of Object.keys(MODES)) {
      for (const region of REGIONS) counts[this.queueKey(mode, region)] = 0;
    }
    for (const queue of this.queues.values()) {
      counts[this.queueKey(queue.mode, queue.region)] = this.humansIn(queue);
    }
    return counts;
  }

  totalWaiting() {
    let total = 0;
    for (const queue of this.queues.values()) total += this.humansIn(queue);
    return total;
  }

  // --- lobby queue ---------------------------------------------------------

  enqueueLobby(lobby) {
    const key = this.queueKey(lobby.mode, lobby.region);
    this.lobbies.markQueued(lobby.code, key);
    const entry = {
      id: `lobby:${lobby.code}`,
      kind: 'lobby',
      lobbyCode: lobby.code,
      accountIds: lobby.members.map((member) => member.accountId),
      joinedAt: Date.now(),
      mode: lobby.mode,
      region: lobby.region,
    };
    return this.addEntry(entry);
  }

  removeLobbyFromQueue(code, reason = 'cancelled') {
    for (const queue of this.queues.values()) {
      const index = queue.entries.findIndex((entry) => entry.kind === 'lobby' && entry.lobbyCode === code);
      if (index !== -1) return this.removeEntry(queue, index, reason);
    }
    return null;
  }

  // --- matches -------------------------------------------------------------

  activeMatchFor(accountId) {
    const matches = [...this.running.values()]
      .filter((match) => match.humans.includes(accountId))
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    return matches.length > 0 ? this.snapshotMatch(matches[0]) : null;
  }

  runningSummaries() {
    return [...this.running.values()]
      .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
      .map((match) => this.summarizeMatch(match));
  }

  slotsInUse() {
    let count = 0;
    for (const users of this.slotUse.values()) if (users.size > 0) count += 1;
    return count;
  }

  summarizeMatch(match) {
    return {
      id: match.id,
      mode: match.mode,
      region: match.region,
      serverSlot: match.serverSlot,
      status: match.status,
      capacity: match.capacity,
      humanCount: match.humanCount,
      botCount: match.botCount,
      playerCount: match.players.length,
      startedAt: match.startedAt,
      endedAt: match.endedAt ?? null,
      durationSeconds: match.durationSeconds ?? null,
    };
  }

  getMatchForAccount(matchId, account) {
    const match = this.store.data.matches[matchId];
    if (!match) {
      throw new HttpError(404, 'MATCH_NOT_FOUND', 'No match with that id.');
    }
    if (!match.humans.includes(account.id)) {
      throw new HttpError(403, 'NOT_IN_MATCH', 'Only players in the match can view it.');
    }
    return this.snapshotMatch(match);
  }

  recentMatchesFor(accountId, limit = 10) {
    return Object.values(this.store.data.matches)
      .filter((match) => match.status === 'finished' && match.humans.includes(accountId))
      .sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt)))
      .slice(0, limit)
      .map((match) => ({
        id: match.id,
        mode: match.mode,
        region: match.region,
        endedAt: match.endedAt,
        durationSeconds: match.durationSeconds,
        result: (match.results || []).find((r) => !r.isBot && r.accountId === accountId) || null,
      }));
  }

  /**
   * Report the results of a running match. Any human in the match may report
   * once. All humans in the match get stats for the match, even without a
   * result entry (0 kills, no win).
   */
  submitResults(matchId, account, input = {}) {
    const match = this.store.data.matches[matchId];
    if (!match) {
      throw new HttpError(404, 'MATCH_NOT_FOUND', 'No match with that id.');
    }
    if (match.status !== 'running') {
      throw new HttpError(409, 'MATCH_NOT_RUNNING', `That match is ${match.status} and cannot take results.`);
    }
    if (!match.humans.includes(account.id)) {
      throw new HttpError(403, 'NOT_IN_MATCH', 'Only players in the match can report its results.');
    }

    const rawResults = input.results === undefined ? [] : input.results;
    if (!Array.isArray(rawResults)) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'results must be an array.');
    }
    if (rawResults.length > match.players.length) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'results has more entries than the match has players.');
    }

    const nowMs = Date.now();
    let durationSeconds;
    if (input.durationSeconds === undefined || input.durationSeconds === null) {
      const elapsed = Math.round((nowMs - Date.parse(match.startedAt)) / 1000);
      durationSeconds = Math.min(MAX_DURATION_SECONDS, Math.max(0, Number.isFinite(elapsed) ? elapsed : 0));
    } else {
      if (
        typeof input.durationSeconds !== 'number' ||
        !Number.isFinite(input.durationSeconds) ||
        input.durationSeconds < 0 ||
        input.durationSeconds > MAX_DURATION_SECONDS
      ) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          `durationSeconds must be a number from 0 to ${MAX_DURATION_SECONDS}.`,
        );
      }
      durationSeconds = Math.round(input.durationSeconds);
    }

    const seen = new Map();
    for (const item of rawResults) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Each result must be an object.');
      }
      let player = null;
      if (item.accountId !== undefined) {
        if (typeof item.accountId !== 'string') {
          throw new HttpError(400, 'VALIDATION_ERROR', 'accountId in a result must be a string.');
        }
        player = match.players.find((p) => !p.isBot && p.accountId === item.accountId) || null;
      } else if (item.playerId !== undefined) {
        if (typeof item.playerId !== 'string') {
          throw new HttpError(400, 'VALIDATION_ERROR', 'playerId in a result must be a string.');
        }
        player = match.players.find((p) => p.id === item.playerId) || null;
      } else {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Each result needs accountId or playerId.');
      }
      if (!player) {
        throw new HttpError(400, 'UNKNOWN_PLAYER', 'A result refers to a player who is not in this match.');
      }
      if (item.playerId !== undefined && item.playerId !== player.id) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'accountId and playerId in a result must be the same player.');
      }
      if (seen.has(player.id)) {
        throw new HttpError(400, 'DUPLICATE_RESULT', `More than one result for player ${player.id}.`);
      }

      const kills = item.kills === undefined ? 0 : item.kills;
      if (!Number.isInteger(kills) || kills < 0 || kills > MAX_KILLS) {
        throw new HttpError(400, 'VALIDATION_ERROR', `kills must be a whole number from 0 to ${MAX_KILLS}.`);
      }
      const placement = item.placement === undefined || item.placement === null ? null : item.placement;
      if (
        placement !== null &&
        (!Number.isInteger(placement) || placement < 1 || placement > match.players.length)
      ) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          `placement must be a whole number from 1 to ${match.players.length}.`,
        );
      }
      let won;
      if (item.won === undefined) won = placement === 1;
      else if (typeof item.won !== 'boolean') throw new HttpError(400, 'VALIDATION_ERROR', 'won must be true or false.');
      else won = item.won;

      seen.set(player.id, {
        playerId: player.id,
        accountId: player.accountId,
        displayName: player.displayName,
        isBot: player.isBot,
        teamId: player.teamId,
        kills,
        placement,
        won,
      });
    }

    const results = [];
    for (const player of match.players) {
      if (seen.has(player.id)) {
        results.push(seen.get(player.id));
      } else if (!player.isBot) {
        results.push({
          playerId: player.id,
          accountId: player.accountId,
          displayName: player.displayName,
          isBot: false,
          teamId: player.teamId,
          kills: 0,
          placement: null,
          won: false,
        });
      }
    }

    for (const result of results) {
      if (result.isBot) continue;
      const record = this.store.data.accounts[result.accountId];
      if (!record) continue;
      record.stats.matchesPlayed += 1;
      record.stats.kills += result.kills;
      if (result.won) record.stats.wins += 1;
      record.stats.timePlayedSeconds += durationSeconds;
      record.lastMatchAt = new Date(nowMs).toISOString();
    }

    match.status = 'finished';
    match.endedAt = new Date(nowMs).toISOString();
    match.durationSeconds = durationSeconds;
    match.results = results;
    match.reportedBy = account.id;
    this.running.delete(match.id);
    this.releaseSlot(match.id);
    this.store.save();

    const snapshot = this.snapshotMatch(match);
    this.events.publish(match.humans, 'match.finished', { match: snapshot });
    return snapshot;
  }

  /** Matches left as "running" by a previous process can no longer finish. */
  abandonOrphanedMatches() {
    let changed = false;
    const stamp = nowIso();
    for (const match of Object.values(this.store.data.matches)) {
      if (match.status === 'running') {
        match.status = 'abandoned';
        match.endedAt = stamp;
        changed = true;
      }
    }
    if (changed) this.store.save();
  }

  close() {
    for (const queue of this.queues.values()) this.clearTimer(queue);
  }

  // --- queue internals -----------------------------------------------------

  addEntry(entry) {
    const key = this.queueKey(entry.mode, entry.region);
    let queue = this.queues.get(key);
    if (!queue) {
      queue = { mode: entry.mode, region: entry.region, entries: [], timer: null };
      this.queues.set(key, queue);
    }
    const waitingBefore = queue.entries.flatMap((existing) => existing.accountIds);
    queue.entries.push(entry);
    const payload = this.queuePayload(queue);
    this.events.publish(entry.accountIds, 'queue.joined', {
      ...payload,
      position: queue.entries.length,
      joinedAt: new Date(entry.joinedAt).toISOString(),
    });
    if (waitingBefore.length > 0) this.events.publish(waitingBefore, 'queue.updated', payload);

    const started = this.settle(key);
    const match = started.find((m) => entry.accountIds.some((id) => m.humans.includes(id))) || null;
    return { match, queue: match ? null : this.describeFor(entry.accountIds[0]) };
  }

  removeEntry(queue, index, reason) {
    const key = this.queueKey(queue.mode, queue.region);
    const [entry] = queue.entries.splice(index, 1);
    const payload = this.queuePayload(queue);
    this.events.publish(entry.accountIds, 'queue.left', { ...payload, reason });
    this.notifyQueue(queue, entry.accountIds);
    if (queue.entries.length === 0) {
      this.clearTimer(queue);
      this.queues.delete(key);
    } else {
      this.ensureTimer(queue);
    }
    return entry;
  }

  /**
   * Start matches while the queue has enough humans, or take everyone waiting
   * when `force` is true (wait timer fired). Returns the new match snapshots.
   */
  settle(key, { force = false } = {}) {
    const started = [];
    for (;;) {
      const queue = this.queues.get(key);
      if (!queue || queue.entries.length === 0) {
        if (queue) this.clearTimer(queue);
        break;
      }
      const humans = this.humansIn(queue);
      const threshold = this.config.startHumans[queue.mode] ?? MODES[queue.mode].teamSize;
      const readyToStart = humans >= threshold || (force && humans >= 1);
      if (!readyToStart) {
        this.ensureTimer(queue);
        break;
      }
      this.clearTimer(queue);

      const capacity = this.config.matchCapacity;
      const taken = [];
      let count = 0;
      for (const entry of queue.entries) {
        const size = entry.accountIds.length;
        if (count + size > capacity) break;
        taken.push(entry);
        count += size;
      }
      if (taken.length === 0) break; // can only happen if one group is bigger than a match
      queue.entries.splice(0, taken.length);
      started.push(this.startMatch(queue, taken, count));
    }
    return started;
  }

  startMatch(queue, entries, humanCount) {
    const { mode, region } = queue;
    const capacity = this.config.matchCapacity;
    const teamSize = MODES[mode].teamSize;
    const humanIds = entries.flatMap((entry) => entry.accountIds);
    const botCount = this.botCountFor(humanCount, capacity);
    const stamp = nowIso();
    const matchId = newId('match');

    const players = [];
    humanIds.forEach((accountId, index) => {
      const account = this.accounts.getAccount(accountId);
      players.push({
        id: accountId,
        accountId,
        displayName: account ? account.displayName : 'Unknown',
        isBot: false,
        teamId: Math.floor(index / teamSize) + 1,
      });
    });
    const width = Math.max(2, String(botCount).length);
    for (let i = 0; i < botCount; i += 1) {
      const number = String(i + 1).padStart(width, '0');
      const index = humanCount + i;
      players.push({
        id: `bot-${number}`,
        accountId: null,
        displayName: `Bot ${number}`,
        isBot: true,
        teamId: Math.floor(index / teamSize) + 1,
      });
    }

    const match = {
      id: matchId,
      mode,
      region,
      capacity,
      teamSize,
      serverSlot: null,
      status: 'running',
      createdAt: stamp,
      startedAt: stamp,
      endedAt: null,
      durationSeconds: null,
      humanCount,
      botCount,
      playerCount: players.length,
      humans: humanIds,
      groups: entries.map((entry) => ({
        kind: entry.kind,
        lobbyCode: entry.lobbyCode ?? null,
        accountIds: [...entry.accountIds],
      })),
      players,
      results: null,
      reportedBy: null,
    };
    match.serverSlot = this.allocateSlot(matchId);

    this.store.data.matches[matchId] = match;
    this.running.set(matchId, match);
    this.store.save();

    for (const entry of entries) {
      if (entry.kind === 'lobby') this.lobbies.handleMatchStarted(entry.lobbyCode, match);
    }
    const snapshot = this.snapshotMatch(match);
    this.events.publish(humanIds, 'match.started', { match: snapshot });
    return snapshot;
  }

  /** How many bots to add. botCount 0 means "fill every empty slot". */
  botCountFor(humanCount, capacity) {
    if (!this.config.botsEnabled) return 0;
    const empty = capacity - humanCount;
    if (empty <= 0) return 0;
    const wanted = this.config.botCount > 0 ? this.config.botCount : empty;
    return Math.min(wanted, empty);
  }

  allocateSlot(matchId) {
    const total = this.config.serverSlots;
    let chosen = null;
    for (let slot = 1; slot <= total; slot += 1) {
      const users = this.slotUse.get(slot);
      if (!users || users.size === 0) {
        chosen = slot;
        break;
      }
    }
    if (chosen === null) {
      // Every slot is busy: share the least busy one.
      let fewest = Infinity;
      for (let slot = 1; slot <= total; slot += 1) {
        const size = this.slotUse.get(slot)?.size ?? 0;
        if (size < fewest) {
          fewest = size;
          chosen = slot;
        }
      }
    }
    let users = this.slotUse.get(chosen);
    if (!users) {
      users = new Set();
      this.slotUse.set(chosen, users);
    }
    users.add(matchId);
    return `slot-${chosen}`;
  }

  releaseSlot(matchId) {
    for (const [slot, users] of [...this.slotUse.entries()]) {
      users.delete(matchId);
      if (users.size === 0) this.slotUse.delete(slot);
    }
  }

  snapshotMatch(match) {
    return structuredClone(match);
  }

  findEntry(accountId) {
    for (const queue of this.queues.values()) {
      for (let index = 0; index < queue.entries.length; index += 1) {
        if (queue.entries[index].accountIds.includes(accountId)) {
          return { queue, entry: queue.entries[index], index };
        }
      }
    }
    return null;
  }

  humansIn(queue) {
    let total = 0;
    for (const entry of queue.entries) total += entry.accountIds.length;
    return total;
  }

  queuePayload(queue) {
    return {
      queueKey: this.queueKey(queue.mode, queue.region),
      mode: queue.mode,
      region: queue.region,
      humansWaiting: this.humansIn(queue),
      groupsWaiting: queue.entries.length,
    };
  }

  notifyQueue(queue, excludeIds = []) {
    const exclude = new Set(excludeIds);
    const targets = queue.entries.flatMap((entry) => entry.accountIds).filter((id) => !exclude.has(id));
    if (targets.length > 0) this.events.publish(targets, 'queue.updated', this.queuePayload(queue));
  }

  ensureTimer(queue) {
    if (queue.timer) return;
    if (this.humansIn(queue) === 0) return;
    const key = this.queueKey(queue.mode, queue.region);
    queue.timer = setTimeout(() => {
      queue.timer = null;
      try {
        this.settle(key, { force: true });
      } catch (err) {
        console.error('Matchmaking timer failed:', err);
      }
    }, this.config.queueWaitMs);
    queue.timer.unref?.();
  }

  clearTimer(queue) {
    if (queue.timer) {
      clearTimeout(queue.timer);
      queue.timer = null;
    }
  }
}
