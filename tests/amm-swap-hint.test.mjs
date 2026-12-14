// POST /amm/swap-hint on a followed pool (worker/src/amm-hint.js): a reported swap joins the pending line behind
// GET /amm/pool/:id/head only when the bridge would take it. Its input is a followed note, or an output of one transfer of followed notes;
// the swap passes the bridge's own fold. Swaps and transfers here are built and signed as on chain and served by a stand-in explorer.
//
// Run: node tests/amm-swap-hint.test.mjs

import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { makeConfidentialPool, LEGACY_BRIDGE_ASSETS } from '../dapp/confidential-pool.js';
import { encodeCxferBoundEnvelope } from '../dapp/burn-deposit-bitcoin.js';
import { signSchnorr } from '../dapp/bulletproofs.js';
import { bppRangeProve } from '../dapp/bulletproofs-plus.js';
import { swapVarKernelSig, bip340Sign } from './_swapvar-kernel.mjs';
import { computeTxid, varint, cat } from './btc-mini.mjs';
import worker from '../worker/src/index.js';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const kit = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const G = secp.ProjectivePoint.BASE, N = secp.CURVE.n;
const hb = (h) => Buffer.from(String(h).replace(/^0x/, ''), 'hex');
const le = (n, len) => { const b = Buffer.alloc(len); let v = BigInt(n); for (let i = 0; i < len; i++) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const rev = (h) => Buffer.from(h, 'hex').reverse().toString('hex');
const mod = (x) => ((x % N) + N) % N;

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

const TAC = LEGACY_BRIDGE_ASSETS[0].slice(2), BRIDGED = 'a1'.repeat(32), BINDING = 'cb'.repeat(32), POOL = '99'.repeat(32);
const TIP = 900_000;
const XONLY = hb(Buffer.from(G.multiply(7n).toRawBytes(true)).subarray(1).toString('hex'));
const P2TR = (byte) => cat([[0x51, 0x20], Buffer.alloc(32, byte)]);

// ── notes and transactions ──
let seq = 1n;
const blinding = () => mod((seq++) * 0x5f3759df_1234567n + 11n);
const note = (asset, amount, r = blinding()) => { const { cx, cy } = kit.commitXY(BigInt(amount), r); return { asset, amount: BigInt(amount), r, cx, cy, c: kit.compressXY(cx, cy).slice(2) }; };
const chain = new Map(); // display txid → { raw, json }
function send({ inputs, outputs }) {
  const body = cat([varint(inputs.length), ...inputs.map((i) => cat([hb(i.txid), le(i.vout, 4), [0], le(0xffffffff, 4)])),
    varint(outputs.length), ...outputs.map((o) => cat([le(o.value ?? 546, 8), varint(o.spk.length), o.spk]))]);
  const wit = cat(inputs.map((i) => cat([varint(i.witness.length), ...i.witness.map((w) => cat([varint(w.length), w]))])));
  const raw = cat([le(2, 4), [0, 1], body, wit, le(0, 4)]);
  const txid = computeTxid(raw).toString('hex'), display = rev(txid);
  chain.set(display, { raw: raw.toString('hex'), json: {
    txid: display, status: { confirmed: false },
    vin: inputs.map((i) => ({ txid: rev(i.txid), vout: i.vout, witness: i.witness.map((w) => Buffer.from(w).toString('hex')) })),
    vout: outputs.map((o) => ({ scriptpubkey: Buffer.from(o.spk).toString('hex'), value: o.value ?? 546 })),
  } });
  return { txid, display };
}
const push = (d) => (d.length <= 75 ? cat([[d.length], d]) : d.length <= 255 ? cat([[0x4c, d.length], d]) : cat([[0x4d, d.length & 0xff, d.length >> 8], d]));
const reveal = (payload) => {
  const chunks = []; for (let i = 0; i < payload.length; i += 520) chunks.push(push(payload.subarray(i, i + 520)));
  const script = cat([[0x20], XONLY, [0xac, 0x00, 0x63], push(Buffer.from('TACIT')), push(Buffer.from([1])), ...chunks, [0x68]]);
  return { txid: Buffer.from(sha256(payload)).toString('hex'), vout: 0, witness: [Buffer.alloc(64, 1), script, Buffer.alloc(33, 0xc0)] };
};
const keySpend = (sighash) => [sighash == null ? Buffer.alloc(64, 2) : cat([Buffer.alloc(64, 2), [sighash]])];

// A followed note: in the bridge's live set at its own outpoint.
const live = [], coords = [];
let outpoints = 0;
function followed(asset, amount) {
  const n = note(asset, amount);
  n.txid = Buffer.from(sha256(Buffer.from('followed' + outpoints++))).toString('hex'); n.vout = 0;
  const key = kit.outpointKey('0x' + n.txid, n.vout);
  live.push([key, kit.commitmentHash(n.cx, n.cy), '0x' + asset, '0x' + '11'.repeat(32), 0]);
  coords.push([key, { cx: n.cx, cy: n.cy, txid: '0x' + n.txid, vout: n.vout }]);
  return n;
}

// A transfer of `from` into new notes of `amounts`: plain (0x23), or bound to a chain binding (0x39).
function transfer({ from, amounts, bound = false, target = BINDING, offBalance = 0n, sighash = null }) {
  const asset = from[0].asset;
  const outs = amounts.map((a) => note(asset, a));
  const excess = mod(from.reduce((s, n) => s + n.r, 0n) - outs.reduce((s, n) => s + n.r, 0n) + offBalance);
  const msg = sha256(cat([Buffer.from('tacit-kernel-v1'), hb(asset), [from.length], ...from.map((n) => cat([hb(n.txid), le(n.vout, 4)])), [outs.length], ...outs.map((n) => hb(n.c)), le(0, 8)]));
  const kernelSig = Buffer.from(bip340Sign(msg, excess));
  const rangeProof = Buffer.from(bppRangeProve(outs.map((n) => n.amount), outs.map((n) => n.r)).proof);
  const payload = bound
    ? hb(encodeCxferBoundEnvelope({ target: '0x' + target, asset: '0x' + asset, kernelSig, outputs: outs.map((n) => ({ commitment: '0x' + n.c })), rangeProof }))
    : cat([[0x23], hb(asset), kernelSig, [outs.length], ...outs.map((n) => cat([hb(n.c), Buffer.alloc(8)])), le(rangeProof.length, 2), rangeProof]);
  const sent = send({ inputs: [reveal(payload), ...from.map((n) => ({ txid: n.txid, vout: n.vout, witness: keySpend(sighash) }))], outputs: outs.map((_, i) => ({ spk: P2TR(0x40 + i) })) });
  outs.forEach((n, i) => { n.txid = sent.txid; n.vout = i; });
  return outs;
}

const TRADER = mod(0x4444n), TRADER_PUB = '02' + Buffer.from(G.multiply(TRADER).toRawBytes(true)).subarray(1).toString('hex');
const traderKey = hb(TRADER.toString(16).padStart(64, '0'));
// A T_SWAP_VAR spending `input` (vin 1): `deltaIn` goes to the pool, the rest comes back as change.
function swap({ input, direction, deltaIn, expiry = TIP + 36, claim = input, wrongKernel = false, wrongIntent = false, minOut = 0n }) {
  const rest = input.amount - BigInt(deltaIn);
  const change = rest > 0n ? note(input.asset, rest) : null;
  const cChange = change ? hb(change.c) : Buffer.alloc(33);
  const rangeProof = Buffer.from(bppRangeProve([change ? change.amount : 0n], [change ? change.r : 0n]).proof);
  const kernelSig = Buffer.from(swapVarKernelSig({ assetHex: '0x' + input.asset, txidHex: '0x' + input.txid, vout: input.vout, cChangeBytes: cChange, deltaInTotal: BigInt(deltaIn), rIn: mod(input.r - (change ? change.r : 0n) + (wrongKernel ? 1n : 0n)) }));
  const rReceipt = le(0xbbb2, 32);
  const receive = P2TR(0xe1), changeSpk = P2TR(0xe2), refund = P2TR(0xe3);
  const msg = kit.swapVarIntentMsg({
    poolId: '0x' + POOL, direction, deltaIn: BigInt(deltaIn), deltaInMin: 0, deltaInMax: 0, minOut, tipAmount: 0, tipAsset: 0, expiryHeight: expiry,
    traderPubkey: '0x' + TRADER_PUB, inputTxid: '0x' + input.txid, inputVout: input.vout, receiveSpk: receive, rReceipt: '0x' + rReceipt.toString('hex'),
    cChangeOrSentinel: '0x' + cChange.toString('hex'), changeSpk: change ? changeSpk : new Uint8Array(0), refundSpk: refund,
  });
  const intentSig = Buffer.from(signSchnorr(wrongIntent ? sha256(msg) : msg, traderKey));
  const payload = cat([[0x32], hb(POOL), [direction], le(1_000_000, 8), le(2_000_000, 8), le(deltaIn, 8), le(0, 8), le(0, 8), le(0, 8), le(minOut, 8), le(0, 8), [0], le(expiry, 4),
    hb(TRADER_PUB), hb(claim.c), cChange, Buffer.alloc(33, 2), rReceipt, le(rangeProof.length, 2), rangeProof, kernelSig, intentSig]);
  return send({
    inputs: [reveal(payload), { txid: input.txid, vout: input.vout, witness: keySpend() }],
    outputs: [{ value: 0, spk: cat([[0x6a, 0x20], Buffer.from(sha256(payload))]) }, { spk: receive }, { spk: changeSpk }, { spk: refund }],
  }).display;
}

// ── the explorer and the store ──
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.endsWith('/blocks/tip/height')) return new Response(String(TIP), { status: 200 });
  const m = u.match(/\/tx\/([0-9a-f]{64})(\/hex)?$/);
  const hit = m && chain.get(m[1]);
  if (!hit) return new Response('Transaction not found', { status: 404 });
  return m[2] ? new Response(hit.raw, { status: 200 }) : new Response(JSON.stringify(hit.json), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
function kv() {
  const m = new Map();
  return {
    m,
    async get(k, type) { if (!m.has(k)) return null; const v = m.get(k); return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; },
  };
}
const env = { REGISTRY_KV: kv(), REFLECTION_CHAIN_BINDING: '0x' + BINDING };
const pools = [{ poolId: '0x' + POOL, assetA: '0x' + BRIDGED, assetB: '0x' + TAC, reserveA: '1000000', reserveB: '2000000', totalShares: '1414213', c0Backed: true, feeBps: 30, protocolFeeBps: 0, kLast: '2000000000000', protocolFeeAccrued: '0' }];
const saveState = () => env.REGISTRY_KV.put('reflection:scan:mainnet', JSON.stringify({ attestedHeight: TIP - 30, snapshot: { liveTriples: live, coords, pools } }));
await env.REGISTRY_KV.put(`ammpool:mainnet:${POOL}`, JSON.stringify({ pool_id: POOL, asset_a: BRIDGED, asset_b: TAC, reserve_a: '1000000', reserve_b: '2000000', fee_bps: 30, validation: 'verified' }));

const ctx = { waitUntil(p) { p?.catch?.(() => {}); } };
const headers = { Origin: 'https://tacit.finance', 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' };
async function hint(txid, e = env) {
  const r = await worker.fetch(new Request('https://api.tacit.finance/amm/swap-hint?network=mainnet', { method: 'POST', headers, body: JSON.stringify({ txid }) }), e, ctx);
  return { status: r.status, body: await r.json() };
}
async function head() {
  const r = await worker.fetch(new Request(`https://api.tacit.finance/amm/pool/${POOL}/head?network=mainnet`, { headers }), env, ctx);
  return r.json();
}

// ── the followed notes, and what spends them ──
const exact = followed(TAC, 5_000), bridged = followed(BRIDGED, 10_000), tac = followed(TAC, 8_000);
const spare = followed(BRIDGED, 4_000), other = followed(BRIDGED, 4_000), third = followed(TAC, 4_000);
await saveState();

// a swap of a followed note itself, with change
const direct = swap({ input: exact, direction: 1, deltaIn: 1_000 });
{
  const r = await hint(direct);
  ok(r.status === 200 && r.body.ok === true, 'a swap of a followed note is lined up', JSON.stringify(r.body));
}
// the exact amount cut by a bound transfer, then swapped
const [cutBridged] = transfer({ from: [bridged], amounts: [1_000, 9_000], bound: true });
const viaBound = swap({ input: cutBridged, direction: 0, deltaIn: 1_000 });
{
  const r = await hint(viaBound);
  ok(r.status === 200, 'a swap of a note cut by a bound transfer of a followed note is lined up', JSON.stringify(r.body));
}
// the same by a plain TAC transfer
const [cutTac] = transfer({ from: [tac], amounts: [2_000, 6_000] });
const viaPlain = swap({ input: cutTac, direction: 1, deltaIn: 2_000 });
{
  const r = await hint(viaPlain);
  ok(r.status === 200, 'a swap of a note cut by a plain TAC transfer is lined up', JSON.stringify(r.body));
}
let h = await head();
ok(h.pending_count === 3 && h.pending.map((p) => p.txid).join() === [direct, viaBound, viaPlain].join(), 'the head lists the three in the order seen', JSON.stringify(h));
ok(h.projected.reserve_b !== h.confirmed.reserve_b, 'and projects them');
const standing = JSON.stringify(h.projected);

// reported again: nothing doubles
ok((await hint(direct)).status === 200 && (await head()).pending_count === 3, 'a second report of the same swap adds nothing');

// ── what is not lined up ──
async function refused(txid, label) {
  const r = await hint(txid), repeat = await hint(txid);
  const after = await head();
  ok(r.status === 400 && repeat.status === 400 && repeat.body.error === r.body.error && after.pending_count === 3 && JSON.stringify(after.projected) === standing, label, `${r.status} ${JSON.stringify(r.body)}`);
}
// an ordinary coin as the input: the transaction it came from carries no transfer
const coin = send({ inputs: [{ txid: 'ee'.repeat(32), vout: 0, witness: keySpend() }], outputs: [{ spk: P2TR(0x55) }] });
const invented = { ...note(TAC, 1_000_000), txid: coin.txid, vout: 0 };
await refused(swap({ input: invented, direction: 1, deltaIn: 1_000_000 }), 'a swap of a coin that holds no note');
// a transfer of notes the bridge does not follow
const unknown = { ...note(TAC, 1_000_000), txid: 'ab'.repeat(32), vout: 0 };
const [fromUnknown] = transfer({ from: [unknown], amounts: [1_000_000, 0] });
await refused(swap({ input: fromUnknown, direction: 1, deltaIn: 1_000_000 }), 'a swap behind a transfer of notes the bridge does not follow');
await refused(swap({ input: transfer({ from: [spare], amounts: [1_000, 3_000], bound: true, offBalance: 1n })[0], direction: 0, deltaIn: 1_000 }), 'a transfer that does not balance');
await refused(swap({ input: transfer({ from: [spare], amounts: [1_000, 3_000], bound: true, target: 'dd'.repeat(32) })[0], direction: 0, deltaIn: 1_000 }), 'a transfer bound to another bridge');
await refused(swap({ input: transfer({ from: [spare], amounts: [1_000, 3_000] })[0], direction: 0, deltaIn: 1_000 }), 'a plain transfer of a bridged asset');
await refused(swap({ input: transfer({ from: [third], amounts: [1_000, 3_000], sighash: 0x02 })[0], direction: 1, deltaIn: 1_000 }), 'a transfer whose signature leaves the outputs open');
await refused(swap({ input: other, direction: 0, deltaIn: 1_000, wrongKernel: true }), 'a swap whose kernel does not verify');
await refused(swap({ input: other, direction: 0, deltaIn: 1_000, wrongIntent: true }), 'a swap whose intent signature does not verify');
await refused(swap({ input: other, direction: 0, deltaIn: 1_000, expiry: TIP }), 'an expired swap');
await refused(swap({ input: other, direction: 0, deltaIn: 1_000, claim: note(BRIDGED, 4_000) }), 'a swap naming a note other than the one it spends');
await refused(swap({ input: other, direction: 1, deltaIn: 1_000 }), 'a swap paying the wrong side of the pool');

// ── one followed note, one pending swap ──
const again = swap({ input: exact, direction: 1, deltaIn: 4_000 });
ok((await hint(again)).status === 200, 'a replacement spending the same followed note is taken');
h = await head();
ok(h.pending_count === 3 && h.pending.some((p) => p.txid === again) && !h.pending.some((p) => p.txid === direct), 'and takes the first one’s place', JSON.stringify(h.pending.map((p) => p.txid.slice(0, 8))));

// ── an entry that was never checked is not counted ──
{
  const key = `swapline:mainnet:${POOL}`;
  const line = JSON.parse(env.REGISTRY_KV.m.get(key));
  line.push({ txid: 'cd'.repeat(32), direction: 0, delta_in: '500000', min_out: '0', seen_at: Math.floor(Date.now() / 1000) });
  env.REGISTRY_KV.m.set(key, JSON.stringify(line));
  const seen = await head();
  ok(seen.pending_count === 3 && !seen.pending.some((p) => p.txid === 'cd'.repeat(32)), 'an unchecked entry does not move the head', JSON.stringify(seen.pending_count));
}

// ── when the check cannot run, the answer asks for a retry ──
{
  const bare = { ...env, REGISTRY_KV: kv() };
  bare.REGISTRY_KV.m.set(`ammpool:mainnet:${POOL}`, env.REGISTRY_KV.m.get(`ammpool:mainnet:${POOL}`));
  const r = await hint(viaPlain, bare);
  ok(r.status === 503 && !bare.REGISTRY_KV.m.has(`swapline:mainnet:${POOL}`), 'without the bridge state nothing is lined up', `${r.status} ${JSON.stringify(r.body)}`);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
