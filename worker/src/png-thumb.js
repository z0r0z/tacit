// A small PNG made from a big one, with nothing but Node's own zlib: decode (8 or 16 bit, grey, grey+alpha, RGB, RGBA or palette, not interlaced), average down by area, and
// encode again as an opaque RGB PNG. Collections whose pictures sit on their own web server (Milady Maker: 1000 x 1250 px, 1.3 MB each) are shown as thumbnails of this kind,
// made once per card and kept (worker/src/nft-art-http.js), so a page never pulls the full picture and the collection's server never sees a visitor.
import { inflateSync, deflateSync } from 'node:zlib';

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// -> { w, h, rgba: Uint8Array(w * h * 4) }; throws on anything it does not take
export function decodePng(buf, { maxPixels = 25e6, maxInflated = 120e6 } = {}) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 33 || SIG.some((v, i) => b[i] !== v)) throw new Error('not a PNG');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let pos = 8, ihdr = null, plte = null, trns = null;
  const idat = [];
  while (pos + 8 <= b.length) {
    const len = dv.getUint32(pos), type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]), start = pos + 8;
    if (start + len + 4 > b.length) throw new Error('truncated PNG');
    if (type === 'IHDR') ihdr = { w: dv.getUint32(start), h: dv.getUint32(start + 4), depth: b[start + 8], color: b[start + 9], interlace: b[start + 12] };
    else if (type === 'PLTE') plte = b.subarray(start, start + len);
    else if (type === 'tRNS') trns = b.subarray(start, start + len);
    else if (type === 'IDAT') idat.push(b.subarray(start, start + len));
    else if (type === 'IEND') break;
    pos = start + len + 4;
  }
  if (!ihdr || !idat.length) throw new Error('PNG without data');
  const { w, h, depth, color, interlace } = ihdr;
  if (!w || !h || w * h > maxPixels) throw new Error('PNG too large');
  if (interlace !== 0) throw new Error('interlaced PNG not taken');
  if (!(depth === 8 || depth === 16) || !CHANNELS[color]) throw new Error('PNG kind not taken');
  if (color === 3 && (depth !== 8 || !plte)) throw new Error('palette PNG kind not taken');
  const ch = CHANNELS[color], bps = depth / 8, bpp = ch * bps, stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: maxInflated });
  if (raw.length < (stride + 1) * h) throw new Error('PNG data too short');
  // undo the row filters
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i], a = i >= bpp ? px[dst + i - bpp] : 0, u = y ? px[up + i] : 0, c = y && i >= bpp ? px[up + i - bpp] : 0;
      let v;
      if (f === 0) v = x; else if (f === 1) v = x + a; else if (f === 2) v = x + u; else if (f === 3) v = x + ((a + u) >> 1);
      else if (f === 4) { const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? u : c); }
      else throw new Error('bad PNG filter');
      px[dst + i] = v & 0xff;
    }
  }
  // to RGBA (16-bit keeps its high byte)
  const rgba = new Uint8Array(w * h * 4), at = (y, x, k) => px[y * stride + x * bpp + k * bps];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (color === 0) { rgba[o] = rgba[o + 1] = rgba[o + 2] = at(y, x, 0); rgba[o + 3] = 255; }
    else if (color === 4) { rgba[o] = rgba[o + 1] = rgba[o + 2] = at(y, x, 0); rgba[o + 3] = at(y, x, 1); }
    else if (color === 2) { rgba[o] = at(y, x, 0); rgba[o + 1] = at(y, x, 1); rgba[o + 2] = at(y, x, 2); rgba[o + 3] = 255; }
    else if (color === 6) { rgba[o] = at(y, x, 0); rgba[o + 1] = at(y, x, 1); rgba[o + 2] = at(y, x, 2); rgba[o + 3] = at(y, x, 3); }
    else { const i = at(y, x, 0); rgba[o] = plte[i * 3] ?? 0; rgba[o + 1] = plte[i * 3 + 1] ?? 0; rgba[o + 2] = plte[i * 3 + 2] ?? 0; rgba[o + 3] = trns && i < trns.length ? trns[i] : 255; }
  }
  return { w, h, rgba };
}

// Area average down to tw x th (each target pixel is the mean of the source block it covers, edges weighted by overlap), over white where a pixel is see-through -> RGB
export function shrink({ w, h, rgba }, tw, th) {
  const out = new Uint8Array(tw * th * 3), sx = w / tw, sy = h / th;
  for (let ty = 0; ty < th; ty++) {
    const y0 = ty * sy, y1 = (ty + 1) * sy;
    for (let tx = 0; tx < tw; tx++) {
      const x0 = tx * sx, x1 = (tx + 1) * sx;
      let r = 0, g = 0, bl = 0, wt = 0;
      for (let y = Math.floor(y0); y < Math.min(h, Math.ceil(y1)); y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let x = Math.floor(x0); x < Math.min(w, Math.ceil(x1)); x++) {
          const wgt = wy * (Math.min(x + 1, x1) - Math.max(x, x0)), o = (y * w + x) * 4, a = rgba[o + 3] / 255;
          r += wgt * (rgba[o] * a + 255 * (1 - a)); g += wgt * (rgba[o + 1] * a + 255 * (1 - a)); bl += wgt * (rgba[o + 2] * a + 255 * (1 - a)); wt += wgt;
        }
      }
      const o = (ty * tw + tx) * 3;
      out[o] = Math.round(r / wt); out[o + 1] = Math.round(g / wt); out[o + 2] = Math.round(bl / wt);
    }
  }
  return { w: tw, h: th, rgb: out };
}

// An opaque RGB PNG: each row takes whichever of None, Sub, Up or Paeth makes the smaller sum, then the whole is deflated hard
export function encodePng({ w, h, rgb }) {
  const bpp = 3, stride = w * bpp, rows = Buffer.alloc((stride + 1) * h), cand = [0, 1, 2, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < h; y++) {
    const cur = rgb.subarray(y * stride, (y + 1) * stride), prev = y ? rgb.subarray((y - 1) * stride, y * stride) : null;
    let best = 0, bestSum = Infinity;
    [0, 1, 2, 4].forEach((f, k) => {
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, u = prev ? prev[i] : 0, c = prev && i >= bpp ? prev[i - bpp] : 0;
        let v;
        if (f === 0) v = cur[i]; else if (f === 1) v = cur[i] - a; else if (f === 2) v = cur[i] - u;
        else { const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c); v = cur[i] - (pa <= pb && pa <= pc ? a : pb <= pc ? u : c); }
        v &= 0xff; cand[k][i] = v; sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) { bestSum = sum; best = k; }
    });
    rows[y * (stride + 1)] = [0, 1, 2, 4][best];
    rows.set(cand[best], y * (stride + 1) + 1);
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length), t = Buffer.from(type, 'latin1');
    out.writeUInt32BE(data.length, 0); t.copy(out, 4); Buffer.from(data).copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from(SIG), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// the whole job: any supported PNG -> a PNG of tw x th (the picture squeezed to that shape, so the caller names the shape the original has)
// `bits`: colours kept per channel (6 is indistinguishable at thumbnail size and compresses to about a third less)
export function thumbnail(buf, tw, th, { bits = 8 } = {}) {
  const t = shrink(decodePng(buf), tw, th);
  if (bits < 8) { const m = (0xff << (8 - bits)) & 0xff, half = (1 << (8 - bits)) >> 1; for (let i = 0; i < t.rgb.length; i++) t.rgb[i] = Math.min(255, (t.rgb[i] & m) + half); }
  return encodePng(t);
}
