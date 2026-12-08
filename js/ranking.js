/*
 * UI for the ranking page: one demo in, a tier per player out.
 *
 * Step 1 asks the uploader to mark the map's hard and do-or-die parts on
 * the map (6 x 6 tile areas, like the heatmap), because the demo cannot tell a
 * harmless fail from a run-ending one. Marks are kept per map in localStorage,
 * so a map is marked once. Step 2 shows the tiers from js/rank-engine.js,
 * re-ranked on every mark, each with the moments that decided it.
 */
(function () {
  'use strict';

  const TPS = 50;
  const AREA = DDA.Rank.AREA;
  const WORKER_URL = 'js/worker.js?v=20261204a';
  const $ = (id) => document.getElementById(id);

  const state = {
    result: null,     // the worker's rankOnly result
    groups: [],       // [{ team, names }]
    group: 0,         // index into groups
    marks: new Map(), // areaKey -> 1 (Hard part) | 2 (Do-or-die)
    mapKey: null,     // localStorage key for this map's marks
    brush: 1,
    spots: [],        // fails to draw on the map (DDA.Rank.failSpots)
    ranking: null,
  };
  let worker = null;
  let currentFile = null, currentName = null;

  // ---------- small helpers ----------------------------------------------------------------

  function el(tag, opts = {}, ...children) {
    const node = document.createElement(tag);
    if (opts.class) node.className = opts.class;
    if (opts.text !== undefined) node.textContent = opts.text;
    if (opts.title) node.title = opts.title;
    for (const c of children) if (c !== null && c !== undefined) node.append(c);
    return node;
  }

  const clockOf = (tick) => DDA.Rank.clock(tick - state.result.firstTick);

  function showError(message) {
    $('progress').hidden = true;
    const box = $('error');
    box.textContent = message;
    box.hidden = false;
  }

  const PLAYER_COLORS = ['#7fc6dc', '#ffb347', '#b39ddb', '#81c784', '#f48fb1', '#fff176', '#4dd0e1', '#e57373'];
  const colorOf = (name) => {
    const names = state.groups[state.group] ? state.groups[state.group].names : [];
    const i = Math.max(0, names.indexOf(name));
    return PLAYER_COLORS[i % PLAYER_COLORS.length];
  };

  // ---------- loading ----------------------------------------------------------------------

  async function handleFile(file, fromCache) {
    $('error').hidden = true;
    if (!fromCache) $('carry-note').hidden = true;
    if (!file) return;
    if (!/\.demo$/i.test(file.name)) return showError('Please choose a .demo file.');
    if (file.size > 500 * 1024 * 1024) return showError('That file is larger than 500 MB.');
    if (worker) worker.terminate();
    // This is now the tab's demo: the statistics and fun pages pick it up too.
    if (!fromCache && DDA.DemoCache) {
      try { sessionStorage.removeItem('dda:lastFun'); } catch (e) { /* ignore */ }
      DDA.DemoCache.savePending(file);
    }
    $('progress').hidden = false;
    $('progress-label').textContent = `Analysing ${file.name} …`;
    $('progress-bar').style.width = '0%';

    let buffer;
    try { buffer = await file.arrayBuffer(); } catch (e) { return showError('Could not read the file.'); }

    worker = new Worker(WORKER_URL);
    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        $('progress-bar').style.width = (msg.fraction * 100).toFixed(0) + '%';
      } else if (msg.type === 'done') {
        worker.terminate();
        worker = null;
        $('progress').hidden = true;
        currentFile = file;
        currentName = file.name;
        load(msg);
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
    worker.postMessage({ buffer, rankOnly: true }, [buffer]);
  }

  function load(result) {
    state.result = result;
    state.groups = DDA.Rank.teamGroups(result);
    state.group = 0;
    $('results').hidden = false;
    if (!result.map) {
      showError('This demo carries no readable map (' + (result.mapError || 'unknown reason') +
        '), so parts cannot be marked. The ranking below uses no marks.');
    }
    state.mapKey = 'dda:rankMarks:' + result.header.mapName + '|' + result.header.mapSize;
    state.marks = readMarks();
    renderSummary();
    renderTeamTabs();
    view.fitted = false;
    view.design = null;
    loadDesign();
    refresh();
  }

  // ---------- marks, kept per map ----------------------------------------------------------

  function readMarks() {
    try {
      const raw = localStorage.getItem(state.mapKey);
      if (!raw) return new Map();
      const data = JSON.parse(raw);
      return new Map((data.marks || []).filter((m) => Array.isArray(m) && (m[1] === 1 || m[1] === 2)));
    } catch (e) {
      return new Map();
    }
  }

  function saveMarks() {
    try {
      if (state.marks.size) {
        localStorage.setItem(state.mapKey, JSON.stringify({ marks: [...state.marks], savedAt: Date.now() }));
      } else {
        localStorage.removeItem(state.mapKey);
      }
    } catch (e) { /* storage blocked: the marks just last for this visit */ }
  }

  // ---------- recompute --------------------------------------------------------------------

  let rankTimer = 0;
  function refresh() {
    const grp = state.groups[state.group];
    const names = grp ? grp.names : [];
    const width = state.result.map ? state.result.map.width : 1;
    state.spots = DDA.Rank.failSpots(state.result, names, width);
    state.ranking = names.length >= 2
      ? DDA.Rank.rank(state.result, { names, marks: state.marks, mapWidth: width })
      : null;
    renderRanking();
    renderLegend();
    updateMarkCount();
    drawMap();
  }

  function scheduleRank() {
    clearTimeout(rankTimer);
    rankTimer = setTimeout(refresh, 120);
  }

  // ---------- summary + team tabs ----------------------------------------------------------

  function renderSummary() {
    const r = state.result;
    const grp = state.groups[state.group];
    const cards = [
      ['Map', r.header.mapName],
      ['Analysed length', DDA.Rank.clock(r.lastTick - r.firstTick)],
      ['Ranked players', grp ? String(grp.names.length) : '0'],
    ];
    $('summary').replaceChildren(...cards.map(([label, value]) =>
      el('div', { class: 'card' }, el('span', { class: 'label', text: label }), el('span', { class: 'value', text: value }))));
  }

  function renderTeamTabs() {
    const box = $('team-tabs');
    box.hidden = state.groups.length < 2;
    box.replaceChildren(...state.groups.map((g, i) => {
      const b = el('button', { class: 'tab', text: (g.team ? `Team ${g.team}` : 'No team') + ` (${g.names.length})` });
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(i === state.group));
      b.addEventListener('click', () => {
        state.group = i;
        renderTeamTabs();
        renderSummary();
        refresh();
      });
      return b;
    }));
  }

  // ---------- ranking cards ----------------------------------------------------------------

  const TIER_HINT = {
    Carry: 'Saved the run single-handedly or had enormous impact throughout.',
    Impact: 'A great asset to the team throughout the run.',
    Solid: 'Good overall, without standing out or dragging the team down.',
    Underperforming: 'Stood out negatively, with several costly fails.',
    Deadweight: 'Did little and dragged the team down.',
  };

  function renderRanking() {
    const list = $('rank-list');
    const note = $('rank-note');
    $('rank-replay-error').hidden = true;
    if (!state.ranking) {
      note.textContent = 'This demo has no team of two or more players who were there for most of ' +
        'the recording, so there is nobody to rank.';
      list.replaceChildren();
      return;
    }
    const parts = state.ranking.parts;
    note.textContent = parts.length
      ? `Ranked with ${parts.length} marked part${parts.length === 1 ? '' : 's'} ` +
        `(${parts.filter((p) => p.level === 2).length} do-or-die, ${parts.filter((p) => p.level === 1).length} hard).`
      : 'No parts are marked yet, so every fail is treated as ordinary. Mark the hard and ' +
        'do-or-die parts above for a fair ranking.';
    list.replaceChildren(...state.ranking.players.map(renderCard));
  }

  function moment(ev) {
    const watch = el('button', { class: 'replay-btn', type: 'button', text: '▶', title: 'Watch this moment' });
    watch.setAttribute('aria-label', 'Watch this moment in the full client');
    const seek = Math.max(state.result.firstTick, ev.tick - 2 * TPS);
    watch.addEventListener('click', () => openReplay(seek));
    const sign = ev.value >= 0 ? '+' : '−';
    return el('li', { class: 'moment ' + (ev.value >= 0 ? 'up' : 'down') },
      el('span', { class: 'moment-time', text: clockOf(ev.tick) }),
      el('span', { class: 'moment-value', text: sign + Math.abs(ev.value).toFixed(0) }),
      el('span', { class: 'moment-text', text: ev.text }),
      watch);
  }

  // "About" counts: exact up to 10, then rounded, since the typical save is an average.
  function about(n, one, many) {
    if (n > 150) return 'far off';
    if (n <= 3) return `${n} ${n === 1 ? one : many}`;
    const r = n <= 10 ? n : n <= 30 ? Math.round(n / 5) * 5 : Math.round(n / 10) * 10;
    return `about ${r} ${r === 1 ? one : many}`;
  }

  // One end of the tier scale: the next tier that way and how far off it is.
  function tierStep(step, way) {
    const name = DDA.Rank.TIERS[step.tier];
    const what = way === 'up' ? about(step.count, 'more save', 'more saves') : about(step.count, 'more fail', 'more fails');
    const main = step.ready ? `${name}: score is already there` : `${name}: ${what}`;
    return el('div', { class: 'rank-step rank-step-' + way },
      el('span', { class: 'rank-step-main tier-' + name.toLowerCase(), text: (way === 'up' ? '▲ ' : '▼ ') + main }),
      step.needs ? el('span', { class: 'rank-step-needs', text: 'also needs ' + step.needs }) : null);
  }

  // One scale from Deadweight to Carry, each tier split in low / mid / high like the
  // label (kyube 2026-12-04), and below it how far the tiers above and below are, in
  // this run's typical saves and fails (points per minute confused people).
  const SHORT = { Deadweight: 'Dead', Underperforming: 'Under', Solid: 'Solid', Impact: 'Impact', Carry: 'Carry' };
  function tierBar(p) {
    const d = p.distance;
    if (!d) return null;
    const tiers = DDA.Rank.TIERS;
    // The scale is in rating steps of 100: Carry and Deadweight are one step wide,
    // the others three (low / mid / high).
    const units = DDA.Rank.RATING_SPAN.map((w) => w / 100), total = units.reduce((a, b) => a + b, 0);
    const cols = units.map((u) => u + 'fr').join(' ');
    const track = el('div', { class: 'rank-scale' });
    track.style.gridTemplateColumns = cols;
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', `Rating ${p.rating}: ${placeName(p)}, on a scale from ${tiers[0]} to ${tiers[tiers.length - 1]}`);
    const labels = el('div', { class: 'rank-scale-labels' });
    labels.style.gridTemplateColumns = cols;
    const at = p.rating / 100; // 0..11 steps
    tiers.forEach((name, i) => {
      const from = DDA.Rank.RATING_START[i] / 100;
      const seg = el('span', { class: 'rank-seg tier-' + name.toLowerCase() + (i === p.tier ? ' is-current' : '') });
      const fill = el('span', { class: 'rank-seg-fill' });
      fill.style.width = Math.round(Math.max(0, Math.min(1, (at - from) / units[i])) * 100) + '%';
      seg.append(fill);
      if (units[i] === 3) seg.append(el('span', { class: 'rank-sub-tick' }), el('span', { class: 'rank-sub-tick' }));
      track.append(seg);
      labels.append(el('span', { class: 'rank-scale-label tier-' + name.toLowerCase() + (i === p.tier ? ' is-current' : '') },
        el('span', { class: 'label-full', text: name }), el('span', { class: 'label-short', text: SHORT[name] })));
    });
    // Segments share (100% - gaps) in proportion to their steps, 3px gap after each.
    const gaps = 3 * (tiers.length - 1);
    const knobAt = units[p.tier] === 1 ? DDA.Rank.RATING_START[p.tier] / 100 + 0.5 : at; // single steps: centre
    const knob = el('span', { class: 'rank-knob tier-' + p.tierName.toLowerCase() });
    knob.style.left = `calc(${knobAt.toFixed(3)} * (100% - ${gaps}px) / ${total} + ${p.tier * 3}px)`;
    track.append(knob);
    const ends = el('div', { class: 'rank-steps' },
      d.down ? tierStep(d.down, 'down') : el('div', { class: 'rank-step rank-step-down' },
        el('span', { class: 'rank-step-main', text: 'Lowest tier' })),
      d.up ? tierStep(d.up, 'up') : el('div', { class: 'rank-step rank-step-up' },
        el('span', { class: 'rank-step-main', text: 'Top tier' })));
    return el('div', { class: 'rank-progress', title:
      `Counted in this run's typical save (${d.typicalSave.toFixed(0)} s) and typical fail ` +
      `(${d.typicalFail.toFixed(0)} s) outside marked parts. A save in a Hard part counts 3x, in a Do-or-die part 12x.` },
      track, labels, ends);
  }

  const placeName = (p) => (p.place ? p.place + ' ' : '') + p.tierName;

  function renderCard(p) {
    const tier = el('span', { class: 'tier tier-' + p.tierName.toLowerCase(), text: p.tierName });
    const head = el('div', { class: 'rank-head' },
      el('span', { class: 'rank-name', text: p.name }),
      tier,
      p.place ? el('span', { class: 'rank-place', text: placeName(p) }) : null,
      el('span', { class: 'rank-rating', title: 'Rating: Deadweight 0-99, Underperforming 100-399, Solid 400-699, Impact 700-999, Carry 1000+. Each 100 is one step (low, mid, high).' },
        el('span', { class: 'rank-rating-label', text: 'Rating' }), el('span', { class: 'rank-rating-value', text: String(p.rating) })));
    const stats = el('p', { class: 'rank-stats', title: `${p.net >= 0 ? '+' : '−'}${Math.abs(p.net).toFixed(1)} points per minute against the team`, text:
      `Gave ${p.given.toFixed(0)} s, cost ${p.cost.toFixed(0)} s · ` +
      `${p.fails} fails, ${p.saves} saves` +
      (p.clears ? `, ${p.clears} first clear${p.clears === 1 ? '' : 's'}` : '') +
      (p.clutches ? `, ${p.clutches} clutch${p.clutches === 1 ? '' : 'es'}` : '') });
    const hint = el('p', { class: 'hint rank-hint', text: TIER_HINT[p.tierName] });
    const reasons = el('ol', { class: 'moments' }, ...p.reasons.map(moment));
    const notes = p.notes.map((n) => el('p', { class: 'hint rank-gate', text: n }));
    const all = el('details', { class: 'rank-all' },
      el('summary', { text: `All ${p.card.events.length} moments` }),
      el('ol', { class: 'moments' }, ...p.card.events.map(moment)));
    const card = el('article', { class: 'rank-card' }, head, hint, tierBar(p), stats,
      el('p', { class: 'rank-sub', text: 'What decided it' }), reasons, ...notes, all);
    card.style.setProperty('--player', colorOf(p.name));
    return card;
  }

  // ---------- the marking map --------------------------------------------------------------

  const view = { scale: 1, ox: 0, oy: 0, fit: 1, fitted: false, design: null, flat: null, pending: false, hover: -1 };
  const FLAT = { 1: [52, 58, 72], 2: [62, 70, 78], 3: [96, 42, 46], 9: [30, 76, 94], 11: [58, 52, 112] };
  const FLAT_DEFAULT = [19, 23, 30];
  const MARK_FILL = { 1: 'rgba(255, 170, 60, 0.42)', 2: 'rgba(255, 70, 70, 0.5)' };
  const MARK_LINE = { 1: 'rgba(255, 190, 90, 0.95)', 2: 'rgba(255, 110, 110, 1)' };

  function flatMap() {
    const m = state.result.map;
    const c = document.createElement('canvas');
    c.width = m.width;
    c.height = m.height;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(m.width, m.height);
    for (let k = 0; k < m.width * m.height; k++) {
      const col = FLAT[m.grid[k]] || FLAT_DEFAULT;
      img.data[k * 4] = col[0]; img.data[k * 4 + 1] = col[1]; img.data[k * 4 + 2] = col[2]; img.data[k * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function loadDesign() {
    const r = state.result;
    if (!r.map) return;
    view.flat = flatMap();
    if (!r.map.file || !DDA.loadMapDesign) return;
    DDA.loadMapDesign(r.map.file).then((design) => {
      if (state.result !== r) return;
      if (design.width !== r.map.width || design.height !== r.map.height) return;
      view.design = design;
      drawMap();
    }).catch((err) => console.warn('Map graphics unavailable, using plain colours:', err));
  }

  function sizeCanvas() {
    const canvas = $('mark-canvas');
    const m = state.result.map;
    const width = canvas.parentElement.clientWidth;
    if (!width) return false;
    const natural = Math.round((width * m.height) / m.width);
    const height = Math.max(260, Math.min(natural, Math.round(window.innerHeight * 0.72)));
    canvas.style.height = height + 'px';
    return true;
  }

  function drawDesign(ctx, m, dpr, mw, mh) {
    const design = view.design;
    const bg = design.background;
    if (bg) {
      const grad = ctx.createLinearGradient(0, 0, 0, ctx.canvas.height / dpr);
      grad.addColorStop(0, `rgb(${bg.top.join(',')})`);
      grad.addColorStop(1, `rgb(${bg.bottom.join(',')})`);
      ctx.fillStyle = grad;
      ctx.fillRect(view.ox, view.oy, mw, mh);
    }
    ctx.imageSmoothingEnabled = view.scale < 1;
    ctx.drawImage(design.mini, view.ox, view.oy, mw, mh);
    const want = view.scale * dpr;
    if (want < 3) return;
    let level = 4;
    while (level < 64 && level < want * 0.9) level *= 2;
    const per = DDA.MapDesign.CHUNK_PX / level;
    const cw = ctx.canvas.width / dpr, chh = ctx.canvas.height / dpr;
    const fx = Math.max(0, Math.floor(-view.ox / view.scale / per));
    const fy = Math.max(0, Math.floor(-view.oy / view.scale / per));
    const lx = Math.min(Math.ceil(m.width / per), Math.ceil((cw - view.ox) / view.scale / per));
    const ly = Math.min(Math.ceil(m.height / per), Math.ceil((chh - view.oy) / view.scale / per));
    const started = performance.now();
    let missing = false;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.beginPath();
    ctx.rect(Math.round(view.ox * dpr), Math.round(view.oy * dpr), Math.round(mw * dpr), Math.round(mh * dpr));
    ctx.clip();
    for (let cy = fy; cy < ly; cy++) {
      for (let cx = fx; cx < lx; cx++) {
        const chunk = design.chunk(level, cx, cy, performance.now() - started < 30);
        if (!chunk) { missing = true; continue; }
        const x0 = Math.round((view.ox + cx * per * view.scale) * dpr), y0 = Math.round((view.oy + cy * per * view.scale) * dpr);
        const x1 = Math.round((view.ox + (cx + 1) * per * view.scale) * dpr), y1 = Math.round((view.oy + (cy + 1) * per * view.scale) * dpr);
        ctx.drawImage(chunk, x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.restore();
    if (missing && !view.pending) {
      view.pending = true;
      setTimeout(() => { view.pending = false; drawMap(); }, 0);
    }
  }

  function drawMap() {
    const r = state.result;
    if (!r || !r.map || !view.flat) { $('parts').classList.toggle('no-map', !(r && r.map)); return; }
    const canvas = $('mark-canvas');
    if (!view.fitted && !sizeCanvas()) return;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const m = r.map;
    view.fit = Math.min(cw / m.width, ch / m.height);
    if (!view.fitted) {
      view.scale = view.fit;
      view.ox = (cw - m.width * view.fit) / 2;
      view.oy = (ch - m.height * view.fit) / 2;
      view.fitted = true;
    }
    // Right-drag can move the map at any zoom, but a quarter of the view always keeps some map.
    const mw = m.width * view.scale, mh = m.height * view.scale;
    const keepX = Math.min(mw, cw) * 0.25, keepY = Math.min(mh, ch) * 0.25;
    view.ox = Math.min(cw - keepX, Math.max(keepX - mw, view.ox));
    view.oy = Math.min(ch - keepY, Math.max(keepY - mh, view.oy));

    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (view.design) drawDesign(ctx, m, dpr, mw, mh);
    else {
      ctx.imageSmoothingEnabled = view.scale < 1;
      ctx.drawImage(view.flat, view.ox, view.oy, mw, mh);
    }

    const cols = Math.ceil(m.width / AREA), rows = Math.ceil(m.height / AREA);
    const box = (key) => {
      const cx = key % cols, cy = Math.floor(key / cols);
      return [view.ox + cx * AREA * view.scale, view.oy + cy * AREA * view.scale, AREA * view.scale, AREA * view.scale];
    };

    // Area grid, when the areas are big enough to see.
    if (view.scale * AREA >= 10) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let cx = 1; cx < cols; cx++) {
        const x = Math.round(view.ox + cx * AREA * view.scale) + 0.5;
        ctx.moveTo(x, view.oy); ctx.lineTo(x, view.oy + mh);
      }
      for (let cy = 1; cy < rows; cy++) {
        const y = Math.round(view.oy + cy * AREA * view.scale) + 0.5;
        ctx.moveTo(view.ox, y); ctx.lineTo(view.ox + mw, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Suggestions: areas with an unsaved fail or a long drop, not marked yet.
    const suggested = new Set(state.spots.filter((s) => s.unsaved || s.drop >= DDA.Rank.WEIGHTS.dropFree).map((s) => s.key));
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(255, 230, 120, 0.85)';
    ctx.lineWidth = 1.5;
    for (const key of suggested) {
      if (state.marks.has(key)) continue;
      const [x, y, w, h] = box(key);
      ctx.strokeRect(x + 1, y + 1, Math.max(2, w - 2), Math.max(2, h - 2));
    }
    ctx.restore();

    // Marks.
    for (const [key, level] of state.marks) {
      const [x, y, w, h] = box(key);
      ctx.fillStyle = MARK_FILL[level];
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = MARK_LINE[level];
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }

    // Fails as dots.
    const radius = Math.max(2, Math.min(5, view.scale * 0.6));
    for (const s of state.spots) {
      const x = view.ox + s.pos[0] * view.scale, y = view.oy + s.pos[1] * view.scale;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = colorOf(s.name);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      ctx.stroke();
    }

    // Hovered area.
    if (view.hover >= 0) {
      const [x, y, w, h] = box(view.hover);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
  }

  function updateMarkCount() {
    let d = 0, k = 0;
    for (const v of state.marks.values()) (v === 2 ? k++ : d++);
    $('mark-count').textContent = state.marks.size
      ? `${d} hard and ${k} do-or-die area${k === 1 ? '' : 's'} marked`
      : 'Nothing marked yet';
  }

  function renderLegend() {
    const grp = state.groups[state.group];
    const names = grp ? grp.names : [];
    $('legend').replaceChildren(
      ...names.map((n) => {
        const dot = el('span', { class: 'dot' });
        dot.style.background = colorOf(n);
        return el('span', { class: 'legend-item' }, dot, document.createTextNode(n + "'s fails"));
      }),
      el('span', { class: 'legend-item' }, el('span', { class: 'swatch dangerous' }), document.createTextNode('Hard part')),
      el('span', { class: 'legend-item' }, el('span', { class: 'swatch doordie' }), document.createTextNode('Do-or-die')),
      el('span', { class: 'legend-item' }, el('span', { class: 'swatch suggested' }), document.createTextNode('Suggested')));
  }

  /** Area key under a canvas point, or -1 outside the map. */
  function areaAt(px, py) {
    const m = state.result.map;
    const tx = (px - view.ox) / view.scale, ty = (py - view.oy) / view.scale;
    if (tx < 0 || ty < 0 || tx >= m.width || ty >= m.height) return -1;
    return Math.floor(ty / AREA) * Math.ceil(m.width / AREA) + Math.floor(tx / AREA);
  }

  function paint(key) {
    if (key < 0) return;
    const before = state.marks.get(key) || 0;
    if (before === state.brush) return;
    if (state.brush) state.marks.set(key, state.brush); else state.marks.delete(key);
    saveMarks();
    updateMarkCount();
    drawMap();
    scheduleRank();
  }

  function showTip(px, py, key) {
    const tip = $('mark-tip');
    if (key < 0) { tip.hidden = true; return; }
    const here = state.spots.filter((s) => s.key === key);
    const level = state.marks.get(key) || 0;
    const lines = [level === 2 ? 'Do-or-die' : level === 1 ? 'Hard part' : 'Not marked'];
    if (here.length) {
      lines.push(`${here.length} fail${here.length === 1 ? '' : 's'}: ` +
        here.slice(0, 4).map((s) => `${s.name} ${clockOf(s.tick)}${s.unsaved ? ' (never saved)' : ''}`).join(', ') +
        (here.length > 4 ? ' …' : ''));
    }
    tip.textContent = lines.join(' · ');
    tip.hidden = false;
    const wrap = tip.parentElement.getBoundingClientRect();
    tip.style.left = Math.min(px + 14, wrap.width - tip.offsetWidth - 4) + 'px';
    tip.style.top = Math.max(4, py - tip.offsetHeight - 10) + 'px';
  }

  function setupCanvas() {
    const canvas = $('mark-canvas');
    let mode = null, lastX = 0, lastY = 0;
    const local = (e) => {
      const rect = canvas.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      if (!state.result || !state.result.map) return;
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = local(e);
      lastX = x; lastY = y;
      // Left button marks, right button moves the map.
      if (e.button === 2) { e.preventDefault(); mode = 'pan'; canvas.classList.add('panning'); }
      else if (e.button === 0) { mode = 'paint'; paint(areaAt(x, y)); }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!state.result || !state.result.map) return;
      const [x, y] = local(e);
      if (mode === 'pan') {
        view.ox += x - lastX; view.oy += y - lastY;
        drawMap();
      } else if (mode === 'paint') {
        paint(areaAt(x, y));
      }
      lastX = x; lastY = y;
      const key = areaAt(x, y);
      if (key !== view.hover) { view.hover = key; drawMap(); }
      showTip(x, y, key);
    });
    const end = () => { mode = null; canvas.classList.remove('panning'); };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => {
      view.hover = -1;
      $('mark-tip').hidden = true;
      drawMap();
    });
    canvas.addEventListener('wheel', (e) => {
      if (!state.result || !state.result.map) return;
      e.preventDefault();
      const [x, y] = local(e);
      const factor = Math.exp(-e.deltaY * 0.0015);
      const next = Math.max(view.fit, Math.min(48, view.scale * factor));
      view.ox = x - ((x - view.ox) * next) / view.scale;
      view.oy = y - ((y - view.oy) * next) / view.scale;
      view.scale = next;
      drawMap();
    }, { passive: false });

    document.querySelectorAll('[data-brush]').forEach((b) => b.addEventListener('click', () => {
      state.brush = Number(b.dataset.brush);
      document.querySelectorAll('[data-brush]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    }));
    $('marks-clear').addEventListener('click', () => {
      if (!state.result || !state.marks.size) return;
      state.marks = new Map();
      saveMarks();
      refresh();
    });
    $('map-reset').addEventListener('click', () => { view.fitted = false; drawMap(); });
    window.addEventListener('resize', () => { if (state.result) { view.fitted = false; drawMap(); } });
  }

  // ---------- replay player (same protocol as the other pages) ----------------------------

  const REPLAY_URL = new URL('client/replay.html?v=20261029h', location.href).href;
  const replay = { frame: null, ready: false, demo: null, pendingSeek: null, sending: false };

  function replayError(message) {
    const box = $('rank-replay-error');
    box.textContent = message;
    box.hidden = false;
  }

  async function sendDemo(seekTick) {
    if (!replay.frame || replay.sending || !currentFile) return;
    const win = replay.frame.contentWindow;
    replay.sending = true;
    let buffer;
    try { buffer = await currentFile.arrayBuffer(); } catch (e) {
      replay.sending = false;
      closeReplay();
      replayError('The demo file is no longer available. Drop it again to use the replay.');
      return;
    }
    replay.sending = false;
    if (!replay.frame || replay.frame.contentWindow !== win) return;
    win.postMessage({ type: 'demo', name: currentName, buffer, seekTick: seekTick ?? null }, location.origin, [buffer]);
    replay.demo = currentName;
  }

  function openReplay(tick) {
    $('rank-replay-error').hidden = true;
    if (!currentFile) { replayError('The demo file is no longer available. Drop it again to use the replay.'); return; }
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
      return;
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
    if (replay.frame && replay.ready) replay.frame.contentWindow.postMessage({ type: 'pause' }, location.origin);
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin) return;
    if (!replay.frame || event.source !== replay.frame.contentWindow) return;
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'hello') { replay.ready = true; sendDemo(replay.pendingSeek); }
    else if (message.type === 'playing') replay.pendingSeek = null;
    else if (message.type === 'close') closeReplay();
    else if (message.type === 'error') {
      const box = $('replay-error');
      box.textContent = String(message.message || 'The replay player failed.');
      box.hidden = false;
    }
  });

  // ---------- wiring -----------------------------------------------------------------------

  const zone = $('drop-zone');
  const input = $('file-input');
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { handleFile(input.files[0]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.remove('dragging'); }));
  zone.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));
  setupCanvas();

  // The demo analysed last in this tab (on any page) is ranked straight away.
  if (DDA.DemoCache) {
    DDA.DemoCache.load().then((record) => {
      if (!record || !record.file || state.result || worker) return;
      const note = $('carry-note');
      note.textContent = `Ranking ${record.name}, the demo you analysed last. Drop another .demo file to replace it.`;
      note.hidden = false;
      const file = record.file.name ? record.file : new File([record.file], record.name || 'demo.demo');
      handleFile(file, true);
    });
  }
})();
