import { hashPassword, hashToken, newId, newSessionToken, verifyPassword } from './auth.js';
import { normalizeRegion } from './config.js';
import { HttpError } from './errors.js';

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,20}$/;
const DISPLAY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,23}$/;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;

function emptyStats() {
  return { matchesPlayed: 0, wins: 0, kills: 0, timePlayedSeconds: 0 };
}

function copyStats(stats) {
  return {
    matchesPlayed: stats.matchesPlayed,
    wins: stats.wins,
    kills: stats.kills,
    timePlayedSeconds: stats.timePlayedSeconds,
  };
}

/** Accounts, password hashing, sessions and per-player stats. */
export class AccountService {
  constructor({ store, config }) {
    this.store = store;
    this.config = config;
  }

  publicAccount(account) {
    return {
      id: account.id,
      username: account.username,
      displayName: account.displayName,
      region: account.region,
      createdAt: account.createdAt,
      stats: copyStats(account.stats),
    };
  }

  getAccount(accountId) {
    return this.store.data.accounts[accountId] || null;
  }

  findAccountByUsername(username) {
    if (typeof username !== 'string') return null;
    const key = username.trim().toLowerCase();
    for (const account of Object.values(this.store.data.accounts)) {
      if (account.usernameLower === key) return account;
    }
    return null;
  }

  createAccount(input = {}) {
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    if (!USERNAME_RE.test(username)) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'username must be 3-20 characters: letters, numbers, dot, dash or underscore.',
      );
    }
    const password = input.password;
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        `password must be ${MIN_PASSWORD}-${MAX_PASSWORD} characters.`,
      );
    }
    let displayName = username;
    if (input.displayName !== undefined && input.displayName !== null) {
      displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
      if (!DISPLAY_NAME_RE.test(displayName)) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'displayName must be 1-24 characters: letters, numbers, space, dot, dash or underscore, and start with a letter or number.',
        );
      }
    }
    const region = input.region === undefined ? 'na' : normalizeRegion(input.region);
    if (!region) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'region must be NA or EU.');
    }
    if (this.findAccountByUsername(username)) {
      throw new HttpError(409, 'USERNAME_TAKEN', 'That username is already taken.');
    }

    const now = Date.now();
    const account = {
      id: newId('acc'),
      username,
      usernameLower: username.toLowerCase(),
      displayName,
      region,
      passwordHash: hashPassword(password, this.config.scrypt),
      createdAt: new Date(now).toISOString(),
      stats: emptyStats(),
      lastMatchAt: null,
    };
    this.store.data.accounts[account.id] = account;
    const token = this.createSession(account.id);
    this.store.save();
    return { token, account: this.publicAccount(account) };
  }

  login(input = {}) {
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    const password = input.password;
    if (username.length === 0 || typeof password !== 'string' || password.length === 0) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Send username and password.');
    }
    const account = this.findAccountByUsername(username);
    if (!account || !verifyPassword(password, account.passwordHash)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Wrong username or password.');
    }
    const token = this.createSession(account.id);
    this.store.save();
    return { token, account: this.publicAccount(account) };
  }

  /** Return the account for a raw session token and mark it as seen. */
  authenticate(token) {
    if (typeof token !== 'string' || token.length === 0) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Send an Authorization: Bearer <token> header.');
    }
    const tokenHash = hashToken(token);
    const session = this.store.data.sessions[tokenHash];
    if (!session) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired session token.');
    }
    const account = this.store.data.accounts[session.accountId];
    if (!account) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired session token.');
    }
    const now = Date.now();
    session.lastSeenAt = new Date(now).toISOString();
    if (now - session.lastSavedAt >= this.config.sessionTouchSaveMs) {
      session.lastSavedAt = now;
      this.store.save();
    }
    return { token, tokenHash, session, account };
  }

  logout(tokenHash) {
    delete this.store.data.sessions[tokenHash];
    this.store.save();
  }

  updateRegion(accountId, region) {
    const normalized = normalizeRegion(region);
    if (!normalized) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'region must be NA or EU.');
    }
    const account = this.getAccount(accountId);
    if (!account) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'No account with that id.');
    }
    account.region = normalized;
    this.store.save();
    return account;
  }

  /** Number of distinct accounts with a session seen inside the online window. */
  onlineCount(now = Date.now()) {
    const cutoff = now - this.config.onlineWindowMs;
    const seen = new Set();
    for (const session of Object.values(this.store.data.sessions)) {
      const at = Date.parse(session.lastSeenAt);
      if (Number.isFinite(at) && at >= cutoff && this.store.data.accounts[session.accountId]) {
        seen.add(session.accountId);
      }
    }
    return seen.size;
  }

  createSession(accountId) {
    const token = newSessionToken();
    const now = Date.now();
    const stamp = new Date(now).toISOString();
    this.store.data.sessions[hashToken(token)] = {
      accountId,
      createdAt: stamp,
      lastSeenAt: stamp,
      lastSavedAt: now,
    };
    return token;
  }
}
