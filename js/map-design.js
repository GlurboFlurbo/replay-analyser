/*
 * Draws the map the way it looks in the game, for the heatmap background.
 *
 * map-reader.js only pulls out the game layer (solid / freeze / ...), which is
 * enough to count where players stood but looks nothing like the map. This file
 * reads the rest of the same embedded map file: the images (tilesets), the
 * groups and their tile and quad layers, and paints them with canvas 2D.
 *
 * Analogy: the game layer is the architect's floor plan; this is the painted
 * set on top of it.
 *
 * What is drawn, and what is not:
 * - Every layer in a group with 100% parallax and its offset (that is the part
 *   that scrolls 1:1 with the players, i.e. the map itself): tile layers with
 *   their tileset, colour, flips and rotation, and quad layers (textured or
 *   colour-gradient shapes).
 * - The background of a 0% parallax group (the sky gradient) fills the view.
 * - Not drawn: groups with any other parallax (distant mountains, clouds). They
 *   move against the map as the camera moves, so a still overview has no single
 *   right place for them. Envelopes (animated colours / positions) are taken at
 *   their resting value. Physics layers (game, front, tele, ...) stay hidden, as
 *   in the game with entities off.
 *
 * Embedded images come straight from the map; external ones ("grass_main",
 * "generic_unhookable", ...) are the standard mapres shipped in mapres/.
 *
 * Rendering cost: the whole map is drawn once at 1 pixel per tile (each tile's
 * average colour) for the zoomed-out view, and in 512-pixel chunks at 4..64
 * pixels per tile on demand when zoomed in. Chunks are cached.
 */
(function (g) {
  const DDA = (g.DDA = g.DDA || {});

  const ITEM_IMAGE = 2, ITEM_GROUP = 4, ITEM_LAYER = 5;
  const LAYER_TILES = 2, LAYER_QUADS = 3;
  const TILE = 32;              // world pixels per tile
  const QUAD_INTS = 38;         // 5 points, 4 colours, 4 tex coords, 4 envelope ints
  const FLAG_XFLIP = 1, FLAG_YFLIP = 2, FLAG_ROTATE = 8;
  const CHUNK_PX = 512;         // size of one cached chunk canvas
  const MAX_CHUNKS = 64;        // ~64 MB of cached chunks at most
  const MAPRES = 'mapres/';

  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, w);
    c.height = Math.max(1, h);
    return c;
  }

  /** The map's item and data tables (same layout as in map-reader.js). */
  function parseFile(bytes) {
    const m = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const I = (o) => m.getInt32(o, true);
    if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'DATA') throw new Error('no DATA header');
    const numItemTypes = I(16), numItems = I(20), numData = I(24), itemSize = I(28), dataSize = I(32);
    let p = 36 + 12 * numItemTypes;
    const itemOffsets = [];
    for (let i = 0; i < numItems; i++) itemOffsets.push(I(p + 4 * i));
    p += 4 * numItems;
    const dataOffsets = [];
    for (let i = 0; i < numData; i++) dataOffsets.push(I(p + 4 * i));
    p += 4 * numData;
    if (I(4) === 4) p += 4 * numData;
    const itemStart = p, dataStart = p + itemSize;

    const items = [];
    for (let i = 0; i < numItems; i++) {
      const s = itemStart + itemOffsets[i];
      if (s + 8 > dataStart) continue;
      const typeId = I(s), size = I(s + 4);
      const n = size >> 2;
      if (s + 8 + 4 * n > dataStart) continue;
      const ints = new Int32Array(n);
      for (let j = 0; j < n; j++) ints[j] = I(s + 8 + 4 * j);
      items.push({ type: typeId >>> 16, id: typeId & 0xffff, ints });
    }
    const data = (index) => {
      if (index < 0 || index >= numData) return Promise.reject(new Error('bad data index'));
      const from = dataOffsets[index];
      const to = index + 1 < numData ? dataOffsets[index + 1] : dataSize;
      return inflate(new Uint8Array(bytes.buffer, bytes.byteOffset + dataStart + from, to - from));
    };
    const ofType = (t) => items.filter((it) => it.type === t).sort((a, b) => a.id - b.id);
    return { ofType, data };
  }

  function cString(bytes) {
    let end = bytes.indexOf(0);
    if (end < 0) end = bytes.length;
    let s = '';
    for (let i = 0; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  function loadPng(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = canvas(img.naturalWidth, img.naturalHeight);
        c.getContext('2d').drawImage(img, 0, 0);
        resolve(c);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  async function loadImage(file, it) {
    const v = it.ints;
    const width = v[1], height = v[2], external = v[3];
    let name = '';
    try { name = cString(await file.data(v[4])); } catch (e) { /* unnamed */ }
    if (external) return loadPng(MAPRES + encodeURIComponent(name) + '.png');
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;
    const raw = await file.data(v[5]);
    const rgb = v[0] >= 2 && v.length > 6 && v[6] === 0; // 0.7 maps may store RGB
    const px = new Uint8ClampedArray(width * height * 4);
    if (rgb) {
      if (raw.length < width * height * 3) return null;
      for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
        px[i] = raw[j]; px[i + 1] = raw[j + 1]; px[i + 2] = raw[j + 2]; px[i + 3] = 255;
      }
    } else {
      if (raw.length < px.length) return null;
      px.set(raw.subarray(0, px.length));
    }
    const c = canvas(width, height);
    c.getContext('2d').putImageData(new ImageData(px, width, height), 0, 0);
    return c;
  }

  /** Tile data is 4 bytes per tile; maps saved by 0.7 tools may run-length it ("skip"). */
  function expandTiles(raw, count) {
    if (raw.length === count * 4) return raw;
    const out = new Uint8Array(count * 4);
    let o = 0;
    for (let i = 0; i + 3 < raw.length && o < out.length; i += 4) {
      const repeat = raw[i + 2] + 1;
      for (let r = 0; r < repeat && o < out.length; r++, o += 4) {
        out[o] = raw[i]; out[o + 1] = raw[i + 1];
      }
    }
    return out;
  }

  class MapDesign {
    constructor(width, height) {
      this.width = width;     // game layer size in tiles, like the heat grid
      this.height = height;
      this.images = [];
      this.layers = [];       // drawable layers, in drawing order
      this.background = null; // { top: [r,g,b], bottom: [r,g,b] }
      this.mini = null;       // 1 pixel per tile canvas of the whole map
      this.chunks = new Map(); // "level:cx:cy" -> canvas, insertion order = LRU
      this.tints = new Map();
      this.averages = new Map();
    }

    /** Copy of a tileset multiplied by a layer colour (the game does this on the GPU). */
    tinted(imageIndex, color) {
      const img = this.images[imageIndex];
      if (!img) return null;
      if (color[0] === 255 && color[1] === 255 && color[2] === 255) return img;
      const key = imageIndex + ':' + color[0] + ',' + color[1] + ',' + color[2];
      let c = this.tints.get(key);
      if (!c) {
        c = canvas(img.width, img.height);
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.globalCompositeOperation = 'destination-in';
        ctx.drawImage(img, 0, 0);
        this.tints.set(key, c);
      }
      return c;
    }

    /** Average colour of each of the 256 tiles of a tileset, as straight RGBA. */
    tileAverages(imageIndex) {
      let avg = this.averages.get(imageIndex);
      if (avg) return avg;
      avg = new Float32Array(256 * 4);
      const img = this.images[imageIndex];
      if (img) {
        // Shrink the 16 x 16 tile sheet to 64 x 64 (4 x 4 samples per tile) first: cheap and plenty.
        const small = canvas(64, 64);
        const sctx = small.getContext('2d', { willReadFrequently: true });
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(img, 0, 0, 64, 64);
        const px = sctx.getImageData(0, 0, 64, 64).data;
        for (let t = 0; t < 256; t++) {
          const bx = (t % 16) * 4, by = (t >> 4) * 4;
          let r = 0, gg = 0, b = 0, a = 0;
          for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
              const o = ((by + y) * 64 + bx + x) * 4, al = px[o + 3];
              r += px[o] * al; gg += px[o + 1] * al; b += px[o + 2] * al; a += al;
            }
          }
          const o = t * 4;
          if (a > 0) { avg[o] = r / a; avg[o + 1] = gg / a; avg[o + 2] = b / a; }
          avg[o + 3] = a / 16;
        }
      }
      this.averages.set(imageIndex, avg);
      return avg;
    }

    /** Whole map at 1 px per tile: average tile colours, quads drawn small. */
    buildMini() {
      const c = canvas(this.width, this.height);
      const ctx = c.getContext('2d');
      for (const L of this.layers) {
        if (L.kind === 'tiles') {
          const w = L.width, h = L.height;
          const img = new ImageData(w, h);
          const px = img.data;
          const avg = L.image >= 0 ? this.tileAverages(L.image) : null;
          if (L.image >= 0 && !this.images[L.image]) continue;
          const [cr, cg, cb] = L.color;
          for (let k = 0, n = w * h; k < n; k++) {
            const index = L.tiles[k * 4];
            if (!index) continue;
            const o = k * 4;
            if (avg) {
              const a = index * 4;
              px[o] = (avg[a] * cr) / 255; px[o + 1] = (avg[a + 1] * cg) / 255; px[o + 2] = (avg[a + 2] * cb) / 255;
              px[o + 3] = avg[a + 3];
            } else {
              px[o] = cr; px[o + 1] = cg; px[o + 2] = cb; px[o + 3] = 255;
            }
          }
          const tmp = canvas(w, h);
          tmp.getContext('2d').putImageData(img, 0, 0);
          ctx.setTransform(1, 0, 0, 1, 0, 0); // a quad layer before may have left its scale behind
          ctx.globalAlpha = L.color[3] / 255;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(tmp, L.offX / TILE, L.offY / TILE);
          ctx.globalAlpha = 1;
        } else {
          this.drawQuads(ctx, L, 1 / TILE, 0, 0);
        }
      }
      this.mini = c;
    }

    /**
     * Draws a tile layer. The context maps world pixels to output pixels with
     * scale k and translation (tx, ty); only tiles in [x0, x1) x [y0, y1) are drawn.
     */
    drawTiles(ctx, L, k, tx, ty, x0, y0, x1, y1) {
      const ox = L.offX / TILE, oy = L.offY / TILE;
      const fx = Math.max(0, Math.floor(x0 - ox)), fy = Math.max(0, Math.floor(y0 - oy));
      const lx = Math.min(L.width, Math.ceil(x1 - ox)), ly = Math.min(L.height, Math.ceil(y1 - oy));
      ctx.globalAlpha = L.color[3] / 255;
      if (L.image < 0) {
        ctx.setTransform(k, 0, 0, k, tx, ty);
        ctx.fillStyle = `rgb(${L.color[0]},${L.color[1]},${L.color[2]})`;
        for (let y = fy; y < ly; y++) {
          for (let x = fx; x < lx; x++) {
            if (L.tiles[(y * L.width + x) * 4]) ctx.fillRect(x * TILE + L.offX, y * TILE + L.offY, TILE, TILE);
          }
        }
        ctx.globalAlpha = 1;
        return;
      }
      const src = this.tinted(L.image, L.color);
      if (!src) { ctx.globalAlpha = 1; return; }
      const sw = src.width / 16, sh = src.height / 16;
      for (let y = fy; y < ly; y++) {
        for (let x = fx; x < lx; x++) {
          const o = (y * L.width + x) * 4;
          const index = L.tiles[o];
          if (!index) continue;
          const flags = L.tiles[o + 1];
          const sx = (index % 16) * sw, sy = (index >> 4) * sh;
          // Centre of the tile in output pixels; flips first, then a 90° turn clockwise.
          const ex = k * ((x + 0.5) * TILE + L.offX) + tx, ey = k * ((y + 0.5) * TILE + L.offY) + ty;
          const mx = flags & FLAG_XFLIP ? -k : k, my = flags & FLAG_YFLIP ? -k : k;
          if (flags & FLAG_ROTATE) ctx.setTransform(0, mx, -my, 0, ex, ey);
          else ctx.setTransform(mx, 0, 0, my, ex, ey);
          ctx.drawImage(src, sx, sy, sw, sh, -TILE / 2, -TILE / 2, TILE, TILE);
        }
      }
      ctx.globalAlpha = 1;
    }

    /** Draws a quad layer with the same world -> output mapping as drawTiles. */
    drawQuads(ctx, L, k, tx, ty) {
      const img = L.image >= 0 ? this.images[L.image] : null;
      if (L.image >= 0 && !img) return;
      const q = L.quads;
      for (let i = 0; i + QUAD_INTS <= q.length; i += QUAD_INTS) {
        const P = (n) => [q[i + n * 2] / 1024 + L.offX, q[i + n * 2 + 1] / 1024 + L.offY];
        const p0 = P(0), p1 = P(1), p2 = P(2), p3 = P(3);
        const col = (n) => [q[i + 10 + n * 4], q[i + 11 + n * 4], q[i + 12 + n * 4], q[i + 13 + n * 4]];
        const c0 = col(0), c1 = col(1), c2 = col(2), c3 = col(3);
        const alpha = (c0[3] + c1[3] + c2[3] + c3[3]) / 4 / 255;
        if (alpha <= 0) continue;
        ctx.setTransform(k, 0, 0, k, tx, ty);
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p3[0], p3[1]); ctx.lineTo(p2[0], p2[1]);
        ctx.closePath();
        if (!img) {
          // Corner colours: a top-to-bottom gradient covers the usual cases (sky, fades).
          const grad = ctx.createLinearGradient(0, (p0[1] + p1[1]) / 2, 0, (p2[1] + p3[1]) / 2);
          const css = (a, b) => `rgba(${(a[0] + b[0]) >> 1},${(a[1] + b[1]) >> 1},${(a[2] + b[2]) >> 1},${(a[3] + b[3]) / 510})`;
          if ((p2[1] + p3[1]) / 2 !== (p0[1] + p1[1]) / 2) {
            grad.addColorStop(0, css(c0, c1));
            grad.addColorStop(1, css(c2, c3));
            ctx.fillStyle = grad;
          } else {
            ctx.fillStyle = css(c0, c3);
          }
          ctx.fill();
          continue;
        }
        // Textured: map texture corners 0, 1, 2 onto the quad corners (an affine
        // map, exact for the rectangles and parallelograms quads nearly always are).
        const T = (n) => [(q[i + 26 + n * 2] / 1024) * img.width, (q[i + 27 + n * 2] / 1024) * img.height];
        const t0 = T(0), t1 = T(1), t2 = T(2);
        const du1 = t1[0] - t0[0], dv1 = t1[1] - t0[1], du2 = t2[0] - t0[0], dv2 = t2[1] - t0[1];
        const det = du1 * dv2 - du2 * dv1;
        if (!det) continue;
        const dx1 = p1[0] - p0[0], dy1 = p1[1] - p0[1], dx2 = p2[0] - p0[0], dy2 = p2[1] - p0[1];
        const a = (dx1 * dv2 - dx2 * dv1) / det, c = (dx2 * du1 - dx1 * du2) / det;
        const b = (dy1 * dv2 - dy2 * dv1) / det, d = (dy2 * du1 - dy1 * du2) / det;
        const e = p0[0] - a * t0[0] - c * t0[1], f = p0[1] - b * t0[0] - d * t0[1];
        const avg = [0, 1, 2].map((j) => (c0[j] + c1[j] + c2[j] + c3[j]) >> 2);
        const src = avg[0] === 255 && avg[1] === 255 && avg[2] === 255 ? img : this.tinted(L.image, avg);
        ctx.save();
        ctx.clip();
        ctx.globalAlpha = alpha;
        ctx.transform(a, b, c, d, e, f);
        ctx.drawImage(src, 0, 0);
        ctx.restore();
      }
    }

    /** Chunk (cx, cy) of the map at `level` pixels per tile, cached. */
    chunk(level, cx, cy, render) {
      const key = level + ':' + cx + ':' + cy;
      const hit = this.chunks.get(key);
      if (hit) {
        this.chunks.delete(key);
        this.chunks.set(key, hit);
        return hit;
      }
      if (!render) return null;
      const tiles = CHUNK_PX / level;
      const x0 = cx * tiles, y0 = cy * tiles;
      const c = canvas(CHUNK_PX, CHUNK_PX);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = level < 64; // tilesets are 64 px per tile: smaller levels shrink them
      const k = level / TILE, tx = -x0 * level, ty = -y0 * level;
      for (const L of this.layers) {
        if (L.kind === 'tiles') this.drawTiles(ctx, L, k, tx, ty, x0, y0, x0 + tiles, y0 + tiles);
        else this.drawQuads(ctx, L, k, tx, ty);
      }
      this.chunks.set(key, c);
      if (this.chunks.size > MAX_CHUNKS) this.chunks.delete(this.chunks.keys().next().value);
      return c;
    }
  }
  MapDesign.CHUNK_PX = CHUNK_PX;

  /** @param {Uint8Array} bytes the embedded map file */
  async function loadDesign(bytes) {
    const file = parseFile(bytes);
    const layers = file.ofType(ITEM_LAYER);
    const groups = file.ofType(ITEM_GROUP);
    const game = layers.find((it) => it.ints[1] === LAYER_TILES && (it.ints[6] & 1));
    if (!game) throw new Error('no game layer');
    const design = new MapDesign(game.ints[4], game.ints[5]);

    design.images = await Promise.all(file.ofType(ITEM_IMAGE).map((it) => loadImage(file, it).catch(() => null)));

    for (const grp of groups) {
      const v = grp.ints;
      const offX = v[1], offY = v[2], paraX = v[3], paraY = v[4], start = v[5], num = v[6];
      const members = layers.slice(start, start + num);
      if (paraX === 0 && paraY === 0 && !design.background) {
        // The sky: the first untextured quad of a camera-fixed group.
        for (const L of members) {
          if (L.ints[1] !== LAYER_QUADS || L.ints[6] >= 0 || L.ints[4] < 1) continue;
          const q = new Int32Array((await file.data(L.ints[5])).buffer);
          if (q.length < QUAD_INTS) continue;
          const c = (n) => [q[10 + n * 4], q[11 + n * 4], q[12 + n * 4]];
          const mix = (a, b) => a.map((x, j) => (x + b[j]) >> 1);
          design.background = { top: mix(c(0), c(1)), bottom: mix(c(2), c(3)) };
          break;
        }
        continue;
      }
      if (paraX !== 100 || paraY !== 100) continue;
      for (const L of members) {
        const t = L.ints;
        if (t[1] === LAYER_TILES) {
          if (t[6] !== 0 || t.length <= 14) continue; // game, front, tele, speedup, switch, tune
          const width = t[4], height = t[5];
          if (width <= 0 || height <= 0 || width * height > 4096 * 4096) continue;
          let tiles;
          try { tiles = expandTiles(await file.data(t[14]), width * height); } catch (e) { continue; }
          design.layers.push({
            kind: 'tiles', width, height, offX, offY, tiles,
            color: [t[7], t[8], t[9], t[10]], image: t[13],
          });
        } else if (t[1] === LAYER_QUADS) {
          if (t[4] < 1) continue;
          let raw;
          try { raw = await file.data(t[5]); } catch (e) { continue; }
          const quads = new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
          design.layers.push({ kind: 'quads', offX, offY, quads, image: t[6] });
        }
      }
    }
    design.buildMini();
    return design;
  }

  DDA.MapDesign = MapDesign;
  DDA.loadMapDesign = loadDesign;
})(globalThis);
