# Fortnite 8.50 Fan Server and Launcher

This repo holds two pieces that work together for a fan-made Fortnite build 8.50 server project:

| Where | What it is |
| --- | --- |
| `server850/` | The lobby and matchmaking server. Plain Node.js with no npm dependencies. It owns accounts, sessions, lobbies, queues, bot-filled matches, player stats and a small web status page. Full details are in [server850/README.md](server850/README.md). |
| Repo root (`src/`, `test/`, `package.json`) | The Windows desktop launcher. Electron with plain HTML, CSS and JavaScript. Sign in, see the server, press Play. |

> Fan project. Not made by, endorsed by, or connected to Epic Games. This project ships no Epic Games code, art or game files. You must supply your own Fortnite 8.50 game files.

## Run on Windows

You need Windows 10 or 11, your own Fortnite 8.50 game folder, and the launcher. You do not need Node.js or any terminal when you use the .exe.

1. **Download the launcher.** Get `Fortnite850Launcher.exe` from the [v0.1.0 release](https://github.com/Harrystud11/fortnite-850-fan-server/releases/tag/v0.1.0) (or from the run artifacts of the **Build Windows launcher** workflow). Double-click the file.
2. **Wait for the server.** The launcher starts its own lobby server on <http://localhost:8500> when nothing answers there. The top bar shows **Server starting...** until the server is ready. If the server is already running, the launcher uses it and starts no second copy.
3. **Sign in and play.** Open **Settings** and choose the folder that contains `FortniteGame`. Then create an account or sign in and press **Play**.

When you close the launcher, it stops the server it started. Do not start a server by hand first unless you want to run it yourself; in that case the launcher uses the server that is already running.

Server data from the .exe goes to `%APPDATA%\fortnite-850-fan-launcher\server-data\db.json`. The launcher keeps its settings and session token in `%APPDATA%\fortnite-850-fan-launcher\config.json`.

### Run from the repo (development)

You need Node.js 18 or newer.

1. `npm install` in this folder.
2. `npm start`. The launcher starts `server850/` itself with its own Node.js. To use a different server folder in development, set **Lobby server folder** in Settings; leave it empty to use `server850` next to the app.
3. Server data in development is in `%APPDATA%\fortnite-850-fan-launcher\server-data\db.json`. To run the server by hand instead, use `cd server850` and `npm start`; its data is then in `server850/data/db.json`.

## Launcher

- **Settings**: server address (default `http://localhost:8500`), development-only lobby server folder, and game folder, with a folder picker. Changing the server address signs you out.
- **Lobby server**: on start the launcher checks the server address. If a server answers, it uses that one. If the address is local and nothing answers, it starts the bundled server with the port from the address and a data folder in the launcher's user data folder. It stops that server when the launcher closes. Errors show a message and a Retry button.
- **Sign in / Create account**: create account has optional display name and region (NA or EU) fields. The session token is kept between launches.
- **Sign out**: tells the server (`DELETE /api/sessions`), then clears the local token even if the server is offline.
- **Home**: build, online players, open lobbies, running matches and queue sizes, refreshed every 5 seconds.
- **Play**: checks the game folder and the server, then starts `FortniteClient-Win64-Shipping.exe` with no arguments. It looks in these places inside the chosen folder:
  1. `FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe`
  2. `Binaries\Win64\FortniteClient-Win64-Shipping.exe`
  3. `FortniteClient-Win64-Shipping.exe`
- **Offline server**: a plain message with a Retry button. The saved session is kept.

### API used by the launcher

The launcher calls the server over plain HTTP from the Electron main process (the server has no CORS headers). The routes are in `src/api.js`:

| Action | Method and route |
| --- | --- |
| Create account | `POST /api/accounts` |
| Sign in | `POST /api/sessions` |
| Sign out | `DELETE /api/sessions` |
| Restore session | `GET /api/me` |
| Change region (client method, not used by the screens yet) | `PATCH /api/me` |
| Server status | `GET /api/status` |

The launcher never fetches `GET /`, which is the HTML status page only. Errors come back as `{ "error": { "code", "message" } }` and the app shows `error.message`. `UNAUTHORIZED` clears the saved session and asks the user to sign in again.

### Build the Windows .exe

The launcher uses electron-builder with the **portable** target. The result is one file, `dist\Fortnite850Launcher.exe`, that needs no install. `server850/` (source, `package.json`, `README.md`; no data or tests) is packed as an extra resource inside the exe.

Run `npm run dist:win` on Windows. On GitHub, the workflow `.github/workflows/build-windows.yml` runs on `windows-latest` on every push to `main` and on manual runs. It runs `npm ci`, runs both test suites, builds the exe, uploads it as the artifact `Fortnite850Launcher-windows`, and attaches it to the release tagged `v0.1.0`.

## Tests

Server tests:

```bat
cd server850
node --test
```

Launcher tests (config save/load and the API client):

```bat
npm test
```

Both use Node's built-in test runner.

## Project layout

```
README.md              this file
package.json           launcher app and scripts
src/                   launcher: main process, config, API client, game check, window files
test/                  launcher tests
server850/             lobby and matchmaking server (see server850/README.md)
  src/                 server source
  test/                server tests
  data/db.json         created at runtime (not in git)
```
