// A mainnet mixer pool for an asset not on the worker's list is not registered (T_DEPOSIT pool_init), and a slot mint
// (T_SLOT_MINT: lock N sats, mint N raw units — a 1:1-sats mechanism meant for a Bitcoin-pegged asset) is not applied
// for one either, even against a pool an earlier registration already set up. Both stay open on signet. Real
// `scanForEtches`, no network: chain and KV are stubbed.
//
// Run: node tests/mixer-mainnet-slot-assets.test.mjs
import * as secp from '@noble/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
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

// ---- mocked chain + KV, same shape as tests/amm-mainnet-new-pools.test.mjs
const txs = new Map(), blocks = new Map(); let tip = 0;
const kvm = new Map();
const kv = {
  async get(k, t) { if (!kvm.has(k)) return null; const v = kvm.get(k); return (t === 'json' || t?.type === 'json') ? JSON.parse(v) : v; },
  async put(k, v) { kvm.set(k, String(v)); }, async delete(k) { kvm.delete(k); },
  async list({ prefix = '' } = {}) { return { keys: [...kvm.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
};
const env = { REGISTRY_KV: kv, MAINNET_API: 'https://esplora.test/api', SIGNET_API: 'https://esplora.test/api' };
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const u = new URL(String(input?.url ?? input));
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

const W = await import('../worker/src/index.js');
const { encodeEnvelopeScript } = await import('./indexer.mjs');
const dapp = await import('../dapp/tacit.js');

const rnd = () => bytesToHex(randomBytes(32));
const XONLY = secp.getPublicKey(randomBytes(32), true).slice(1);
const envTx = (payload, vins, vout, h) => {
  const txid = rnd();
  const tx = { txid, status: { confirmed: true, block_height: h, block_time: 1 },
    vin: [{ txid: rnd(), vout: 0, witness: [bytesToHex(new Uint8Array(64)), bytesToHex(encodeEnvelopeScript(XONLY, payload)), bytesToHex(new Uint8Array(33))] }, ...vins], vout };
  txs.set(txid, tx); return tx;
};
async function scanBlock(h, list) {
  blocks.set(h, list); tip = h;
  for (const k of [...kvm.keys()]) if (k.includes('last_scanned')) kvm.delete(k);
  await kv.put('meta:last_scanned:mainnet', String(h - 1));
  await W.scanForEtches(env, 'mainnet');
}

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

function poolInitTx(assetHex, denom, h) {
  // Builds the worker's decodeTDepositPayload 'pool_init' shape (the real encoder has no pool_init mode):
  // opcode, asset_id, a zero denomination sentinel, pool_denom, short vk/ceremony cids, a 64-byte init sig
  // (unchecked by the worker's decoder here, so its content doesn't matter for this test).
  const le8 = (x) => { const b = new Uint8Array(8); const v = new DataView(b.buffer); const n = BigInt(x); v.setUint32(0, Number(n & 0xffffffffn), true); v.setUint32(4, Number((n >> 32n) & 0xffffffffn), true); return b; };
  const str = (s) => { const b = new TextEncoder().encode(s); return new Uint8Array([b.length, ...b]); };
  const parts = [new Uint8Array([0x29]), hexToBytes(assetHex), le8(0), le8(denom), str('bafkreitest'), str('bafybeitest'), new Uint8Array(64)];
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { body.set(p, o); o += p.length; }
  return { tx: envTx(body, [], [{ scriptpubkey: '0014' + '11'.repeat(20), value: 546 }], h) };
}
function slotMintTx(assetHex, denom, h) {
  const recipientPub = secp.getPublicKey(randomBytes(32), true);
  const minterPriv = randomBytes(32), minterPub = secp.getPublicKey(minterPriv, true);
  const kBtcXOnly = secp.getPublicKey(randomBytes(32), true).slice(1);
  const leafHash = randomBytes(32);
  const msg = dapp.computeSlotMintMsg(0, hexToBytes(assetHex), denom, recipientPub, leafHash, new Uint8Array(32), 0n, kBtcXOnly);
  const sig = dapp.signSchnorr(msg, minterPriv);
  const payload = dapp.encodeTSlotMintPayload({
    networkTag: 0, assetId: hexToBytes(assetHex), denomination: denom, recipientCommit: recipientPub, leafHash,
    paymentAssetId: new Uint8Array(32), paymentAmount: 0n, minterPubkey: minterPub, minterSig: sig, kBtcXOnly,
  });
  const spk = bytesToHex(W.slotScriptPubKey(kBtcXOnly));
  return { tx: envTx(payload, [], [{ scriptpubkey: spk, value: Number(denom) }], h) };
}

const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const OTHER = 'cafe'.repeat(16); // a pretend Bitcoin-pegged asset, not on the list by default
const DENOM = 100_000;

console.log('registering a new pool on mainnet');
{
  const i = poolInitTx(TAC, DENOM, 980000);
  await scanBlock(980000, [i.tx]);
  ok(!(await kv.get(`pool:mainnet:${TAC}:${DENOM}`)), 'is not registered for an asset off the list');
  W.MIXER_MAINNET_SLOT_ASSETS.add(OTHER);
  const i2 = poolInitTx(OTHER, DENOM, 980001);
  await scanBlock(980001, [i2.tx]);
  ok(!!(await kv.get(`pool:mainnet:${OTHER}:${DENOM}`)), 'is registered once the asset is added to the list');
  W.MIXER_MAINNET_SLOT_ASSETS.delete(OTHER);
}

console.log('a slot mint on mainnet, against a pool that already exists');
{
  // seed a registered pool directly (as if it had registered before the gate existed, or on signet)
  await kv.put(`pool:mainnet:${TAC}:${DENOM}`, JSON.stringify({ asset_id: TAC, pool_denom: String(DENOM), vk_cid: 'bafkreitest', ceremony_cid: 'bafybeitest', init_height: 1, init_txid: '00'.repeat(32) }));
  const s = slotMintTx(TAC, DENOM, 980002);
  await scanBlock(980002, [s.tx]);
  const cntKey = `poolcount:mainnet:${TAC}:${DENOM}`;
  ok(!(await kv.get(cntKey)), 'mints no leaf for an asset off the list, even against an existing pool', String(await kv.get(cntKey)));
}

console.log('a slot mint for a listed asset');
{
  W.MIXER_MAINNET_SLOT_ASSETS.add(OTHER);
  await kv.put(`pool:mainnet:${OTHER}:${DENOM}`, JSON.stringify({ asset_id: OTHER, pool_denom: String(DENOM), vk_cid: 'bafkreitest', ceremony_cid: 'bafybeitest', init_height: 1, init_txid: '00'.repeat(32) }));
  const s = slotMintTx(OTHER, DENOM, 980003);
  await scanBlock(980003, [s.tx]);
  const cnt = await kv.get(`poolcount:mainnet:${OTHER}:${DENOM}`);
  ok(cnt === '1', 'mints a leaf once the asset is on the list', String(cnt));
  W.MIXER_MAINNET_SLOT_ASSETS.delete(OTHER);
}

console.log('signet is unaffected');
{
  const i = poolInitTx(TAC, DENOM, 1);
  blocks.set(1, [i.tx]); tip = 1;
  for (const k of [...kvm.keys()]) if (k.includes('last_scanned')) kvm.delete(k);
  await kv.put('meta:last_scanned:signet', String(0));
  for (const k of [...kvm.keys()]) if (k.includes('last_scanned')) kvm.delete(k);
  await kv.put('meta:last_scanned:signet', String(0));
  await W.scanForEtches(env, 'signet');
  ok(!!(await kv.get(`pool:${TAC}:${DENOM}`)), 'a pool_init for an unlisted asset still registers on signet');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
