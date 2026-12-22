// The page's unpacker for the wallet's WebAssembly: a function expression the build minifies and writes at the top of the script
// (build.mjs reads this file as text and also runs it on the text it writes, so the page can never carry bytes it cannot read back).
// (text, size) => Promise<ArrayBuffer>. The text is basE91 (91 printable symbols; the same set the build writes with), the bytes under it are a
// raw LZMA1 stream (lc=3, lp=0, pb=0, as `xz --format=raw --lzma1=preset=9e,lc=3,lp=0,pb=0` writes it) and `size` is the length of what it unpacks to.
// It waits one tick first, so the page paints before the work starts.
async (text, size) => {
  await new Promise((r) => setTimeout(r));
  // ---- basE91 -> bytes
  const T = new Int8Array(128), src = new Uint8Array(text.length);
  let k = 0, sp = 0, b = 0, n = 0, v = -1;
  for (let c = 32; c < 127; c++) if (!'`\\$<'.includes(String.fromCharCode(c))) T[c] = k++;
  for (let i = 0; i < text.length; i++) {
    const c = T[text.charCodeAt(i)];
    if (v < 0) { v = c; continue; }
    v += c * 91; b |= v << n; n += (v & 8191) > 88 ? 13 : 14;
    do { src[sp++] = b; b >>= 8; n -= 8; } while (n > 7);
    v = -1;
  }
  if (v >= 0) src[sp++] = b | v << n;
  // ---- LZMA1 -> wasm
  const o = new Uint8Array(size), P = new Uint16Array(7151).fill(1024);
  // P: 0 isMatch, 12 isRep, 24 isRepG0, 36 isRepG1, 48 isRepG2, 60 isRep0Long, 72 posSlot (4x64), 328 posSpecial, 443 align,
  // 459 match lengths, 733 rep lengths (each: choice, choice2, low 8, mid 8, high 256), 1007 literals
  let ip = 5, rg = 4294967295, cd = (src[1] << 24 | src[2] << 16 | src[3] << 8 | src[4]) >>> 0;
  const norm = () => { if (rg < 16777216) { rg *= 256; cd = ((cd << 8) | src[ip++]) >>> 0; } };
  const bit = (i) => {
    const p = P[i], m = (rg >>> 11) * p;
    let r;
    if (cd < m) { rg = m; P[i] = p + (2048 - p >> 5); r = 0; } else { rg -= m; cd -= m; P[i] = p - (p >> 5); r = 1; }
    norm();
    return r;
  };
  const tree = (base, bits) => { let m = 1; for (let i = 0; i < bits; i++) m = m << 1 | bit(base + m); return m - (1 << bits); };
  const rtree = (base, bits) => { let m = 1, r = 0; for (let i = 0; i < bits; i++) { const x = bit(base + m); m = m << 1 | x; r |= x << i; } return r; };
  const len = (base) => bit(base) ? (bit(base + 1) ? 16 + tree(base + 18, 8) : 8 + tree(base + 10, 3)) : tree(base + 2, 3);
  let st = 0, r0 = 0, r1 = 0, r2 = 0, r3 = 0, op = 0;
  while (op < size) {
    if (!bit(st)) {
      const base = 1007 + 768 * ((op ? o[op - 1] : 0) >> 5);
      let m = 1;
      if (st > 6) {
        let mb = o[op - r0 - 1];
        do { const x = mb >> 7 & 1, y = bit(base + (1 + x << 8) + m); mb <<= 1; m = m << 1 | y; if (x != y) break; } while (m < 256);
      }
      while (m < 256) m = m << 1 | bit(base + m);
      o[op++] = m;
      st = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
      continue;
    }
    let l;
    if (bit(12 + st)) {
      if (!bit(24 + st)) {
        if (!bit(60 + st)) { st = st < 7 ? 9 : 11; o[op] = o[op++ - r0 - 1]; continue; }
      } else {
        let d;
        if (!bit(36 + st)) d = r1; else { if (!bit(48 + st)) d = r2; else { d = r3; r3 = r2; } r2 = r1; }
        r1 = r0; r0 = d;
      }
      l = len(733); st = st < 7 ? 8 : 11;
    } else {
      r3 = r2; r2 = r1; r1 = r0;
      l = len(459); st = st < 7 ? 7 : 10;
      const s = tree(72 + 64 * (l > 3 ? 3 : l), 6);
      if (s < 4) r0 = s;
      else {
        const nb = (s >> 1) - 1;
        r0 = (2 | s & 1) * 2 ** nb;
        if (s < 14) r0 += rtree(328 + r0 - s - 1, nb);
        else {
          let x = 0;
          for (let i = nb - 4; i--;) { rg = rg >>> 1; const y = cd >= rg ? 1 : 0; if (y) cd -= rg; x = x * 2 + y; norm(); }
          r0 += x * 16 + rtree(443, 4);
        }
      }
      if (r0 >= size) break;   // the end marker, or a distance no output could reach
    }
    for (l += 2; l-- && op < size;) { o[op] = o[op++ - r0 - 1]; }
  }
  if (op != size) throw new Error('wasm: the packed text is cut');
  return o.buffer;
}
