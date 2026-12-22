import { BUILD, NOTICE } from './config.js';

/** Built-in status page. It polls GET /api/status every 3 seconds. */
export function renderStatusPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fortnite Lobby Server ${BUILD} - Fan Project</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b1020;
    --panel: #131a2e;
    --panel-2: #18213a;
    --line: #26314f;
    --text: #e8ebf5;
    --muted: #8f98b3;
    --accent: #f5c542;
    --ok: #4ade80;
    --bad: #f87171;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: radial-gradient(1200px 600px at 20% -10%, #1a2545 0%, var(--bg) 60%);
    color: var(--text);
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    min-height: 100vh;
  }
  main { max-width: 1080px; margin: 0 auto; padding: 32px 20px 48px; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; }
  .eyebrow { margin: 0 0 6px; color: var(--accent); font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 700; }
  h1 { margin: 0; font-size: 30px; letter-spacing: -0.01em; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .pill {
    display: inline-block; padding: 3px 10px; border-radius: 999px;
    background: rgba(245, 197, 66, 0.14); color: var(--accent); border: 1px solid rgba(245, 197, 66, 0.4);
    font-size: 14px; font-weight: 700;
  }
  .refresh { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); display: inline-block; }
  .dot.ok { background: var(--ok); box-shadow: 0 0 10px rgba(74, 222, 128, 0.7); }
  .dot.bad { background: var(--bad); }
  .notice {
    margin: 18px 0 22px; padding: 11px 14px; border-radius: 10px;
    background: rgba(245, 197, 66, 0.08); border: 1px solid rgba(245, 197, 66, 0.28);
    color: #f1e2b0; font-size: 13.5px;
  }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 18px; }
  .card {
    background: var(--panel); border: 1px solid var(--line); border-radius: 12px;
    padding: 14px 16px; display: flex; flex-direction: column; gap: 4px;
  }
  .label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; }
  .value { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; margin-bottom: 14px; }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px 10px; margin-bottom: 14px; }
  .grid .panel { margin-bottom: 0; }
  h2 { margin: 0 0 8px; font-size: 15px; letter-spacing: 0.02em; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th { text-align: left; color: var(--muted); font-weight: 600; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.07em; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  td { padding: 8px; border-bottom: 1px solid rgba(38, 49, 79, 0.55); }
  tr:last-child td { border-bottom: none; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: #c8d0e6; }
  td.empty { color: var(--muted); text-align: center; padding: 16px 8px; }
  tr.active td:first-child { color: var(--accent); font-weight: 600; }
  .hint { color: var(--muted); font-size: 12.5px; margin: 4px 0 8px; }
  footer { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; color: var(--muted); font-size: 12.5px; margin-top: 18px; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
</style>
</head>
<body>
<main>
  <header class="top">
    <div>
      <p class="eyebrow">Fan project &middot; Build ${BUILD} lobby &amp; matchmaking</p>
      <h1>Fortnite Lobby Server <span class="pill">${BUILD}</span></h1>
    </div>
    <div class="refresh"><span id="dot" class="dot"></span><span id="refresh-label">Connecting&hellip;</span></div>
  </header>

  <p class="notice">${NOTICE}</p>

  <section class="cards" aria-label="Server summary">
    <div class="card"><span class="label">Build</span><span class="value" id="c-build">${BUILD}</span></div>
    <div class="card"><span class="label">Online players</span><span class="value" id="c-online">&ndash;</span></div>
    <div class="card"><span class="label">Open lobbies</span><span class="value" id="c-lobbies">&ndash;</span></div>
    <div class="card"><span class="label">Players queued</span><span class="value" id="c-queued">&ndash;</span></div>
    <div class="card"><span class="label">Matches running</span><span class="value" id="c-matches">&ndash;</span></div>
    <div class="card"><span class="label">Server slots in use</span><span class="value" id="c-slots">&ndash;</span></div>
  </section>

  <section class="grid">
    <div class="panel">
      <h2>Queues</h2>
      <table>
        <thead><tr><th>Mode</th><th>Region</th><th class="num">Players waiting</th></tr></thead>
        <tbody id="t-queues"><tr><td class="empty" colspan="3">Loading&hellip;</td></tr></tbody>
      </table>
      <p class="hint" id="bot-note"></p>
    </div>
    <div class="panel">
      <h2>Matches running</h2>
      <table>
        <thead><tr><th>Match</th><th>Mode &middot; Region</th><th>Slot</th><th class="num">Players</th><th>Started</th></tr></thead>
        <tbody id="t-matches"><tr><td class="empty" colspan="5">Loading&hellip;</td></tr></tbody>
      </table>
    </div>
  </section>

  <section class="panel">
    <h2>Lobbies</h2>
    <table>
      <thead><tr><th>Mode</th><th>Region</th><th class="num">Players</th><th>Status</th><th>Age</th></tr></thead>
      <tbody id="t-lobbies"><tr><td class="empty" colspan="5">Loading&hellip;</td></tr></tbody>
    </table>
    <p class="hint">Lobby codes are private and are not shown here.</p>
  </section>

  <footer>
    <span>Fortnite Lobby Server ${BUILD} &middot; fan-made &middot; no Epic Games code or assets</span>
    <span><a href="/api/status">/api/status</a> &middot; updated <span id="updated">&ndash;</span></span>
  </footer>
</main>
<script>
(function () {
  'use strict';
  var MODE_LABEL = { solo: 'Solo', duos: 'Duos', squads: 'Squads' };
  var REGION_LABEL = { na: 'NA', eu: 'EU' };
  var STATUS_LABEL = { open: 'Open', queued: 'In queue' };

  function el(id) { return document.getElementById(id); }
  function setText(id, value) { el(id).textContent = value; }

  function cell(value, cls) {
    var td = document.createElement('td');
    if (cls) td.className = cls;
    td.textContent = value;
    return td;
  }

  function emptyRow(tbody, cols, message) {
    var tr = document.createElement('tr');
    var td = document.createElement('td');
    td.colSpan = cols;
    td.className = 'empty';
    td.textContent = message;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  function ago(iso) {
    var start = Date.parse(iso);
    if (!isFinite(start)) return '-';
    var sec = Math.max(0, Math.floor((Date.now() - start) / 1000));
    if (sec < 60) return sec + 's ago';
    if (sec < 3600) return Math.floor(sec / 60) + 'm ago';
    if (sec < 86400) return Math.floor(sec / 3600) + 'h ago';
    return Math.floor(sec / 86400) + 'd ago';
  }

  function fillQueues(queues) {
    var tbody = el('t-queues');
    tbody.textContent = '';
    Object.keys(queues).forEach(function (key) {
      var parts = key.split(':');
      var count = queues[key];
      var tr = document.createElement('tr');
      if (count > 0) tr.className = 'active';
      tr.appendChild(cell(MODE_LABEL[parts[0]] || parts[0]));
      tr.appendChild(cell(REGION_LABEL[parts[1]] || parts[1]));
      tr.appendChild(cell(String(count), 'num'));
      tbody.appendChild(tr);
    });
  }

  function fillMatches(matches) {
    var tbody = el('t-matches');
    tbody.textContent = '';
    if (matches.length === 0) {
      emptyRow(tbody, 5, 'No matches running right now.');
      return;
    }
    matches.forEach(function (m) {
      var tr = document.createElement('tr');
      tr.appendChild(cell(m.id, 'mono'));
      tr.appendChild(cell((MODE_LABEL[m.mode] || m.mode) + ' / ' + (REGION_LABEL[m.region] || m.region)));
      tr.appendChild(cell(m.serverSlot, 'mono'));
      tr.appendChild(cell(m.humanCount + ' human + ' + m.botCount + ' bot', 'num'));
      tr.appendChild(cell(ago(m.startedAt)));
      tbody.appendChild(tr);
    });
  }

  function fillLobbies(lobbies) {
    var tbody = el('t-lobbies');
    tbody.textContent = '';
    if (lobbies.length === 0) {
      emptyRow(tbody, 5, 'No open lobbies right now.');
      return;
    }
    lobbies.forEach(function (l) {
      var tr = document.createElement('tr');
      tr.appendChild(cell(MODE_LABEL[l.mode] || l.mode));
      tr.appendChild(cell(REGION_LABEL[l.region] || l.region));
      tr.appendChild(cell(l.members + ' / ' + l.maxPlayers, 'num'));
      tr.appendChild(cell(STATUS_LABEL[l.status] || l.status));
      tr.appendChild(cell(ago(l.createdAt)));
      tbody.appendChild(tr);
    });
  }

  function refresh() {
    fetch('/api/status', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (s) {
        setText('c-build', s.build);
        setText('c-online', String(s.onlinePlayers));
        setText('c-lobbies', String(s.openLobbies));
        setText('c-queued', String(s.queuedPlayers));
        setText('c-matches', String(s.matchesRunning));
        setText('c-slots', s.serverSlots.inUse + ' / ' + s.serverSlots.total);
        fillQueues(s.queues);
        fillMatches(s.matches);
        fillLobbies(s.lobbies);
        if (!s.bots.enabled) {
          setText('bot-note', 'Bots are off.');
        } else if (s.bots.count === 'fill') {
          setText('bot-note', 'Bots fill every empty slot, up to ' + s.matchCapacity + ' players per match.');
        } else {
          setText('bot-note', 'Each match adds up to ' + s.bots.count + ' bots (max ' + s.matchCapacity + ' players).');
        }
        setText('updated', new Date(s.now).toLocaleTimeString());
        el('dot').className = 'dot ok';
        setText('refresh-label', 'Live - refreshes every 3s');
      })
      .catch(function () {
        el('dot').className = 'dot bad';
        setText('refresh-label', 'Server not reachable - retrying');
      });
  }

  refresh();
  setInterval(refresh, 3000);
})();
</script>
</body>
</html>
`;
}
