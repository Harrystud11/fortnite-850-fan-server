'use strict';

const fs = require('node:fs');
const path = require('node:path');

const EXE_NAME = 'FortniteClient-Win64-Shipping.exe';

// Locations checked inside the folder the user picked in Settings.
const RELATIVE_PATHS = [
  path.join('FortniteGame', 'Binaries', 'Win64', EXE_NAME),
  path.join('Binaries', 'Win64', EXE_NAME),
  EXE_NAME,
];

function isFile(target) {
  try { return fs.statSync(target).isFile(); } catch { return false; }
}

// Returns { ok: true, exePath } or { ok: false, message } with a message for the user.
function findGameExe(gamePath) {
  const raw = String(gamePath ?? '').trim();
  if (!raw) {
    return { ok: false, message: 'No game folder is set. Open Settings and choose your Fortnite 8.50 folder.' };
  }

  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved)) {
    return { ok: false, message: `The game folder does not exist: ${resolved}` };
  }

  if (isFile(resolved)) {
    if (path.basename(resolved).toLowerCase() === EXE_NAME.toLowerCase()) {
      return { ok: true, exePath: resolved };
    }
    return { ok: false, message: `That file is not ${EXE_NAME}: ${resolved}` };
  }

  for (const relative of RELATIVE_PATHS) {
    const candidate = path.join(resolved, relative);
    if (isFile(candidate)) return { ok: true, exePath: candidate };
  }

  return {
    ok: false,
    message: `Could not find ${EXE_NAME} in ${resolved}. Choose the Fortnite 8.50 folder that contains FortniteGame.`,
  };
}

module.exports = { EXE_NAME, RELATIVE_PATHS, findGameExe };
