/*
 * Counts A/D presses (walking left / right) per player, for fun.
 *
 * Demos do not contain anybody's raw keyboard input, but every character item
 * carries m_Direction, the walking direction the server applied that tick:
 * -1 = left (A), 0 = none, 1 = right (D). It is in the snapshot of every visible
 * tee, not just the recording player, so all players can be counted.
 *
 * A press is a change of m_Direction TO left or right (0 -> -1, 1 -> -1, ...),
 * and it only counts while the player is alive, i.e. not frozen. Frozen is
 * decided by FreezeCollector (its frozenNow flags for the current snapshot), so
 * deep and live freeze count as frozen too. The server zeroes the input of a
 * frozen tee, so the first alive snapshot after a freeze, a spectate or an
 * out-of-view gap only sets the starting direction and is never a press: a key
 * still held while thawing is not a new press.
 *
 * Limits: snapshots arrive every tick or every second tick, depending on the
 * server, so a tap shorter than that, or a release and re-press of the same key
 * inside it, can be missed. The numbers are a lower bound.
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const MAX_CLIENTS = 128;
  const CHAR_DIRECTION = 6; // field index in the classic Character item
  const ALIVE_GAP_MAX = 5;  // ticks between two alive snapshots that still count as alive time

  const utf8 = new TextDecoder('utf-8');

  /** Names are packed 4 characters per int, each stored as (char + 128). */
  function intsToString(ints, from, count) {
    const bytes = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const v = ints[from + i];
      bytes[i * 4] = ((v >>> 24) & 0xff) - 128;
      bytes[i * 4 + 1] = ((v >>> 16) & 0xff) - 128;
      bytes[i * 4 + 2] = ((v >>> 8) & 0xff) - 128;
      bytes[i * 4 + 3] = (v & 0xff) - 128;
    }
    bytes[bytes.length - 1] = 0;
    let len = 0;
    while (len < bytes.length && bytes[len] !== 0) len++;
    return utf8.decode(bytes.subarray(0, len));
  }

  class MoveCollector {
    constructor() {
      this.names = new Array(MAX_CLIENTS).fill(null);
      this.infoRefs = new Array(MAX_CLIENTS).fill(null);
      this.lastDir = new Array(MAX_CLIENTS).fill(null); // null = unknown (gap or frozen)
      this.lastAlive = new Array(MAX_CLIENTS).fill(-1);  // tick of the last alive snapshot
      this.players = new Map(); // name -> { name, left, right, aliveTicks }
    }

    /** `freeze` must already have seen this snapshot (its frozenNow is per snapshot). */
    onSnapshot(tick, snap, freeze) {
      for (let cid = 0; cid < MAX_CLIENTS; cid++) {
        const info = snap.get(DDA.TYPE_CLIENT_INFO, cid);
        if (info && info !== this.infoRefs[cid]) {
          this.infoRefs[cid] = info;
          this.names[cid] = intsToString(info, 0, 4);
        }

        const ch = snap.get(DDA.TYPE_CHARACTER, cid);
        const name = this.names[cid];
        if (!ch || ch.length <= CHAR_DIRECTION || !name || freeze.frozenNow[cid]) {
          this.lastDir[cid] = null;
          this.lastAlive[cid] = -1;
          continue;
        }

        let p = this.players.get(name);
        if (!p) {
          p = { name, left: 0, right: 0, aliveTicks: 0 };
          this.players.set(name, p);
        }
        const gap = this.lastAlive[cid] < 0 ? -1 : tick - this.lastAlive[cid];
        if (gap > 0 && gap <= ALIVE_GAP_MAX) p.aliveTicks += gap;
        this.lastAlive[cid] = tick;

        const dir = ch[CHAR_DIRECTION];
        const prev = this.lastDir[cid];
        this.lastDir[cid] = dir;
        if (prev === null || dir === prev) continue;
        if (dir < 0) p.left++;
        else if (dir > 0) p.right++;
      }
    }

    /** Plain data for the page; players are sorted by total presses. */
    result() {
      return {
        players: [...this.players.values()]
          .sort((a, b) => (b.left + b.right) - (a.left + a.right) || a.name.localeCompare(b.name)),
      };
    }
  }

  DDA.MoveCollector = MoveCollector;
})(globalThis);
