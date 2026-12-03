// The page's wiring for tETH brought back through a provider (dapp/fast/wire.js openTeth) on the real tacit.js and the real lock builder: which of
// the key's notes a lock may spend, the providers found, a quote, the lock's cost, and the lock itself (a bound transfer of tETH, the Taproot note
// signed by key path), kept apart from TAC's bridges. The explorers and the pool are stood in for by one fetch.
//   node tests/fastbridge-teth-wire.test.mjs        (Node 22)

import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));

import assert from 'node:assert/strict';
import { tacit as T, etchNote, scalar } from './lib/btc-sim.mjs';
import { secp, bytesToHex, hexToBytes, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { pedersenCommit } from '../dapp/bulletproofs.js';

const { openTeth, openFast, discoverProviders, tethSwapPrefix, TETH_PAIR, TAC_ASSET } = await import('../dapp/fast/wire.js');
const { TETH_ASSET, outpointKey, commitmentHashOf, liveMapOf } = await import('../dapp/fastbridge-teth.js');

const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const BINDING = '0x' + bytesToHex(keccak_256(hexToBytes('1'.padStart(64, '0') + POOL.slice(2).toLowerCase())));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };

const priv = new Uint8Array(32).fill(7);
T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true);
const pubHex = bytesToHex(T.wallet.pub);
const { prims } = makeBtcWallet({ priv, hrp: 'tb', fetchUtxos: async () => [], broadcastTx: async () => {}, fetchFeeRate: async () => 1 });
const own = prims.p2wpkhScript(prims.wallet.pub);
const tapSpk = prims.p2trScript(prims.wallet.xonly());

// four tETH notes: one held at the trading address and tracked, one back from Ethereum at Taproot and tracked, one made ready (bound: it can leave
// by itself) and one the proof has not reached
const note = (name, value, script) => { const r = scalar(name); const e = etchNote({ ticker: 'TETH', value, r, script }); return { txid: e.txid, vout: 0, value: 546, amount: value, blinding: r }; };
const held = note('teth-held', 400_000n, own);
const back = { ...note('teth-back', 600_000n, tapSpk), taproot: true };
const ready = { ...note('teth-ready', 700_000n, tapSpk), taproot: true };
const fresh = { ...note('teth-fresh', 800_000n, tapSpk), taproot: true };
T._testSetScanHoldingsOverride(() => new Map([[TETH_ASSET, { utxos: [{ utxo: { txid: held.txid, vout: 0, value: 546, status: { confirmed: true } }, amount: held.amount, blinding: held.blinding }] }]]));
const entry = (n, bound = 0) => [outpointKey(n.txid, n.vout), commitmentHashOf(pedersenCommit(n.amount, n.blinding)), '0x' + TETH_ASSET, '0x' + bytesToHex(prims.wallet.xonly()), bound];
const live = async () => liveMapOf({ liveTriples: [entry(held), entry(back), entry(ready, 1)] });

const posted = [];
const fetchImpl = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith('/fee-estimates')) return json({ 1: 2, 3: 2, 6: 2 });
  if (u.includes('/fees/recommended')) return json({ fastestFee: 2, halfHourFee: 2, hourFee: 2, minimumFee: 1 });
  if (u.endsWith('/blocks/tip/height')) return new Response('900010');
  if (/\/address\/[^/]+\/utxo$/.test(u)) return json([{ txid: 'f'.repeat(64), vout: 1, value: 60_000, status: { confirmed: true } }]);
  if (u.endsWith('/tx') && init.method === 'POST') { posted.push(init.body); return new Response('ok'); }
  if (/\/tx\/[0-9a-f]{64}/.test(u)) return new Response('not found', { status: 404 });
  return new Response('not here', { status: 404 });
};
const ux = { cfg: { pool: POOL }, chainBindingHex: () => BINDING, rpc: async () => '0x' + '00'.repeat(32), balance: async () => [] };

const claimPub = bytesToHex(secp.getPublicKey(new Uint8Array(32).fill(9), true));
const now = () => Math.floor(Date.now() / 1000);
const counter = {
  quote: async (amount) => ({ id: 'q1', btcAsset: TETH_ASSET, btcValue: String(amount), evmAsset: '0x' + TETH_ASSET, evmAmount: String(BigInt(amount) - 22_000n), claimPub, csvBlocks: 144, evmWindowSecs: 14400, minConfs: 1, created: now(), validUntil: now() + 600, takeSats: 1000, takeInLock: true }),
  reserve: async () => ({ ok: true }),
};
const provider = { id: claimPub, name: 'Tacit tETH', ref: { kind: 'http', base: 'https://lp.test', claimPub }, terms: { minAmount: 300_000n, maxAmount: 2_000_000n, feeBps: 30, flatFee: 20_000n, available: null, anyTac: false, lineageBps: null } };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const t = await openTeth({ T, withKey: async (fn) => fn(T), ux, priv, pubHex, hrp: 'tb', fetchImpl, bases: ['https://explorer.test/api'], counterFor: () => counter, live, returnedNotes: async () => [back, ready, fresh] });

test('a lock may spend the notes the proof holds and that cannot leave by themselves; the others are held back, with why', async () => {
  const { ok, held: no } = await t.notes();
  assert.deepEqual(ok.map((n) => n.txid).sort(), [held.txid, back.txid].sort());
  assert.deepEqual(no.map((n) => [n.txid, n.why]).sort(), [[ready.txid, 'can-leave'], [fresh.txid, 'unproven']].sort());
  assert.equal(await t.most(), 1_000_000n);
});

test('only a provider that names tETH on both sides is listed', async () => {
  const named = await discoverProviders({ providers: [{ base: 'https://lp.test', name: 'x' }], assets: TETH_PAIR, fetchImpl: async (u) => (String(u).endsWith('/info') ? json({ claimPub, btcAsset: TETH_ASSET, evmAsset: '0x' + TETH_ASSET, minAmount: '300000', maxAmount: '2000000', feeBps: 30, flatFee: '20000', csvBlocks: 144, evmWindowSecs: 14400 }) : new Response('', { status: 404 })) });
  assert.equal(named.length, 1);
  for (const info of [{ claimPub, minAmount: '1', maxAmount: '2' }, { claimPub, btcAsset: TAC_ASSET, evmAsset: TAC_ASSET, minAmount: '1', maxAmount: '2' }]) {
    const list = await discoverProviders({ providers: [{ base: 'https://lp.test', name: 'x' }], assets: TETH_PAIR, fetchImpl: async (u) => (String(u).endsWith('/info') ? json(info) : new Response('', { status: 404 })) });
    assert.equal(list.length, 0, 'an unnamed or TAC provider is not a tETH one');
  }
});

test('quote, cost, then the lock: a bound transfer of tETH to this pool, the Taproot note signed by key path, stored apart from TAC\'s bridges', async () => {
  const { quotes, failed } = await t.quoteAll([provider], 1_000_000n);
  assert.equal(failed.length, 0, String(failed[0]?.error?.message));
  assert.equal(quotes[0].quote.evmAmount, 978_000n);
  const c = await t.cost(quotes[0]);
  assert.equal(c.short, false);
  assert.ok(c.total > 1000);
  assert.equal(posted.length, 0, 'pricing sends nothing');
  const { rec } = await t.start({ quotes });
  assert.ok(posted.length >= 2, 'commit and reveal');
  const { parseTx } = await import('../worker-relay/src/lib/btc-pool-chain.js');
  const p = parseTx(hexToBytes(posted[1])).tx;
  const view = { vin: p.vin.map((i) => ({ txid: i.txid, vout: i.vout, witness: i.witness.map(bytesToHex) })), vout: p.vout.map((o) => ({ scriptpubkey: bytesToHex(o.scriptPubKey), value: Number(o.value) })) };
  const env = T.txOutputEnvelope(view);
  assert.equal(env.opcode, 0x39, 'a bound transfer');
  assert.equal('0x' + bytesToHex(env.payload.slice(1, 33)), BINDING);
  assert.equal(bytesToHex(env.payload.slice(33, 65)), TETH_ASSET);
  const ins = new Map(view.vin.slice(1).map((i) => [i.txid, i.witness.map((w) => w.length / 2)]));
  assert.deepEqual([...ins.keys()].sort(), [held.txid, back.txid].sort(), 'only the notes a lock may spend');
  assert.deepEqual(ins.get(back.txid), [64], 'the Taproot note by key path');
  assert.equal(ins.get(held.txid).length, 2);
  assert.ok([...mem.keys()].some((k) => k.startsWith(tethSwapPrefix(pubHex))), 'kept under the tETH prefix');
  assert.ok(![...mem.keys()].some((k) => k.startsWith(`tacit-fastbridge-v1:mainnet:${pubHex}:`)), 'not among TAC\'s bridges');
  assert.equal((await t.records())[0].id, rec.id);
});

test('TAC\'s search for lost swaps does not take up a tETH lock: the two derive their swaps apart', async () => {
  const { parseTx } = await import('../worker-relay/src/lib/btc-pool-chain.js');
  const p = parseTx(hexToBytes(posted[1])).tx;
  const txid = (await t.records())[0].lockTxid;
  const seen = { txid, status: { confirmed: true, block_height: 900_000, block_time: now() - 100 }, vin: p.vin.map((i) => ({ txid: i.txid, vout: i.vout, witness: i.witness.map(bytesToHex) })), vout: p.vout.map((o) => ({ scriptpubkey: bytesToHex(o.scriptPubKey), value: Number(o.value) })) };
  const history = async (u) => (/\/address\/[^/]+\/txs/.test(String(u)) ? json(String(u).includes('/chain/') ? [] : [seen]) : fetchImpl(u));
  const kept = [...mem.entries()];
  mem.clear();
  const tac = await openFast({ T, withKey: async (fn) => fn(T), ux, priv, pubHex, hrp: 'tb', fetchImpl: history, bases: ['https://explorer.test/api'], counterFor: () => counter });
  assert.deepEqual(await tac.recover({ pages: 1 }), [], 'TAC finds nothing of it');
  const again = await openTeth({ T, withKey: async (fn) => fn(T), ux, priv, pubHex, hrp: 'tb', fetchImpl: history, bases: ['https://explorer.test/api'], counterFor: () => counter, live });
  const found = await again.recover({ pages: 1 });
  assert.equal(found.length, 1, 'tETH finds its own');
  mem.clear(); for (const [k, v] of kept) mem.set(k, v);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log(`  ok ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n    ${e.stack?.split('\n').slice(0, 5).join('\n    ')}`); }
}
console.log(`${tests.length - failed}/${tests.length} tETH page wiring checks passed`);
process.exit(failed ? 1 : 0);
