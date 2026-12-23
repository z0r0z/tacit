// A Tacit chain quote is priced from the notes a scan has read, so a scan that changes the notes drops the quotes made before it.
// Found on the live Send tab: a fresh browser asked for a quote before its first scan (no notes yet, "most" 0), the scan then showed
// "Balance 7.79 TAC", and the cached quote went on saying "You hold 7.7913 TAC on the Tacit chain." under a Send button for 1 TAC for up to 30 s.
// The page's own chainScan is cut out of front/main.js and run against stubs.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const at = src.indexOf('function chainScan(force = false) {'), end = src.indexOf('function chainIncoming(', at);
ok(at > 0 && end > at, 'chainScan is found');
const fn = src.slice(at, end);

function rig() {
  const log = { quotes: 0, clears: 0, cardQuotes: 0 };
  const state = { shares: 0n, settling: false, bal: 0n };
  const CH = { pub: 'k', qs: { clear: () => { log.clears++; } }, scanP: null, at: 0, bal: null };
  const c = { scan: async () => {}, settling: () => state.settling, balance: () => state.shares, worth: async () => state.bal, incoming: async () => null };
  const env = {
    chainOn: () => true, S: { key: { pubHex: 'k' } }, get CH() { return CH; }, chainReset: () => {}, chainClient: async () => c, chainIncoming: () => {},
    hxSendChainAuto: () => false, hxSendAuto: () => false, document: { activeElement: null, getElementById: () => null }, paintHx: () => {}, hxBalPaint: () => {}, dashSoon: () => {},
    HX: { q: 'old' }, hxQuote: () => { log.quotes++; }, TACP: { on: true }, tcardQuoteSoon: () => { log.cardQuotes++; },
  };
  const names = Object.keys(env);
  const run = new Function(...names, `${fn}; return chainScan;`)(...names.map((n) => env[n]));
  return { run, log, state, CH, env };
}

{
  const r = rig();
  r.state.shares = 7_79000000n; r.state.bal = 7_79000000n;
  await r.run(true);
  ok(r.log.clears === 1 && r.log.quotes === 1, 'the first scan of a visit (it found notes) drops the quotes made before it and asks again');
  ok(r.env.HX.q === null && r.log.cardQuotes === 1, 'on both cards: the send card’s quote is reset and the TAC card re-quotes');
  await r.run(true);
  ok(r.log.clears === 1 && r.log.quotes === 1, 'a scan that finds the same notes leaves the quotes alone');
  r.state.bal = 7_80000000n;   // the pool’s share price moved: the same shares are worth a little more
  await r.run(true);
  ok(r.log.clears === 1, 'a worth that moves with the pool’s share price alone does not redraw the quote every scan');
  r.state.shares = 6_77000000n;   // a payment went out
  await r.run(true);
  ok(r.log.clears === 2 && r.log.quotes === 2, 'a scan after the notes changed (a payment, a shield landing) drops the quotes again');
  r.state.settling = true;
  await r.run(true);
  ok(r.log.clears === 3, 'a payment starting to settle still drops them, as before');
  await r.run(true);
  ok(r.log.clears === 3, 'and still only when it flips');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
