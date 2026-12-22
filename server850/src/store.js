import fs from 'node:fs';
import path from 'node:path';

function emptyData() {
  return { version: 1, accounts: {}, sessions: {}, matches: {} };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Tiny JSON-file data store. All access is synchronous, so each change is
 * written before the next request runs. Writes go to a temp file first.
 */
export class Store {
  constructor(dbFile) {
    this.dbFile = dbFile;
    this.data = emptyData();
  }

  load() {
    fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
    if (!fs.existsSync(this.dbFile)) {
      this.data = emptyData();
      this.save();
      return this;
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.dbFile, 'utf8'));
    } catch (err) {
      throw new Error(`Data file ${this.dbFile} is not valid JSON: ${err.message}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error(`Data file ${this.dbFile} has an unexpected shape.`);
    }
    this.data = emptyData();
    for (const key of ['accounts', 'sessions', 'matches']) {
      if (isPlainObject(parsed[key])) this.data[key] = parsed[key];
    }
    return this;
  }

  save() {
    const tmpFile = `${this.dbFile}.tmp`;
    fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
    fs.writeFileSync(tmpFile, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpFile, this.dbFile);
  }
}
