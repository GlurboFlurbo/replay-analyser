/*
 * UI for the fun page: one demo in, silly counters out.
 *
 * It talks to the same worker as the main analyzer, but asks for the lightweight
 * "funOnly" mode, which parses snapshots and messages without unpacking the map
 * or collecting heat/save data.
 */
(function () {
  'use strict';

  const TICKS_PER_SECOND = 50;
  const $ = (id) => document.getElementById(id);

  const state = {
    result: null,
    emoteSortKey: 'total', // 'name', 'total' or an emote index
    emoteSortDesc: true,
    chatOpen: null, // name of the player whose messages are shown
  };
  let worker = null;
  let currentFile = null;   // the demo file, for the replay player (null when only carried data is shown)
  let currentName = null;   // its file name
  let emoteColumns = []; // [{ key, th }] so the sort arrow can be updated without rebuilding icons

  /** Formats seconds as m:ss or h:mm:ss. */
  function clock(seconds) {
    const s = Math.floor(seconds);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const mm = String(m).padStart(h ? 2 : 1, '0'), rr = String(r).padStart(2, '0');
    return h ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
  }

  /** Creates an element; text goes in via textContent, so player names can never inject HTML. */
  function el(tag, opts = {}, ...children) {
    const node = document.createElement(tag);
    if (opts.class) node.className = opts.class;
    if (opts.text !== undefined) node.textContent = opts.text;
    for (const c of children) node.append(c);
    return node;
  }

  // ===========================================================================
  //  EMOTE ICONS - EDIT THIS BLOCK
  // ===========================================================================
  // The keys are the emote names from the DDNet protocol and must not be
  // renamed - the analyzer matches them exactly. Put the URL of each icon in the
  // matching slot, for example:
  //   HEARTS: 'img/emotes/hearts.svg',
  // The image is loaded from this site (CSP allows 'self' and data: URLs).
  // Leave a slot empty ('') and the emote name is shown as text instead.
  // Use forward slashes in paths, never single backslashes (JS escape chars).
  //
  // If your icons are CSS sprites or inline SVG, edit emoteIcon() below: every
  // column also has the classes `emote-col emote-hearts` (etc.) on its <th>, and
  // every cell has `emote-hearts`, so you can target them from css/style.css.
  // ===========================================================================
  const EMOTE_ICON_URLS = {
    OOP: 'Assets/Icons/emote_01.png',
    EXCLAMATION: 'Assets/Icons/emote_02.png',
    HEARTS: 'Assets/Icons/emote_03.png',
    DROP: 'Assets/Icons/emote_04.png',
    DOTDOT: 'Assets/Icons/emote_05.png',
    MUSIC: 'Assets/Icons/emote_06.png',
    SORRY: 'Assets/Icons/emote_07.png',
    GHOST: 'Assets/Icons/emote_08.png',
    SUSHI: 'Assets/Icons/emote_09.png',
    SPLATTEE: 'Assets/Icons/emote_10.png',
    DEVILTEE: 'Assets/Icons/emote_11.png',
    ZOMG: 'Assets/Icons/emote_12.png',
    ZZZ: 'Assets/Icons/emote_13.png',
    WTF: 'Assets/Icons/emote_14.png',
    EYES: 'Assets/Icons/emote_15.png',
    QUESTION: 'Assets/Icons/emote_16.png',
  };

  // Optional pretty names, used only for tooltips and as the text fallback when
  // an icon slot is empty. Keys must still be the protocol names above.
  const EMOTE_LABELS = {
    SUSHI: 'ANNOYED',
    SPLATTEE: 'FURIOUS',
    DEVILTEE: 'DEVIL',
    ZOMG: 'FUCK',
    EYES: 'HAPPY',
  };

  /** The display name for an emote: the override if there is one, else the protocol name. */
  function emoteLabel(name) {
    return EMOTE_LABELS[name] || name;
  }

  /** Builds one emote column header; replace the body if you need custom markup. */
  function emoteIcon(name) {
    const span = el('span', { class: 'emote-icon emote-' + name.toLowerCase() });
    span.setAttribute('aria-hidden', 'true');
    const url = EMOTE_ICON_URLS[name];
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      span.append(img);
    } else {
      span.textContent = emoteLabel(name);
    }
    return span;
  }
  // ===========================================================================
  //  end of emote icon block
  // ===========================================================================

  function showError(message) {
    $('progress').hidden = true;
    const box = $('error');
    box.textContent = message;
    box.hidden = false;
  }

  /**
   * The analyzer stores the fun data of the last demo it analysed for this tab
   * (sessionStorage survives the navigation). Reusing it means moving from the
   * statistics to the fun page does not ask for the same file again.
   */
  function readCarriedFun() {
    try {
      const raw = sessionStorage.getItem('dda:lastFun');
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.header || !data.fun || !data.fun.jumps || !data.fun.emotes) return null;
      return data;
    } catch (e) {
      return null;
    }
  }

  /** Keeps this demo's fun data for the tab, so coming back to this page shows it again. */
  const FUN_CACHE_KEY = 'dda:lastFun';
  function rememberFun(result, name) {
    try {
      sessionStorage.setItem(FUN_CACHE_KEY, JSON.stringify({ name, header: result.header, fun: result.fun }));
    } catch (e) {
      // Private mode or a full quota: the page then simply asks for the file.
    }
  }

  function showCarriedNote(data) {
    const note = $('carry-note');
    note.textContent = `Showing ${data.name || data.header.mapName}, the demo you just analysed. ` +
      'Drop another .demo file to replace it.';
    note.hidden = false;
  }

  async function handleFile(file) {
    $('error').hidden = true;
    $('results').hidden = true;
    $('carry-note').hidden = true;
    if (!file) return;
    if (!/\.demo$/i.test(file.name)) return showError('Please choose a .demo file.');
    if (file.size > 500 * 1024 * 1024) return showError('That file is larger than 500 MB.');

    if (worker) worker.terminate();
    // This is now the tab's current demo: drop the statistics page's older one
    // and hand it this file, so going back there shows the same demo.
    try { sessionStorage.removeItem(FUN_CACHE_KEY); } catch (e) { /* ignore */ }
    if (globalThis.DDA && DDA.DemoCache) DDA.DemoCache.savePending(file);
    $('progress').hidden = false;
    $('progress-label').textContent = `Analysing ${file.name} …`;
    $('progress-bar').style.width = '0%';

    let buffer;
    try { buffer = await file.arrayBuffer(); } catch (e) { return showError('Could not read the file.'); }

    worker = new Worker('js/worker.js?v=20261204a');
    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        $('progress-bar').style.width = (msg.fraction * 100).toFixed(0) + '%';
      } else if (msg.type === 'done') {
        worker.terminate();
        worker = null;
        state.result = msg;
        $('progress').hidden = true;
        render();
        rememberFun(msg, file.name);
        currentFile = file;
        currentName = file.name;
      } else if (msg.type === 'error') {
        worker.terminate();
        worker = null;
        showError(msg.message);
      }
    };
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      showError('The analysis failed unexpectedly.');
    };
    worker.postMessage({ buffer, funOnly: true }, [buffer]);
  }

  function render() {
    const result = state.result;
    const jumps = result.fun.jumps;
    const emotes = result.fun.emotes;
    const header = result.header;
    $('results').hidden = false;

    const totalJumps = jumps.players.reduce((n, p) => n + p.double, 0);
    const playerCount = new Set([
      ...jumps.players.map((p) => p.name),
      ...emotes.players.map((p) => p.name),
    ]).size;
    const cards = [
      ['Map', header.mapName],
      ['Recorded', header.timestamp.replace('_', ' ').replace(/-(\d\d)-(\d\d)$/, ':$1:$2')],
      ['Analysed length', clock((jumps.lastTick - jumps.firstTick) / TICKS_PER_SECOND)],
      ['Players', String(playerCount)],
      ['Double jumps', String(totalJumps)],
      ['Emotes', String(emotes.total)],
      ['Chat messages', result.fun.chat ? String(result.fun.chat.total) : '–'],
      ['A/D presses', result.fun.moves
        ? String(result.fun.moves.players.reduce((n, p) => n + p.left + p.right, 0)) : '–'],
    ];
    $('summary').replaceChildren(...cards.map(([label, value]) =>
      el('div', { class: 'card' }, el('span', { class: 'label', text: label }), el('span', { class: 'value', text: value }))));

    renderJumps(jumps, totalJumps);
    renderEmotes(emotes);
    state.chatOpen = null;
    renderChat();
    renderMoves(result.fun.moves);
    renderAleds(result.fun.aleds);
  }

  // ---------- Aleds ------------------------------------------------------------------------

  function renderAleds(data) {
    const body = $('aleds-body');
    const note = $('aleds-note');
    $('aleds-replay-error').hidden = true;
    if (!data) {
      $('aleds-wrap').hidden = true;
      note.hidden = false;
      note.textContent = OLD_DATA_NOTE;
      body.replaceChildren();
      return;
    }
    if (!data.available) {
      $('aleds-wrap').hidden = true;
      note.hidden = false;
      note.textContent = 'Aleds need the map that is stored inside the demo, and this demo has none ' +
        'that could be read.';
      body.replaceChildren();
      return;
    }
    if (!data.aleds.length) {
      $('aleds-wrap').hidden = true;
      note.hidden = false;
      note.textContent = 'No Aleds in this recording.';
      body.replaceChildren();
      return;
    }
    $('aleds-wrap').hidden = false;
    note.hidden = true;

    const first = state.result.fun.jumps.firstTick;
    body.replaceChildren(...data.aleds.map((a, i) => {
      const seek = Math.max(first, a.tick - 100); // two seconds of run-up, like the fail list
      const watch = el('button', { class: 'replay-btn', type: 'button', text: '▶' });
      watch.title = 'Watch this Aled in the full client';
      watch.setAttribute('aria-label', `Watch the Aled by ${a.savior} on ${a.victim}`);
      watch.addEventListener('click', () => openReplay(seek));
      return el('tr', {},
        el('td', { class: 'num rank', text: String(i + 1) }),
        el('td', { text: clock(Math.max(0, a.tick - first) / TICKS_PER_SECOND) }),
        el('td', { text: a.savior }),
        el('td', { text: a.victim }),
        el('td', { class: 'replay-cell' }, watch));
    }));
  }

  // ---------- replay player ----------------------------------------------------------------
  //
  // A lighter copy of the statistics page's player: the real DDNet client in an
  // iframe over this page, created on the first ▶ (the client is ~51 MB). It says
  // "hello" when it is ready and we answer with the demo and the tick to jump to.

  const REPLAY_URL = new URL('client/replay.html?v=20261029h', location.href).href;
  const replay = { frame: null, ready: false, demo: null, pendingSeek: null, sending: false };

  function replayError(message) {
    const box = $('aleds-replay-error');
    box.textContent = message;
    box.hidden = false;
  }

  /** The demo file: the one dropped here, or the one the statistics page kept for this tab. */
  async function demoFile() {
    if (currentFile) return currentFile;
    if (!(globalThis.DDA && DDA.DemoCache)) return null;
    const record = await DDA.DemoCache.load();
    if (!record || !record.file) return null;
    const carriedName = state.result && state.result.carriedName;
    if (carriedName && record.name !== carriedName) return null;
    currentFile = record.file;
    currentName = record.name;
    return currentFile;
  }

  async function sendDemo(seekTick) {
    if (!replay.frame || replay.sending) return;
    const win = replay.frame.contentWindow;
    replay.sending = true;
    let buffer;
    try {
      const file = await demoFile();
      if (!file) throw new Error('no file');
      buffer = await file.arrayBuffer();
    } catch (error) {
      replay.sending = false;
      closeReplay();
      replayError('The demo file is no longer available. Drop it again to use the replay.');
      return;
    }
    replay.sending = false;
    if (!replay.frame || replay.frame.contentWindow !== win) return;
    win.postMessage({ type: 'demo', name: currentName, buffer, seekTick: seekTick ?? null },
      location.origin, [buffer]);
    replay.demo = currentName;
  }

  async function openReplay(tick) {
    $('aleds-replay-error').hidden = true;
    const file = await demoFile();
    if (!file) {
      replayError('The demo file is no longer available. Drop it again to use the replay.');
      return;
    }
    $('replay-overlay').hidden = false;
    document.body.classList.add('replay-open');
    replay.pendingSeek = tick;
    if (!replay.frame) {
      const frame = document.createElement('iframe');
      frame.title = 'DDNet replay';
      frame.allow = 'fullscreen';
      frame.src = REPLAY_URL;
      $('replay-stage').append(frame);
      replay.frame = frame;
      replay.ready = false;
      replay.demo = null;
      return; // its "hello" hands over the demo
    }
    if (!replay.ready) return;
    const win = replay.frame.contentWindow;
    if (replay.demo === currentName) {
      win.postMessage({ type: 'seekTick', tick }, location.origin);
      win.postMessage({ type: 'play' }, location.origin);
    } else {
      sendDemo(tick);
    }
    win.focus();
  }

  function closeReplay() {
    $('replay-overlay').hidden = true;
    document.body.classList.remove('replay-open');
    if (replay.frame && replay.ready) {
      replay.frame.contentWindow.postMessage({ type: 'pause' }, location.origin);
    }
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin) return;
    if (!replay.frame || event.source !== replay.frame.contentWindow) return;
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'hello') {
      replay.ready = true;
      sendDemo(replay.pendingSeek);
    } else if (message.type === 'playing') {
      replay.pendingSeek = null;
    } else if (message.type === 'close') {
      closeReplay();
    } else if (message.type === 'error') {
      const box = $('replay-error');
      box.textContent = String(message.message || 'The replay player failed.');
      box.hidden = false;
    }
  });

  /** Shown when the data came from an analysis made before a stat existed. */
  const OLD_DATA_NOTE = 'This demo was analysed before this stat existed. Drop the .demo file ' +
    'again to see it.';

  // ---------- A/D presses ------------------------------------------------------------------

  function renderMoves(moves) {
    const body = $('moves-body');
    const note = $('moves-note');
    if (!moves) {
      $('moves-wrap').hidden = true;
      note.hidden = false;
      note.textContent = OLD_DATA_NOTE;
      body.replaceChildren();
      return;
    }
    $('moves-wrap').hidden = false;
    note.hidden = true;

    const players = moves.players;
    if (!players.length) {
      const td = el('td', { text: 'No players with a character were found.' });
      td.colSpan = 6;
      body.replaceChildren(el('tr', {}, td));
      return;
    }

    const best = players[0].left + players[0].right || 1;
    body.replaceChildren(...players.map((p, i) => {
      const total = p.left + p.right;
      const fill = el('div', { class: 'fill' });
      fill.style.width = (100 * total) / best + '%';
      const cell = el('td', { class: 'num bar-cell moves-cell' }, fill, el('span', { text: String(total) }));
      const alive = p.aliveTicks / TICKS_PER_SECOND;
      cell.title = `${p.left} × A and ${p.right} × D in ${clock(alive)} alive`;
      const perMin = alive >= 1 ? ((total * 60) / alive).toFixed(1) : '–';
      const rateCell = el('td', { class: 'num', text: perMin });
      rateCell.title = 'Presses per minute of being alive (not frozen) and in view';
      return el('tr', {},
        el('td', { class: 'num rank', text: String(i + 1) }),
        el('td', { text: p.name }),
        cell,
        el('td', { class: 'num', text: String(p.left) }),
        el('td', { class: 'num', text: String(p.right) }),
        rateCell);
    }));
  }

  // ---------- chatter ----------------------------------------------------------------------

  /** Chatting players first, then everyone else seen in the demo with 0 messages. */
  function chatRows(chat, jumps) {
    const rows = chat.players.map((p) => ({ name: p.name, messages: p.messages }));
    const seen = new Set(rows.map((r) => r.name));
    for (const p of jumps.players) {
      if (!seen.has(p.name)) rows.push({ name: p.name, messages: [] });
    }
    return rows;
  }

  function renderChat() {
    const result = state.result;
    const chat = result.fun.chat;
    const body = $('chat-body');
    const note = $('chat-note');
    if (!chat) {
      $('chat-wrap').hidden = true;
      note.hidden = false;
      note.textContent = OLD_DATA_NOTE;
      body.replaceChildren();
      return;
    }
    $('chat-wrap').hidden = false;
    if (!chat.total) {
      note.hidden = false;
      note.textContent = chat.unresolved
        ? `No chat message could be matched to a player (${chat.unresolved} came from an unknown client id).`
        : 'Nobody wrote in the chat in this recording.';
    } else if (chat.unresolved) {
      note.hidden = false;
      note.textContent = `${chat.unresolved} message${chat.unresolved === 1 ? '' : 's'} could not be ` +
        'matched to a player name and are not shown.';
    } else {
      note.hidden = true;
    }

    const rows = chatRows(chat, result.fun.jumps);
    if (!rows.length) {
      body.replaceChildren();
      return;
    }
    const best = rows[0].messages.length || 1;
    const out = [];
    rows.forEach((r, i) => {
      const count = r.messages.length;
      const fill = el('div', { class: 'fill' });
      fill.style.width = (100 * count) / best + '%';
      const tr = el('tr', {},
        el('td', { class: 'num rank', text: String(i + 1) }),
        el('td', { class: 'player', text: r.name }),
        el('td', { class: 'num bar-cell chat-cell' }, fill, el('span', { text: String(count) })),
        el('td', { class: 'num', text: chat.total ? Math.round((100 * count) / chat.total) + '%' : '0%' }));
      if (!count) {
        tr.className = 'quiet';
        out.push(tr);
        return;
      }
      const open = state.chatOpen === r.name;
      tr.className = 'chat-row' + (open ? ' open' : '');
      tr.dataset.name = r.name;
      tr.tabIndex = 0;
      tr.setAttribute('aria-expanded', String(open));
      tr.title = open ? 'Hide the messages' : 'Show the messages';
      out.push(tr);
      if (open) out.push(chatDetail(r, chat.firstTick));
    });
    body.replaceChildren(...out);
  }

  const CHAT_KIND_LABEL = { team: 'team', whisper: 'whisper' };

  /** The row under a player that lists their messages with the demo time they were sent. */
  function chatDetail(row, firstTick) {
    const items = row.messages.map(([tick, kind, text, to]) => {
      let label = CHAT_KIND_LABEL[kind] || '';
      if (kind === 'whisper' && to) label = '→ ' + to;
      const kindSpan = el('span', { class: 'chat-kind', text: label });
      if (kind === 'whisper') kindSpan.title = to ? `Whisper to ${to}` : 'Whisper';
      else if (kind === 'team') kindSpan.title = 'Team chat';
      return el('li', {},
        el('span', { class: 'chat-time', text: clock(Math.max(0, tick - firstTick) / TICKS_PER_SECOND) }),
        kindSpan,
        el('span', { class: 'chat-text', text: text }));
    });
    const td = el('td', {}, el('ol', { class: 'chat-log' }, ...items));
    td.colSpan = 4;
    return el('tr', { class: 'chat-detail' }, td);
  }

  function toggleChat(name) {
    state.chatOpen = state.chatOpen === name ? null : name;
    renderChat();
    const row = [...$('chat-body').querySelectorAll('tr.chat-row')].find((tr) => tr.dataset.name === name);
    if (row) row.focus({ preventScroll: true });
  }

  function renderJumps(jumps, total) {
    const body = $('jumps-body');
    if (!jumps.available) {
      $('jumps-wrap').hidden = true;
      const note = $('jumps-unavailable');
      note.hidden = false;
      note.textContent = 'This demo does not report jump counts. Its server or client version ' +
        'predates the jump display data (m_JumpedTotal).';
      body.replaceChildren();
      return;
    }
    $('jumps-wrap').hidden = false;
    $('jumps-unavailable').hidden = true;

    if (!jumps.players.length) {
      const td = el('td', { text: 'No players with a character were found.' });
      td.colSpan = 5;
      body.replaceChildren(el('tr', {}, td));
      return;
    }

    const best = jumps.players[0].double || 1;
    body.replaceChildren(...jumps.players.map((p, i) => {
      const fill = el('div', { class: 'fill' });
      fill.style.width = (100 * p.double) / best + '%';
      const cell = el('td', { class: 'num bar-cell jumps-cell' }, fill, el('span', { text: String(p.double) }));
      cell.title = `${p.double} air ${p.double === 1 ? 'jump' : 'jumps'} in ` +
        `${clock((p.last - p.first) / TICKS_PER_SECOND)} visible`;
      const rateCell = el('td', { class: 'num', text: rate(p).toFixed(1) });
      rateCell.title = 'Air jumps per 10 minutes of being visible';
      return el('tr', {},
        el('td', { class: 'num', text: String(i + 1) }),
        el('td', { text: p.name }),
        cell,
        rateCell,
        el('td', { class: 'num', text: total ? Math.round((100 * p.double) / total) + '%' : '0%' }));
    }));
  }

  /** Air jumps per 10 minutes of being visible in the recording. */
  function rate(p) {
    const seconds = Math.max(1, (p.last - p.first) / TICKS_PER_SECOND);
    return (p.double * 600) / seconds;
  }

  // ---------- emote table ----------------------------------------------------------------

  function renderEmotes(emotes) {
    buildEmoteHeader(emotes.types);

    const wrap = $('emotes-wrap');
    const note = $('emotes-note');
    const body = $('emotes-body');
    const foot = $('emotes-foot');

    if (!emotes.total) {
      wrap.hidden = true;
      body.replaceChildren();
      foot.replaceChildren();
      note.hidden = false;
      note.textContent = emotes.unresolved
        ? `No emote could be matched to a player (${emotes.unresolved} message` +
          `${emotes.unresolved === 1 ? '' : 's'} came from an unknown client id).`
        : 'No emote bubbles were used in this recording.';
      return;
    }

    wrap.hidden = false;
    if (emotes.unresolved) {
      note.hidden = false;
      note.textContent = `${emotes.unresolved} emote message${emotes.unresolved === 1 ? '' : 's'} ` +
        'could not be matched to a player name and are not shown.';
    } else {
      note.hidden = true;
    }
    renderEmoteRows();
  }

  /** One header cell per emote, built once per demo so icons are not reloaded on every sort. */
  function buildEmoteHeader(types) {
    const row = $('emotes-head');
    const cells = [];
    emoteColumns = [];

    const rank = el('th', { class: 'num rank', text: '#' });
    rank.scope = 'col';
    rank.title = 'Place in the current sort';
    cells.push(rank);

    const player = el('th', { class: 'sortable', text: 'Player' });
    player.dataset.sort = 'name';
    player.scope = 'col';
    cells.push(player);
    emoteColumns.push({ key: 'name', th: player });

    types.forEach((name, index) => {
      const th = el('th', { class: 'emote-col sortable emote-' + name.toLowerCase() });
      th.dataset.sort = String(index);
      th.dataset.emote = name;
      th.scope = 'col';
      th.title = emoteLabel(name);
      th.setAttribute('aria-label', emoteLabel(name));
      th.append(emoteIcon(name));
      cells.push(th);
      emoteColumns.push({ key: index, th });
    });

    const total = el('th', { class: 'num sortable', text: 'Total' });
    total.dataset.sort = 'total';
    total.scope = 'col';
    cells.push(total);
    emoteColumns.push({ key: 'total', th: total });

    row.replaceChildren(...cells);
    updateEmoteSortMarks();
  }

  function updateEmoteSortMarks() {
    for (const column of emoteColumns) {
      const active = column.key === state.emoteSortKey;
      column.th.classList.toggle('sorted', active);
      column.th.classList.toggle('asc', active && !state.emoteSortDesc);
    }
  }

  /**
   * One row per player. The jump collector already knows every player that had a
   * character, so players who never emoted still appear with a row of zeros;
   * emoting players the jump collector missed are appended rather than lost.
   */
  function emoteRows(emotes, jumps) {
    const byName = new Map(emotes.players.map((p) => [p.name, p]));
    const rows = jumps.players.map((p) => {
      const e = byName.get(p.name);
      if (e) byName.delete(p.name);
      return { name: p.name, counts: e ? e.counts : null, total: e ? e.total : 0 };
    });
    for (const e of byName.values()) {
      rows.push({ name: e.name, counts: e.counts, total: e.total });
    }
    return rows;
  }

  function sortedEmoteRows(rows) {
    const key = state.emoteSortKey;
    if (key === 'name') {
      return rows.slice().sort((a, b) =>
        (state.emoteSortDesc ? -1 : 1) * a.name.localeCompare(b.name));
    }
    return rows.slice().sort((a, b) => {
      const av = key === 'total' ? a.total : (a.counts ? a.counts[key] : 0);
      const bv = key === 'total' ? b.total : (b.counts ? b.counts[key] : 0);
      return (state.emoteSortDesc ? 1 : -1) * (bv - av) || a.name.localeCompare(b.name);
    });
  }

  function renderEmoteRows() {
    const result = state.result;
    if (!result) return;
    const emotes = result.fun.emotes;
    const types = emotes.types;
    const rows = sortedEmoteRows(emoteRows(emotes, result.fun.jumps));

    const totals = new Array(types.length).fill(0);
    let grand = 0;
    for (const r of rows) {
      grand += r.total;
      for (let i = 0; i < types.length; i++) totals[i] += r.counts ? r.counts[i] : 0;
    }

    const body = $('emotes-body');
    body.replaceChildren(...rows.map((r, place) => {
      const cells = [el('td', { class: 'num rank', text: String(place + 1) }), el('td', { class: 'player', text: r.name })];
      types.forEach((name, i) => {
        const count = r.counts ? r.counts[i] : 0;
        const td = el('td', {
          class: 'emote-col emote-' + name.toLowerCase() + (count ? '' : ' zero'),
          text: String(count),
        });
        td.dataset.emote = name;
        if (count) td.title = `${r.name} used ${emoteLabel(name)} ${count} time${count === 1 ? '' : 's'}`;
        cells.push(td);
      });
      cells.push(el('td', { class: 'num', text: String(r.total) }));
      return el('tr', {}, ...cells);
    }));

    const footCells = [el('td', { class: 'rank' }), el('td', { class: 'player', text: 'All players' })];
    types.forEach((name, i) => {
      const td = el('td', { class: 'emote-col emote-' + name.toLowerCase(), text: String(totals[i]) });
      td.dataset.emote = name;
      footCells.push(td);
    });
    footCells.push(el('td', { class: 'num', text: String(grand) }));
    $('emotes-foot').replaceChildren(el('tr', {}, ...footCells));

    updateEmoteSortMarks();
  }

  // ---------- wiring ----------------------------------------------------------------------

  const zone = $('drop-zone'), input = $('file-input');
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => handleFile(input.files[0]));
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.remove('dragging'); }));
  zone.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));

  $('emotes-head').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-sort]');
    if (!th || !state.result) return;
    const raw = th.dataset.sort;
    const key = raw === 'name' ? 'name' : raw === 'total' ? 'total' : Number(raw);
    if (state.emoteSortKey === key) {
      state.emoteSortDesc = !state.emoteSortDesc;
    } else {
      state.emoteSortKey = key;
      state.emoteSortDesc = key !== 'name'; // counts start with the biggest, names A-Z
    }
    renderEmoteRows();
  });

  $('chat-body').addEventListener('click', (e) => {
    const tr = e.target.closest('tr.chat-row');
    if (tr && state.result) toggleChat(tr.dataset.name);
  });
  $('chat-body').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tr = e.target.closest('tr.chat-row');
    if (!tr || !state.result) return;
    e.preventDefault();
    toggleChat(tr.dataset.name);
  });

  // Coming from the analyzer? Its last demo is already analysed and stored.
  const carried = readCarriedFun();
  if (carried) {
    carried.carriedName = carried.name;
    state.result = carried;
    render();
    showCarriedNote(carried);
  }
})();
