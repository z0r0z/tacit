// An add the pool returned leaves its two tokens at the key's Taproot address (outputs 1 and 2). They are listed there, counted as valid, and move with a
// real signed transfer. The add's envelope is the mainnet one; the pool's record, which says it was returned, and the chain are answered here.
//
// Run: node tests/lp-refund-note.test.mjs

import './_no-route.mjs';   // these stand in for the public explorers: a page that names no API gateway (see _no-route.mjs)
import { readFileSync } from 'node:fs';

const store = new Map();
const el = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true });
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {}, body: el(), head: el(), documentElement: el() };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost', hash: '', search: '', pathname: '/', protocol: 'http:', host: 'localhost', hostname: 'localhost' };
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', onLine: true, language: 'en' }, configurable: true }); } catch {}
globalThis.addEventListener = () => {};
globalThis.prompt = () => null; globalThis.alert = () => {}; globalThis.confirm = () => true;
globalThis.__TACIT_NO_INIT__ = true;
store.set('tacit-network-v1', 'mainnet');

const secp = await import('@noble/secp256k1');
const { hexToBytes, bytesToHex } = await import('@noble/hashes/utils');
const dapp = await import('../dapp/tacit.js');
const bp = await import('../dapp/bulletproofs.js');
const { decodeLpAdd } = await import('../dapp/amm-envelope.js');
const { bech32m } = await import('@scure/base');

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

const SK = hexToBytes('0c'.repeat(32));
dapp.wallet.priv = SK; dapp.wallet.pub = secp.getPublicKey(SK, true); dapp.wallet.mode = 'passkey';
const ADDR = dapp.wallet.address();
const TAPROOT = bech32m.encode('bc', [1, ...bech32m.toWords(dapp.wallet.pub.slice(1))]);
const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
// (read as if confirmed after block 978512, up to which a pool output is credited from the pool's records without the checked set)
const ADD = JSON.parse(readFileSync(new URL('./fixtures/amm-add-tx-79f7.json', import.meta.url), 'utf8'));
ADD.status = { ...ADD.status, block_height: 978593 };
const TXID = ADD.txid;

const script = Buffer.from(ADD.vin[0].witness[1], 'hex');
const env = (() => {
  const at = script.indexOf(Buffer.from(TETH + TAC, 'hex')) - 2;
  let p = script.indexOf(Buffer.from([0x00, 0x63])) + 2; const chunks = [];
  while (p < script.length && script[p] !== 0x68) { const op = script[p++]; let n; if (op <= 75) n = op; else if (op === 0x4c) n = script[p++]; else if (op === 0x4d) { n = script.readUInt16LE(p); p += 2; } else break; chunks.push(script.subarray(p, p + n)); p += n; }
  const all = Buffer.concat(chunks);
  for (let o = 0; o < 12; o++) { if (all[o] === 0x2d) { const d = decodeLpAdd(new Uint8Array(all.subarray(o))); if (d) return d; } }
  return null;
})();
const outputs = [[1, env.assetA, env.deltaA, env.refundABlinding], [2, env.assetB, env.deltaB, env.refundBBlinding]]
  .map(([vout, asset, amount, blind]) => ({ vout, asset_id: bytesToHex(asset), amount: String(amount), commitment: bytesToHex(bp.pedersenCommit(amount, BigInt('0x' + bytesToHex(blind)) % secp.CURVE.n).toRawBytes(true)) }));

let broadcasts = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url), method = (opts.method || 'GET').toUpperCase();
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  if (method === 'POST' && typeof opts.body === 'string' && opts.body.includes('"jsonrpc"')) {
    const rpc = JSON.parse(opts.body);
    if (rpc.method === 'eth_getStorageAt') return json({ jsonrpc: '2.0', id: rpc.id, result: '0x' + '00'.repeat(32) });
    return json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'mock' } });
  }
  if (u.includes('/amm/op-accepted')) return json({ accepted: false, op: 'lp_add_refund', height: 978593, outputs: null, refund: { outputs }, since_height: 1, scanned_height: 978600 });
  if (u.includes('/scripthash/')) return json([]);
  if (u.endsWith('/v1/fees/recommended')) return json({ fastestFee: 3, halfHourFee: 2, hourFee: 1, economyFee: 1, minimumFee: 1 });
  if (u.includes(`/address/${TAPROOT}/utxo`)) return json([1, 2].map((vout) => ({ txid: TXID, vout, value: 546, status: { confirmed: true, block_height: 978593 } })));
  if (u.includes(`/address/${ADDR}/utxo`)) { dapp._testClearRecentSpends(); return json([{ txid: 'ee'.repeat(32), vout: 0, value: 5_000_000, status: { confirmed: true } }]); }
  if (method === 'POST' && u.endsWith('/tx')) { if (!broadcasts.includes(opts.body)) broadcasts.push(opts.body); return new Response('0'.repeat(64), { status: 200 }); }
  if (/\/outspend\/\d+$/.test(u)) return json({ spent: false });
  if (u.endsWith(`/tx/${TXID}`)) return json(ADD);
  if (u.endsWith(`/tx/${'ee'.repeat(32)}`)) return json({ txid: 'ee'.repeat(32), status: { confirmed: true, block_height: 900000 }, vin: [{ txid: 'ff'.repeat(32), vout: 0, witness: ['00', '00'] }], vout: [{ value: 5_000_000, scriptpubkey: '0014' + '00'.repeat(20) }] });
  if (u.includes('/assets/hint')) return json({ ok: true });
  if (u.includes('/crossout/')) return json({ minted: [], items: [] });
  return json({ error: 'mock: no handler' }, 404);
};

ok(!!env, 'the mainnet add decodes');
const teth = await dapp.bridgedNotes(TETH);
ok(teth.notes.length === 1 && teth.notes[0].vout === 1 && teth.notes[0].amount === env.deltaA, 'the tETH it returned is listed at the Taproot address', JSON.stringify(teth.notes.map((n) => [n.vout, String(n.amount)])));
const tac = await dapp.bridgedNotes(TAC);
ok(tac.notes.length === 1 && tac.notes[0].vout === 2 && tac.notes[0].amount === env.deltaB, 'and the TAC', JSON.stringify(tac.notes.map((n) => [n.vout, String(n.amount)])));
// On mainnet a pool output is credited only once the reflection's checked set holds it (the pool follows the bridge since c38100416): first the set
// that has reached the add's block without this note must refuse the move with nothing sent, then the set holding it lets it go.
const { keccak_256 } = await import('@noble/hashes/sha3');
const leafOf = (o) => { const a = secp.ProjectivePoint.fromHex(o.commitment).toAffine(); const be = (n) => n.toString(16).padStart(64, '0'); return { commitmentHash: bytesToHex(keccak_256(hexToBytes(be(a.x) + be(a.y)))), asset: o.asset_id, authKey: '00'.repeat(32), bound: false }; };
dapp._testSetTrackedNotes({ height: 978700, size: 0, get: () => null });
let refused = null;
await dapp.moveBridgedNote({ txid: TXID, assetIdHex: TAC }).catch((e) => { refused = e; });
ok(!!refused && broadcasts.length === 0, 'a returned note the bridge does not hold is not moved, and nothing is sent', refused ? String(refused.message) : `${broadcasts.length} sent`);
const held = new Map(outputs.map((o) => [`${TXID}:${o.vout}`, leafOf(o)]));
dapp._testSetTrackedNotes({ height: 978700, size: held.size, get: (t, v) => held.get(`${t}:${v}`) || null });
// the page's Notes tab names the note by its transaction alone
let err = null;
await dapp.moveBridgedNote({ txid: TXID, assetIdHex: TAC }).catch((e) => { err = e; });
const spends = (hex) => hex.includes(Buffer.from(TXID, 'hex').reverse().toString('hex') + '02000000');
ok(!err && broadcasts.length === 2 && spends(broadcasts[1]), 'moving the TAC sends a signed transfer that spends output 2', err ? String(err.message) : `${broadcasts.length} sent`);
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
