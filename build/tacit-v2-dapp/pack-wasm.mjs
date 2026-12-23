// Writes vendor/wallet-wasm.lzma: the wallet's WebAssembly with its custom sections stripped (as build.mjs does), packed as raw LZMA1 by xz.
//   node build/tacit-v2-dapp/pack-wasm.mjs        (needs the `xz` tool; only to be run when dapp/starfish/wallet/tacit_wallet_v2_bg.wasm changes)
// build.mjs does not need xz: it checks that the packed file unpacks to exactly the stripped wasm, with the page's own decoder.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const b = readFileSync(join(resolve(HERE, '..', '..'), 'dapp', 'starfish', 'wallet', 'tacit_wallet_v2_bg.wasm'));
const keep = [b.subarray(0, 8)];
for (let p = 8; p < b.length;) {
  const start = p, id = b[p++]; let n = 0, s = 0, x;
  do { x = b[p++]; n |= (x & 0x7f) << s; s += 7; } while (x & 0x80);
  if (id !== 0) keep.push(b.subarray(start, p + n));
  p += n >>> 0;
}
const wasm = Buffer.concat(keep);
const packed = execFileSync('xz', ['--format=raw', '--lzma1=preset=9e,lc=3,lp=0,pb=0,nice=273', '-c'], { input: wasm, maxBuffer: 1 << 28 });
writeFileSync(join(HERE, 'vendor', 'wallet-wasm.lzma'), packed);
console.log(`${wasm.length} bytes of wasm -> ${packed.length} bytes packed`);
