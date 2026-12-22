import crypto from 'node:crypto';
import { normalizeMode, normalizeRegion } from './config.js';
import { HttpError } from './errors.js';

// 32 unambiguous characters: no 0/O, no 1/I.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

function nowIso() {
  return new Date().toISOString();
}

/**
 * Lobbies (parties). A lobby is open, or queued for a match. When a match
 * starts for a lobby, the lobby closes and its members are in the match.
 */
export class LobbyService {
  constructor({ config, events, accounts }) {
    this.config = config;
    this.events = events;
    this.accounts = accounts;
    this.lobbies = new Map();
    this.memberIndex = new Map();
    this.matchmaker = null;
  }

  setMatchmaker(matchmaker) {
    this.matchmaker = matchmaker;
  }

  /** Largest lobby the server allows (never more than the match size or 100). */
  get lobbyCap() {
    return Math.min(this.config.maxLobbySize, this.config.matchCapacity);
  }

  snapshot(lobby) {
    return {
      code: lobby.code,
      hostId: lobby.hostId,
      mode: lobby.mode,
      region: lobby.region,
      maxPlayers: lobby.maxPlayers,
      status: lobby.status,
      queueKey: lobby.queueKey ?? null,
      memberCount: lobby.members.length,
      members: lobby.members.map((member) => ({
        accountId: member.accountId,
        displayName: member.displayName,
        ready: member.ready,
        isHost: member.accountId === lobby.hostId,
        joinedAt: member.joinedAt,
      })),
      allReady: lobby.members.length > 0 && lobby.members.every((member) => member.ready),
      createdAt: lobby.createdAt,
      updatedAt: lobby.updatedAt,
      rev: lobby.rev,
    };
  }

  /** Public summaries for the status page. These do not include lobby codes. */
  listSummaries() {
    return [...this.lobbies.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((lobby) => ({
        mode: lobby.mode,
        region: lobby.region,
        members: lobby.members.length,
        maxPlayers: lobby.maxPlayers,
        status: lobby.status,
        createdAt: lobby.createdAt,
      }));
  }

  getLobby(code) {
    return this.snapshot(this.requireLobby(code));
  }

  getLobbyForAccount(accountId) {
    const code = this.memberIndex.get(accountId);
    const lobby = code ? this.lobbies.get(code) : null;
    return lobby ? this.snapshot(lobby) : null;
  }

  createLobby(account, input = {}) {
    if (this.memberIndex.has(account.id)) {
      throw new HttpError(409, 'ALREADY_IN_LOBBY', 'You are already in a lobby. Leave it first.');
    }
    const mode = input.mode === undefined ? 'solo' : normalizeMode(input.mode);
    if (!mode) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'mode must be one of: Solo, Duos, Squads.');
    }
    const region = input.region === undefined ? account.region : normalizeRegion(input.region);
    if (!region) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'region must be NA or EU.');
    }
    const cap = this.lobbyCap;
    let maxPlayers = cap;
    if (input.maxPlayers !== undefined) {
      if (!Number.isInteger(input.maxPlayers) || input.maxPlayers < 2 || input.maxPlayers > cap) {
        throw new HttpError(400, 'VALIDATION_ERROR', `maxPlayers must be a whole number from 2 to ${cap}.`);
      }
      maxPlayers = input.maxPlayers;
    }

    const stamp = nowIso();
    const lobby = {
      code: this.generateCode(),
      hostId: account.id,
      mode,
      region,
      maxPlayers,
      status: 'open',
      queueKey: null,
      members: [{ accountId: account.id, displayName: account.displayName, ready: false, joinedAt: stamp }],
      createdAt: stamp,
      updatedAt: stamp,
      rev: 1,
    };
    this.lobbies.set(lobby.code, lobby);
    this.memberIndex.set(account.id, lobby.code);
    const snapshot = this.snapshot(lobby);
    this.events.publish([account.id], 'lobby.created', { lobby: snapshot });
    return snapshot;
  }

  joinLobby(account, code) {
    const lobby = this.requireLobby(code);
    if (this.memberIndex.has(account.id)) {
      throw new HttpError(409, 'ALREADY_IN_LOBBY', 'You are already in a lobby. Leave it first.');
    }
    if (lobby.status !== 'open') {
      throw new HttpError(409, 'LOBBY_NOT_OPEN', 'That lobby is already in the queue and cannot take new players.');
    }
    if (lobby.members.length >= lobby.maxPlayers) {
      throw new HttpError(409, 'LOBBY_FULL', 'That lobby is full.');
    }
    lobby.members.push({
      accountId: account.id,
      displayName: account.displayName,
      ready: false,
      joinedAt: nowIso(),
    });
    this.memberIndex.set(account.id, lobby.code);
    this.touch(lobby);
    this.emitLobby(lobby);
    return this.snapshot(lobby);
  }

  setReady(account, code, ready) {
    const lobby = this.requireLobby(code);
    const member = this.requireMember(lobby, account);
    if (lobby.status !== 'open') {
      throw new HttpError(409, 'LOBBY_NOT_OPEN', 'The lobby is in the queue. Cancel the queue to change ready state.');
    }
    const value = ready === undefined ? true : ready;
    if (typeof value !== 'boolean') {
      throw new HttpError(400, 'VALIDATION_ERROR', 'ready must be true or false.');
    }
    member.ready = value;
    this.touch(lobby);
    this.emitLobby(lobby);
    return this.snapshot(lobby);
  }

  /** Host-only change of mode and/or region. */
  updateLobby(account, code, input = {}) {
    const lobby = this.requireLobby(code);
    this.requireHost(lobby, account);
    if (lobby.status !== 'open') {
      throw new HttpError(409, 'LOBBY_NOT_OPEN', 'The lobby is in the queue. Cancel the queue first.');
    }
    const hasMode = input.mode !== undefined;
    const hasRegion = input.region !== undefined;
    if (!hasMode && !hasRegion) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Send mode and/or region.');
    }
    const mode = hasMode ? normalizeMode(input.mode) : lobby.mode;
    if (!mode) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'mode must be one of: Solo, Duos, Squads.');
    }
    const region = hasRegion ? normalizeRegion(input.region) : lobby.region;
    if (!region) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'region must be NA or EU.');
    }
    lobby.mode = mode;
    lobby.region = region;
    this.touch(lobby);
    this.emitLobby(lobby);
    return this.snapshot(lobby);
  }

  /** Host sends the whole ready lobby into the queue for its mode and region. */
  queueLobby(account, code) {
    const lobby = this.requireLobby(code);
    this.requireHost(lobby, account);
    if (lobby.status === 'queued') {
      throw new HttpError(409, 'ALREADY_QUEUED', 'The lobby is already in the queue.');
    }
    if (lobby.status !== 'open') {
      throw new HttpError(409, 'LOBBY_NOT_OPEN', 'The lobby cannot be queued right now.');
    }
    const notReady = lobby.members.filter((member) => !member.ready);
    if (notReady.length > 0) {
      throw new HttpError(
        409,
        'NOT_ALL_READY',
        `All lobby members must be ready. Waiting on: ${notReady.map((member) => member.displayName).join(', ')}.`,
      );
    }
    const result = this.matchmaker.enqueueLobby(lobby);
    const current = this.lobbies.get(lobby.code);
    return { lobby: current ? this.snapshot(current) : null, match: result.match };
  }

  /** Host cancels the lobby queue. The lobby returns to open with ready reset. */
  leaveLobbyQueue(account, code) {
    const lobby = this.requireLobby(code);
    this.requireHost(lobby, account);
    if (lobby.status !== 'queued') {
      throw new HttpError(409, 'NOT_QUEUED', 'The lobby is not in the queue.');
    }
    this.matchmaker.removeLobbyFromQueue(lobby.code, 'cancelled');
    lobby.status = 'open';
    lobby.queueKey = null;
    for (const member of lobby.members) member.ready = false;
    this.touch(lobby);
    this.emitLobby(lobby);
    return this.snapshot(lobby);
  }

  leaveLobby(account) {
    const code = this.memberIndex.get(account.id);
    if (!code) {
      throw new HttpError(409, 'NOT_IN_LOBBY', 'You are not in a lobby.');
    }
    const lobby = this.lobbies.get(code);
    if (!lobby) {
      this.memberIndex.delete(account.id);
      throw new HttpError(404, 'LOBBY_NOT_FOUND', 'That lobby no longer exists.');
    }
    if (lobby.status === 'queued') {
      this.matchmaker.removeLobbyFromQueue(lobby.code, 'member_left');
      lobby.status = 'open';
      lobby.queueKey = null;
      for (const member of lobby.members) member.ready = false;
    }
    const index = lobby.members.findIndex((member) => member.accountId === account.id);
    lobby.members.splice(index, 1);
    this.memberIndex.delete(account.id);
    this.events.publish([account.id], 'lobby.left', { code: lobby.code, reason: 'left' });
    if (lobby.members.length === 0) {
      this.lobbies.delete(lobby.code);
      return { code: lobby.code, lobby: null, closed: true };
    }
    if (lobby.hostId === account.id) {
      lobby.hostId = lobby.members[0].accountId;
    }
    this.touch(lobby);
    this.emitLobby(lobby);
    return { code: lobby.code, lobby: this.snapshot(lobby), closed: false };
  }

  /** Called by matchmaking before it publishes match.started. */
  markQueued(code, queueKey) {
    const lobby = this.requireLobby(code);
    lobby.status = 'queued';
    lobby.queueKey = queueKey;
    this.touch(lobby);
    this.emitLobby(lobby);
  }

  /** Called by matchmaking when a match starts for this lobby. */
  handleMatchStarted(code, match) {
    const lobby = this.lobbies.get(code);
    if (!lobby) return;
    const memberIds = lobby.members.map((member) => member.accountId);
    for (const accountId of memberIds) this.memberIndex.delete(accountId);
    this.lobbies.delete(code);
    this.events.publish(memberIds, 'lobby.closed', {
      code,
      reason: 'match_started',
      matchId: match.id,
    });
  }

  // --- internals -----------------------------------------------------------

  requireLobby(code) {
    const key = typeof code === 'string' ? code.trim().toUpperCase() : '';
    const lobby = this.lobbies.get(key);
    if (!lobby) {
      throw new HttpError(404, 'LOBBY_NOT_FOUND', 'No lobby with that code.');
    }
    return lobby;
  }

  requireMember(lobby, account) {
    const member = lobby.members.find((entry) => entry.accountId === account.id);
    if (!member) {
      throw new HttpError(403, 'NOT_IN_LOBBY', 'You are not a member of this lobby.');
    }
    return member;
  }

  requireHost(lobby, account) {
    if (lobby.hostId !== account.id) {
      throw new HttpError(403, 'NOT_HOST', 'Only the lobby host can do that.');
    }
  }

  touch(lobby) {
    lobby.rev += 1;
    lobby.updatedAt = nowIso();
  }

  emitLobby(lobby) {
    this.events.publish(
      lobby.members.map((member) => member.accountId),
      'lobby.updated',
      { lobby: this.snapshot(lobby) },
    );
  }

  generateCode() {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const bytes = crypto.randomBytes(CODE_LENGTH);
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      if (!this.lobbies.has(code)) return code;
    }
    throw new Error('Could not generate a unique lobby code.');
  }
}
