/*
 * Finds "Aleds", for fun: a hammer save through a 1-tile-thick freeze.
 *
 * kyube's definition (2026-11-29). An Aled is a save that passes all of these:
 *   1. it is a hammer save (SaveCollector found the swing that freed the victim);
 *   2. at the moment of the hit, saver and victim are both very close to the freeze,
 *      at most about one tile away from it;
 *   3. a freeze strip exactly one tile thick lies between the two, horizontally
 *      (a wall) or vertically (a floor / ceiling); the victim ends up alive on the
 *      far side of it, not on the saver's side;
 *   4. it is a successful save under the same rules as the statistics page, with its
 *      default settings: the freeze lasted over 1 s and the victim then survives 2 s
 *      without failing again. (The page credits each freeze to its earliest save,
 *      often a hook long before the hammer; for an Aled the hammer is what freed
 *      them, so that tie-break is not applied.)
 *
 * How the geometry is checked. The collector keeps the last few seconds of every
 * player's position, so when SaveCollector reports a hammer save (which happens a
 * few ticks after the hit) we can look back at the hit itself:
 *   - S is the saver at the swing, V the victim at the swing.
 *   - If V is inside a freeze tile, the victim was hammered out of a 1-thick strip;
 *     its position P is then the first spot after the hit where it is out of the
 *     freeze (within 1 s). Otherwise P = V.
 *   - The straight line S -> P must cross freeze and nothing solid. The crossing axis
 *     is the larger of |dx| and |dy|; every freeze tile on the line must have no
 *     freeze neighbour along that axis (that is what "1 tile thick" means).
 *   - The crossed tiles must sit in one column (wall) or one row (floor), and S and P
 *     must both lie alongside that strip, so a hammer around the end or corner of a
 *     freeze strip is not an Aled.
 *   - S and V must each be within NEAR px of a freeze tile on that line.
 *
 * Tile ids are those of the game layer (map-reader.js): 9 = freeze, 1 and 3 = solid
 * (normal and unhookable).
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const MAX_CLIENTS = 128;
  const TILE = 32;
  const TILE_SOLID = 1, TILE_NOHOOK = 3, TILE_FREEZE = 9;
  const TEE_RADIUS = 14;
  const NEAR = TILE + TEE_RADIUS;   // "<= 1 tile away": the tee's body within one tile of the freeze
  const LOOK_AHEAD = 50;            // ticks after the hit to find the victim out of the freeze
  const KEEP_TICKS = 300;           // position history kept (the save is reported a few ticks late)
  const FAIL_TICKS = 50;            // statistics page default: freezes over 1 s are fails
  const SURVIVE_TICKS = 100;        // statistics page default: saved player lives 2 s

  class AledCollector {
    constructor(map) {
      this.map = map;               // { width, height, grid } or null (no map -> no Aleds)
      this.names = new Array(MAX_CLIENTS).fill(null);
      this.infoRefs = new Array(MAX_CLIENTS).fill(null);
      this.frames = [];             // [{ tick, pos: Map(name -> [x, y, frozen]) }], oldest first
      this.seen = 0;                // saves.saves already looked at
      this.waiting = [];            // hammer saves whose look-ahead window is not complete yet
      this.candidates = [];         // geometry passed; success is decided in result()
    }

    /** After freeze.onSnapshot and saves.onSnapshot for the same snapshot. */
    onSnapshot(tick, snap, freeze, saves) {
      if (!this.map) return;
      const pos = new Map();
      for (let cid = 0; cid < MAX_CLIENTS; cid++) {
        const info = snap.get(DDA.TYPE_CLIENT_INFO, cid);
        if (info && info !== this.infoRefs[cid]) {
          this.infoRefs[cid] = info;
          this.names[cid] = DDA.intsToString(info, 0, 4);
        }
        const ch = snap.get(DDA.TYPE_CHARACTER, cid);
        const name = this.names[cid];
        if (!ch || !name) continue;
        pos.set(name, [ch[DDA.CHAR_X], ch[DDA.CHAR_Y], freeze.frozenNow[cid] === 1]);
      }
      this.frames.push({ tick, pos });
      while (this.frames.length && tick - this.frames[0].tick > KEEP_TICKS) this.frames.shift();

      const list = saves.saves;
      for (; this.seen < list.length; this.seen++) {
        const s = list[this.seen];
        if (s.type === 'hammer') this.waiting.push(s);
      }
      if (this.waiting.length) {
        this.waiting = this.waiting.filter((s) => {
          if (tick < s.tick + LOOK_AHEAD) return true;
          this._check(s);
          return false;
        });
      }
    }

    /** Call after the demo ended (and after saves.finish()). */
    finish(saves) {
      if (!this.map) return;
      const list = saves.saves;
      for (; this.seen < list.length; this.seen++) {
        if (list[this.seen].type === 'hammer') this.waiting.push(list[this.seen]);
      }
      for (const s of this.waiting) this._check(s);
      this.waiting = [];
    }

    tile(x, y) {
      const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
      const m = this.map;
      if (tx < 0 || ty < 0 || tx >= m.width || ty >= m.height) return TILE_SOLID;
      return m.grid[ty * m.width + tx];
    }

    tileAt(tx, ty) {
      const m = this.map;
      if (tx < 0 || ty < 0 || tx >= m.width || ty >= m.height) return TILE_SOLID;
      return m.grid[ty * m.width + tx];
    }

    /** Last frame at or before `tick` that shows both players. */
    _frameAt(tick, a, b) {
      for (let i = this.frames.length - 1; i >= 0; i--) {
        const f = this.frames[i];
        if (f.tick > tick) continue;
        if (tick - f.tick > 6) return null;
        if (f.pos.has(a) && f.pos.has(b)) return f;
      }
      return null;
    }

    _check(s) {
      // The swing happened 1-2 ticks before the event tick; the snapshot just before
      // the event shows both players where they were when the hammer hit.
      const f = this._frameAt(s.tick - 1, s.savior, s.victim) || this._frameAt(s.tick, s.savior, s.victim);
      if (!f) return;
      const S = f.pos.get(s.savior), V = f.pos.get(s.victim);

      // Where the victim is "on its side": V itself, or (when it was inside the
      // freeze) the first spot after the hit where it is out of it.
      let P = null;
      if (this.tile(V[0], V[1]) !== TILE_FREEZE) {
        P = V;
      } else {
        for (const g2 of this.frames) {
          if (g2.tick <= f.tick || g2.tick > s.tick + LOOK_AHEAD) continue;
          const q = g2.pos.get(s.victim);
          if (!q) continue;
          if (this.tile(q[0], q[1]) !== TILE_FREEZE && !q[2]) { P = q; break; }
        }
      }
      if (!P) return;
      const geo = this._through(S, P, V);
      if (!geo) return;
      this.candidates.push({
        tick: s.tick, savior: s.savior, victim: s.victim, start: s.start, end: s.end,
        deep: s.deep, axis: geo.axis, sx: S[0], sy: S[1], vx: V[0], vy: V[1],
      });
    }

    /**
     * Does the line S -> P cross exactly one freeze strip that is one tile thick,
     * with nothing solid on the way, and are S and V both near it?
     */
    _through(S, P, V) {
      const dx = P[0] - S[0], dy = P[1] - S[1];
      const len = Math.hypot(dx, dy);
      if (len < 1 || len > 4 * TILE) return null;
      const horizontal = Math.abs(dx) >= Math.abs(dy); // crossing a wall (x) or a floor (y)
      if (this.tile(S[0], S[1]) === TILE_FREEZE || this.tile(P[0], P[1]) === TILE_FREEZE) return null;

      const steps = Math.ceil(len / 2);
      const freezeTiles = [];
      let groups = 0, inFreeze = false;
      let lastKey = -1;
      for (let i = 0; i <= steps; i++) {
        const x = S[0] + (dx * i) / steps, y = S[1] + (dy * i) / steps;
        const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
        const key = ty * 65536 + tx;
        if (key === lastKey) continue;
        lastKey = key;
        const t = this.tileAt(tx, ty);
        if (t === TILE_SOLID || t === TILE_NOHOOK) return null;
        if (t === TILE_FREEZE) {
          if (!inFreeze) groups++;
          inFreeze = true;
          freezeTiles.push([tx, ty]);
        } else {
          inFreeze = false;
        }
      }
      if (groups !== 1) return null;

      // One tile thick along the crossing axis.
      for (const [tx, ty] of freezeTiles) {
        if (horizontal) {
          if (this.tileAt(tx - 1, ty) === TILE_FREEZE || this.tileAt(tx + 1, ty) === TILE_FREEZE) return null;
        } else if (this.tileAt(tx, ty - 1) === TILE_FREEZE || this.tileAt(tx, ty + 1) === TILE_FREEZE) {
          return null;
        }
      }

      // The players face each other ACROSS the strip, not around its end or corner:
      // the crossed tiles share one column (wall) or one row (floor), and both the
      // saver and the victim's spot lie alongside that strip.
      const fixed = horizontal ? 0 : 1;
      if (freezeTiles.some((t) => t[fixed] !== freezeTiles[0][fixed])) return null;
      let lo = Math.min(...freezeTiles.map((t) => t[1 - fixed]));
      let hi = Math.max(...freezeTiles.map((t) => t[1 - fixed]));
      const at = (along, across) => (horizontal ? this.tileAt(across, along) : this.tileAt(along, across));
      const line = freezeTiles[0][fixed];
      while (at(lo - 1, line) === TILE_FREEZE) lo--;
      while (at(hi + 1, line) === TILE_FREEZE) hi++;
      const side = (p) => {
        const v = horizontal ? p[1] : p[0];
        return v >= lo * TILE && v < (hi + 1) * TILE; // centre level with the strip
      };
      if (!side(S) || !side(P)) return null;

      // Both players at most about one tile from that freeze.
      const near = (p) => freezeTiles.some(([tx, ty]) => {
        const cx = Math.max(tx * TILE, Math.min(p[0], tx * TILE + TILE));
        const cy = Math.max(ty * TILE, Math.min(p[1], ty * TILE + TILE));
        return Math.hypot(p[0] - cx, p[1] - cy) <= NEAR;
      });
      if (!near(S) || !near(V)) return null;
      return { axis: horizontal ? 'horizontal' : 'vertical' };
    }

    /**
     * Keeps the candidates that are also successful saves, with the statistics
     * page's default rules. `players` is FreezeCollector.result().players.
     */
    result(players) {
      if (!this.map) return { available: false, aleds: [] };
      const runsOf = new Map(players.map((p) => [p.name, p.runs.slice().sort((a, b) => a[0] - b[0])]));
      const isFail = (r) => r[1] > FAIL_TICKS && !r[4];
      const nextFailAfter = (name, after) => {
        for (const r of runsOf.get(name) || []) if (r[0] > after && isFail(r)) return r[0];
        return Infinity;
      };

      // The statistics page credits each freeze to its earliest save, which is often
      // a hook that held the victim long before the hammer. For an Aled the hammer is
      // what freed them, so it only has to be a successful save itself.
      const aleds = this.candidates.filter((c) =>
        c.end - c.start > FAIL_TICKS && nextFailAfter(c.victim, c.end) - c.end >= SURVIVE_TICKS);
      aleds.sort((a, b) => a.tick - b.tick);
      return { available: true, aleds };
    }
  }

  DDA.AledCollector = AledCollector;
})(globalThis);
