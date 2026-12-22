// The one-file dapp's recovery-phrase sign-in: words <-> root, the seed below it, and the refusals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hmac, sha256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { rootToPhrase, phraseToRoot } from '../dapp/tacit-chain-phrase.js';
import { seedFromRoot } from '../dapp/pool-v2/keys.js';

// phrase.js imports the codec by its site path; load it with that path pointed at the repo file
const src = readFileSync(new URL('../build/tacit-v2-dapp/src/phrase.js', import.meta.url), 'utf8')
  .replace("'/tacit-chain-phrase.js'", JSON.stringify(new URL('../dapp/tacit-chain-phrase.js', import.meta.url).href));
const P = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

const VEC = 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';
const SEED = 'a3751871d3c2f431edc6293ac038dcf275e9767545d6d19e92d92eb91677e825';

test('the BIP-39 7f vector opens root 7f x32 and the known Starfish seed', () => {
  const root = phraseToRoot(VEC);
  assert.equal(bytesToHex(root), '7f'.repeat(32));
  assert.equal(rootToPhrase(root), VEC);
  assert.equal(bytesToHex(hmac(sha256, root, new TextEncoder().encode('tacit-v2-seed'))), SEED);
  assert.equal(bytesToHex(seedFromRoot(root)), SEED);
});

test('fresh roots round-trip, also typed in capitals or as 4-letter prefixes', () => {
  for (let i = 0; i < 1000; i++) {
    const r = P.freshRoot(); const w = rootToPhrase(r);
    assert.deepEqual(phraseToRoot(w), r);
    if (i < 50) {
      assert.deepEqual(phraseToRoot(w.toUpperCase()), r);
      assert.deepEqual(phraseToRoot(w.split(' ').map((x) => x.slice(0, 4)).join('  ')), r);
    }
  }
});

test('a wrong count, an unknown word and a bad check are refused with a plain reason', () => {
  const w = VEC.split(' ');
  assert.throws(() => phraseToRoot(w.slice(0, 23).join(' ')), /24 words; this has 23/);
  assert.throws(() => phraseToRoot(['qqqq', ...w.slice(1)].join(' ')), /Word 1 .* is not/);
  assert.throws(() => phraseToRoot([...w.slice(0, 23), 'zoo'].join(' ')), /check does not match/);
});

test('freshRoot never returns all zero; checkPositions gives three different positions in order', () => {
  let n = 0;
  const r = P.freshRoot((b) => (n++ < 3 ? b.fill(0) : b.fill(9)));
  assert.ok(r.some((b) => b)); assert.equal(n, 4);
  for (let i = 0; i < 200; i++) {
    const p = P.checkPositions();
    assert.equal(p.length, 3); assert.equal(new Set(p).size, 3);
    assert.ok(p.every((x) => x >= 1 && x <= 24)); assert.deepEqual([...p].sort((a, b) => a - b), p);
  }
});
