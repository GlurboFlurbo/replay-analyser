/*
 * Records where every player was, 10 times per second, for the ranking page.
 *
 * The heatmap only keeps "how long on each tile"; the ranking also needs "where
 * at this moment" - how far a frozen player dropped, how far away the saver was,
 * and which part of the map someone was in when they failed or saved.
 *
 * Feed it snapshots wrapped by DDA.PositionFixer (js/core-predict.js): the raw
 * demo positions stand still between server updates while a tee really moves.
 *
 * Per player: parallel arrays of tick, x and y (world pixels, 32 per tile), plus
 * the ticks of every jump and every aimed hook (skip detection: someone who lets
 * themselves drop on purpose neither jumps nor aims a hook just before).
 * Memory: an 8-player, 2-hour demo is about 72 000 samples per player.
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const MAX_CLIENTS = 128;
  const SAMPLE = 5; // ticks between samples (10 Hz), same as the heatmap

  class TrackCollector {
    constructor() {
      this.tracks = new Map(); // name -> { t: [], x: [], y: [], jumps: [], hooks: [] }
      this.prevJumped = new Int32Array(MAX_CLIENTS);
      this.prevHook = new Int32Array(MAX_CLIENTS);
    }

    _track(name) {
      let tr = this.tracks.get(name);
      if (!tr) { tr = { t: [], x: [], y: [], jumps: [], hooks: [] }; this.tracks.set(name, tr); }
      return tr;
    }

    onSnapshot(tick, snap, freeze) {
      if (freeze.charType < 0) return;
      // Inputs, every snapshot: ch[7] = jumped bits, ch[9] = hook state (1-3 retracting, 4 = flying, 5 = grabbed).
      for (let cid = 0; cid < MAX_CLIENTS; cid++) {
        const ch = snap.get(DDA.TYPE_CHARACTER, cid);
        if (!ch) { this.prevJumped[cid] = 0; this.prevHook[cid] = 0; continue; }
        const name = freeze.names[cid];
        if (name) {
          if ((ch[7] & ~this.prevJumped[cid]) !== 0) this._track(name).jumps.push(tick);
          // A hook that flies (4) or misses and retracts (1-3): aiming at something.
          // A hook that grabs at once (straight to 5, e.g. idly hooking the ceiling
          // while waiting) is not recorded.
          const aiming = ch[9] >= 1 && ch[9] <= 4, wasAiming = this.prevHook[cid] >= 1 && this.prevHook[cid] <= 4;
          if (aiming && !wasAiming) this._track(name).hooks.push(tick);
        }
        this.prevJumped[cid] = ch[7];
        this.prevHook[cid] = ch[9];
      }
      if (tick % SAMPLE !== 0) return;
      for (let cid = 0; cid < MAX_CLIENTS; cid++) {
        const ch = snap.get(DDA.TYPE_CHARACTER, cid);
        if (!ch) continue;
        const name = freeze.names[cid];
        if (!name) continue;
        const tr = this._track(name);
        tr.t.push(tick);
        tr.x.push(ch[1]);
        tr.y.push(ch[2]);
      }
    }

    result() {
      return {
        sampleTicks: SAMPLE,
        players: [...this.tracks].map(([name, tr]) => ({
          name,
          t: Int32Array.from(tr.t),
          x: Int32Array.from(tr.x),
          y: Int32Array.from(tr.y),
          jumps: Int32Array.from(tr.jumps),
          hooks: Int32Array.from(tr.hooks),
        })),
      };
    }
  }

  DDA.TrackCollector = TrackCollector;
})(globalThis);
