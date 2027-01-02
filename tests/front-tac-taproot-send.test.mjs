// What the bridge delivered to a key's Taproot address (TAC, and tETH, cBTC, cUSD, cUSDT after it) is sendable from the front page as it is, with no move first (dapp/front/main.js
// bridgedTaproot, hxBridgedSendTok, hxTacSendTok, hxXbSendTok, btcSendNow).
//
// Before, the Send list read only the key's Bitcoin address, so a holder whose TAC had just arrived from Ethereum was told "You hold no TAC on Bitcoin". Now the TAC at the Taproot
// address counts in the balance a send can use, a send for more than the Bitcoin address holds spends the Taproot notes too (tacit.js sendBridgedTac), an arrival still waiting for
// its Bitcoin confirmation is named and not counted, and a note in a bridge in progress is left alone. tETH on Bitcoin (key xbteth) goes the same way, as the bound transfer.
//
// The functions are cut out of dapp/index.html and run against stand-ins for what they touch (tests/bridged-bound-send.test.mjs runs the transfer itself and the reflection's fold).
//
// Run: node tests/front-tac-taproot-send.test.mjs

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const page = frontPage(join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp/index.html'));
let pass = 0, fail = 0;
const test = async (label, fn) => { try { await fn(); console.log(`  PASS  ${label}`); pass++; } catch (e) { console.log(`  FAIL  ${label}: ${e.message}`); fail++; } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const between = (from, to) => {
  const a = page.indexOf(from), b = page.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`cannot find ${JSON.stringify(from)} .. ${JSON.stringify(to)}`);
  return page.slice(a, b);
};
const run = (src, scope, expose) => new Function('scope', `with (scope) { ${src}\nreturn { ${expose} }; }`)(new Proxy(scope, { has: (t, k) => typeof k === 'string' && k in t }));

const TAC_ID = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const TETH_ID = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const tapSrc = between('function bridgedTaproot(', 'const hxSendBtc = ')
  + '\nconst hxBtcTok = (k) => { const id = k === \'tacb\' ? TAC_BTC_ID : k === \'xbteth\' ? TETH_ID : null; return id ? (BTC.held || []).find((a) => a.id === id) || null : null; };'
  + '\nconst hxBtcX = (k) => (k === \'xbteth\' ? { sym: \'tETH\', tdec: 8, bridge: { key: \'teth\', hex: TETH_ID } } : null);\n';
const sendSrc = between('async function btcSendNow(', 'const toSelf = ');

const note = (amount, extra = {}) => ({ txid: String(Math.random()).slice(2).padEnd(64, '0').slice(0, 64), vout: 0, amount: BigInt(amount), confirmed: true, p2tr: true, ...extra });
function world({ notes = [], held = 0n, reserved = [], tethNotes = [], tethHeld = 0n } = {}) {
  const pub = '02' + 'aa'.repeat(32);
  const calls = [];
  const scope = {
    S: { key: { pubHex: pub } }, TAC_BTC_ID: TAC_ID, TETH_ID, xdec: (a) => a?.dec ?? 8,
    XA: { tac: { key: 'tac', id: '0x' + TAC_ID, ticker: 'TAC' }, teth: { key: 'teth', id: '0x' + TETH_ID, ticker: 'tETH' } },
    xbOf: (a) => ({ pub, notes: a.key === 'teth' ? tethNotes : notes }),
    T: { bridgeUx: () => ({ isReserved: (txid) => reserved.includes(txid) }) },
    BTC: { held: [...(held > 0n ? [{ id: TAC_ID, ticker: 'TAC', decimals: 8, balance: held, notes: [] }] : []), ...(tethHeld > 0n ? [{ id: TETH_ID, ticker: 'tETH', decimals: 8, balance: tethHeld, notes: [] }] : [])] },
    // btcSendNow's stand-ins
    pinned: async () => {}, say: () => {}, getUx: async () => ({ syncCbtcLockReservations: async () => {} }), walletPriv: () => 'priv',
    withKey: async (fn) => fn({
      buildAndBroadcastCXfer: async (a) => { calls.push(['plain', a]); return { revealTxid: 'plain-tx' }; },
      sendBridged: async (a) => { calls.push(['taproot', a]); return { revealTxid: 'taproot-tx' }; },
      invalidateHoldingsCache() {},
    }),
    actBtc() {}, fmt: String, BTC_TOKENS: {}, btcRouteM: async () => null, location: { origin: 'https://x' },
  };
  const fns = run(tapSrc + sendSrc, scope, 'bridgedTaproot, tacTaproot, hxTacSendTok, hxXbSendTok, btcSendNow');
  const sendNow = async (token, v, r, unit = 'TAC') => (await fns.btcSendNow({ r, raw: 'x', v, token, dec: 8, unit, pub, field: null, status: null })).txid;
  return { ...fns, sendNow, calls, scope };
}

console.log('front page: TAC at the Taproot address is sent from there\n');

await test('the Taproot TAC counts in what a send can use, and a key with only that has a TAC row', () => {
  const w = world({ notes: [note(500), note(300)] });
  const t = w.hxTacSendTok();
  ok(t && t.id === TAC_ID && t.balance === 800n && t.taproot === 800n, JSON.stringify(t, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  const w2 = world({ notes: [note(500)], held: 250n }).hxTacSendTok();
  ok(w2.balance === 750n && w2.taproot === 500n, 'added to what the Bitcoin address holds');
});

await test('with nothing at Taproot the row is exactly what the address read says (and none when there is none)', () => {
  ok(world({ held: 250n }).hxTacSendTok().balance === 250n && world({ held: 250n }).hxTacSendTok().taproot === undefined, 'unchanged');
  ok(world().hxTacSendTok() === null, 'no TAC, no row');
});

await test('an arrival still waiting for its confirmation is named, not counted; a note in a bridge in progress is left alone', () => {
  const pend = note(900, { confirmed: false }), busy = note(400);
  const w = world({ notes: [pend, busy, note(100)], reserved: [busy.txid] });
  const tp = w.tacTaproot();
  ok(tp.v === 100n && tp.wait === 900n && tp.n === 2, `v ${tp.v} wait ${tp.wait} n ${tp.n}`);
  ok(world({ notes: [pend] }).hxTacSendTok() === null, 'only a pending arrival: no sendable TAC yet');
});

await test('a note with no readable amount is not counted', () => {
  ok(world({ notes: [note(0, { amount: null })] }).tacTaproot().v === 0n, 'not counted');
});

await test('a send the Bitcoin address covers is the ordinary send; one it does not spends the Taproot notes too', async () => {
  const w = world({ notes: [note(500)], held: 250n });
  const tok = w.hxTacSendTok(), pub = { kind: 'pubkey', pubHex: '02' + 'bb'.repeat(32) };
  ok(await w.sendNow(tok, 200n, pub) === 'plain-tx' && w.calls[0][0] === 'plain', 'within the Bitcoin address: ordinary');
  ok(await w.sendNow(tok, 600n, pub) === 'taproot-tx' && w.calls[1][0] === 'taproot' && w.calls[1][1].amount === 600n && w.calls[1][1].recipientPubHex === pub.pubHex && w.calls[1][1].assetIdHex === TAC_ID, 'over it: from Taproot');
});

await test('a key with TAC only at Taproot sends from there', async () => {
  const w = world({ notes: [note(500)] });
  const tok = w.hxTacSendTok();
  ok(await w.sendNow(tok, 100n, { kind: 'pubkey', pubHex: '02' + 'bb'.repeat(32) }) === 'taproot-tx' && w.calls[0][0] === 'taproot', 'from Taproot');
});

await test('a shielded (tcs1) recipient for the Taproot part says what to do and sends nothing', async () => {
  const w = world({ notes: [note(500)] });
  let err = null;
  try { await w.sendNow(w.hxTacSendTok(), 100n, { kind: 'stealth', stealthAddress: 'tcs1x' }); } catch (e) { err = e; }
  ok(err && /Notes/.test(err.message) && w.calls.length === 0, `${err && err.message}`);
});

await test('a token other than TAC is unaffected', async () => {
  const w = world({ notes: [note(500)] });
  const other = { id: 'ab'.repeat(32), ticker: 'XYZ', decimals: 8, balance: 50n, notes: [] };
  ok(await w.sendNow(other, 10n, { kind: 'pubkey', pubHex: '02' + 'bb'.repeat(32) }) === 'plain-tx', 'ordinary');
});

console.log('\nfront page: tETH at the Taproot address (key xbteth) is sent the same way\n');

await test('the Taproot tETH counts in what a send can use; with the address holding some too the two add up; none at all is no row', () => {
  const only = world({ tethNotes: [note(500), note(300)] }).hxXbSendTok('xbteth');
  ok(only && only.id === TETH_ID && only.ticker === 'tETH' && only.balance === 800n && only.taproot === 800n, JSON.stringify(only, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  const both = world({ tethNotes: [note(500)], tethHeld: 250n }).hxXbSendTok('xbteth');
  ok(both.balance === 750n && both.taproot === 500n, 'added to what the Bitcoin address holds');
  const addrOnly = world({ tethHeld: 250n }).hxXbSendTok('xbteth');
  ok(addrOnly.balance === 250n && addrOnly.taproot === undefined, 'the address alone is unchanged');
  ok(world().hxXbSendTok('xbteth') === null, 'no tETH on Bitcoin, no row');
});

await test('tETH notes never count as TAC, and TAC notes never as tETH', () => {
  const w = world({ notes: [note(900)], tethNotes: [note(40)] });
  ok(w.tacTaproot().v === 900n && w.hxXbSendTok('xbteth').balance === 40n, 'each token reads its own notes');
});

await test('a tETH arrival waiting for its confirmation is named, not counted; one in a bridge in progress is left alone', () => {
  const pend = note(900, { confirmed: false }), busy = note(400);
  const w = world({ tethNotes: [pend, busy, note(100)], reserved: [busy.txid] });
  const tp = w.bridgedTaproot({ key: 'teth' });
  ok(tp.v === 100n && tp.wait === 900n && tp.n === 2, `v ${tp.v} wait ${tp.wait} n ${tp.n}`);
  ok(world({ tethNotes: [pend] }).hxXbSendTok('xbteth') === null, 'only a pending arrival: no sendable tETH yet');
});

await test('a tETH send the Bitcoin address covers is the ordinary send; one it does not spends the Taproot notes too, naming tETH as the asset', async () => {
  const w = world({ tethNotes: [note(500)], tethHeld: 250n });
  const tok = w.hxXbSendTok('xbteth'), to = { kind: 'pubkey', pubHex: '02' + 'bb'.repeat(32) };
  ok(await w.sendNow(tok, 200n, to, 'tETH') === 'plain-tx' && w.calls[0][0] === 'plain' && w.calls[0][1].assetIdHex === TETH_ID, 'within the Bitcoin address: ordinary');
  ok(await w.sendNow(tok, 600n, to, 'tETH') === 'taproot-tx' && w.calls[1][0] === 'taproot' && w.calls[1][1].assetIdHex === TETH_ID && w.calls[1][1].amount === 600n && w.calls[1][1].recipientPubHex === to.pubHex, 'over it: from Taproot, as tETH');
  const only = world({ tethNotes: [note(500)] });
  ok(await only.sendNow(only.hxXbSendTok('xbteth'), 100n, to, 'tETH') === 'taproot-tx' && only.calls[0][1].assetIdHex === TETH_ID, 'a key with tETH only at Taproot sends from there');
});

await test('a shielded recipient for tETH at Taproot says what to do, in the token\'s own name, and sends nothing', async () => {
  const w = world({ tethNotes: [note(500)] });
  let err = null;
  try { await w.sendNow(w.hxXbSendTok('xbteth'), 100n, { kind: 'stealth', stealthAddress: 'tcs1x' }, 'tETH'); } catch (e) { err = e; }
  ok(err && /^tETH that just arrived/.test(err.message) && /Notes/.test(err.message) && w.calls.length === 0, `${err && err.message}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
