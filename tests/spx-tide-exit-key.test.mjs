// The Starfish wallet's key-recoverable LP exit (`trimExit`, `exitSaltOf` in dapp/starfish/wallet/starfish-v2-wallet.js): the shares an exit keeps so its payout carries
// the plan's reference block, over the real pool arithmetic (AssetTerms), and the exit salt, checked against an HMAC worked out here with node:crypto.
//   node --test tests/spx-tide-exit-key.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const tw = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
tw.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const MOD = 4093n;   // REF_MOD in dapp/spx/tide-lp.js
// pools of each shape a slot has: a share worth more than a unit, about one, and much less than one
const POOLS = [[1, 10_000_000_000n, 9_700_000_000n], [2, 5_000_000_000n, 5_000_000_000n], [4, 1_000_000_000n, 7_300_000_000n], [3, 20_000_000_000n, 10_000_000_000n], [1, 30_000_000_000n, 10_000_000_000n]];

test('trimExit keeps the most shares whose payout has the residue, from the real pool arithmetic, and says what it holds back', () => {
  for (const [asset, pool, shares] of POOLS) {
    const terms = new tw.AssetTerms(asset, pool, shares);
    try {
      for (const value of [123_456_789n, 50_000_000n, 7_777_777n]) for (const r of [0n, 1n, 5n, 2047n, MOD - 1n]) {
        const full = BigInt(terms.bought(value, 0n)), fullPaid = BigInt(terms.paidOut(full));
        const t = T.trimExit(terms, value, MOD, r);
        assert.ok(t, `asset ${asset} value ${value} r ${r}`);
        assert.equal(t.paid % MOD, r); assert.equal(t.paid, BigInt(terms.paidOut(t.shares)), 'the payout is what the chain pays for those shares');
        assert.ok(t.shares <= full && t.shares > 0n); assert.equal(t.heldShares, full - t.shares); assert.equal(t.heldUnits, fullPaid - t.paid);
        assert.ok(t.shares === 1n || BigInt(terms.paidOut(t.shares - 1n)) < t.paid, 'the fewest shares that pay it: the rest stay in the change note');
        // no larger payout of the residue is paid by any number of shares up to all of them
        for (let s = t.shares + 1n, last = t.paid; s <= full; s++) { const p = BigInt(terms.paidOut(s)); if (p !== last) { assert.notEqual(p % MOD, r, `${s} shares pay ${p}, a larger payout with the residue`); last = p; } }
        const q = pool / shares + 1n;
        assert.ok(t.heldUnits < (q + 1n) * MOD, `held back ${t.heldUnits} units at asset ${asset}, about ${q} units a share`);
      }
      assert.equal(T.trimExit(terms, 3n, MOD, 4000n), null, 'too small for the residue: nothing, and the page says to take out more');
      assert.throws(() => T.trimExit(terms, 100n, MOD, MOD), /residue is below its modulus/);
    } finally { terms.free?.(); }
  }
});

test('the exit salt is HMAC-SHA256 of the wallet seed over its label, the deployment binding and the index (worked out again with node:crypto)', async () => {
  const root = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff), lander = '0x0000000042f1e6b752c846853c337fa0d767004d';
  const seed = Buffer.from(tw.seedFromRoot(root));
  const theirs = (chainId, at, k) => {
    const binding = createHash('sha256').update(Buffer.concat([Buffer.from('tacit-v2-chain'), Buffer.from(BigInt(chainId).toString(16).padStart(64, '0'), 'hex'), Buffer.from(at.slice(2), 'hex')])).digest();
    const k4 = Buffer.alloc(4); k4.writeUInt32BE(k);
    return '0x' + createHmac('sha256', seed).update(Buffer.concat([Buffer.from('tacit-v2-lp-exit-salt'), binding, k4])).digest('hex');
  };
  const seen = new Set();
  for (const k of [0, 1, 2, 4095, 0xffffffff]) {
    const s = await T.exitSaltOf(root, 1, lander, k);
    assert.equal(s, theirs(1, lander, k), `k ${k}`); assert.match(s, /^0x[0-9a-f]{64}$/); seen.add(s);
    assert.equal(await T.exitSaltOf(root, 1, lander, k), s, 'the same key gives the same salt again');
  }
  assert.equal(seen.size, 5, 'each index its own salt');
  assert.notEqual(await T.exitSaltOf(root, 1, '0x' + '11'.repeat(20), 0), theirs(1, lander, 0), 'another deployment, another salt');
  assert.notEqual(await T.exitSaltOf(root, 10, lander, 0), theirs(1, lander, 0), 'another chain, another salt');
  const other = Uint8Array.from(root); other[0] ^= 1;
  assert.notEqual(await T.exitSaltOf(other, 1, lander, 0), theirs(1, lander, 0), 'another key, another salt');
  for (const bad of [-1, 1.5, 2 ** 32, NaN]) await assert.rejects(T.exitSaltOf(root, 1, lander, bad), /whole number below 2\^32/, String(bad));
});
