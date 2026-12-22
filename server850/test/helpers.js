import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { defaultConfig } from '../src/config.js';

/**
 * Start the real server on a random port with a temp data folder and fast
 * password hashing. Returns helpers for HTTP calls and teardown.
 */
export async function startServer(overrides = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'f850-test-'));
  const config = defaultConfig({
    dataDir,
    queueWaitMs: 5000,
    ...overrides,
    scrypt: { N: 1024, r: 8, p: 1, keyLength: 64, ...(overrides.scrypt || {}) },
  });
  const app = createApp({ config });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  async function api(method, urlPath, { token, body, headers } = {}) {
    const res = await fetch(base + urlPath, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, body: json, text, headers: res.headers };
  }

  async function register(username, extra = {}) {
    const res = await api('POST', '/api/accounts', {
      body: { username, password: 'correct-horse-1', ...extra },
    });
    if (res.status !== 201) {
      throw new Error(`register(${username}) failed: ${res.status} ${res.text}`);
    }
    return { ...res.body, username };
  }

  function close({ removeData = true } = {}) {
    app.close();
    return new Promise((resolve) => {
      app.server.close(() => resolve());
      app.server.closeAllConnections?.();
      if (removeData) rmSync(dataDir, { recursive: true, force: true });
    });
  }

  return { app, api, register, base, dataDir, config, close };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll `fn` until it returns a truthy value. */
export async function waitFor(fn, { timeoutMs = 3000, intervalMs = 10 } = {}) {
  const startedAt = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw lastError || new Error('waitFor timed out.');
    }
    await sleep(intervalMs);
  }
}
