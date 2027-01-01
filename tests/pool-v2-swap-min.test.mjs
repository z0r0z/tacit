// The least a swap is for: a lock of sats is never made under SATS_LOCK_MIN, so nothing is quoted, offered or started under it, whatever a
// provider's own policy says. (An ETH lock made for a smaller Bitcoin lock has no other side, and waits for its deadline.)
import assert from 'node:assert/strict';
import { secp, hmac, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { makeAdaptorBtcTx, SATS_LOCK_MIN } from '../dapp/adaptor-btc-tx.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { makeSwapClient } from '../dapp/pool-v2/swap.js';
import { makeSwapPair } from '../dapp/pool-v2/swap-wire.js';
import { swapSecrets } from '../dapp/pool-v2/escrow.js';
import { makeSwapProvider, DEFAULTS } from '../fastbridge-lp/v2/service.mjs';
import { readFileSync } from 'node:fs';

if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
let n = 0;
const test = async (name, f) => { await f(); n++; console.log(`ok ${n} - ${name}`); };
const A = (c) => '0x' + c.repeat(40);
const POOL = A('1'), ESCROW = A('2'), RATE = { num: 30n, den: 1n };   // 30 pool units (1e-8 ETH) for a satoshi
const rpc = async (m) => { if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x2faf080', timestamp: '0x0' }; throw new Error(`no ${m} here`); };
const { prims } = makeBtcWallet({ priv: new Uint8Array(32).fill(7), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('nothing is sent here'); }, fetchFeeRate: async () => 1 });
const btc = { prims, address: 'bc1q', tx: makeAdaptorBtcTx({ prims, kit: null }), feeRate: async () => 1, nextFeeRate: async () => 1, satsCoins: async () => ({ coins: [{ txid: 'a'.repeat(64), vout: 0, value: 300_000 }], pending: 0 }) };
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (v) => void m.set(v.id, v), list: async () => [...m.values()], del: async (k) => void m.delete(k) }; };
const provider = (policy) => makeSwapProvider({
  seed: new Uint8Array(32).fill(3), chainId: 1, pool: POOL, escrow: ESCROW, rpc, btc, policy, rate: () => RATE, eth: { address: A('3') },
  wallet: { sync: async () => {}, balance: () => 10n ** 9n, reserveInner: () => ({ inner: 5n, deposit: 0 }) }, stores: { swaps: kv(), quotes: kv(), meta: kv() },
});
const person = (quoted) => {
  const did = [], kept = new Map();
  const wallet = { swapSecrets: () => swapSecrets(new Uint8Array(32).fill(9), { chainId: 1, pool: POOL }), sync: async () => {}, balance: () => 10n ** 9n, reserveInner: () => { did.push('reserve'); return { inner: 1n, deposit: 0 }; }, releaseDeposit: () => {}, escrowLock: async () => { did.push('ETH LOCK'); return {}; } };
  const client = makeSwapClient({ wallet, rpc, escrow: ESCROW, btc, chainId: 1, pool: POOL, market: () => RATE, storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) }, provider: { quote: async () => quoted } });
  return { client, wallet, did };
};
const future = Math.floor(Date.now() / 1000) + 600;
const quoteOf = (dir, sats, units) => ({ dir, chainId: '1', escrow: ESCROW, sats: String(sats), units: String(units), csvBlocks: 144, expiresAt: future, claimInner: '5', claimFallback: A('3'), providerPub: '02' + '11'.repeat(32), refundXonly: '11'.repeat(32), claimerPub: '02' + '11'.repeat(32) });

await test('the Bitcoin lock itself refuses less', () => {
  const lock = { spk: new Uint8Array(34) };
  assert.throws(() => btc.tx.lockSats({ lock, amount: BigInt(SATS_LOCK_MIN - 1), coins: [], feeRate: 1 }), /at least 20000 sats/);
});
await test('a provider whose policy allows less still says, and quotes, no less', async () => {
  for (const policy of [{ minSats: 10_000 }, { minSats: 0 }, { minSats: undefined }, {}]) {
    const P = provider(policy);
    assert.equal((await P.handle({ method: 'GET', path: '/v2/info' })).body.minSats, String(SATS_LOCK_MIN));
    // 0.005 ETH: about 16,000 sats
    const small = await P.handle({ method: 'POST', path: '/v2/quote', body: { dir: 'e2b', units: '500000' } });
    assert.deepEqual([small.status, small.body.error], [400, 'too small to be worth its fees']);
    const less = await P.handle({ method: 'POST', path: '/v2/quote', body: { dir: 'b2e', sats: String(SATS_LOCK_MIN - 1) } });
    assert.equal(less.status, 400);
    const q = await P.handle({ method: 'POST', path: '/v2/quote', body: { dir: 'e2b', units: '700000' } });
    assert.equal(q.status, 200); assert.ok(Number(q.body.sats) >= SATS_LOCK_MIN, q.body.sats);
  }
  assert.equal((await provider({ minSats: 50_000 }).handle({ method: 'GET', path: '/v2/info' })).body.minSats, '50000');
});
await test('the page locks nothing for a smaller quote, in either direction', async () => {
  const e2b = quoteOf('e2b', 15_511, 500_000), me = person(e2b);
  await assert.rejects(me.client.quote({ dir: 'e2b', units: 500_000n }), /at least 20,000 sats, and this one is for 15,511\. Nothing was sent/);
  await assert.rejects(me.client.startE2b(e2b), /Nothing was sent/);
  await assert.rejects(me.client.startB2e(quoteOf('b2e', SATS_LOCK_MIN - 1, 590_000)), /Nothing was sent/);
  assert.deepEqual(me.did, []);
  const at = quoteOf('e2b', SATS_LOCK_MIN, 620_000);   // the least itself passes
  assert.equal((await person(at).client.quote({ dir: 'e2b', units: 620_000n })).sats, BigInt(SATS_LOCK_MIN));
});
await test('the least the page offers is one the provider quotes, when fees are low and when they are high', async () => {
  for (const baseFee of ['0x2faf080', '0x3b9aca00', '0x12a05f200']) {   // 0.05, 1 and 5 gwei
    const fees = async (m) => (m === 'eth_getBlockByNumber' ? { baseFeePerGas: baseFee, timestamp: '0x0' } : rpc(m));
    const P = makeSwapProvider({ seed: new Uint8Array(32).fill(3), chainId: 1, pool: POOL, escrow: ESCROW, rpc: fees, btc, policy: { minSats: 10_000 }, rate: () => RATE, eth: { address: A('3') }, wallet: { sync: async () => {}, balance: () => 10n ** 9n, reserveInner: () => ({ inner: 5n, deposit: 0 }) }, stores: { swaps: kv(), quotes: kv(), meta: kv() } });
    const me = person(null);
    const client = makeSwapClient({ wallet: me.wallet, rpc: fees, escrow: ESCROW, btc, chainId: 1, pool: POOL, market: () => RATE, storage: { getItem: () => null, setItem() {} }, provider: {} });
    const pair = makeSwapPair({ client, wallet: me.wallet, btc, market: () => RATE, relayFee: async () => 0n, api: { info: async () => ({ ...(await P.handle({ method: 'GET', path: '/v2/info' })).body, minSats: '10000' }) } });
    const [{ b2e, e2b }] = await pair.providers();
    assert.equal(b2e.min, BigInt(SATS_LOCK_MIN));
    const q = await P.handle({ method: 'POST', path: '/v2/quote', body: { dir: 'e2b', units: String(e2b.min) } });
    assert.equal(q.status, 200, `${baseFee}: ${JSON.stringify(q.body)}`);
    assert.ok(Number(q.body.sats) < SATS_LOCK_MIN * 1.15, `${baseFee}: the least is not far above it (${q.body.sats})`);
  }
});
await test('the settings that ship agree', () => {
  assert.equal(DEFAULTS.minSats, SATS_LOCK_MIN);
  for (const f of ['config.render.json', 'config.example.json']) assert.ok(JSON.parse(readFileSync(new URL(`../fastbridge-lp/v2/${f}`, import.meta.url), 'utf8')).policy.minSats >= SATS_LOCK_MIN, f);
});
console.log(`\n${n} passed`);
