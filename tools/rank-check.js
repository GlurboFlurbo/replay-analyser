// Runs the ranking on the hand-ranked demos and prints tiers next to kyube's verdicts.
// node tools/rank-check.js Examples   (from the project folder; needs Node 18+)
const fs = require('fs'), vm = require('vm'), path = require('path');
const J = path.join(__dirname, '..', 'js') + '/';
global.self = global;
for (const f of ['huffman.js', 'snapshot.js', 'demo-parser.js', 'freeze-analyzer.js', 'save-analyzer.js',
  'team-analyzer.js', 'map-reader.js', 'core-predict.js', 'track-analyzer.js', 'rank-engine.js'])
  vm.runInThisContext(fs.readFileSync(J + f, 'utf8'), { filename: f });

async function analyse(file) {
  const b = fs.readFileSync(file);
  const buffer = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  const info = DDA.readHeader(buffer);
  const map = await DDA.readMap(new Uint8Array(buffer, info.mapOffset, info.mapSize));
  const fr = new DDA.FreezeCollector(), sv = new DDA.SaveCollector(), tm = new DDA.TeamCollector(), tk = new DDA.TrackCollector();
  const fix = new DDA.PositionFixer(map);
  DDA.parseDemo(buffer, (t, raw) => { const s = fix.wrap(t, raw); fr.onSnapshot(t, s); sv.onSnapshot(t, s); tm.onSnapshot(t, s); tk.onSnapshot(t, s, fr); },
    () => {}, (t, m) => tm.onMessage(t, m));
  fr.finish(); sv.finish();
  const td = tm.result();
  return { ...fr.result(), ...sv.result(), teamPlayers: td.teamPlayers, track: tk.result(), map };
}

// Parts marked from kyube's notes (tile coordinates of the fails he called out).
const CASES = [
  { file: 'Ephemeral_462.760_TheSunSan.demo', verdict: { brick: 'Impact', TheSunSan: 'low Solid' },
    marks: [[258, 144, 1], [29, 72, 1]] },
  { file: 'Exorcism_466.640_TheSunSan.demo', verdict: { '-.-.-': 'Impact', TheSunSan: 'Solid (slightly below middle)' },
    marks: [[85, 71, 1]] },
  { file: '069_522.920_Kyube.demo', verdict: { Kyube: 'high Impact', ProTaco: 'low Impact' },
    marks: [[166, 43, 2], [172, 40, 2], [162, 39, 2], [115, 34, 2], [110, 36, 2], [100, 38, 2], [201, 73, 1], [204, 84, 1], [145, 26, 1], [138, 35, 1]] },
];

module.exports = { analyse, CASES };
if (require.main === module) (async () => {
  const dir = process.argv[2];
  for (const c of CASES) {
    if (!fs.existsSync(path.join(dir, c.file))) { console.log(`\n${c.file}: not in ${dir}, skipped`); continue; }
    const r = await analyse(path.join(dir, c.file));
    const marks = new Map();
    for (const [x, y, lv] of c.marks) marks.set(DDA.Rank.areaKey([x, y], r.map.width), lv);
    for (const useMarks of [false, true]) {
      const grp = DDA.Rank.teamGroups(r)[0];
      const out = DDA.Rank.rank(r, { names: grp.names, marks: useMarks ? marks : new Map(), mapWidth: r.map.width });
      console.log(`\n${c.file} ${useMarks ? '(with marks)' : '(no marks)'}`);
      for (const p of out.players) {
        console.log(`  ${p.name.padEnd(10)} ${(p.place + ' ' + p.tierName).padEnd(22)} net ${p.net.toFixed(1).padStart(6)}  given ${p.given.toFixed(0).padStart(4)} cost ${p.cost.toFixed(0).padStart(4)}  halves ${p.card.halfNet.map((h) => h.toFixed(1)).join('/')}  big ${p.bigPlays} costly ${p.costlyFails}   kyube: ${c.verdict[p.name]}`);
        for (const n of p.notes) console.log('      ' + n);
      }
    }
  }
})();
