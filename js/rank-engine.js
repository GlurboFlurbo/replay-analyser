/*
 * The player ranking: turns one demo's freezes, saves and positions into a tier
 * per player (Carry, Impact, Solid, Underperforming, Deadweight).
 *
 * The rules come from the "Player ranking spec" agreed with kyube (2026-11-29):
 *   - Everything is measured in "seconds of team time". A fail COSTS the team
 *     time, a save GIVES it back. A fail weighs more than a save of the same size.
 *   - Not every fail is equal: how long the player was frozen, how far they
 *     dropped and how far away the saver was all add to the cost. The biggest
 *     factor is where it happened: parts the uploader marked Hard part or
 *     Do-or-die multiply both the fail's cost and the save's value.
 *   - Everyone starts at Solid. Harsh labels need strong, stable evidence; if a
 *     gate fails the player moves one tier toward Solid and the page says why.
 *   - Missing stats never push anyone down: the bottom tiers need costly fails.
 *
 * Pure functions, no DOM: the same file runs in the page and in Node tests.
 * Analogy: a referee's scorecard. Each event gets points by a fixed table,
 * and the card shows which events decided the verdict.
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const TPS = 50;            // ticks per second
  const TILE = 32;           // world pixels per tile
  const AREA = 6;            // marked parts are made of 6 x 6 tile areas, like the heatmap

  // ---- the scoring table (all values in seconds of team time) ----------------------------
  const W = {
    failThreshold: 50,       // a freeze longer than 1 s is a fail (statistics page default)
    saveSurvive: 100,        // a save counts when the saved player lives 2 s afterwards
    failWeight: 1.5,         // kyube: a fail hurts more than an equal save helps
    failBase: 3,             // every fail costs at least this much, however trivial
    failPerSecond: 0.4,      // ... plus per second frozen
    failPerDropTile: 0.4,    // ... plus per tile dropped while frozen, beyond the first dropFree tiles
    dropFree: 10,            // kyube 2026-12-02: a drop of less than 10 tiles doesn't matter
    dropNearFactor: 0.5,     // kyube: a drop is not that bad when a teammate is close, at about the same height
    dropNearDx: 15,          // "close": at most this many tiles to the side ...
    dropNearDy: 4,           // ... and this many tiles up or down, where and when they landed
    failPerDistTile: 0.15,   // ... plus per tile between the victim and whoever saved them
    refailWindow: 5 * TPS,   // failing again this soon after being saved = a bad react
    refailFactor: 1.3,
    saveBase: 2,
    savePerSecond: 0.3,
    savePerDistTile: 0.3,
    clutchFactor: 2,         // a save while being the only one alive (3+ players only)
    // Danger of a part, by mark: 0 none, 1 Hard part, 2 Do-or-die.
    failDanger: [1, 2.5, 5],
    saveDanger: [1, 3, 12],    // a save in a do-or-die part is a big play (kyube, 069 notes)
    failSecondsCap: 8,         // a long freeze in a hard part mostly measures the rescue, which the save already scores
    // Time dead (kyube 2026-12-02): a freeze much longer than the team's usual one
    // shows how fatal the fail was. Past deadMedianFactor x the team's median freeze,
    // every full deadStep seconds costs deadPerStep more (at most deadMaxSteps steps).
    deadMedianFactor: 2,
    deadStep: 5,
    deadPerStep: 3,
    deadMaxSteps: 12,
    deadNearTiles: 10,
    // Skips (kyube 2026-12-02): a deliberate freeze next to a teammate, jumping in
    // towards them. Looks like a skip when: no drop (skipMaxDrop), a living teammate
    // within skipNearTiles, moving towards them at the freeze (skipCos) and still
    // closing in by skipCloser tiles 0.5 s later. A skip only costs failBase x danger
    // x failWeight: no seconds, drop, distance or time dead, and never "costly".
    skipMaxDrop: 1,
    skipNearTiles: 12,         // was 10 (kyube 2026-12-07, Ring of Gores Kyube 1:20:37)
    skipCos: 0.8,              // was 0.7 (Ring of Gores Neferios 1:07:32 failed while waiting)
    skipCloser: 2,
    // Drop skips (kyube 2026-12-04): letting yourself drop from a ledge to a teammate
    // below. Standing almost still before (within dropSkipBox tiles for 2.6 s), no
    // jump in the last 0.5 s and no aimed hook (flying or missed) in the last 0.55 s
    // (idly hooking the ceiling while waiting is fine), not moving up, an own fall
    // of dropSkipMinDrop+ tiles, landing within dropSkipLandTiles of a living teammate.
    dropSkipBox: 3.6,          // was 3 (Ring of Gores Con 51:32, 1:50:54)
    dropSkipMinDrop: 4,
    dropSkipLandTiles: 15,
    // More skips (kyube 2026-12-07, practice demo Square of Gores 2):
    // - a jump-in with a drop: the jump-in rule above for any drop, with a living
    //   teammate within skipNearTilesDrop tiles;
    // - jumping or running down onto a teammate: an own drop of landSkipMinDrop+
    //   tiles, travelling from the freeze to the landing straight at a living
    //   teammate (landSkipCos), covering landSkipProgress of the way to them and
    //   landing within landSkipTiles, with a clear line to them at the landing or in
    //   the 2 s after. Not after a teleport or respawn in the 3 s before, and not
    //   when climbing (rose landSkipMaxRise+ tiles in the last second).
    skipNearTilesDrop: 15,
    landSkipMinDrop: 10,
    landSkipTiles: 12,
    landSkipCos: 0.95,
    landSkipProgress: 0.4,
    landSkipMaxRise: 5,
    landSkipMaxTeam: 3,          // jumping down to a teammate only counts in teams of up to 3
    // Skip chains (kyube 2026-12-07, buse 1:06-1:22 and 2:24-2:33): in teams of 3+,
    // people skip one after another to the same player, or the one just pulled out
    // becomes the next one skipped to. When a fail's saver also saved another
    // freeze that started within chainWindow seconds, or was saved themselves in
    // the chainWindow seconds before, the skip checks run once more against that
    // saver only, with looser limits: heading their way chainSkipCos, closing in by
    // chainSkipCloser tiles, waiting within chainDropBox tiles before a drop.
    chainWindow: 7,
    chainMinTeam: 3,
    chainSkipCos: 0.5,
    chainSkipCloser: 1,
    chainDropBox: 4,
    // Precision (kyube 2026-12-07: a skip shown as a fail is a small loss, a fail
    // shown as a skip is a big one). A jump-in followed by a fall of
    // skipFarDropMin+ tiles must land within skipFarDropLand tiles of the teammate
    // (overshooting or falling past them is a failed move: buse 1:37, Ring of
    // Gores 1:15:00); a drop skip needs the teammate to have been dropSkipBelow+
    // tiles below you when you froze (dropping to someone at your own height is
    // no skip to them: buse 3:11).
    skipFarDropMin: 10,
    skipFarDropLand: 9,        // was 7 (kyube: 8-9; Ring of Gores RitterRIP 1:42:28)
    skipFarDropStay: 8,        // ... and the teammate stays: moves at most this far in the 3 s after (buse 1:37: Kyube walked off)
    dropSkipBelow: 2,
    // "Close" teammates (skips, time dead) must also have no solid wall between
    // them and the frozen player: through a wall nobody can save you (kyube 2026-12-04).
    clearValue: [0, 10, 30], // first player through a marked part, without failing in it
    clearCleanWindow: 15 * TPS,
  };

  // Net score per minute alive -> tier. Calibrated on kyube's hand rankings of
  // Ephemeral, Exorcism and 069 (see tools/rank-check.js).
  const BANDS = {
    carry: 30,         // net >= this: Carry candidate
    impact: 8,         // net >= this: Impact
    under: -25,        // net <  this: Underperforming candidate
    dead: -45,         // net <  this: Deadweight candidate
  };
  const MIN_HARSH_TICKS = 10 * 60 * TPS; // kyube: Carry/Deadweight need a run of 10+ minutes
  const COSTLY_FAIL = 15;                // a fail costing this much counts as "costly"
  const BIG_PLAY = 15;                   // a save or clear worth this much counts as a big play

  const TIERS = ['Deadweight', 'Underperforming', 'Solid', 'Impact', 'Carry'];
  const SOLID = 2;

  // ---- helpers ---------------------------------------------------------------------------

  /** Index of the last track sample at or before `tick` (or the first one). */
  function sampleAt(tr, tick) {
    let lo = 0, hi = tr.t.length - 1;
    if (hi < 0) return -1;
    if (tick <= tr.t[0]) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tr.t[mid] <= tick) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Position in tiles at `tick`, or null when the player was never seen near it. */
  function posAt(tr, tick) {
    if (!tr) return null;
    const i = sampleAt(tr, tick);
    if (i < 0 || Math.abs(tr.t[i] - tick) > 2 * TPS) return null;
    return [tr.x[i] / TILE, tr.y[i] / TILE];
  }

  /** True when the straight line between two tile positions crosses no solid or
   *  unhookable tile (both block tees and hooks). With no map: always true. */
  function clearLine(map, a, b) {
    if (!map || !map.grid || !a || !b) return true;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len * 4)); // every quarter tile
    for (let k = 0; k <= n; k++) {
      const x = Math.floor(a[0] + (b[0] - a[0]) * k / n), y = Math.floor(a[1] + (b[1] - a[1]) * k / n);
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      const t = map.grid[y * map.width + x];
      if (t === 1 || t === 3) return false;
    }
    return true;
  }

  /** Position in tiles at `tick`, in between two samples up to 20 ticks apart; else posAt. */
  function posLerp(tr, tick) {
    if (!tr) return null;
    const i = sampleAt(tr, tick);
    if (i < 0) return null;
    if (tr.t[i] === tick || i + 1 >= tr.t.length || tr.t[i + 1] - tr.t[i] > 20 || tr.t[i] > tick) return posAt(tr, tick);
    const f = (tick - tr.t[i]) / (tr.t[i + 1] - tr.t[i]);
    return [(tr.x[i] + (tr.x[i + 1] - tr.x[i]) * f) / TILE, (tr.y[i] + (tr.y[i + 1] - tr.y[i]) * f) / TILE];
  }

  // Nobody moves more than a couple of tiles in one tick by playing: a bigger jump
  // between two samples is a teleporter (or a respawn), not real movement
  // (kyube, 2026-12-01). 3 tiles per tick leaves room for the fastest falls.
  const TELE_TILES_PER_TICK = 3;
  // At the very end of a freeze, a kill and respawn can hide behind missing samples
  // (the tee is dead for a moment): 45 tiles in 30 ticks passes the per-tick limit.
  // There a jump also counts when it is longer than the previous speed plus twice
  // gravity could carry it, with 4 tiles of slack. Only there: in the middle of a
  // freeze the recording sometimes skips the start of a real fall (Ephemeral 2:19,
  // brick: still for 2.6 s, then 23 tiles lower 20 ticks later, a real drop).
  const GAP_TICKS = 10;

  /** True when sample i is reached from sample i-1 by a teleport (or, with `atEnd`, a respawn). */
  function isJump(tr, i, atEnd) {
    const dt = Math.max(1, tr.t[i] - tr.t[i - 1]);
    const d = Math.hypot(tr.x[i] - tr.x[i - 1], tr.y[i] - tr.y[i - 1]);
    if (d > TELE_TILES_PER_TICK * TILE * dt) return true;
    if (!atEnd || dt <= GAP_TICKS) return false;
    let v0 = 0;
    if (i >= 2) {
      const pdt = Math.max(1, tr.t[i - 1] - tr.t[i - 2]);
      v0 = Math.hypot(tr.x[i - 1] - tr.x[i - 2], tr.y[i - 1] - tr.y[i - 2]) / pdt;
    }
    return d > v0 * dt + 0.5 * dt * dt + 4 * TILE;
  }

  /**
   * Tick of the first sample after the player's LAST teleport-like jump in
   * (from, to], or `from` when there was none. Distances and drops are measured
   * from there, so a frozen player teleported next to the saver does not count
   * as "saved from 150 tiles away".
   */
  function afterTeleport(tr, from, to) {
    if (!tr) return from;
    let at = from;
    for (let i = Math.max(1, sampleAt(tr, from) + 1); i < tr.t.length && tr.t[i] <= to; i++) {
      if (isJump(tr, i)) at = tr.t[i];
    }
    return at;
  }

  /**
   * Where a freeze really ended. A freeze that ends in a kill ends with a jump to
   * the spawn on its last sample (80s demo, RitterRIP 21:25: frozen after a 5 tile
   * drop, then the team was killed and "dropped 50 tiles" to the spawn). Then the
   * sample before the jump is the end; otherwise `end` itself.
   */
  function freezeEnd(tr, start, end) {
    if (!tr) return end;
    const i = sampleAt(tr, end);
    if (i < 1 || tr.t[i] <= start || end - tr.t[i] > 5) return end;
    return isJump(tr, i, true) && tr.t[i - 1] > start ? tr.t[i - 1] : end;
  }

  // A frozen tee "comes to rest" when it stays inside a REST_BOX tile box for REST_TICKS.
  // (15 ticks, so the top of a jump, which is slow for only ~10 ticks, is not a rest.)
  const REST_TICKS = 15;
  const REST_BOX = 0.5;

  /** Tick at which the player first comes to rest in [from, to], or null. */
  function restAt(tr, from, to) {
    const i0 = Math.max(0, sampleAt(tr, from));
    for (let i = i0; i < tr.t.length && tr.t[i] <= to; i++) {
      if (tr.t[i] < from) continue;
      for (let j = i + 1; j < tr.t.length && tr.t[j] <= to; j++) {
        if (Math.abs(tr.x[j] - tr.x[i]) > REST_BOX * TILE || Math.abs(tr.y[j] - tr.y[i]) > REST_BOX * TILE) break;
        if (tr.t[j] - tr.t[i] >= REST_TICKS) return tr.t[i];
      }
    }
    return null;
  }

  /**
   * The player's OWN drop in a freeze: how far they fell from where they froze (or
   * where a teleporter put them) until they first came to rest. Being dragged or
   * dropped further after that is someone else's doing and costs nothing (kyube,
   * 2026-12-02). Returns { drop, land } with `land` the tick they landed.
   */
  function ownDrop(tr, start, end) {
    if (!tr) return { drop: 0, land: end };
    let from = start;
    let land = end;
    for (let guard = 0; guard < 20; guard++) {
      const rest = restAt(tr, from, end);
      land = rest === null ? end : rest;
      const tele = afterTeleport(tr, from, land);
      if (tele === from) break;   // no teleport before landing
      from = tele;                // a teleporter moved them: measure from where it put them
    }
    const a = posAt(tr, from), b = posAt(tr, land);
    return { drop: a && b ? Math.max(0, b[1] - a[1]) : 0, land };
  }

  const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0);

  function clock(ticks) {
    const s = Math.max(0, Math.floor(ticks / TPS));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
  }

  /** Area key of a tile position, given the map width in tiles. */
  function areaKey(pos, mapWidth) {
    if (!pos) return -1;
    const cols = Math.ceil(mapWidth / AREA);
    return Math.floor(pos[1] / AREA) * cols + Math.floor(pos[0] / AREA);
  }

  // ---- who is ranked ---------------------------------------------------------------------

  /**
   * The teams in the demo, each as a list of names. Players count only when they
   * were around for at least half of the recording (late joiners, spectators and
   * people passing by are left out). Without team data everyone seen that long
   * is one group.
   */
  function teamGroups(result) {
    const span = Math.max(1, result.lastTick - result.firstTick);
    const longEnough = new Set(result.presence
      .filter((p) => p.last - p.first >= span * 0.5)
      .map((p) => p.name));
    const byTeam = new Map();
    for (const name of longEnough) {
      const team = (result.teamPlayers && result.teamPlayers[name]) || 0;
      if (!byTeam.has(team)) byTeam.set(team, []);
      byTeam.get(team).push(name);
    }
    const groups = [...byTeam].map(([team, names]) => ({ team, names: names.sort() }))
      .filter((grp) => grp.names.length >= 2);
    groups.sort((a, b) => b.names.length - a.names.length || a.team - b.team);
    return groups;
  }

  // ---- Last stretches (same rule as the statistics page) -------------------------------

  function lastIntervals(result, names, runsOf) {
    const set = new Set(names);
    const events = new Map();
    const add = (tick, name, kind) => {
      if (!events.has(tick)) events.set(tick, []);
      events.get(tick).push([name, kind]);
    };
    for (const q of result.presence) {
      if (!set.has(q.name)) continue;
      add(q.first, q.name, 'seen+');
      add(q.last + 1, q.name, 'seen-');
      let prevEnd = q.first;
      for (const r of (runsOf.get(q.name) || [])) {
        const end = Math.min(r[0] + r[1], q.last + 1);
        if (r[0] > prevEnd) { add(prevEnd, q.name, 'free+'); add(r[0], q.name, 'free-'); }
        if (end > prevEnd) prevEnd = end;
      }
      if (q.last + 1 > prevEnd) { add(prevEnd, q.name, 'free+'); add(q.last + 1, q.name, 'free-'); }
    }
    const out = new Map(names.map((n) => [n, []]));
    const seen = new Set(), free = new Set();
    let prevSole = null, segStart = 0;
    for (const tick of [...events.keys()].sort((a, b) => a - b)) {
      for (const [name, kind] of events.get(tick)) {
        if (kind === 'seen+') seen.add(name);
        else if (kind === 'seen-') seen.delete(name);
        else if (kind === 'free+') free.add(name);
        else free.delete(name);
      }
      const sole = free.size === 1 && seen.size >= 2 ? free.values().next().value : null;
      if (sole !== prevSole) {
        if (prevSole !== null) out.get(prevSole).push([segStart, tick]);
        prevSole = sole;
        segStart = tick;
      }
    }
    if (prevSole !== null) out.get(prevSole).push([segStart, result.lastTick + 1]);
    return out;
  }

  // ---- marked parts ----------------------------------------------------------------------

  /**
   * Groups marked areas into parts: neighbouring areas with the same mark are one
   * part (a do-or-die stretch is usually 2-6 areas). marks: Map(areaKey -> 1|2).
   */
  function markedParts(marks, mapWidth) {
    const cols = Math.ceil(mapWidth / AREA);
    const done = new Set(), parts = [];
    for (const [key, level] of marks) {
      if (done.has(key) || !level) continue;
      const part = { level, keys: [] };
      const stack = [key];
      done.add(key);
      while (stack.length) {
        const k = stack.pop();
        part.keys.push(k);
        const cx = k % cols, cy = Math.floor(k / cols);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols) continue;
          const nk = ny * cols + nx;
          if (!done.has(nk) && marks.get(nk) === level) { done.add(nk); stack.push(nk); }
        }
      }
      parts.push(part);
    }
    return parts;
  }

  // ---- the scorecard ---------------------------------------------------------------------

  /**
   * Scores every player of `names`.
   * opts: { names, marks: Map(areaKey -> 1|2), mapWidth, failWeight? }
   * Returns per player: { name, given, cost, minutes, net, events, halves, ... }.
   */
  function score(result, opts) {
    const wt = Object.assign({}, W, opts.weights || {});
    const names = opts.names;
    const set = new Set(names);
    const marks = opts.marks || new Map();
    const mapWidth = opts.mapWidth || 1;
    const map = opts.map || result.map || null;
    const tracks = new Map(((result.track && result.track.players) || []).map((p) => [p.name, p]));
    const runsOf = new Map(result.players.filter((p) => set.has(p.name))
      .map((p) => [p.name, p.runs.slice().sort((a, b) => a[0] - b[0])]));
    const presence = new Map(result.presence.filter((p) => set.has(p.name)).map((p) => [p.name, p]));
    const mid = (result.firstTick + result.lastTick) / 2;
    const isFail = (r) => r[1] > wt.failThreshold && !r[4];
    const levelAt = (pos) => marks.get(areaKey(pos, mapWidth)) || 0;

    // Saves follow the statistics page's rule (kyube, 2026-12-01): the freeze lasted
    // over 1 s, the saved player then stays alive 2 s without failing again, and
    // only the earliest save of a freeze counts. A "save" that is followed by a
    // fail a few ticks later is no save at all.
    const nextFailAfter = (victim, after) => {
      for (const r of (runsOf.get(victim) || [])) if (r[0] > after && isFail(r)) return r[0];
      return Infinity;
    };
    const saveOf = new Map(); // victim|start -> save
    for (const s of result.saves) {
      if (!set.has(s.savior) || !set.has(s.victim)) continue;
      if (s.end - s.start <= wt.failThreshold) continue;
      if (nextFailAfter(s.victim, s.end) - s.end < wt.saveSurvive) continue;
      const key = s.victim + '|' + s.start;
      const cur = saveOf.get(key);
      if (!cur || s.tick < cur.tick) saveOf.set(key, s);
    }

    const lasts = lastIntervals(result, names, runsOf);
    const wasLast = (name, tick) => (lasts.get(name) || []).some(([a, b]) => tick >= a && tick < b);

    const card = new Map(names.map((n) => [n, {
      name: n, given: 0, cost: 0, events: [], fails: 0, saves: 0, clutches: 0, clears: 0,
      costlyFails: 0, bigPlays: 0, half: [0, 0], ordNet: 0, bigNet: 0,
    }]));
    const book = (name, ev) => {
      const c = card.get(name);
      ev.big = ev.level > 0 || ev.kind === 'clear';
      c.events.push(ev);
      if (ev.value >= 0) c.given += ev.value; else c.cost -= ev.value;
      if (ev.big) c.bigNet += ev.value; else c.ordNet += ev.value;
      c.half[ev.tick < mid ? 0 : 1] += ev.value;
    };

    // Fails and the saves that ended them.
    // The team's median freeze (fails only), like the statistics page's "Median".
    const failTicks = [];
    for (const name of names) for (const r of (runsOf.get(name) || [])) if (isFail(r)) failTicks.push(r[1]);
    failTicks.sort((a, b) => a - b);
    const fm = failTicks.length >> 1;
    const medianTicks = !failTicks.length ? 0
      : failTicks.length % 2 ? failTicks[fm] : (failTicks[fm - 1] + failTicks[fm]) / 2;
    const deadFrom = wt.deadMedianFactor * medianTicks / TPS; // seconds
    const frozenAt = (who, t) => (runsOf.get(who) || []).some((r) => t >= r[0] && t < r[0] + r[1]);
    // No character at `t` (dead, spectating): `who` has no track sample within 15
    // ticks although `ref` (the frozen player, close to where `who` was last seen)
    // has one. posAt still answers up to 2 s after the last sample, so a teammate
    // who just went to spectate looked alive (kyube, Ring of Gores 45:53). A demo
    // only holds the tees near the recording player's view, so a teammate last
    // seen far away may just be out of view: that one still counts.
    const seenNear = (tr, t) => {
      if (!tr || !tr.t.length) return false;
      const i = sampleAt(tr, t);
      return Math.min(Math.abs(tr.t[i] - t), i + 1 < tr.t.length ? Math.abs(tr.t[i + 1] - t) : Infinity) <= 15;
    };
    const goneAt = (who, t, ref) => {
      const tr = tracks.get(who), rt = tracks.get(ref);
      if (seenNear(tr, t) || !seenNear(rt, t) || !tr || !tr.t.length) return false;
      const i = sampleAt(tr, t);
      if (tr.t[i] > t) return false;                                  // not seen yet
      const me = posAt(rt, t) || posLerp(rt, t);
      return !!me && dist(me, [tr.x[i] / TILE, tr.y[i] / TILE]) <= 20;
    };
    const notAlive = (who, t, ref) => frozenAt(who, t) || goneAt(who, t, ref);
    // Name of the teammate a freeze at `start` drops down to on purpose, if it looks like one.
    const anyIn = (arr, a, b) => { if (!arr) return false; for (const t of arr) if (t >= a && t <= b) return true; return false; };
    const dropSkipTo = (name, tr, start, land, only = null, box = wt.dropSkipBox) => {
      if (!tr) return null;
      let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity, n = 0;
      for (let i = Math.max(0, sampleAt(tr, start - 150)); i < tr.t.length && tr.t[i] <= start - 20; i++) {
        if (tr.t[i] < start - 150) continue;
        const x = tr.x[i] / TILE, y = tr.y[i] / TILE;
        minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); n++;
      }
      if (n < 8 || Math.max(maxx - minx, maxy - miny) > box) return null;   // not waiting at the ledge
      if (anyIn(tr.jumps, start - 25, start - 2) || anyIn(tr.hooks, start - 28, start)) return null; // tried a move
      const a = posLerp(tr, start - 5), b = posLerp(tr, start);
      if (!a || !b || (b[1] - a[1]) * TILE / 5 < -0.5) return null;                    // moving up: a move, not a drop
      const pl = posAt(tr, land);
      if (!pl) return null;
      let mate = null, best = Infinity;
      for (const other of names) {
        if (other === name || notAlive(other, land, name) || (only && other !== only)) continue;
        const q = posAt(tracks.get(other), land), d = dist(pl, q);
        const q0 = posLerp(tracks.get(other), start) || posAt(tracks.get(other), start);
        if (q0 && q0[1] - b[1] < wt.dropSkipBelow) continue;                          // not below: no drop to them
        if (d && d < best && clearLine(map, pl, q)) { best = d; mate = other; }
      }
      return best <= wt.dropSkipLandTiles ? mate : null;
    };

    // Name of the teammate a freeze at `start` flies or falls to, if it looks like a skip.
    const landSkipTo = (name, tr, start, land) => {
      if (!tr || afterTeleport(tr, start - 150, start) !== start - 150) return null; // just teleported or respawned
      const me = posLerp(tr, start), pl = posAt(tr, land), before = posLerp(tr, start - TPS);
      if (!me || !pl) return null;
      if (before && before[1] - me[1] > wt.landSkipMaxRise) return null;                // climbing, then fell back
      const mx = pl[0] - me[0], my = pl[1] - me[1], ml = Math.hypot(mx, my);
      if (ml < 1) return null;
      let mate = null, best = Infinity;
      for (const other of names) {
        if (other === name || notAlive(other, start, name) || notAlive(other, land, name)) continue;
        const q0 = posLerp(tracks.get(other), start), q = posAt(tracks.get(other), land);
        if (!q0 || !q) continue;
        const d = dist(pl, q), d0 = dist(me, q0);
        if (!(d < best) || d > wt.landSkipTiles || d0 < 0.5 || d0 - d < wt.landSkipProgress * d0) continue;
        // Reachable: a clear line from the teammate at the landing or in the 2 s after
        // (a saver often steps around a ledge first: practice demo 1:55).
        let reach = false;
        for (let t = land; t <= land + 2 * TPS && !reach; t += 5) {
          const qt = posAt(tracks.get(other), t), pt = posAt(tr, t);
          reach = !!(qt && pt && dist(pt, qt) <= wt.landSkipTiles && clearLine(map, pt, qt));
        }
        if (!reach) continue;
        if ((mx * (q0[0] - me[0]) + my * (q0[1] - me[1])) / ml / d0 < wt.landSkipCos) continue; // not heading their way
        best = d; mate = other;
      }
      return mate;
    };

    // Name of the teammate a freeze at `start` jumps towards, if it looks like a skip.
    const skipTowards = (name, tr, start, near = wt.skipNearTiles, only = null, minCos = wt.skipCos, closer = wt.skipCloser) => {
      // Samples are 5-10 ticks apart and tees move fast here: interpolate.
      const me = posLerp(tr, start), before = posLerp(tr, start - 10), later = posLerp(tr, start + 25);
      if (!me || !before || !later) return null;
      let mate = null, best = Infinity;
      for (const other of names) {
        if (other === name || notAlive(other, start, name) || (only && other !== only)) continue;
        const q = posLerp(tracks.get(other), start), d = dist(me, q);
        if (d && d < best && clearLine(map, me, q)) { best = d; mate = other; }
      }
      if (!mate || best > near) return null;
      const q = posLerp(tracks.get(mate), start);
      const vx = me[0] - before[0], vy = me[1] - before[1], vl = Math.hypot(vx, vy);
      if (vl < 0.05) return null; // standing still: nothing says "towards"
      const cos = (vx * (q[0] - me[0]) + vy * (q[1] - me[1])) / vl / best;
      if (cos < minCos) return null;
      const q2 = posLerp(tracks.get(mate), start + 25);
      if (!q2 || best - dist(later, q2) < closer) return null;
      return mate;
    };

    // The saver of a freeze at `start` when that save is part of a skip chain: the
    // saver also pulled out someone else who froze around then, or was just pulled
    // out themselves (the skipped-to player passes it on).
    const allSaves = [...saveOf.values()];
    const chainSaver = (start, save) => {
      if (!save || names.length < wt.chainMinTeam) return null;
      const S = save.savior, win = wt.chainWindow * TPS;
      const hub = allSaves.some((s) => s !== save && s.savior === S && Math.abs(s.start - start) <= win);
      const passed = allSaves.some((s) => s.victim === S && s.end >= start - win && s.start <= start + TPS);
      return hub || passed ? S : null;
    };

    for (const name of names) {
      let lastSavedAt = -Infinity, lastSaver = null;
      for (const r of (runsOf.get(name) || [])) {
        if (!isFail(r)) continue;
        const start = r[0];
        const tr = tracks.get(name);
        const end = freezeEnd(tr, start, r[0] + r[1]); // before a kill / respawn
        const p0 = posAt(tr, start), p1 = posAt(tr, end);
        // Drop: only their own fall, from where they froze (or where a teleporter put
        // them) until they first came to rest. Only the part beyond the first 10
        // tiles costs, and half of it when a teammate was close to where they
        // landed, at about the same height.
        const { drop, land } = ownDrop(tr, start, end);
        let dropNear = null;
        if (drop >= wt.dropFree) {
          const pl = posAt(tr, land);
          for (const other of names) {
            if (other === name) continue;
            const q = posAt(tracks.get(other), land);
            if (pl && q && Math.abs(q[0] - pl[0]) <= wt.dropNearDx && Math.abs(q[1] - pl[1]) <= wt.dropNearDy) { dropNear = other; break; }
          }
        }
        const dropCost = Math.max(0, drop - wt.dropFree) * (dropNear ? wt.dropNearFactor : 1);
        const save = saveOf.get(name + '|' + start);
        let helper = save ? save.savior : null;
        const until = save ? Math.min(save.tick, end) : end;
        // Distances: at the freeze, or after the last teleport of either player.
        const refOf = (other) => Math.max(afterTeleport(tr, start, until), afterTeleport(tracks.get(other), start, until));
        const gapTo = (other) => {
          const ref = refOf(other);
          return dist(posAt(tr, ref), posAt(tracks.get(other), ref));
        };
        let gap = 0;
        if (helper) gap = gapTo(helper);
        else {
          let best = Infinity;
          for (const other of names) {
            if (other === name) continue;
            const d = gapTo(other);
            if (d && d < best) best = d;
          }
          gap = Number.isFinite(best) ? best : 0;
        }
        const level = Math.max(levelAt(p0), levelAt(p1));
        const refail = start - lastSavedAt <= wt.refailWindow;
        const seconds = r[1] / TPS;
        // Time dead: the seconds past deadFrom. Outside marked parts only the ones
        // with no living teammate within reach count: in a skip, teammates are right
        // there waiting their turn (kyube 2026-12-02). In marked parts all count.
        let deadSecs = 0;
        if (medianTicks && seconds > deadFrom) {
          const from = start + Math.ceil(deadFrom * TPS);
          if (level > 0) deadSecs = (end - from) / TPS;
          else {
            let alone = 0;
            for (let t = from; t < end; t += 5) {
              const me = posAt(tr, t);
              let near = false;
              if (me) for (const other of names) {
                if (other === name || notAlive(other, t, name)) continue;
                const q = posAt(tracks.get(other), t);
                if (q && dist(me, q) <= wt.deadNearTiles && clearLine(map, me, q)) { near = true; break; }
              }
              if (!near) alone += 5;
            }
            deadSecs = alone / TPS;
          }
        }
        const deadSteps = Math.min(wt.deadMaxSteps, Math.floor(deadSecs / wt.deadStep));
        let skipKind = 'jump', skipTo = null;
        if (drop <= wt.skipMaxDrop) skipTo = skipTowards(name, tr, start);
        else {
          skipKind = 'drop';
          if (drop >= wt.dropSkipMinDrop) skipTo = dropSkipTo(name, tr, start, land);
          if (!skipTo) { skipKind = 'jump'; skipTo = skipTowards(name, tr, start, wt.skipNearTilesDrop); }
          // In bigger teams somebody is nearly always below you, so landing next to
          // them says little (Ring of Gores: right 1 time in 6). Duos and trios only.
          if (!skipTo && drop >= wt.landSkipMinDrop && names.length <= wt.landSkipMaxTeam) { skipKind = 'land'; skipTo = landSkipTo(name, tr, start, land); }
        }
        // Freezing again towards the teammate who saved you seconds ago is a failed
        // attempt, not a skip: you'd be skipping back to your own saver
        // (kyube 2026-12-04, Ring of Gores Neferios 25:21). Not in a duo: there
        // the saver is the only one to skip to (Ephemeral 6:05 is a real skip
        // 5.5 s after brick's save).
        if (skipTo && refail && skipTo === lastSaver && names.length > 2) skipTo = null;
        // A jump-in followed by a long fall must end next to the teammate.
        const landsNear = (mate) => {
          if (skipKind !== 'jump' || drop < wt.skipFarDropMin) return true;
          const pl = posAt(tr, land), q = posAt(tracks.get(mate), land);
          if (!(pl && q && dist(pl, q) <= wt.skipFarDropLand)) return false;
          if (!wt.skipFarDropStay) return true;
          const q0 = posLerp(tracks.get(mate), start);
          for (let t = start; t <= start + 3 * TPS; t += 5) {
            const qt = posAt(tracks.get(mate), t);
            if (q0 && qt && dist(q0, qt) > wt.skipFarDropStay) return false;
          }
          return true;
        };
        if (skipTo && !landsNear(skipTo)) skipTo = null;
        let chained = false;
        if (!skipTo) {
          const cs = chainSaver(start, saveOf.get(name + '|' + start));
          if (cs && !(refail && cs === lastSaver)) {
            if (drop <= wt.skipMaxDrop) { skipKind = 'jump'; skipTo = skipTowards(name, tr, start, wt.skipNearTiles, cs, wt.chainSkipCos, wt.chainSkipCloser); }
            else {
              if (drop >= wt.dropSkipMinDrop) { skipKind = 'drop'; skipTo = dropSkipTo(name, tr, start, land, cs, wt.chainDropBox); }
              if (!skipTo) { skipKind = 'jump'; skipTo = skipTowards(name, tr, start, wt.skipNearTilesDrop, cs, wt.chainSkipCos, wt.chainSkipCloser); }
            }
            if (skipTo && !landsNear(skipTo)) skipTo = null;
            chained = !!skipTo;
          }
        }
        let cost = skipTo ? wt.failBase
          : wt.failBase + wt.failPerSecond * Math.min(seconds, wt.failSecondsCap) + wt.failPerDropTile * dropCost + wt.failPerDistTile * gap
            + wt.deadPerStep * deadSteps;
        cost *= wt.failDanger[level] * wt.failWeight;
        if (refail && !skipTo) cost *= wt.refailFactor;
        const tags = [];
        if (skipTo) tags.push(`looks like a skip (${{ jump: 'jumped in towards', drop: 'let themselves drop to',
          land: 'jumped down to' }[skipKind]} ${skipTo}${chained ? ', in a skip chain' : ''})`);
        if (level === 2) tags.push('in a do-or-die part');
        else if (level === 1) tags.push('in a hard part');
        if (drop >= wt.dropFree) tags.push(`dropped ${Math.round(drop)} tiles` + (dropNear ? ` (landed near ${dropNear})` : ''));
        if (refail && !skipTo) tags.push('right after being saved');
        if (skipTo) { /* the freeze time of a skip is not the skipper's fault */ }
        else if (deadSteps > 0) tags.push(`frozen ${Math.round(seconds)} s (team median ${(medianTicks / TPS).toFixed(1)} s)`);
        else if (seconds >= 10) tags.push(`frozen ${Math.round(seconds)} s`);
        book(name, { tick: start, kind: 'fail', value: -cost, level, text: 'Failed' + (tags.length ? ', ' + tags.join(', ') : '') });
        const c = card.get(name);
        c.fails++;
        if (level > 0 && cost >= COSTLY_FAIL && !skipTo) c.costlyFails++;

        if (save) {
          lastSavedAt = save.end;
          lastSaver = save.savior;
          const away = gap; // saver to victim, teleports taken into account
          const slevel = Math.max(level, levelAt(posAt(tr, save.tick)));
          let value = wt.saveBase + wt.savePerSecond * seconds + wt.savePerDistTile * away;
          value *= wt.saveDanger[slevel];
          const clutch = names.length >= 3 && wasLast(save.savior, save.tick);
          if (clutch) value *= wt.clutchFactor;
          const stags = [];
          if (slevel === 2) stags.push('in a do-or-die part');
          else if (slevel === 1) stags.push('in a hard part');
          if (clutch) stags.push('as the last one alive');
          if (away >= 12) stags.push(`from ${Math.round(away)} tiles away`);
          book(save.savior, { tick: save.tick, kind: 'save', value, level: slevel,
            text: `Saved ${name}` + (stags.length ? ', ' + stags.join(', ') : '') });
          const sc = card.get(save.savior);
          sc.saves++;
          if (clutch) sc.clutches++;
          if (value >= BIG_PLAY) sc.bigPlays++;
        }
      }
    }

    // First clears of marked parts: the first player to reach the map beyond a
    // part (areas first visited after all of the part's areas, within two areas
    // of it), without having failed inside the part in the 15 s before.
    const parts = markedParts(marks, mapWidth);
    if (parts.length) {
      const cols = Math.ceil(mapWidth / AREA);
      const firstVisit = new Map();      // areaKey -> first tick any member stood there
      const visits = [];                 // [tick, name, key] in time order
      for (const name of names) {
        const tr = tracks.get(name);
        if (!tr) continue;
        for (let i = 0; i < tr.t.length; i++) {
          const key = areaKey([tr.x[i] / TILE, tr.y[i] / TILE], mapWidth);
          visits.push([tr.t[i], name, key]);
          const f = firstVisit.get(key);
          if (f === undefined || tr.t[i] < f) firstVisit.set(key, tr.t[i]);
        }
      }
      visits.sort((a, b) => a[0] - b[0]);
      for (const part of parts) {
        const inPart = new Set(part.keys);
        const partFirst = Math.max(...part.keys.map((k) => firstVisit.get(k) ?? Infinity));
        if (!Number.isFinite(partFirst)) continue; // nobody got there
        const xs = part.keys.map((k) => k % cols), ys = part.keys.map((k) => Math.floor(k / cols));
        const near = (k) => {
          const cx = k % cols, cy = Math.floor(k / cols);
          return cx >= Math.min(...xs) - 2 && cx <= Math.max(...xs) + 2 &&
                 cy >= Math.min(...ys) - 2 && cy <= Math.max(...ys) + 2;
        };
        const beyond = (k) => !inPart.has(k) && near(k) && (firstVisit.get(k) ?? -1) > partFirst;
        const hit = visits.find(([t, , k]) => t > partFirst && beyond(k) && firstVisit.get(k) === t);
        if (!hit) continue;
        const [tick, who] = hit;
        const failedInside = (runsOf.get(who) || []).some((r) => isFail(r) &&
          r[0] < tick && tick - r[0] <= wt.clearCleanWindow &&
          inPart.has(areaKey(posAt(tracks.get(who), r[0]), mapWidth)));
        if (failedInside) continue;
        const value = wt.clearValue[part.level];
        book(who, { tick, kind: 'clear', value, level: part.level,
          text: `First through a ${part.level === 2 ? 'do-or-die' : 'hard'} part` });
        const c = card.get(who);
        c.clears++;
        if (value >= BIG_PLAY) c.bigPlays++;
      }
    }

    // Ordinary fails and saves (outside marked parts) say as much about the map
    // as about the player: on a hard map everyone fails a lot. So they are scored
    // against the team's average, while marked parts (big fails, big saves, clears)
    // count as they are. A whole team can still rank high through big plays.
    const cards = [...card.values()];
    for (const c of cards) {
      const p = presence.get(c.name);
      const ticks = p ? Math.max(TPS * 60, p.last - p.first) : TPS * 60;
      c.minutes = ticks / TPS / 60;
      c.ticks = p ? p.last - p.first : 0;
      c.ordRate = c.ordNet / c.minutes;
      c.bigRate = c.bigNet / c.minutes;
      c.events.sort((a, b) => a.tick - b.tick);
    }
    const par = cards.reduce((n, c) => n + c.ordRate, 0) / Math.max(1, cards.length);
    for (const c of cards) {
      c.par = par;
      c.net = c.ordRate - par + c.bigRate;
      c.halfNet = c.half.map((v) => v / (c.minutes / 2) - par);
    }
    return { players: [...card.values()], lasts, parts };
  }

  function bandOf(net) {
    if (net >= BANDS.carry) return 4;
    if (net >= BANDS.impact) return 3;
    if (net < BANDS.dead) return 0;
    if (net < BANDS.under) return 1;
    return SOLID;
  }

  /** Where in its band a score sits: 'low', 'mid' or 'high' (kyube grades like that).
   *  Carry and Deadweight have no sub-tiers (kyube 2026-12-04): ''. */
  function placeIn(net, tier) {
    if (tier === 0 || tier === 4) return '';
    const edges = [[BANDS.dead * 1.6, BANDS.dead], [BANDS.dead, BANDS.under], [BANDS.under, BANDS.impact],
      [BANDS.impact, BANDS.carry], [BANDS.carry, BANDS.carry * 2]][tier];
    const q = (net - edges[0]) / (edges[1] - edges[0]);
    return q < 1 / 3 ? 'low' : q < 2 / 3 ? 'mid' : 'high';
  }

  // Band edges in net per minute: [bottom, top] of each tier, for the distance to
  // the next tier. The outer tiers have no edge beyond them.
  const EDGES = [[-Infinity, BANDS.dead], [BANDS.dead, BANDS.under], [BANDS.under, BANDS.impact],
    [BANDS.impact, BANDS.carry], [BANDS.carry, Infinity]];
  // What a tier asks for besides the score (the gates in rank() below), in short.
  const ALSO_NEEDS = {
    4: 'a run of 10+ min, 3+ big plays, clearly the best of the team and strong in both halves',
    3: 'two strong signs: many saves, a clutch or clear, no costly fail, or a very high score',
    1: '2+ costly fails in marked parts',
    0: 'a run of 10+ min, 3+ costly fails in marked parts and weak in both halves',
  };
  // The rating: one number for the whole scale (kyube 2026-12-04), so two players in
  // the same tier can be compared. Each sub-tier is 100: Deadweight 0-99,
  // Underperforming 100-399, Solid 400-699, Impact 700-999, Carry 1000-1099.
  const RATING_START = [0, 100, 400, 700, 1000];
  const RATING_SPAN = [100, 300, 300, 300, 100];
  const median = (xs) => { if (!xs.length) return 0; const v = xs.slice().sort((a, b) => a - b); return v[v.length >> 1]; };

  /**
   * How far a player is from the tier above and below, counted in the run's typical
   * ordinary save and fail (kyube 2026-12-04: points per minute confuse people).
   * An ordinary event of value v moves net by v / minutes x (1 - 1/team size), since
   * ordinary events are scored against the team's average.
   * Returns { pos 0-1 inside the band, typicalSave, typicalFail, up, down }, where
   * up/down = { tier, count, ready (score already there, a gate holds it), needs } or null.
   */
  function distance(p, teamSize, typicalSave, typicalFail) {
    const [bottom, top] = EDGES[p.tier];
    const lo = Number.isFinite(bottom) ? bottom : BANDS.dead * 1.6; // open ends as in placeIn()
    const hi = Number.isFinite(top) ? top : BANDS.carry * 2;
    const pos = Math.max(0, Math.min(1, (p.net - lo) / (hi - lo)));
    const perPoint = (1 - 1 / teamSize) / p.minutes; // net per minute moved by 1 ordinary point
    const step = (gap, value) => (perPoint > 0 && value > 0 ? Math.max(1, Math.ceil(gap / (value * perPoint) + 1e-9)) : null);
    const up = p.tier < 4 ? (() => {
      const gap = top - p.net;
      return { tier: p.tier + 1, ready: gap <= 0, count: gap <= 0 ? 0 : step(gap, typicalSave), needs: ALSO_NEEDS[p.tier + 1] || null };
    })() : null;
    const down = p.tier > 0 ? (() => {
      const gap = p.net - bottom;
      return { tier: p.tier - 1, ready: gap < 0, count: gap < 0 ? 0 : step(gap, typicalFail), needs: ALSO_NEEDS[p.tier - 1] || null };
    })() : null;
    return { pos, typicalSave, typicalFail, up, down };
  }

  /**
   * The full ranking: tiers with their gates applied.
   * Each player: { name, tier, tierName, place, net, given, cost, reasons, notes, card }.
   */
  function rank(result, opts) {
    const base = score(result, opts);
    // Stability check: the same tier must come out with the fail weight 20% lower and higher.
    const lo = score(result, Object.assign({}, opts, { weights: Object.assign({}, opts.weights, { failWeight: W.failWeight * 0.8 }) }));
    const hi = score(result, Object.assign({}, opts, { weights: Object.assign({}, opts.weights, { failWeight: W.failWeight * 1.2 }) }));
    const loBy = new Map(lo.players.map((p) => [p.name, p])), hiBy = new Map(hi.players.map((p) => [p.name, p]));
    const bestNet = Math.max(...base.players.map((p) => p.net));
    const secondNet = base.players.map((p) => p.net).sort((a, b) => b - a)[1] ?? -Infinity;

    const out = base.players.map((c) => {
      let tier = bandOf(c.net);
      const notes = [];
      const toward = () => { tier += tier > SOLID ? -1 : 1; };
      const stable = (t) => bandOf(loBy.get(c.name).net) === t && bandOf(hiBy.get(c.name).net) === t;

      if (tier === 4) {
        const why = [];
        if (c.ticks < MIN_HARSH_TICKS) why.push('the run is shorter than 10 minutes');
        if (c.bigPlays < 3) why.push('fewer than 3 big plays (clutch, do-or-die save or clear)');
        if (c.net !== bestNet || bestNet - secondNet < 2) why.push('not clearly ahead of the rest of the team');
        if (!stable(4)) why.push('the tier changes when the fail weight moves 20%');
        if (c.halfNet.some((h) => h < BANDS.impact)) why.push('not strong in both halves of the run');
        if (why.length) { toward(); notes.push('Not Carry: ' + why.join('; ') + '.'); }
      }
      if (tier === 0) {
        const why = [];
        if (c.ticks < MIN_HARSH_TICKS) why.push('the run is shorter than 10 minutes');
        if (c.costlyFails < 3) why.push('fewer than 3 costly fails');
        if (c.given > c.cost * 0.25) why.push('they still gave the team a fair amount');
        if (!stable(0)) why.push('the tier changes when the fail weight moves 20%');
        if (c.halfNet.some((h) => h >= BANDS.under)) why.push('not weak in both halves of the run');
        if (why.length) { toward(); notes.push('Not Deadweight: ' + why.join('; ') + '.'); }
      }
      if (tier === 3) {
        const positives = [c.saves > 0 && c.given / c.minutes >= 8, c.clutches + c.clears > 0, c.costlyFails === 0, c.net >= BANDS.impact * 3]
          .filter(Boolean).length;
        const why = [];
        if (positives < 2) why.push('only one signal points up');
        if (!stable(3) && !stable(4)) why.push('the tier changes when the fail weight moves 20%');
        if (why.length) { toward(); notes.push('Not Impact: ' + why.join('; ') + '.'); }
      }
      if (tier === 1) {
        const why = [];
        if (c.costlyFails < 2) why.push('fewer than 2 costly fails (many cheap fails alone are not enough)');
        if (!stable(1) && !stable(0)) why.push('the tier changes when the fail weight moves 20%');
        if (why.length) { toward(); notes.push('Not Underperforming: ' + why.join('; ') + '.'); }
      }

      // The 2-3 events that moved the score most, good and bad.
      const top = c.events.slice().sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 3)
        .sort((a, b) => a.tick - b.tick);
      return {
        name: c.name, tier, tierName: TIERS[tier], place: placeIn(c.net, tier),
        net: c.net, given: c.given, cost: c.cost, minutes: c.minutes,
        fails: c.fails, saves: c.saves, clutches: c.clutches, clears: c.clears,
        costlyFails: c.costlyFails, bigPlays: c.bigPlays,
        reasons: top, notes, card: c,
      };
    });
    // Distance to the next tier, in the run's typical ordinary save and fail.
    const ord = base.players.flatMap((c) => c.events.filter((e) => !e.big));
    const typicalSave = median(ord.filter((e) => e.kind === 'save').map((e) => e.value)) || W.saveBase;
    const typicalFail = median(ord.filter((e) => e.kind === 'fail').map((e) => -e.value)) || W.failBase * W.failWeight;
    for (const p of out) {
      p.distance = distance(p, out.length, typicalSave, typicalFail);
      p.rating = Math.round(RATING_START[p.tier] + RATING_SPAN[p.tier] * Math.min(0.999, p.distance.pos));
    }
    out.sort((a, b) => b.tier - a.tier || b.net - a.net);
    return { players: out, parts: base.parts };
  }

  /**
   * Fails worth a look when marking parts: never saved, or the player dropped far.
   * Returns [{ name, tick, pos, key, unsaved, drop }] for drawing dots and outlines.
   */
  function failSpots(result, names, mapWidth) {
    const set = new Set(names);
    const tracks = new Map(((result.track && result.track.players) || []).map((p) => [p.name, p]));
    const saved = new Set(result.saves.filter((s) => set.has(s.savior) && set.has(s.victim))
      .map((s) => s.victim + '|' + s.start));
    const out = [];
    for (const p of result.players) {
      if (!set.has(p.name)) continue;
      for (const r of p.runs) {
        if (r[1] <= W.failThreshold || r[4]) continue;
        const tr = tracks.get(p.name);
        const end = freezeEnd(tr, r[0], r[0] + r[1]);
        const p0 = posAt(tr, r[0]);
        if (!p0) continue;
        const drop = ownDrop(tr, r[0], end).drop;
        out.push({ name: p.name, tick: r[0], pos: p0, key: areaKey(p0, mapWidth),
          unsaved: !saved.has(p.name + '|' + r[0]), drop });
      }
    }
    return out;
  }

  DDA.Rank = { RATING_START, RATING_SPAN, rank, score, failSpots, teamGroups, areaKey, markedParts, clock, AREA, TIERS, BANDS, WEIGHTS: W };
})(globalThis);
