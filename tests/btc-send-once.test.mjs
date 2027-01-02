// A Bitcoin payment whose broadcast is never answered goes out once (dapp/tacit.js, buildAndBroadcastSatsSend and the sends of a token that pass `once`).
//
// The explorer can take a transaction and its answer be lost on the way back. So the page looks the transaction up before it says anything, and while nobody can say, it keeps the signed bytes:
// the same payment asked for again is that very transaction, sent again, over a reload too. An explorer's own refusal keeps nothing. A payment that replaces a kept one spends the same coins.
//
// Run: `node tests/btc-send-once.test.mjs`

import './_no-route.mjs';   // these stand in for the public explorers: a page that names no API gateway (see _no-route.mjs)
import { createHash } from 'node:crypto';
import { JSDOM } from './_jsdom.mjs';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, location: dom.window.location, prompt: () => null, alert() {}, confirm: () => false });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
globalThis.__TACIT_NO_INIT__ = true;
localStorage.setItem('tacit-network-v1', 'mainnet');
const realTimer = globalThis.setTimeout;                               // the waits between tries, fifty times as fast
globalThis.setTimeout = (f, ms = 0, ...a) => realTimer(f, ms / 50, ...a);

const { secp, bytesToHex } = await import('../dapp/vendor/tacit-deps.min.js');
const T = await import('../dapp/tacit.js');
const priv = new Uint8Array(32); priv[31] = 21;
const open = (m) => { m.wallet.priv = priv; m.wallet.pub = secp.getPublicKey(priv, true); return m; };
open(T);
const addr = T.wallet.address(), own = bytesToHex(T.p2wpkhScript(T.wallet.pub));

// ---- the explorers: a mempool that takes what it is given, and a line that can lose the answers ----
const coin = (t, value) => ({ txid: t.repeat(32), vout: 0, value, status: { confirmed: true, block_height: 100 } });
let coins, known, pool, line, blind;
const reset = (...c) => { coins = c; known = new Map(c.map((x) => [x.txid, { value: x.value, status: x.status, vin: [{ txid: 'ee'.repeat(32), vout: 0 }], outs: [{ value: x.value, spk: own }] }])); pool = []; line = 'ok'; blind = false; };
const dsha = (b) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest();
function take(hex) {
  const b = Buffer.from(hex, 'hex'); let o = 6; const at = o; const nIn = b[o++], vin = [], outs = [];
  for (let i = 0; i < nIn; i++) { vin.push({ txid: Buffer.from(b.subarray(o, o + 32)).reverse().toString('hex'), vout: b.readUInt32LE(o + 32) }); o += 36; o += 1 + b[o] + 4; }
  const nOut = b[o++];
  for (let i = 0; i < nOut; i++) { const value = Number(b.readBigUInt64LE(o)); o += 8; const n = b[o++]; outs.push({ value, spk: b.subarray(o, o + n).toString('hex') }); o += n; }
  const id = Buffer.from(dsha(Buffer.concat([b.subarray(0, 4), b.subarray(at, o), b.subarray(b.length - 4)]))).reverse().toString('hex');
  if (pool.some((t) => t.id === id)) return { id, again: true };
  if (vin.some((i) => pool.some((t) => t.vin.some((j) => j.txid === i.txid && j.vout === i.vout)))) return { refused: 'txn-mempool-conflict' };
  pool.push({ id, vin, outs });
  coins = coins.filter((c) => !vin.some((i) => i.txid === c.txid && i.vout === c.vout));
  outs.forEach((x, i) => { if (x.spk === own) coins.push({ txid: id, vout: i, value: x.value, status: { confirmed: false } }); });
  known.set(id, { status: { confirmed: false }, vin, outs });
  return { id };
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, opts = {}) => {
  const u = String(input?.url ?? input);
  if ((opts.method || 'GET').toUpperCase() === 'POST' && u.endsWith('/tx')) {
    if (line === 'dead') throw new TypeError('Failed to fetch');        // never reached anyone
    if (line === 'refuse') return new Response('sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}', { status: 400 });
    const r = take(opts.body);
    if (line === 'lost') throw new TypeError('Failed to fetch');        // taken, and its answer never arrives
    return r.refused ? new Response(r.refused, { status: 400 }) : new Response(r.again ? 'Transaction already in mempool' : r.id, { status: r.again ? 400 : 200 });
  }
  if (u.includes('/scripthash/')) return json([]);
  if (u.endsWith(`/address/${addr}/utxo`)) return json(coins);
  if (/\/outspend\/\d+$/.test(u)) return json({ spent: false });
  if (u.endsWith('/v1/fees/recommended')) return json({ fastestFee: 2, halfHourFee: 2, hourFee: 2, economyFee: 1, minimumFee: 1 });
  const m = /\/tx\/([0-9a-f]{64})$/.exec(u);
  if (m && blind && pool.some((t) => t.id === m[1])) throw new TypeError('Failed to fetch');
  const t = m && known.get(m[1]);
  if (t) return json({ txid: m[1], version: 2, locktime: 0, status: t.status, vin: t.vin.map((i) => ({ ...i, witness: ['00'.repeat(71), '02' + '11'.repeat(32)], prevout: { scriptpubkey: own, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: addr, value: 1 } })),
    vout: t.outs.map((x) => ({ scriptpubkey: x.spk, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: x.spk === own ? addr : 'x', value: x.value })) });
  if (m) return new Response('Transaction not found', { status: 404 });
  throw new TypeError('Failed to fetch ' + u.slice(0, 60));
};

let bad = 0;
const ok = (c, what) => { console.log(`${c === true ? 'ok  ' : 'FAIL'} ${what}`); if (c !== true) bad++; };
const TO = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', paysTo = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
const paid = () => pool.flatMap((t) => t.outs).filter((x) => x.spk === paysTo).map((x) => x.value);
let skew = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + skew;
const later = (ms = 61_000) => { skew += ms; T.invalidateHoldingsCache?.(); };     // the lists the page keeps for some seconds are old by then
const send = (amountSats = 50_000, m = T) => m.buildAndBroadcastSatsSend({ recipientAddr: TO, amountSats, maxFee: 2000 }).then((r) => ({ r }), (e) => ({ e }));
const kept = () => Object.keys(localStorage).filter((k) => k.startsWith('tacit-btc-unanswered-v1:')).length;

{
  reset(coin('a1', 200_000)); line = 'lost';
  const { r, e } = await send();
  ok(!e && r?.txid === pool[0]?.id, 'the answer is lost and the explorer has the payment: it is said as sent, with its own id');
  ok(paid().length === 1 && kept() === 0, 'paid once, and nothing is kept of it');
}
{
  later(); reset(coin('a2', 200_000)); line = 'lost'; blind = true;
  const one = await send();
  ok(one.e?.unsure === true && one.e.said === true && one.e.txid === pool[0]?.id, 'nobody can say: it is said as open, with the id to look up');
  ok(/may or may not have gone out/.test(one.e?.message || '') && kept() === 1, 'and its bytes are kept');
  later(); line = 'ok'; blind = false;
  const two = await send();
  ok(two.r?.resent === true && two.r.txid === one.e.txid, 'the same payment asked for again is that transaction');
  ok(paid().join() === '50000' && kept() === 0, 'the recipient is paid once, from a wallet with one coin and its change in reach');
  later();
  const three = await send();
  ok(!three.e && !three.r.resent && three.r.txid !== one.e.txid && paid().length === 2, 'once that is said, pressing for the same amount is a payment of its own');
}
{
  later(); reset(coin('a3', 200_000), coin('a4', 150_000)); line = 'dead';
  const one = await send();
  ok(one.e?.unsure === true && pool.length === 0, 'a broadcast that reached nobody is not said as failed: the page cannot know');
  // the page is reloaded: another instance over the same storage
  const B = open(await import('../dapp/tacit.js?tab=b'));
  later(); line = 'ok';
  const two = await send(50_000, B);
  ok(two.r?.resent === true && two.r.txid === one.e.txid && paid().join() === '50000', 'after a reload the same press sends the same bytes');
}
{
  later(); reset(coin('a5', 200_000)); line = 'refuse';
  const one = await send();
  ok(!!one.e && !one.e.unsure && /min relay fee not met/.test(one.e.message) && kept() === 0, 'an explorer’s refusal is said as it is, and nothing is kept');
  later(); line = 'ok';
  const two = await send();
  ok(!!two.r && !two.r.resent && paid().join() === '50000', 'the next press builds a new payment');
}
{
  later(); reset(coin('a6', 200_000), coin('a7', 150_000)); line = 'dead';
  await send();
  later(31 * 60_000); line = 'ok';
  const two = await send(), first = two.r;
  ok(!!first && !first.resent && first.inputsSpent[0].txid === 'a6'.repeat(32), 'one that no explorer has after half an hour is built again, over the same coins: the old one can no longer be paid as well');
}
{
  later(); reset(coin('a8', 300_000)); line = 'dead';
  await send(50_000);
  later(); line = 'ok';
  const other = await send(70_000);
  ok(!!other.r && !other.r.resent && paid().join() === '70000', 'another amount is another payment');
  ok(kept() === 1, 'and the open one stays kept');
}
// a token payment that passes `once`
{
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8'));
  const body = src.slice(src.indexOf('async function btcSendNow('), src.indexOf('\n}\n', src.indexOf('async function btcSendNow(')));
  ok((body.match(/once: true/g) || []).length === 2 && /sendBridged\(\{[^\n]*once: true/.test(body) && /buildAndBroadcastCXfer\(\{[^\n]*once: true/.test(body), 'the front page’s two ways to send a token on Bitcoin both pass `once`');
}
console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
