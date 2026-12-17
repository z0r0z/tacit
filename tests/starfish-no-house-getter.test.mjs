// The beta chain removes TacitSeatsV2's `HOUSE()` getter (read `house()`, 0xff9b3acf; the house changes hands by proposeHouse / acceptHouse). Nothing the page, the wallet, the leader or the
// node ships may read the old one: a read of it on a beta seats contract reverts. Run: node tests/starfish-no-house-getter.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const sel = (sig) => Buffer.from(keccak_256(new TextEncoder().encode(sig))).subarray(0, 4).toString('hex');
assert.equal(sel('HOUSE()'), '47597162');
assert.equal(sel('house()'), 'ff9b3acf');

const root = new URL('..', import.meta.url).pathname;
const SCAN = ['dapp', 'starfish-leader', 'tacit-leader', 'tools', 'contracts/starfish/node/src', 'contracts/starfish/wallet/src', 'contracts/starfish/e2e', 'server'];
const EXT = new Set(['.js', '.mjs', '.html', '.rs', '.sh', '.json']);
const SKIP = new Set(['node_modules', 'vendor', 'out', 'cache', 'target', 'lib', 'glyph']);
const hits = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name), st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (EXT.has(extname(p)) && st.size < 3_000_000) {
      const text = readFileSync(p, 'utf8');
      if (/\bHOUSE\(\)|47597162/.test(text)) hits.push(p.slice(root.length));
    }
  }
};
for (const d of SCAN) { try { walk(join(root, d)); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
assert.deepEqual(hits, [], `these read the removed HOUSE() getter: ${hits.join(', ')}`);
console.log('starfish beta seats: no reader of HOUSE()');
