// Mainnet pool founding (T_LP_ADD variant 1): a pool that is not on the worker's list is not registered; one that is follows
// reflection from its founding, so the scan writes no records of its own for its ops, and the dapp credits none from them.
// And on mainnet the dapp credits a note a pool op paid out only as the reflection's checked set holds it: a record of the op
// alone is not enough, and one the set has not reached yet is asked again later. Strict validation (the shielded pool's replay)
// takes no such note at any state of the set (tests/shield-input-replay.test.mjs). Network-free: chain, KV and the worker's routes
// are stubbed; the checked set is set directly.
//
// Run: node tests/amm-mainnet-new-pools.test.mjs
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { randomBytes } from 'node:crypto';

const store = new Map();
const el = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true });
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {}, body: el(), head: el(), documentElement: el(), readyState: 'complete' };
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear(), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost', hash: '', search: '', pathname: '/', protocol: 'http:', host: 'localhost', hostname: 'localhost' };
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', onLine: true, language: 'en' }, configurable: true }); } catch {}
globalThis.addEventListener = () => {}; globalThis.prompt = () => null; globalThis.alert = () => {}; globalThis.confirm = () => false;
globalThis.__TACIT_NO_INIT__ = true;
globalThis.__TACIT_WORKER_BASE__ = 'https://worker.test';
store.set('tacit-network-v1', 'mainnet');

// ---- mocked chain + KV
const txs = new Map(), blocks = new Map(); let tip = 0;
const kvm = new Map();
const kv = {
  async get(k, t) { if (!kvm.has(k)) return null; const v = kvm.get(k); return (t === 'json' || t?.type === 'json') ? JSON.parse(v) : v; },
  async put(k, v) { kvm.set(k, String(v)); }, async delete(k) { kvm.delete(k); },
  async list({ prefix = '' } = {}) { return { keys: [...kvm.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
};
const env = { REGISTRY_KV: kv, MAINNET_API: 'https://esplora.test/api' };
let worker;
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init) => {
  const u = new URL(String(input?.url ?? input));
  if (u.host === 'worker.test') return worker.fetch(new Request(`https://api.tacit.finance${u.pathname}${u.search}`, { headers: { Origin: 'https://tacit.finance' } }), env, { waitUntil() {} });
  if (u.host !== 'esplora.test') throw new TypeError('offline');
  const p = u.pathname.replace('/api', '');
  if (p === '/blocks/tip/height') return new Response(String(tip));
  let m;
  if ((m = p.match(/^\/block-height\/(\d+)$/))) return new Response(Number(m[1]).toString(16).padStart(64, '0'));
  if ((m = p.match(/^\/block\/([0-9a-f]{64})\/txs(?:\/(\d+))?$/))) return J((blocks.get(parseInt(m[1], 16)) || []).slice(Number(m[2] || 0)));
  if ((m = p.match(/^\/block\/([0-9a-f]{64})$/))) return J({ tx_count: (blocks.get(parseInt(m[1], 16)) || []).length });
  if ((m = p.match(/^\/tx\/([0-9a-f]{64})$/)) && txs.has(m[1])) return J(txs.get(m[1]));
  return new Response('not found', { status: 404 });
};

const W = await import('../worker/src/index.js'); worker = W.default;
const K = await import('../dapp/amm-kernel.js');
const E = await import('../dapp/amm-envelope.js');
const S = await import('../dapp/amm-sigma.js');
const A = await import('../dapp/amm-asset.js');
const M = await import('../dapp/amm-min-liq.js');
const B = await import('../dapp/amm-bjj.js').catch(() => ({}));
const { encodeEnvelopeScript } = await import('./indexer.mjs');
const { pedersenCommit, pointToBytes, randomScalar } = await import('./bulletproofs.mjs');
const dapp = await import('../dapp/tacit.js');

const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const LIVE = 'aa3eab26215844c32ba27ed51413c48f881b4c605a233a5ccd169517bf33eb79';
const VK = 'bafkreibjpe4xfqtq2ziki4uupydnkeiakqi76m674xtdhmxnfbrn4iomp4', CER = 'bafybeiheww2ndia2gld4mu7x2h7iwzawv6likpmfpklm6x5kj3btaniuam';
const be32 = n => hexToBytes(n.toString(16).padStart(64, '0'));
const XONLY = secp.getPublicKey(randomBytes(32), true).slice(1);
const rnd = () => bytesToHex(randomBytes(32));
const p2tr = () => ({ scriptpubkey: '5120' + bytesToHex(secp.getPublicKey(randomBytes(32), true).slice(1)), value: 546 });
const envTx = (payload, vins, vout, h) => {
  const txid = rnd();
  const tx = { txid, status: { confirmed: true, block_height: h, block_time: 1 },
    vin: [{ txid: rnd(), vout: 0, witness: [bytesToHex(new Uint8Array(64)), bytesToHex(encodeEnvelopeScript(XONLY, payload)), bytesToHex(new Uint8Array(33))] }, ...vins], vout };
  txs.set(txid, tx); return tx;
};
// a parent transfer the test makes up: any asset, any amount, spending a plain coin
function parentNote(assetHex, amount, h) {
  const r = randomScalar(), C = pointToBytes(pedersenCommit(amount, r));
  const payload = concatBytes(new Uint8Array([0x23]), hexToBytes(assetHex), new Uint8Array(64), new Uint8Array([1]), C, new Uint8Array(8), new Uint8Array(2));
  const plain = rnd(); txs.set(plain, { txid: plain, status: { confirmed: true, block_height: h }, vin: [{ txid: rnd(), vout: 0, witness: [] }], vout: [{ scriptpubkey: '0014' + '22'.repeat(20), value: 1000 }] });
  const tx = envTx(payload, [{ txid: plain, vout: 0, witness: [] }], [{ scriptpubkey: '0014' + '11'.repeat(20), value: 546 }], h);
  return { txid: tx.txid, vout: 0, r, C, amount };
}
function addTx({ variant, poolId, dA, dB, shares, h, expiry, feeBps }) {
  const pa = parentNote(TETH, dA, h - 1), pb = parentNote(TAC, dB, h - 1);
  const shareR = randomScalar();
  const sigma = S.proveXCurveDeterministic({ a: shares, r_secp: shareR, r_BJJ: randomScalar(), seedKey: randomBytes(32) }); const shareCb = sigma.C_secp_bytes;
  const rbA = be32(randomScalar()), rbB = be32(randomScalar());
  const refA = p2tr(), refB = p2tr();
  const other = { scriptpubkey: '0014' + '33'.repeat(20), value: 546 };
  const minLiq = variant === 1 ? { scriptpubkey: '0014' + bytesToHex(M.deriveMinLiqNumsRecipient(poolId).p2wpkh), value: 546 } : null;
  const vout = variant === 1 ? [p2tr(), minLiq, refA, refB] : [other, refA, refB];
  const sign = (asset, delta, p, ref, rb) => K.lpAddKernelSign({ variant, poolId, assetX: hexToBytes(asset), deltaX: delta, shareAmount: shares, shareCSecpBytes: shareCb,
    inputsX: [{ txid: p.txid, vout: 0 }], inputCommitments: [p.C], excessX: p.r, expiryHeight: expiry, refundDestXonly: hexToBytes(ref.scriptpubkey.slice(4)), refundBlinding: rb });
  // sigma layout: [shareCSecp(33) | shareCBJJ(32) | proof]
  const proof = sigma.proof;
  const cbjj = sigma.C_BJJ_bytes;
  const payload = E.encodeLpAdd({ variant, assetA: hexToBytes(TETH), assetB: hexToBytes(TAC), deltaA: dA, deltaB: dB, shareAmount: shares,
    shareCSecp: shareCb, shareCBJJ: cbjj, shareXcurveSigma: proof, kernelSigA: sign(TETH, dA, pa, refA, rbA), kernelSigB: sign(TAC, dB, pb, refB, rbB), shareR: be32(shareR),
    feeBps, vkCid: VK, ceremonyCid: CER, expiryHeight: expiry, refundABlinding: rbA, refundBBlinding: rbB });
  const tx = envTx(payload, [{ txid: pa.txid, vout: 0, witness: [] }, { txid: pb.txid, vout: 0, witness: [] }], vout, h);
  return { tx, pa, pb };
}
async function scanBlock(h, list) { blocks.set(h, list); tip = h; for (const k of [...kvm.keys()]) if (k.includes('last_scanned')) kvm.delete(k); await kv.put('meta:last_scanned:mainnet', String(h - 1)); await W.scanForEtches(env, 'mainnet'); }
// asked once the scan is well past the transaction, so a strict verdict is final rather than 'not decided yet'
const { keccak_256 } = await import('@noble/hashes/sha3');
const trackedNotes = new Map();
let trackedHeight = null;   // null: the set is at the scan's height (past everything)
const track = (txid, vout, assetHex, commitmentBytes) => {
  const a = secp.ProjectivePoint.fromHex(bytesToHex(commitmentBytes)).toAffine(), be = (n) => n.toString(16).padStart(64, '0');
  trackedNotes.set(`${txid}:${vout}`, { asset: assetHex, commitmentHash: bytesToHex(keccak_256(hexToBytes(be(a.x) + be(a.y)))), authKey: '00'.repeat(32), bound: false });
};
let lastReason = null;
const verdict = async (txid, vout, strict) => { const reasons = new Map(); await kv.put('meta:last_scanned:mainnet', String(tip + 100)); dapp.clearValidatorCaches();
  dapp._testSetTrackedNotes({ height: trackedHeight ?? tip + 100, size: trackedNotes.size, get: (t, v) => trackedNotes.get(`${t}:${v}`) || null }); const ctx = strict ? { failures: [], exits: new Map() } : null; dapp.setStrictValidation?.(ctx);
  try { return await dapp.validateOutpoint(txid, vout, new Map(), async id => txs.get(id) || null, 0, null, null, null, reasons); } finally { lastReason = reasons.get(`${txid}:${vout}`); dapp.setStrictValidation?.(null); } };


let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };
await kv.put('meta:ammopok_since:mainnet', '900000');
const [a0] = A.canonicalAssetPair(hexToBytes(TETH), hexToBytes(TAC));
if (bytesToHex(a0) !== TETH) throw new Error('asset order');
const idFor = (fee) => A.derivePoolId(hexToBytes(TETH), hexToBytes(TAC), fee, 0, undefined, 0);
const LISTED = 101, OTHER = 100;
W.AMM_MAINNET_NEW_POOLS.add(bytesToHex(idFor(LISTED)));
const iA = 100000n, iB = 100000000n, founder = M.lpInitShares(iA, iB).founder_shares;

async function run(label, fee, H0) {
  console.log(label);
  const poolId = idFor(fee), P = bytesToHex(poolId);
  const i = addTx({ variant: 1, poolId, dA: iA, dB: iB, shares: founder, h: H0, expiry: H0 + 100, feeBps: fee });
  await scanBlock(H0, [i.tx]);
  const pool = await W.ammPoolGet(env, 'mainnet', P);
  ok(!(await W.ammOpAcceptedGet(env, 'mainnet', i.tx.txid)), 'the founding gets no accepted record');
  ok((await verdict(i.tx.txid, 0, false)) === false && (await verdict(i.tx.txid, 0, true)) === false, 'and its share note is not credited');
  const h = H0 + 7;
  const r = addTx({ variant: 0, poolId, dA: 10n * 100000000n, dB: 1000000n * 100000000n, shares: 1n, h, expiry: h - 1 });
  const l = addTx({ variant: 0, poolId, dA: 1000n, dB: 1000000n, shares: 1n, h, expiry: h + 100 });
  await scanBlock(h, [r.tx, l.tx]);
  ok(!(await W.ammLpRefundGet(env, 'mainnet', r.tx.txid)), 'an expired add gets no refund record');
  ok(!(await W.ammOpAcceptedGet(env, 'mainnet', l.tx.txid)), 'a live add gets no accepted record');
  for (const v of [1, 2]) ok((await verdict(r.tx.txid, v, false)) === false && (await verdict(r.tx.txid, v, true)) === false, `the expired add's output ${v} is not credited`);
  let resolved = true; try { await W.commitmentForUtxo(env, r.tx.txid, 2, 'mainnet'); } catch { resolved = false; }
  ok(!resolved, 'and the worker does not resolve it as a note');
  return { pool, after: await W.ammPoolGet(env, 'mainnet', P), P };
}

{
  const { pool } = await run('a pool that is not on the list', OTHER, 980000);
  ok(!pool, 'is not registered');
}
{
  const { pool, after, P } = await run('a pool on the list', LISTED, 981000);
  ok(!!pool && (await W.ammFollowedSet(env, 'mainnet')).has(P), 'is registered and follows reflection');
  ok(after.reserve_a === pool.reserve_a && after.reserve_b === pool.reserve_b && after.lp_total_shares === pool.lp_total_shares, 'the scan applied nothing to it', `${after.reserve_a}/${after.reserve_b}`);
}

console.log('a note a pool op paid out (mainnet)');
{
  const P = bytesToHex(idFor(LISTED)), pool = await W.ammPoolGet(env, 'mainnet', P), h = 982000;
  const a = addTx({ variant: 0, poolId: idFor(LISTED), dA: 1000n, dB: 1000000n, shares: 5n, h, expiry: h + 100 });
  const C = pointToBytes(pedersenCommit(5n, randomScalar()));
  await W.ammOpAcceptedPut(env, 'mainnet', a.tx.txid, { h, op: 'lp_add', pool_id: P, outputs: [{ vout: 0, asset_id: pool.lp_asset_id, amount: '5', commitment: bytesToHex(C) }] });
  tip = h;
  ok((await verdict(a.tx.txid, 0, false)) === false && (await verdict(a.tx.txid, 0, true)) === false, 'a record alone is not credited once the set has passed its block');
  const notYet = async () => (await verdict(a.tx.txid, 0, false)) === false && lastReason === 'fetch-failed' && (await verdict(a.tx.txid, 0, true)) === false;
  trackedHeight = h - 1;
  ok(await notYet(), 'one the set has not reached yet is not credited, and is not final for a wallet');
  trackedHeight = null;
  track(a.tx.txid, 0, pool.lp_asset_id, pointToBytes(pedersenCommit(5n, randomScalar())));
  ok(await notYet(), 'nor when the set holds another commitment there (read again later)');
  track(a.tx.txid, 0, TAC, C);
  ok(await notYet(), 'nor under another asset');
  track(a.tx.txid, 0, pool.lp_asset_id, C);
  ok((await verdict(a.tx.txid, 0, false)) === true, 'a wallet credits it when the set holds it at that asset and commitment');
  ok((await verdict(a.tx.txid, 0, true)) === false && lastReason === 'invalid', 'strict validation does not, whatever the set holds');
}
{
  const P = bytesToHex(idFor(LISTED)), pool = await W.ammPoolGet(env, 'mainnet', P), h = 978000;
  const a = addTx({ variant: 0, poolId: idFor(LISTED), dA: 1000n, dB: 1000000n, shares: 5n, h, expiry: h + 100 });
  await W.ammOpAcceptedPut(env, 'mainnet', a.tx.txid, { h, op: 'lp_add', pool_id: P, outputs: [{ vout: 0, asset_id: pool.lp_asset_id, amount: '5', commitment: bytesToHex(pointToBytes(pedersenCommit(5n, randomScalar()))) }] });
  tip = h;
  ok((await verdict(a.tx.txid, 0, false)) === true, 'an earlier op, from before the set was required, keeps the credit its record gave it');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
