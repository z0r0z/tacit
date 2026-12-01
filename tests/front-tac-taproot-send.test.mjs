// TAC the bridge delivered to a key's Taproot address is sendable from the front page as it is, with no move first (dapp/front/main.js tacTaproot, hxTacSendTok, btcSendNow).
//
// Before, the Send list read only the key's Bitcoin address, so a holder whose TAC had just arrived from Ethereum was told "You hold no TAC on Bitcoin". Now the TAC at the Taproot
// address counts in the balance a send can use, a send for more than the Bitcoin address holds spends the Taproot notes too (tacit.js sendBridgedTac), an arrival still waiting for
// its Bitcoin confirmation is named and not counted, and a note in a bridge in progress is left alone.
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
const tapSrc = between('function tacTaproot()', 'const hxSendBtc = ') + '\nconst hxBtcTok = (k) => (k === \'tacb\' ? (BTC.held || []).find((a) => a.id === TAC_BTC_ID) || null : null);\n';
const sendSrc = between('async function btcSendNow(', 'const toSelf = ');

const note = (amount, extra = {}) => ({ txid: String(Math.random()).slice(2).padEnd(64, '0').slice(0, 64), vout: 0, amount: BigInt(amount), confirmed: true, p2tr: true, ...extra });
function world({ notes = [], held = 0n, reserved = [] } = {}) {
  const pub = '02' + 'aa'.repeat(32);
  const calls = [];
  const scope = {
    S: { key: { pubHex: pub } }, TAC_BTC_ID: TAC_ID, XA: { tac: { key: 'tac' } },
    xbOf: () => ({ pub, notes }),
    T: { bridgeUx: () => ({ isReserved: (txid) => reserved.includes(txid) }) },
    BTC: { held: held > 0n ? [{ id: TAC_ID, ticker: 'TAC', decimals: 8, balance: held, notes: [] }] : [] },
    // btcSendNow's stand-ins
    pinned: async () => {}, say: () => {}, getUx: async () => ({ syncCbtcLockReservations: async () => {} }), walletPriv: () => 'priv',
    withKey: async (fn) => fn({
      buildAndBroadcastCXfer: async (a) => { calls.push(['plain', a]); return { revealTxid: 'plain-tx' }; },
      sendBridgedTac: async (a) => { calls.push(['taproot', a]); return { revealTxid: 'taproot-tx' }; },
      invalidateHoldingsCache() {},
    }),
    actBtc() {}, fmt: String, BTC_TOKENS: {}, btcRouteM: async () => null, location: { origin: 'https://x' },
  };
  const fns = run(tapSrc + sendSrc, scope, 'tacTaproot, hxTacSendTok, btcSendNow');
  const sendNow = (token, v, r) => fns.btcSendNow({ r, raw: 'x', v, token, dec: 8, unit: 'TAC', pub, field: null, status: null });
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
  ok(await w.sendNow(tok, 600n, pub) === 'taproot-tx' && w.calls[1][0] === 'taproot' && w.calls[1][1].amount === 600n && w.calls[1][1].recipientPubHex === pub.pubHex, 'over it: from Taproot');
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
