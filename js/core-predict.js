/*
 * Where every tee really is, tick by tick.
 *
 * The server does not send every tee's position every tick. It sends a tee's
 * position and speed at some tick (the "reckoning" tick, the first int of the
 * character item) and sends again only when the tee stops doing what the game would
 * predict, or every 3 s. A falling frozen tee can sit unchanged in the demo for
 * seconds while it really falls 25 tiles (Ephemeral 2:19, brick). The game client
 * fills the gap by running the physics forward, and so does this file: gravity,
 * friction, walking direction, the walls of the game layer and a hook held on a
 * wall, the way DDNet's CCharacterCore does it. A hook on another player is not
 * followed. Checked against the server's next update on three demos: 99% of
 * positions within 0.3 tiles (raw positions: off by up to 9 tiles).
 *
 * Use: const fix = new DDA.PositionFixer(map); then in the snapshot callback
 * snap = fix.wrap(tick, snap) before handing it to the collectors. The wrapped
 * snapshot answers get(TYPE_CHARACTER, id) with a copy whose x, y and speed are
 * predicted for this tick; everything else is the original snapshot.
 * Without a map there are no walls to stop a fall, so nothing is predicted.
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const MAX_CLIENTS = 128;
  const MAX_PREDICT = 300;   // never run the physics more than 6 s ahead

  // DDNet default tunings, per tick.
  const GRAVITY = 0.5;
  const GROUND_SPEED = 10, GROUND_ACCEL = 2, GROUND_FRICTION = 0.5;
  const AIR_SPEED = 5, AIR_ACCEL = 1.5, AIR_FRICTION = 0.95;
  const VELRAMP_START = 550, VELRAMP_RANGE = 2000, VELRAMP_CURVATURE = 1.4;
  const HOOK_DRAG_ACCEL = 3, HOOK_DRAG_SPEED = 15;
  const HOOK_GRABBED = 5;
  const PHYS_SIZE = 28;
  const TILE_SOLID = 1, TILE_NOHOOK = 3;

  function saturatedAdd(min, max, cur, mod) {
    if (mod < 0) { if (cur < min) return cur; cur += mod; return cur < min ? min : cur; }
    if (cur > max) return cur; cur += mod; return cur > max ? max : cur;
  }

  /** Runs DDNet's tee physics forward `ticks` times on core {x, y, vx, vy, dir, hook, hx, hy}. */
  function makePredictor(map) {
    const solid = (x, y) => {
      if (!map) return false;
      let tx = Math.floor(Math.round(x) / 32), ty = Math.floor(Math.round(y) / 32);
      tx = Math.max(0, Math.min(map.width - 1, tx));
      ty = Math.max(0, Math.min(map.height - 1, ty));
      const t = map.grid[ty * map.width + tx];
      return t === TILE_SOLID || t === TILE_NOHOOK;
    };
    const h = PHYS_SIZE / 2;
    const testBox = (x, y) => solid(x - h, y - h) || solid(x + h, y - h) || solid(x - h, y + h) || solid(x + h, y + h);

    function moveBox(c) {
      const dist = Math.hypot(c.vx, c.vy);
      if (dist <= 0.00001) return;
      const max = Math.floor(dist);
      const frac = 1 / (max + 1);
      let x = c.x, y = c.y;
      for (let i = 0; i <= max; i++) {
        let nx = x + c.vx * frac, ny = y + c.vy * frac;
        if (testBox(nx, ny)) {
          let hits = 0;
          if (testBox(x, ny)) { ny = y; c.vy = 0; hits++; }
          if (testBox(nx, y)) { nx = x; c.vx = 0; hits++; }
          if (hits === 0) { ny = y; c.vy = 0; nx = x; c.vx = 0; }
        }
        x = nx; y = ny;
      }
      c.x = x; c.y = y;
    }

    return function predict(c, ticks) {
      for (let k = 0; k < ticks; k++) {
        const grounded = solid(c.x + h, c.y + h + 5) || solid(c.x - h, c.y + h + 5);
        c.vy += GRAVITY;
        const maxSpeed = grounded ? GROUND_SPEED : AIR_SPEED;
        const accel = grounded ? GROUND_ACCEL : AIR_ACCEL;
        if (c.dir < 0) c.vx = saturatedAdd(-maxSpeed, maxSpeed, c.vx, -accel);
        else if (c.dir > 0) c.vx = saturatedAdd(-maxSpeed, maxSpeed, c.vx, accel);
        else c.vx *= grounded ? GROUND_FRICTION : AIR_FRICTION;
        // A hook held on a wall pulls the tee towards it (hooks on players are not followed).
        if (c.hook === HOOK_GRABBED) {
          const dx = c.hx - c.x, dy = c.hy - c.y, d = Math.hypot(dx, dy);
          if (d > 46) {
            let hx = dx / d * HOOK_DRAG_ACCEL, hy = dy / d * HOOK_DRAG_ACCEL;
            if (hy > 0) hy *= 0.3;
            hx *= (hx < 0 && c.dir < 0) || (hx > 0 && c.dir > 0) ? 0.95 : 0.75;
            const nvx = c.vx + hx, nvy = c.vy + hy, nl = Math.hypot(nvx, nvy);
            if (nl < HOOK_DRAG_SPEED || nl < Math.hypot(c.vx, c.vy)) { c.vx = nvx; c.vy = nvy; }
          }
        }
        const speed = Math.hypot(c.vx, c.vy) * 50;
        const ramp = speed < VELRAMP_START ? 1 : 1 / Math.pow(VELRAMP_CURVATURE, (speed - VELRAMP_START) / VELRAMP_RANGE);
        c.vx *= ramp;
        moveBox(c);
        c.vx /= ramp;
        // The client keeps whole pixels and 1/256 of speed between ticks.
        c.x = Math.round(c.x); c.y = Math.round(c.y);
        c.vx = Math.round(c.vx * 256) / 256; c.vy = Math.round(c.vy * 256) / 256;
      }
      return c;
    };
  }

  class PositionFixer {
    /** @param {{width:number,height:number,grid:Uint8Array}|null} map  game layer (walls) */
    constructor(map) {
      this.predict = map ? makePredictor(map) : null;
      this.cores = new Array(MAX_CLIENTS).fill(null); // predicted core per client id
    }

    wrap(tick, snap) {
      if (!this.predict) return snap;
      const fixer = this;
      const cache = new Map();
      const wrapped = Object.create(snap);
      wrapped.get = function (type, id) {
        const item = snap.get(type, id);
        if (type !== DDA.TYPE_CHARACTER || id < 0 || id >= MAX_CLIENTS) return item;
        if (cache.has(id)) return cache.get(id);
        const out = fixer._fix(tick, id, item);
        cache.set(id, out);
        return out;
      };
      // Tees that left the snapshot start fresh when they come back.
      for (let cid = 0; cid < MAX_CLIENTS; cid++) {
        if (this.cores[cid] && !snap.get(DDA.TYPE_CHARACTER, cid)) this.cores[cid] = null;
      }
      return wrapped;
    }

    _fix(tick, cid, ch) {
      if (!ch) { this.cores[cid] = null; return ch; }
      // ch: [reckoning tick, x, y, vel x * 256, vel y * 256, angle, direction, jumped,
      //      hooked player, hook state, hook tick, hook x, hook y, ...]
      let c = this.cores[cid];
      if (!c || c.rtick !== ch[0] || c.tick > tick) {
        c = { rtick: ch[0], tick: ch[0], x: ch[1], y: ch[2], vx: ch[3] / 256, vy: ch[4] / 256, dir: ch[6],
          hook: ch[8] === -1 ? ch[9] : 0, hx: ch[11], hy: ch[12] };
        this.cores[cid] = c;
      }
      if (tick <= c.rtick) return ch;
      const ahead = Math.min(MAX_PREDICT, tick - c.tick);
      if (ahead > 0) { this.predict(c, ahead); c.tick = tick; }
      const out = ch.slice();
      out[1] = Math.round(c.x); out[2] = Math.round(c.y);
      out[3] = Math.round(c.vx * 256); out[4] = Math.round(c.vy * 256);
      return out;
    }
  }

  DDA.makePredictor = makePredictor;
  DDA.PositionFixer = PositionFixer;
})(globalThis);
