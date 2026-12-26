// Stored orders and fills through the real fetch handler over the in-memory KV: posting again keeps what is there, a cancelled order is not
// reopened by the same signature, and /finalize takes the reveal the fill describes.
//   node tests/worker-order-records.test.mjs
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';
import { buildEnv } from '../server/harness.mjs';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { hmac } from '@noble/hashes/hmac';
import { signSchnorr } from '../dapp/bulletproofs.js';
secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, concatBytes(...m));

globalThis.caches = createCacheStorage({ maxBytes: 32 * 1024 * 1024 });
const chain = { txs: new Map(), spent: new Set(), posted: [] };
globalThis.fetch = async (url, init = {}) => {
  const path = new URL(String(url?.url || url)).pathname;
  let m;
  if ((init.method || 'GET') === 'POST' && path.endsWith('/tx')) { chain.posted.push(String(init.body)); return new Response('ab'.repeat(32)); }
  if ((m = path.match(/\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/))) return Response.json({ spent: chain.spent.has(`${m[1]}:${m[2]}`) });
  if ((m = path.match(/\/tx\/([0-9a-f]{64})$/)) && chain.txs.has(m[1])) return Response.json(chain.txs.get(m[1]));
  return new Response('not found', { status: 404 });
};
const mod = await import('../worker/src/index.js');
const worker = mod.default;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; console.log(`  FAIL - ${m}`); } };
const env = buildEnv(createMemDriver(), { extra: {} });
async function call(method, path, body) {
  const init = { method };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers = { 'Content-Type': 'application/json' }; }
  const resp = await worker.fetch(new Request(`https://api.test${path}`, init), env, { waitUntil: () => {} });
  let json; try { json = JSON.parse(await resp.text()); } catch { json = {}; }
  return { status: resp.status, json };
}
const NOW = Math.floor(Date.now() / 1000);
const key = (b) => new Uint8Array(32).fill(b);
const pubOf = (k) => bytesToHex(secp.getPublicKey(k, true));
const h160 = (hex) => ripemd160(sha256(hexToBytes(hex)));
const dsha = (b) => sha256(sha256(b));
const rev = (hex) => hexToBytes(hex).reverse();
const le = (n, bytes) => { const out = new Uint8Array(bytes); let v = BigInt(n); for (let i = 0; i < bytes; i++) { out[i] = Number(v & 0xffn); v >>= 8n; } return out; };
const vs = (b) => concatBytes(new Uint8Array([b.length]), b);   // every item here is shorter than 253 bytes

// ---- /finalize
const outsBytes = (outs) => concatBytes(new Uint8Array([outs.length]), ...outs.map((o) => concatBytes(le(o.value, 8), vs(hexToBytes(o.script_hex)))));
const insBytes = (ins) => concatBytes(new Uint8Array([ins.length]), ...ins.map((i) => concatBytes(rev(i.txid), le(i.vout, 4), new Uint8Array([0]), le(i.sequence, 4))));
const txidOf = (ins, outs) => bytesToHex(dsha(concatBytes(le(2, 4), insBytes(ins), outsBytes(outs), le(0, 4))).reverse());
const witnessHex = (ins, outs) => bytesToHex(concatBytes(le(2, 4), new Uint8Array([0, 1]), insBytes(ins), outsBytes(outs),
  ...ins.map((i) => concatBytes(new Uint8Array([i.witness.length]), ...i.witness.map((w) => vs(hexToBytes(w))))), le(0, 4)));

const TAKER = key(5), TAKER_PUB = pubOf(TAKER), MAKER_PUB = pubOf(key(6));
const takerSpk = '0014' + bytesToHex(h160(TAKER_PUB));
const ASSET = 'ab'.repeat(32), AX_ID = 'cd'.repeat(16), LOT = '11'.repeat(32), COIN = '22'.repeat(32), P2TR = '5120' + 'aa'.repeat(32);
const commitIns = [{ txid: '33'.repeat(32), vout: 0, sequence: 0xfffffffd, witness: ['aa'] }], commitOuts = [{ value: 2000, script_hex: P2TR }];
const COMMIT = txidOf(commitIns, commitOuts);
chain.txs.set(COIN, { vout: [{ value: 90000, scriptpubkey: takerSpk }] });

const partial = {
  version: 2, locktime: 0,
  inputs: [{ txid: COMMIT, vout: 0, sequence: 0xfffffffd, witness: ['aa'.repeat(64), 'bb'.repeat(40), 'c0' + 'dd'.repeat(32)] },
    { txid: LOT, vout: 0, sequence: 0xfffffffd, witness: ['ee'.repeat(64), MAKER_PUB] }],
  outputs: [{ value: 546, script_hex: takerSpk }, { value: 50000, script_hex: '0014' + '44'.repeat(20) }],
};
function reveal({ outputs = partial.outputs, signer = TAKER, coin = COIN } = {}) {
  const outs = [...outputs, { value: 30000, script_hex: takerSpk }];
  const ins = [...partial.inputs.map((i) => ({ ...i })), { txid: coin, vout: 0, sequence: 0xfffffffd, witness: [] }];
  const code = concatBytes(hexToBytes('76a914'), h160(TAKER_PUB), hexToBytes('88ac'));
  const preimage = concatBytes(le(2, 4),
    dsha(concatBytes(...ins.map((i) => concatBytes(rev(i.txid), le(i.vout, 4))))),
    dsha(concatBytes(...ins.map((i) => le(i.sequence, 4)))),
    rev(coin), le(0, 4), vs(code), le(90000, 8), le(0xfffffffd, 4),
    dsha(concatBytes(...outs.map((o) => concatBytes(le(o.value, 8), vs(hexToBytes(o.script_hex)))))), le(0, 4), le(1, 4));
  const sig = secp.sign(dsha(preimage), signer);
  const int = (n) => { let h = n.toString(16); if (h.length % 2) h = '0' + h; if (parseInt(h.slice(0, 2), 16) & 0x80) h = '00' + h; return '02' + (h.length / 2).toString(16).padStart(2, '0') + h; };
  const pair = int(sig.r) + int(sig.s);
  const der = '30' + (pair.length / 2).toString(16).padStart(2, '0') + pair;
  ins[2].witness = [der + '01', TAKER_PUB];
  return witnessHex(ins, outs);
}
const kv = env.REGISTRY_KV;
const AXKEY = (kind) => `${kind}:mainnet:${ASSET}:${AX_ID}`;
const seedFill = async () => {
  await kv.put(AXKEY('axintent'), JSON.stringify({ asset_id: ASSET, intent_id: AX_ID, maker_pubkey: MAKER_PUB, amount: '100', min_take_amount: '10', price_sats: 50000, expiry: NOW + 3600, asset_utxo: { txid: LOT, vout: 0, value: 546 } }));
  await kv.put(AXKEY('axclaim'), JSON.stringify({ intent_id: AX_ID, taker_pubkey: TAKER_PUB, expires_at: NOW + 300 }));
  await kv.put(AXKEY('axfulfil'), JSON.stringify({ intent_id: AX_ID, taker_pubkey: TAKER_PUB, partial_reveal: partial, state: 'COMMIT_READY', commit_tx_hex: witnessHex(commitIns, commitOuts), p2tr_spk_hex: P2TR }));
};
await seedFill();
const finalize = (hex) => call('POST', `/assets/${ASSET}/atomic-intents/${AX_ID}/finalize?network=mainnet`, { taker_pubkey: TAKER_PUB, reveal_tx_hex: hex });
const stateNow = async () => (await kv.get(AXKEY('axfulfil'), 'json')).state;
for (const [label, hex] of [
  ['bytes that are no transaction', '00'.repeat(100)],
  ['another output', reveal({ outputs: [partial.outputs[0], { value: 1, script_hex: partial.outputs[1].script_hex }] })],
  ['a signature from another key', reveal({ signer: key(9) })],
  ['a coin the chain does not have', reveal({ coin: '55'.repeat(32) })],
]) {
  const r = await finalize(hex);
  ok((r.status === 400 || r.status === 503) && await stateNow() === 'COMMIT_READY' && chain.posted.length === 0, `finalize: ${label} is refused and nothing is sent`);
}
chain.spent.add(`${COIN}:0`);
ok((await finalize(reveal())).status === 400 && chain.posted.length === 0, 'finalize: a spent funding coin is refused');
chain.spent.clear();
const done = await finalize(reveal());
ok(done.status === 200 && done.json.fulfilment?.state === 'REVEAL_BROADCAST' && chain.posted.length >= 2, `finalize: the described reveal is sent (${done.status} ${done.json.error || ''})`);

// ---- bid intents
const BUYER = key(8), BUYER_PUB = pubOf(BUYER), nonce = '77'.repeat(32);
const bidId = bytesToHex(sha256(concatBytes(hexToBytes(ASSET), hexToBytes(BUYER_PUB), hexToBytes(nonce)))).slice(0, 32);
const words = [0];
{ const p = h160(BUYER_PUB); let acc = 0, bits = 0; for (const b of p) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; words.push((acc >> bits) & 31); } } }
const bech32 = (hrp, data) => {
  const poly = (v) => { let c = 1; for (const d of v) { const t = c >>> 25; c = ((c & 0x1ffffff) << 5) ^ d; [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((t >> i) & 1) c ^= g; }); } return c; };
  const exp = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const sum = poly([...exp, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  return hrp + '1' + [...data, ...[0, 1, 2, 3, 4, 5].map((i) => (sum >> (5 * (5 - i))) & 31)].map((d) => 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'[d]).join('');
};
const signedBid = async (amount) => {
  const body = { bid_id: bidId, buyer_pubkey: BUYER_PUB, buyer_address: bech32('tb', words), amount: String(amount), price_sats: 1000000, expiry: NOW + 3600, nonce };
  const msg = sha256(concatBytes(new TextEncoder().encode('tacit-bid-intent'), hexToBytes(ASSET), hexToBytes(bidId), hexToBytes(BUYER_PUB),
    le(amount, 8), le(body.price_sats, 8), le(0, 8), le(body.expiry, 8), hexToBytes(nonce)));
  return { ...body, intent_sig: bytesToHex(signSchnorr(msg, BUYER)) };
};
const first = await signedBid(1000);
const BIDS = `/assets/${ASSET}/bid-intents`;
const p1 = await call('POST', BIDS, first);
ok(p1.status === 200, `bid: stored (${p1.status} ${p1.json.error || ''})`);
const bidKeyName = [...(await kv.list({ prefix: '' })).keys].map((k) => k.name).find((k) => k.includes(bidId));
await kv.put(bidKeyName, JSON.stringify({ ...(await kv.get(bidKeyName, 'json')), settled_amount: '300' }));
const again = await call('POST', BIDS, first);
ok(again.status === 200 && again.json.intent.settled_amount === '300', 'bid: the same post keeps what has been filled');
const second = await signedBid(2000);
const p2 = await call('POST', BIDS, second);
ok(p2.status === 200 && p2.json.intent.settled_amount === '300' && p2.json.intent.amount === '2000', 'bid: new terms keep what has been filled');
ok((await call('POST', BIDS, first)).status === 409, 'bid: replaced terms are not restored');
const cancel = sha256(concatBytes(new TextEncoder().encode('tacit-bid-cancel-v1'), hexToBytes(ASSET), hexToBytes(bidId)));
const del = await call('DELETE', `${BIDS}/${bidId}`, { cancel_sig: bytesToHex(signSchnorr(cancel, BUYER)) });
ok(del.status === 200 && (await call('POST', BIDS, second)).status === 409, `bid: a cancelled bid stays cancelled (${del.status} ${del.json.error || ''})`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
