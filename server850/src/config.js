import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const BUILD = '8.50';
export const NOTICE =
  'Fan-made project for Fortnite build 8.50. Not affiliated with Epic Games. Contains no Epic Games code or assets.';

export const MODES = {
  solo: { teamSize: 1 },
  duos: { teamSize: 2 },
  squads: { teamSize: 4 },
};

export const REGIONS = ['na', 'eu'];

/** Accept "Solo", "SOLO", "duos", ... and return the canonical key, or null. */
export function normalizeMode(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(MODES, key) ? key : null;
}

/** Accept "NA", "na", "EU", ... and return the canonical key, or null. */
export function normalizeRegion(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return REGIONS.includes(key) ? key : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function merge(base, extra) {
  const out = { ...base };
  for (const key of Object.keys(extra)) {
    const value = extra[key];
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? merge(base[key], value) : value;
  }
  return out;
}

/**
 * Build a full config object. Tests pass overrides here.
 * maxLobbySize and matchCapacity are both 100 in normal use.
 */
export function defaultConfig(overrides = {}) {
  const base = {
    host: '0.0.0.0',
    port: 8500,
    dataDir: path.join(ROOT, 'data'),
    maxLobbySize: 100,
    matchCapacity: 100,
    botsEnabled: true,
    botCount: 0, // 0 means "fill every empty slot up to matchCapacity"
    queueWaitMs: 8000,
    startHumans: { solo: 1, duos: 2, squads: 4 },
    serverSlots: 8,
    onlineWindowMs: 5 * 60 * 1000,
    sessionTouchSaveMs: 60 * 1000,
    scrypt: { N: 16384, r: 8, p: 1, keyLength: 64 },
  };
  return merge(base, overrides);
}

function envInt(name, raw, min, max) {
  if (!/^-?\d+$/.test(String(raw).trim())) {
    throw new Error(`${name} must be a whole number.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }
  return value;
}

function envBool(name, raw) {
  const value = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  throw new Error(`${name} must be true or false.`);
}

/** Read configuration from environment variables. Throws on bad values. */
export function loadConfig(env = process.env) {
  const overrides = {};
  if (env.PORT !== undefined) overrides.port = envInt('PORT', env.PORT, 1, 65535);
  if (env.HOST !== undefined && env.HOST !== '') overrides.host = env.HOST;
  if (env.DATA_DIR !== undefined && env.DATA_DIR !== '') overrides.dataDir = path.resolve(env.DATA_DIR);
  if (env.MATCH_CAPACITY !== undefined) overrides.matchCapacity = envInt('MATCH_CAPACITY', env.MATCH_CAPACITY, 1, 1000);
  if (env.BOTS_ENABLED !== undefined) overrides.botsEnabled = envBool('BOTS_ENABLED', env.BOTS_ENABLED);
  if (env.BOT_COUNT !== undefined) overrides.botCount = envInt('BOT_COUNT', env.BOT_COUNT, 0, 10000);
  if (env.QUEUE_WAIT_MS !== undefined) overrides.queueWaitMs = envInt('QUEUE_WAIT_MS', env.QUEUE_WAIT_MS, 0, 3600000);
  if (env.SERVER_SLOTS !== undefined) overrides.serverSlots = envInt('SERVER_SLOTS', env.SERVER_SLOTS, 1, 1000);
  if (env.ONLINE_WINDOW_MS !== undefined) overrides.onlineWindowMs = envInt('ONLINE_WINDOW_MS', env.ONLINE_WINDOW_MS, 1000, 86400000);

  const startHumans = {};
  for (const mode of Object.keys(MODES)) {
    const name = `QUEUE_START_${mode.toUpperCase()}`;
    if (env[name] !== undefined) startHumans[mode] = envInt(name, env[name], 1, 1000);
  }
  if (Object.keys(startHumans).length > 0) overrides.startHumans = startHumans;

  return defaultConfig(overrides);
}
