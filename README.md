# Fortnite 8.50 Fan Server and Launcher

This repo holds two pieces that work together for a fan-made Fortnite build 8.50 server project:

| Where | What it is |
| --- | --- |
| `server850/` | The lobby and matchmaking server. Plain Node.js with no npm dependencies. It owns accounts, sessions, lobbies, queues, bot-filled matches, player stats and a small web status page. Full details are in [server850/README.md](server850/README.md). |
| Repo root (`src/`, `test/`, `package.json`) | The Windows desktop launcher. Electron with plain HTML, CSS and JavaScript. Sign in, see the server, press Play. |

> Fan project. Not made by, endorsed by, or connected to Epic Games. This project ships no Epic Games code, art or game files. You must supply your own Fortnite 8.50 game files.

## Run on Windows

You need Windows 10 or 11, Node.js 18 or newer, your own Fortnite 8.50 game folder, and the server and launcher in the same folder (this repo).

1. **Start the server first.** Open a terminal in this folder:

   ```bat
   cd server850
   npm start
   ```

   The server listens on <http://localhost:8500>. Leave this terminal open. You can open <http://localhost:8500/> in a browser to see the status page.

2. **Start the launcher.** Open a second terminal in this folder:

   ```bat
   npm install
   npm start
   ```

   Leave the server address as the default (`http://localhost:8500`).

3. **Sign in and play.** In the launcher, open **Settings** and choose the folder that contains `FortniteGame`. Then create an account or sign in and press **Play**.

The server keeps its data in `server850/data/db.json`. It creates that folder on first start. The launcher keeps its settings and session token in `%APPDATA%\fortnite-850-fan-launcher\config.json`.

## Launcher

- **Settings**: server address (default `http://localhost:8500`) and game folder, with a folder picker. Changing the server address signs you out.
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

### Package the launcher as a Windows .exe (optional)

The easiest way is Electron Packager. Run this on Windows from this folder:

```bat
npx @electron/packager . Fortnite850Launcher --platform=win32 --arch=x64 --out=dist --overwrite --ignore="^/dist" --ignore="^/test" --ignore="^/server850"
```

The result is `dist\Fortnite850Launcher-win32-x64\Fortnite850Launcher.exe`. Copy the whole folder, not only the `.exe`. For a single installer file, use a tool such as Electron Forge or electron-builder with an NSIS target.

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
