# Fortnite Lobby Server 8.50 (fan project)

A fan-made lobby, party and matchmaking server for Fortnite build 8.50, in the spirit of Project Era. It gives fans a launcher backend they can run themselves: accounts, lobbies, queues, bot-filled matches, results and player stats, plus a small web status page.

> **Fan-made project for Fortnite build 8.50. Not affiliated with Epic Games. Contains no Epic Games code or assets.**

The code is plain Node.js with **zero npm dependencies** and no native build steps. All data goes to one local JSON file.

## What it does

- **Accounts**: register, log in, session tokens (Bearer), display name, region (NA or EU). Passwords are hashed with scrypt and a random salt; session tokens are stored only as SHA-256 hashes.
- **Lobby and party**: create a lobby, join by 6-character code, leave, ready up, host picks the mode (Solo, Duos, Squads) and region (NA, EU). A lobby holds at most 100 players (or a lower `maxPlayers` set on creation). The host passes to the next member when the host leaves.
- **Matchmaking**: one queue per mode and region. A queue starts a match when it has enough humans, or when the short wait timer fires with whoever is waiting. Each match gets a server slot. A ready lobby can queue as one group.
- **Bots**: empty slots are filled with bots up to the match size (100 by default). Set `BOT_COUNT` for a fixed number of bots per match, or `BOTS_ENABLED=false` to turn bots off.
- **Match results and stats**: players in a match report the result. Each player gets matches played, wins, kills and time played.
- **Status page**: `GET /` shows build 8.50, online players, open lobbies, queue sizes, running matches and server slot use. It refreshes every 3 seconds from `GET /api/status`.
- **Live updates**: a polling channel (`GET /api/events`) with an optional long-poll wait, plus lobby polling with `?since=<rev>`.

## Requirements

- Node.js 18 or newer (tested on Node 24). No `npm install` is needed.

## Start the server

```bash
cd server850
npm start
```

Open <http://localhost:8500/> for the status page. The data file is created at `server850/data/db.json`.

To run on another port or with other settings:

```bash
PORT=3000 BOTS_ENABLED=false npm start
```

### Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8500` | HTTP port |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `DATA_DIR` | `./data` | Folder for `db.json` |
| `MATCH_CAPACITY` | `100` | Players per match; bots fill up to this number |
| `BOTS_ENABLED` | `true` | `false` turns bots off |
| `BOT_COUNT` | `0` | Bots per match. `0` means "fill every empty slot to `MATCH_CAPACITY`" |
| `QUEUE_WAIT_MS` | `8000` | How long a queue may wait before it starts with whoever is waiting |
| `QUEUE_START_SOLO` | `1` | Humans in the Solo queue needed to start at once |
| `QUEUE_START_DUOS` | `2` | Humans in the Duos queue needed to start at once |
| `QUEUE_START_SQUADS` | `4` | Humans in the Squads queue needed to start at once |
| `SERVER_SLOTS` | `8` | Number of server slots (`slot-1` ... `slot-N`) |
| `ONLINE_WINDOW_MS` | `300000` | A player counts as online if their session was seen within this time |

## How matchmaking works

1. A player joins a Solo queue with `POST /api/queue`, or the host sends a fully ready lobby with `POST /api/lobby/:code/queue`.
2. Queues are separate for each mode and region (`solo:na`, `duos:eu`, and so on).
3. When a queue holds at least `QUEUE_START_<MODE>` humans, a match starts at once. Otherwise a timer of `QUEUE_WAIT_MS` starts with the first group; when it fires, a match starts with everyone waiting.
4. A match takes whole groups (a lobby is never split) up to `MATCH_CAPACITY`. Players are placed into teams of the mode size (Solo 1, Duos 2, Squads 4); bots fill the remaining teams.
5. The match gets the first free server slot. When all slots are busy, the least busy slot is shared. A slot is freed when the match finishes.
6. Lobby members get `lobby.closed` and then `match.started`; the lobby is removed when its match starts. Each player's `/api/me` shows the running match.
7. Bots get names like `Bot 01` and team ids, and have `accountId: null` and `isBot: true`.

Bots are counted as players in `match.players`. With `BOTS_ENABLED=false` a match only holds the humans who queued; it does not wait for a full team.

## Data file

Everything persistent lives in `DATA_DIR/db.json`:

- `accounts`: account records with the scrypt password hash and stats. The plain password is never stored.
- `sessions`: keyed by the SHA-256 hash of the session token.
- `matches`: every match with its players, server slot and results. Results update stats in the same write.

Lobbies, queues, timers, online presence and events are kept in memory. After a restart, lobbies and queues are gone, and matches that were still running are marked `abandoned` (they cannot report results or change stats).

## API

All bodies and responses are JSON. Send the session token as `Authorization: Bearer <token>`. Errors look like `{ "error": { "code": "LOBBY_FULL", "message": "..." } }`.

Mode values: `Solo`, `Duos`, `Squads` (case-insensitive). Region values: `NA`, `EU` (case-insensitive).

### Status and accounts

| Method | Path | Auth | Body / query | Returns |
| --- | --- | --- | --- | --- |
| GET | `/` | no | | Status page (HTML) |
| GET | `/api/status` | no | | Build 8.50, online players, lobbies (no codes), queue sizes, running matches, slot use |
| POST | `/api/accounts` | no | `{ username, password, displayName?, region? }` | `201 { token, account }` |
| POST | `/api/sessions` | no | `{ username, password }` | `{ token, account }` |
| DELETE | `/api/sessions` | yes | | `{ ok: true }` (logs out this token) |
| GET | `/api/me` | yes | | `{ build, account, lobby, queue, match }` |
| PATCH | `/api/me` | yes | `{ region }` | `{ account }` |

Account rules: `username` 3-20 characters (letters, numbers, `.`, `_`, `-`), unique (case-insensitive). `password` 8-128 characters. `displayName` 1-24 characters, default is the username. `region` defaults to `na`. Changing the account region only affects future lobbies and queues.

### Lobbies

| Method | Path | Auth | Body / query | Returns |
| --- | --- | --- | --- | --- |
| POST | `/api/lobbies` | yes | `{ mode?, region?, maxPlayers? }` | `201 { lobby }` |
| GET | `/api/lobbies/:code` | no | `?since=<rev>` | `{ lobby }`, or `{ unchanged: true, code, rev }` |
| POST | `/api/lobbies/:code/join` | yes | | `{ lobby }` |
| POST | `/api/lobbies/:code/leave` | yes | | `{ left: true, code, closed, lobby }` |
| POST | `/api/lobbies/:code/ready` | yes | `{ ready? }` (default `true`) | `{ lobby }` |
| PATCH | `/api/lobbies/:code` | host | `{ mode?, region? }` | `{ lobby }` |
| POST | `/api/lobbies/:code/queue` | host | | `{ lobby, match }` (`lobby` is `null` when the match starts at once) |
| DELETE | `/api/lobbies/:code/queue` | host | | `{ lobby }` (back to `open`, ready flags reset) |

Lobby rules:

- Defaults: `mode` is `solo`, `region` is the host's account region, `maxPlayers` is 100.
- A player can be in one lobby at a time. A new member cannot join once the lobby is queued.
- `POST .../queue` needs every member ready. Only the host can queue, change mode/region, or cancel the queue.
- If a member leaves a queued lobby, the whole lobby leaves the queue and returns to `open`.
- When the host leaves, the next member becomes host. The last member to leave closes the lobby.
- Lobby codes use 6 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`.

### Queue and events

| Method | Path | Auth | Body / query | Returns |
| --- | --- | --- | --- | --- |
| POST | `/api/queue` | yes | `{ mode, region? }` | `{ queued, queue, match }` |
| DELETE | `/api/queue` | yes | | `{ queued: false, queue: null }` |
| GET | `/api/queue` | yes | | `{ you, queues, totalWaiting }` |
| GET | `/api/events` | yes | `?since=<cursor>&wait=<ms>` | `{ cursor, events }` |

- `POST /api/queue` rejects players who are in a lobby. When the match starts at once, the response has `queued: false` and the new `match`; otherwise `queued: true` and `queue` (queue key, humans waiting, your position).
- `GET /api/events` is the polling channel. Each event is `{ id, type, at, data }`. Send the last `cursor` as `since` to get only new events. With `wait` (up to 25000 ms) the request is held until an event for you arrives or the wait ends.
- Event types: `lobby.created`, `lobby.updated` (`data.lobby`), `lobby.left`, `lobby.closed` (`reason`: `match_started`), `queue.joined`, `queue.updated`, `queue.left` (`reason`: `left`, `member_left`, `cancelled`), `match.started` (`data.match`), `match.finished` (`data.match`).

### Matches and stats

| Method | Path | Auth | Body | Returns |
| --- | --- | --- | --- | --- |
| GET | `/api/matches/:id` | participant | | `{ match }` |
| POST | `/api/matches/:id/results` | participant | `{ durationSeconds?, results? }` | `{ match }` |
| GET | `/api/stats/me` | yes | | `{ accountId, displayName, stats, recentMatches }` |
| GET | `/api/stats/:accountId` | no | | `{ accountId, displayName, stats }` |

Result body example (any player in the match may report once):

```json
{
  "durationSeconds": 900,
  "results": [
    { "accountId": "acc_...", "kills": 7, "placement": 1 },
    { "playerId": "bot-01", "kills": 2, "placement": 2 }
  ]
}
```

- Identify humans by `accountId` or `playerId` (the player's `id`), and bots by `playerId` (for example `bot-01`).
- `kills` is a whole number 0-500 (default 0). `placement` is 1 to the number of players. If `won` is missing, `won` is `true` only when `placement` is 1.
- `durationSeconds` is 0 to 604800; when omitted, the server uses the time since the match started.
- Every human in the match gets stats, even without a result entry (0 kills, no win). Bots do not have stats.
- The match becomes `finished` and its server slot is freed. A second report returns `409 MATCH_NOT_RUNNING`.

Stats fields: `matchesPlayed`, `wins`, `kills`, `timePlayedSeconds`. `GET /api/events` also delivers `match.finished` to the players in the match.

### Quick example (curl)

```bash
# Register (the response has a token)
curl -s -X POST http://localhost:8500/api/accounts \
  -H 'Content-Type: application/json' \
  -d '{"username":"landon","password":"password123","displayName":"Landon","region":"NA"}'

TOKEN=...   # token from the response above

# Open a lobby, read the code, have a friend join it
curl -s -X POST http://localhost:8500/api/lobbies -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"mode":"Squads","region":"EU"}'
curl -s -X POST http://localhost:8500/api/lobbies/ABC234/join -H "Authorization: Bearer $FRIEND_TOKEN"

# Ready up (both), then the host queues the lobby
curl -s -X POST http://localhost:8500/api/lobbies/ABC234/ready -H "Authorization: Bearer $TOKEN"
curl -s -X POST http://localhost:8500/api/lobbies/ABC234/queue -H "Authorization: Bearer $TOKEN"

# Or solo queue
curl -s -X POST http://localhost:8500/api/queue -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"mode":"Solo","region":"NA"}'

# Poll for updates, then read stats
curl -s "http://localhost:8500/api/events?since=0&wait=15000" -H "Authorization: Bearer $TOKEN"
curl -s http://localhost:8500/api/stats/me -H "Authorization: Bearer $TOKEN"
```

## Tests

```bash
cd server850
npm test
```

The tests use Node's built-in test runner (`node --test`). Each test starts the real server on a random port with a temporary data folder and fast password hashing. They cover accounts and sessions, persistence across restarts, lobby join/leave/ready/host transfer, the 100-player lobby limit, lobby polling and events, queues per mode and region, the wait timer, bot fill, bots off, fixed bot counts, lobby queueing, server slot reuse, results and stats.

## Project layout

```
server850/
  package.json
  README.md
  src/
    index.js        entry point: read env, start HTTP server
    app.js          wiring, routes, error handling
    config.js       defaults, env loading, mode/region helpers, build label
    store.js        JSON file store
    auth.js         scrypt password hashing, tokens
    accounts.js     accounts, sessions, stats, online count
    lobbies.js      lobby create/join/leave/ready/mode/region/queue
    matchmaking.js  queues, timers, match start, bots, server slots, results
    events.js       per-account event inbox and long-poll waiters
    status.js       status JSON
    statusPage.js   built-in HTML status page
    http.js         small router, JSON body reader, responses
    errors.js       HttpError
  test/
    helpers.js
    accounts.test.js
    lobbies.test.js
    matchmaking.test.js
    status.test.js
  data/db.json      created at runtime (not in git)
```

## Not included yet

- No game protocol for the 8.50 client. A real launcher/client needs a bridge from the 8.50 matchmaking and lobby messages to this HTTP API.
- Results are trusted from any player in the match. There is no separate game-server key or signature yet.
- No rate limiting, password reset, account deletion, or admin tools. Lobby and queue state live in memory only.
