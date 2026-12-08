/*
 * Runs the heavy parsing in a background thread ("Web Worker") so the page stays responsive.
 * Analogy: the page is the front-of-house waiter, the worker is the kitchen. The waiter hands
 * over the order (the file), keeps smiling at the customer, and gets called when the food is ready.
 */
importScripts('huffman.js', 'snapshot.js', 'demo-parser.js', 'freeze-analyzer.js', 'map-reader.js', 'heat-analyzer.js', 'save-analyzer.js', 'team-analyzer.js', 'jump-analyzer.js', 'emote-analyzer.js', 'chat-analyzer.js', 'move-analyzer.js', 'aled-analyzer.js', 'core-predict.js?v=20261202a', 'track-analyzer.js?v=20261204a');

/** The game layer of the demo's embedded map, or null (Aleds and the heatmap need it). */
async function readEmbeddedMap(buffer, info) {
  if (info.mapSize <= 0) return { map: null, error: 'this demo has no embedded map' };
  try {
    return { map: await DDA.readMap(new Uint8Array(buffer, info.mapOffset, info.mapSize)), error: null };
  } catch (err) {
    return { map: null, error: err && err.message ? err.message : String(err) };
  }
}

self.onmessage = async (event) => {
  try {
    const buffer = event.data.buffer;

    // The fun page only needs the silly counters. Skipping the map, heat and save
    // collectors makes it much quicker on big demos (no map unpacking).
    if (event.data.funOnly) {
      // Aleds need the game layer (which tiles are freeze) and the hammer saves.
      const { map } = await readEmbeddedMap(buffer, DDA.readHeader(buffer));
      const jumps = new DDA.JumpCollector();
      const emotes = new DDA.EmoteCollector();
      const chat = new DDA.ChatCollector();
      // A/D presses only count while alive, and "frozen" comes from the freeze collector.
      const freeze = new DDA.FreezeCollector();
      const moves = new DDA.MoveCollector();
      const saves = new DDA.SaveCollector();
      const aleds = new DDA.AledCollector(map);
      const fix = new DDA.PositionFixer(map); // positions between server updates (js/core-predict.js)
      const { header, skipped } = DDA.parseDemo(
        buffer,
        (tick, raw) => {
          const snap = fix.wrap(tick, raw);
          jumps.onSnapshot(tick, snap);
          emotes.onSnapshot(tick, snap);
          chat.onSnapshot(tick, snap);
          freeze.onSnapshot(tick, snap);
          moves.onSnapshot(tick, snap, freeze);
          saves.onSnapshot(tick, snap);
          aleds.onSnapshot(tick, snap, freeze, saves);
        },
        (fraction) => self.postMessage({ type: 'progress', fraction }),
        (tick, msg) => { emotes.onMessage(tick, msg); chat.onMessage(tick, msg); }
      );
      freeze.finish();
      saves.finish();
      aleds.finish(saves);
      self.postMessage({
        type: 'done', header, skipped,
        fun: {
          jumps: jumps.result(), emotes: emotes.result(), chat: chat.result(), moves: moves.result(),
          aleds: aleds.result(freeze.result().players),
        },
      });
      return;
    }

    // The ranking page needs freezes, saves, teams and where everyone was over
    // time (js/track-analyzer.js), plus the map to draw and mark parts on.
    if (event.data.rankOnly) {
      const info = DDA.readHeader(buffer);
      const { map, error: mapError } = await readEmbeddedMap(buffer, info);
      const freeze = new DDA.FreezeCollector();
      const saves = new DDA.SaveCollector();
      const teams = new DDA.TeamCollector();
      const track = new DDA.TrackCollector();
      const fix = new DDA.PositionFixer(map); // positions between server updates (js/core-predict.js)
      const { header, skipped } = DDA.parseDemo(
        buffer,
        (tick, raw) => {
          const snap = fix.wrap(tick, raw);
          freeze.onSnapshot(tick, snap);
          saves.onSnapshot(tick, snap);
          teams.onSnapshot(tick, snap);
          track.onSnapshot(tick, snap, freeze);
        },
        (fraction) => self.postMessage({ type: 'progress', fraction }),
        (tick, msg) => teams.onMessage(tick, msg)
      );
      freeze.finish();
      saves.finish();
      const teamData = teams.result();
      self.postMessage({
        type: 'done', header, skipped,
        ...freeze.result(), ...saves.result(),
        teamsRecorded: teamData.teamsRecorded, teamPlayers: teamData.teamPlayers,
        track: track.result(),
        map: map ? {
          width: map.width, height: map.height, grid: map.grid,
          file: new Uint8Array(buffer, info.mapOffset, info.mapSize).slice(),
        } : null,
        mapError,
      });
      return;
    }

    // The heatmap needs the map before the snapshot stream starts, and unpacking
    // it is asynchronous (the browser's own zlib), hence the header read first.
    const info = DDA.readHeader(buffer);
    let map = null, heatError = null;
    if (info.mapSize > 0) {
      try {
        map = await DDA.readMap(new Uint8Array(buffer, info.mapOffset, info.mapSize));
      } catch (err) {
        heatError = err && err.message ? err.message : String(err);
      }
    } else {
      heatError = 'this demo has no embedded map';
    }

    const freeze = new DDA.FreezeCollector();
    const saves = new DDA.SaveCollector();
    const teams = new DDA.TeamCollector();
    const heat = new DDA.HeatCollector(map);
    // The fun page reuses these collectors so it does not have to parse the demo
    // again when the user jumps over from here. They are cheap: the emote and jump
    // collectors only decode a client's name when its ClientInfo actually changes.
    const jumps = new DDA.JumpCollector();
    const emotes = new DDA.EmoteCollector();
    const chat = new DDA.ChatCollector();
    const moves = new DDA.MoveCollector();
    const aleds = new DDA.AledCollector(map);
    const fix = new DDA.PositionFixer(map); // positions between server updates (js/core-predict.js)
    const { header, skipped } = DDA.parseDemo(
      buffer,
      (tick, raw) => {
        const snap = fix.wrap(tick, raw);
        freeze.onSnapshot(tick, snap);
        saves.onSnapshot(tick, snap);
        teams.onSnapshot(tick, snap);
        heat.onSnapshot(tick, snap, freeze);
        jumps.onSnapshot(tick, snap);
        emotes.onSnapshot(tick, snap);
        chat.onSnapshot(tick, snap);
        moves.onSnapshot(tick, snap, freeze);
        aleds.onSnapshot(tick, snap, freeze, saves);
      },
      (fraction) => self.postMessage({ type: 'progress', fraction }),
      (tick, msg) => { teams.onMessage(tick, msg); emotes.onMessage(tick, msg); chat.onMessage(tick, msg); }
    );
    freeze.finish();
    saves.finish();
    aleds.finish(saves);
    const freezeData = freeze.result();
    const teamData = teams.result();
    const heatData = heat.result();
    // The raw map file (a few hundred KB) lets the page draw the map with its real
    // tilesets (js/map-design.js), also when the result is restored from the cache.
    if (heatData) heatData.mapFile = new Uint8Array(buffer, info.mapOffset, info.mapSize).slice();
    self.postMessage({
      type: 'done', header, skipped,
      ...freezeData, ...saves.result(),
      teamsRecorded: teamData.teamsRecorded, teamPlayers: teamData.teamPlayers,
      heat: heatData, heatError,
      fun: {
        jumps: jumps.result(), emotes: emotes.result(), chat: chat.result(), moves: moves.result(),
        aleds: aleds.result(freezeData.players),
      },
    });
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};
