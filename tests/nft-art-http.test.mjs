// Pictures for a collection served over http (worker/src/png-thumb.js, nft-art-http.js): the PNG codec on every kind it takes, the thumbnail's shape and bytes, what is
// refused, that the picture comes from the address the site builds, and that a card is made once.
//   node --test tests/nft-art-http.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodePng, shrink, encodePng, thumbnail } from '../worker/src/png-thumb.js';
import { makeHttpArt } from '../worker/src/nft-art-http.js';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (u) => { let c = 0xffffffff; for (const b of u) c = crcT[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const o = Buffer.alloc(12 + data.length); o.writeUInt32BE(data.length, 0); o.write(type, 4, 'latin1'); Buffer.from(data).copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + data.length)), 8 + data.length); return o; };
// a PNG made by hand: `rows` are the unfiltered scanlines, each filtered with `filters[y]`
function png({ w, h, depth = 8, color = 2, rows, filters = [], plte = null, trns = null, interlace = 0 }) {
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color], bpp = ch * depth / 8, stride = w * bpp, out = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const f = filters[y] ?? 0; out[y * (stride + 1)] = f;
    for (let i = 0; i < stride; i++) {
      const x = rows[y][i], a = i >= bpp ? rows[y][i - bpp] : 0, u = y ? rows[y - 1][i] : 0, c = y && i >= bpp ? rows[y - 1][i - bpp] : 0;
      let v; if (f === 0) v = x; else if (f === 1) v = x - a; else if (f === 2) v = x - u; else if (f === 3) v = x - ((a + u) >> 1);
      else { const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c); v = x - (pa <= pb && pa <= pc ? a : pb <= pc ? u : c); }
      out[y * (stride + 1) + 1 + i] = v & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = color; ihdr[12] = interlace;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), ...(plte ? [chunk('PLTE', plte)] : []), ...(trns ? [chunk('tRNS', trns)] : []), chunk('IDAT', deflateSync(out)), chunk('IEND', Buffer.alloc(0))]);
}
const noise = (n, seed = 7) => { let s = seed; return Array.from({ length: n }, () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s & 0xff; }); };

test('every filter and the supported colour kinds decode to the pixels they were made from', () => {
  const w = 5, h = 5;
  const rgb = Array.from({ length: h }, (_, y) => noise(w * 3, y + 1));
  for (const filters of [[0, 0, 0, 0, 0], [1, 2, 3, 4, 0], [4, 4, 4, 4, 4], [2, 1, 4, 3, 2]]) {
    const d = decodePng(png({ w, h, color: 2, rows: rgb, filters }));
    assert.equal(d.w, 5); assert.equal(d.h, 5);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) assert.deepEqual([...d.rgba.slice((y * w + x) * 4, (y * w + x) * 4 + 4)], [rgb[y][x * 3], rgb[y][x * 3 + 1], rgb[y][x * 3 + 2], 255], `filters ${filters}`);
  }
  const rgba = Array.from({ length: h }, (_, y) => noise(w * 4, y + 9));
  const d6 = decodePng(png({ w, h, color: 6, rows: rgba, filters: [4, 3, 2, 1, 0] }));
  assert.deepEqual([...d6.rgba.slice(0, 4)], rgba[0].slice(0, 4));
  const grey = Array.from({ length: h }, (_, y) => noise(w, y + 3));
  assert.deepEqual([...decodePng(png({ w, h, color: 0, rows: grey })).rgba.slice(0, 4)], [grey[0][0], grey[0][0], grey[0][0], 255]);
  const ga = Array.from({ length: h }, (_, y) => noise(w * 2, y + 5));
  assert.deepEqual([...decodePng(png({ w, h, color: 4, rows: ga })).rgba.slice(0, 4)], [ga[0][0], ga[0][0], ga[0][0], ga[0][1]]);
  const idx = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (x + y) % 3));
  const pal = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255]);
  const dp = decodePng(png({ w, h, color: 3, rows: idx, plte: pal, trns: Buffer.from([255, 128, 255]) }));
  assert.deepEqual([...dp.rgba.slice(0, 4)], [255, 0, 0, 255]); assert.deepEqual([...dp.rgba.slice(4, 8)], [0, 255, 0, 128]);
  const r16 = Array.from({ length: h }, (_, y) => noise(w * 6, y + 2));
  assert.equal(decodePng(png({ w, h, depth: 16, color: 2, rows: r16 })).rgba[0], r16[0][0], 'a 16-bit sample keeps its high byte');
});

test('what it does not take is refused: not a PNG, interlaced, other depths, too big, cut short', () => {
  assert.throws(() => decodePng(Buffer.from('hello world, not a png at all, definitely not')), /not a PNG/);
  const ok = png({ w: 2, h: 2, rows: [noise(6), noise(6, 2)] });
  assert.throws(() => decodePng(png({ w: 2, h: 2, rows: [noise(6), noise(6, 2)], interlace: 1 })), /interlaced/);
  assert.throws(() => decodePng(ok, { maxPixels: 3 }), /too large/);
  assert.throws(() => decodePng(ok.subarray(0, ok.length - 20)), /truncated|too short|PNG/);
  const bad = Buffer.from(ok); bad[ok.indexOf('IDAT') + 4] ^= 0xff;                       // damaged data
  assert.throws(() => decodePng(bad));
});

test('shrinking averages by area, keeps colours, and turns see-through pixels white', () => {
  const rgba = new Uint8Array(4 * 4 * 4); for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const o = (y * 4 + x) * 4; const left = x < 2; rgba.set(left ? [200, 0, 0, 255] : [0, 0, 200, 255], o); }
  const s = shrink({ w: 4, h: 4, rgba }, 2, 2);
  assert.deepEqual([...s.rgb.slice(0, 3)], [200, 0, 0]); assert.deepEqual([...s.rgb.slice(3, 6)], [0, 0, 200]);
  const half = shrink({ w: 4, h: 4, rgba }, 1, 1); assert.deepEqual([...half.rgb], [100, 0, 100]);
  const clear = new Uint8Array(4 * 4); // one clear pixel
  assert.deepEqual([...shrink({ w: 1, h: 1, rgba: clear }, 1, 1).rgb], [255, 255, 255]);
});

test('a thumbnail is a valid smaller PNG of the shape asked, and fewer colours make it smaller', () => {
  // a grainy picture, as a photograph or soft art is: noise of a few levels over a slow change
  const w = 200, h = 250, grain = noise(w * 3 * h, 11), rows = Array.from({ length: h }, (_, y) => Array.from({ length: w * 3 }, (_, i) => 60 + ((y + (i >> 3)) >> 1) + (grain[y * w * 3 + i] % 14)));
  const big = png({ w, h, rows, filters: rows.map((_, y) => y % 5) });
  const t8 = thumbnail(big, 40, 50), t6 = thumbnail(big, 40, 50, { bits: 6 });
  const d = decodePng(t8); assert.equal(d.w, 40); assert.equal(d.h, 50);
  assert.ok(t6.length < t8.length, `${t6.length} < ${t8.length}`);
  const back = decodePng(encodePng(shrink(decodePng(big), 40, 50)));
  assert.deepEqual([...back.rgba.slice(0, 16)], [...d.rgba.slice(0, 16)], 'the encoder and decoder agree');
});

// ── the art module ──
const SET = { key: 'milady', metaUrl: (id) => `https://m.example/json/${id}`, imageUrl: (id) => `https://m.example/img/${id}.png` };
const memKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const bigPng = png({ w: 20, h: 25, rows: Array.from({ length: 25 }, (_, y) => noise(60, y + 1)) });
const fetcher = (over = {}) => { const calls = []; const f = async (url) => {
  calls.push(url);
  if (over[url]) return over[url];
  if (url.startsWith('https://m.example/json/')) return { ok: true, headers: new Map(), arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ name: 'Milady 1', description: 'd', image: 'https://evil.example/steal.png', attributes: [{ trait_type: 'Hat', value: 'cap' }, { trait_type: 'Bad', value: { a: 1 } }] })).buffer };
  if (url.startsWith('https://m.example/img/')) return { ok: true, headers: new Map(), arrayBuffer: async () => bigPng.buffer.slice(bigPng.byteOffset, bigPng.byteOffset + bigPng.length) };
  throw new Error('unexpected ' + url);
}; return { f, calls }; };

test('the picture comes from the address the site builds, never the one the JSON names, and the text is cleaned', async () => {
  const { f, calls } = fetcher(), art = makeHttpArt({ kv: memKv(), fetchImpl: f, width: 8, height: 10 });
  const v = await art.art(SET, '1');
  assert.deepEqual(calls, ['https://m.example/json/1', 'https://m.example/img/1.png'], 'no request to the JSON\'s own image address');
  assert.match(v.image, /^data:image\/png;base64,/); assert.equal(v.name, 'Milady 1');
  assert.deepEqual(v.attributes, [{ trait_type: 'Hat', value: 'cap' }]);
  const d = decodePng(Buffer.from(v.image.split(',')[1], 'base64')); assert.equal(d.w, 8); assert.equal(d.h, 10);
});

test('a card is made once (memory, then the KV after a restart), and two asks at once share one making', async () => {
  const kv = memKv(), { f, calls } = fetcher(), a1 = makeHttpArt({ kv, fetchImpl: f, width: 8, height: 10 });
  await Promise.all([a1.art(SET, '2'), a1.art(SET, '2'), a1.art(SET, '2')]);
  assert.equal(calls.length, 2, 'one JSON and one picture for three asks');
  await a1.art(SET, '2'); assert.equal(calls.length, 2);
  const a2 = makeHttpArt({ kv, fetchImpl: f, width: 8, height: 10 });       // a restart: the KV has it
  assert.equal((await a2.art(SET, '2')).name, 'Milady 1'); assert.equal(calls.length, 2);
  assert.ok(kv.m.has('nft:art:milady:2'));
});

test('a refusing server, a picture too big, and a picture that is not a PNG are errors, kept nowhere', async () => {
  const kv = memKv();
  await assert.rejects(makeHttpArt({ kv, fetchImpl: fetcher({ 'https://m.example/img/3.png': { ok: false, status: 503, headers: new Map() } }).f }).art(SET, '3'), /HTTP 503/);
  const huge = { ok: true, headers: new Map([['content-length', '99999999']]), arrayBuffer: async () => new ArrayBuffer(8) };
  await assert.rejects(makeHttpArt({ kv, fetchImpl: fetcher({ 'https://m.example/img/4.png': huge }).f }).art(SET, '4'), /too large/);
  const junk = { ok: true, headers: new Map(), arrayBuffer: async () => new TextEncoder().encode('<html>not a picture</html>').buffer };
  await assert.rejects(makeHttpArt({ kv, fetchImpl: fetcher({ 'https://m.example/img/5.png': junk }).f }).art(SET, '5'), /not a PNG/);
  assert.equal([...kv.m.keys()].length, 0);
});

test('a streamed image is cancelled when it exceeds the byte limit', async () => {
  let cancelled = false;
  const image = new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(10)); },
    pull(c) { c.close(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }));
  const { f } = fetcher({ [SET.imageUrl('6')]: image });
  await assert.rejects(makeHttpArt({ fetchImpl: f, maxImage: 9 }).art(SET, '6'), /too large/);
  assert.equal(cancelled, true);
});
