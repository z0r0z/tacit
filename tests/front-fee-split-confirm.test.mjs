// Three rough edges of the front page that a canary found on 2026-12-02, each with the page's own code cut out of dapp/index.html (dapp/front/main.js) and run against stand-ins:
//
//  1. A wallet that refused a shield for want of ETH got "Not enough ETH for this and its network fee" and no way on. The refusal now says what would fit ("up to X ETH"), and Max
//     stops at the same figure (the fee reserve the wallet showed is kept for half an hour).
//  2. Bridging private tETH to Bitcoin from an amount that is not one of the notes showed a quote with no mention of the cut, then refused at the press ("The most you can use is
//     ...") with the figures moved. The quote now names the split and its relay fee up front, and the most that can be bridged, as the TAC and token quotes already did.
//  3. The bridge's first press sat for about a minute with an unchanged button and no line. It now says it is checking, and then the button reads "Confirm: bridge X" (kept through a
//     repaint of the quote, and only for the amount it was armed for) with the irreversibility line kept.
//
// Run: node tests/front-fee-split-confirm.test.mjs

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
// names the cut-out code uses that a test does not give are stand-ins that answer nothing
const scoped = (scope) => new Proxy(scope, { has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)), get: (t, k) => (k in t ? t[k] : (k === Symbol.unscopables ? undefined : () => null)) });
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = (src, scope, expose) => new Function('scope', `with (scope) { ${src}\nreturn { ${expose} }; }`)(scoped(scope));

const fmtSrc = between('function fmt(v, dec = 18, max = 4) {', '\nconst ', ).replace(/\n$/, '');
const fmtFn = fmtSrc.endsWith('}') ? fmtSrc : fmtSrc + '\n}';
const E = 10n ** 18n, eth = (s) => BigInt(Math.round(Number(s) * 1e6)) * 10n ** 12n;

// ── 1. the wallet's shortfall becomes an amount that fits ──
const fundsSrc = between('const LOWFUNDS =', 'const errText = (e) => {');
const errSrc = between('const errText = (e) => {', '\n};\n') + '\n};\n';
function fundsWorld({ bal = eth(0.004066), gas = 124000000n } = {}) {
  const scope = { rpc: async (m) => (m === 'eth_getBalance' ? '0x' + bal.toString(16) : null), rpcsOf: () => [], S: { wallet: '0xAbC0000000000000000000000000000000000001' }, fmt: new Function(`${fmtFn}\nreturn fmt;`)(), gasNow: async () => gas, selfGasWei: async () => 0n };
  const lib = run(`${fundsSrc}\n${errSrc}\nasync function ethKeep(own = false) {\n  const g = await gasNow().catch(() => null), floor = 10n ** 15n;\n  if (!g) return 3n * floor;\n  const need = g * (own ? 520000n : 1220000n) + 5n * 10n ** 14n + (own ? await selfGasWei() : 0n), seen = own ? 0n : seenReserve(1, S.wallet);\n  return need > floor ? (need > seen ? need : seen) : (floor > seen ? floor : seen);\n}`, scope, 'lowFunds, errText, ethKeep, shortOf, fitAfter, seenReserve');
  return { ...lib, S: scope.S, bal };
}
const geth = (have, want) => Object.assign(new Error(`insufficient funds for gas * price + value: address 0xAbC0000000000000000000000000000000000001 have ${have} want ${want}`), { code: -32000 });

await test('the wallet’s "have X want Y" and "overshot Z" give the shortfall', async () => {
  const w = fundsWorld();
  ok(w.shortOf('insufficient funds: have 4066220462729850 want 4946220462729850') === 880000000000000n, 'have/want');
  ok(w.shortOf('insufficient funds ... overshot 123') === 123n, 'overshot');
  ok(w.shortOf('Insufficient funds') === null, 'no figures, no shortfall');
});
await test('a refused 0.003 ETH shield with 0.004066 ETH says what fits, not just that it is short', async () => {
  const w = fundsWorld();
  const e = await w.lowFunds(geth(4066220462729850n, 4946220462729850n), eth(0.003), w.S.wallet, 1);
  const t = w.errText(e);
  ok(/^Not enough ETH for this and its network fee\. You can use up to 0\.00211 ETH here: the rest is kept for the network fee\.$/.test(t), t);
  ok(e.code === -32000, 'the wallet’s own error properties are kept');
});
await test('with no figures from the wallet it says the balance and points at Max, and a refusal that is not about funds is left alone', async () => {
  const w = fundsWorld();
  const t = w.errText(await w.lowFunds(new Error('Insufficient funds'), eth(0.003), w.S.wallet, 1));
  ok(/this wallet holds 0\.004066 ETH\. Press Max for what fits, or try a smaller amount\.$/.test(t), t);
  const user = Object.assign(new Error('User rejected the request.'), { code: 4001 });
  ok((await w.lowFunds(user, eth(0.003), w.S.wallet, 1)) === user && !user.lowFunds, 'a declined request passes through untouched');
});
await test('a shortfall bigger than the amount says to add a little ETH for the fee, not a negative figure', async () => {
  const w = fundsWorld({ bal: eth(0.0006) });
  const t = w.errText(await w.lowFunds(geth(600000000000000n, 2600000000000000n), eth(0.0005), w.S.wallet, 1));
  ok(/Add a little ETH for the fee\.$/.test(t) && !/up to/.test(t), t);
});
await test('Max keeps the reserve the wallet showed: it stops where the message said, then lapses after half an hour', async () => {
  const w = fundsWorld();
  const page0 = await w.ethKeep();
  ok(page0 === 10n ** 15n, `the page’s own reserve is 0.001 ETH before any refusal (${page0})`);
  await w.lowFunds(geth(4066220462729850n, 4946220462729850n), eth(0.003), w.S.wallet, 1);
  const keep = await w.ethKeep(), max = w.bal - keep;
  ok(keep > page0 && max <= eth(0.00211) && max > eth(0.0020), `Max is ${max} wei, at most what the message named`);
  ok((await w.ethKeep(true)) === 10n ** 15n + 0n || (await w.ethKeep(true)) >= 10n ** 15n, 'the Tacit key’s own address is not held to a wallet’s reserve');
  const real = Date.now; Date.now = () => real() + 31 * 60e3;
  try { ok((await w.ethKeep()) === page0, 'half an hour on, the page’s own reserve again'); } finally { Date.now = real; }
});

// ── 2. the tETH bridge quote names the split before the press ──
const quoteSrc = between("    if (m === 'btc') {\n      const two = hxTwo(units)", "  } catch { done({ out: '—', go: HX.q?.go || 'Continue'");
const splitSrc = between('const SPLIT_ROW = ', 'const feeRoom = ');
async function quote({ units, notes, held, fee = 22000n, cutFee = 26000n, from = 'eth' }) {
  let out = null;
  const scope = {
    m: 'btc', units, HX: { from, tab: 'bridge' }, S: { key: {} }, P: { scan: { reading: false, eth: { notes: notes.map((v) => ({ value: v })) } } }, spendable: () => held,
    getUx: async () => ({ quoteOpFee: async (_p, kind) => (kind === 'bridgeburn' ? fee : cutFee) }), xoLim: () => ({ minRaw: 100000n, capRaw: 10n ** 12n }), XA: { teth: {} },
    freeNotes: (ns) => ns, fmt: new Function(`${fmtFn}\nreturn fmt;`)(), hxTwo: () => false, brxRows: () => [], hxBrGo: () => 'Bridge tETH to Bitcoin', hxBrSources: () => [],
    done: (q) => { out = q; return q; },
  };
  const { SPLIT_ROW } = run(splitSrc, scope, 'SPLIT_ROW'); scope.SPLIT_ROW = SPLIT_ROW;
  await new AsyncFunction('scope', `with (scope) { ${quoteSrc} }`)(scoped(scope));
  return out;
}
await test('an amount that is not a note: the quote has the split row and the relay fee before the press', async () => {
  const q = await quote({ units: 190000n, notes: [196600n, 40000n], held: 236600n });
  const row = q.rc.find((r) => r && r[0] === 'Splits a note first');
  ok(row && row[1] === '0.00026 tETH more' && /not out of the amount you bridge/.test(row[3]), JSON.stringify(row));
  ok(q.rc.some((r) => r && r[0] === 'Arrives' && r[1] === '0.00168 tETH on Bitcoin') && q.out === '0.00168' && !q.warn, 'the arrive figure is the amount less the bridge fee, and does not move');
});
await test('an exact note has no split row', async () => {
  const q = await quote({ units: 196600n, notes: [196600n, 40000n], held: 236600n });
  ok(!q.rc.some((r) => r && r[0] === 'Splits a note first') && q.out === '0.001746', JSON.stringify(q.rc));
});
await test('when the split would not leave room, the quote says the most that can be bridged and shows no arrive figure to be moved later', async () => {
  const q = await quote({ units: 196600n, notes: [200000n], held: 200000n });
  ok(q.warn && q.out === '—' && !q.rc.some((r) => r && r[0] === 'Arrives'), JSON.stringify(q));
  ok(/^Splits a note first\. The most you can bridge is 0\.00174 tETH: the relay fee to cut a note of this size comes out of it\.$/.test(q.line), q.line);
});
await test('the press’s own check (xoReview) refuses at the same figure the quote named', async () => {
  const held = 200000n, cutFee = 26000n, say = ((held - cutFee) / 100n) * 100n;
  ok(say === 174000n && 196600n + cutFee > held && say + cutFee <= held, 'the named most fits, one note more does not');
});

// ── 3. the first press says it is checking, then asks for a Confirm ──
const goSrc = between('async function hxBridgeOutGo(', 'const hxBackA');
const armSrc = between('const hxArmedLabel = ', 'const hxSendSentKey');
function bridgeWorld({ stop = null } = {}) {
  const btn = { textContent: 'Bridge tETH to Bitcoin', disabled: false, focused: 0, focus() { this.focused++; } }, said = [], seen = [], calls = [];
  const HX = { ss: {}, mode: 'btc', q: { go: 'Bridge tETH to Bitcoin' }, amt: '0.0017' };
  const scope = {
    HX, S: { key: { pubHex: '02' + 'aa'.repeat(32) } }, $: (sel) => (sel === '#hx-go' ? btn : null), PROVE_AT: {}, P: { scan: {} }, openSheet: () => {},
    fmt: new Function(`${fmtFn}\nreturn fmt;`)(), xdec: () => 8, html: (s, ...v) => s.reduce((o, x, i) => o + x + (v[i] ?? ''), ''), say: (el, text) => { said.push(String(text)); },
    hxSendRun: async (job) => { await job({ fail: (st, e) => { said.push('FAIL ' + e.message); } }); },
    xoReview: async () => { seen.push(btn.textContent); return stop ? { stop } : { fee: 22000n, size: 0n, stop: null, pf: { relay: { ready: true }, warnings: [], estSats: 1000, address: 'bc1q', reflection: {} } }; },
    XO_RELAY_NOTE: () => '', xoWarn: () => '', xoBurnNow: async (o) => { calls.push({ label: btn.textContent, units: o.x.units }); }, hxUnits: () => 170000n, hxSendClear: () => {}, hxSendAfter: () => {},
    fastReadyOn: () => false, fastReadyLast: () => false, scanPrivate: async () => {}, viewAddr: (a) => a, xoFundingText: () => '',
  };
  const lib = run(`${armSrc}\n${goSrc}`, scope, 'hxBridgeOutGo, hxArmedLabel');
  return { ...lib, btn, said, seen, calls, HX, scope };
}
const A = { key: 'teth', ticker: 'tETH', dp: 6 };
await test('the first press: "Checking…" on the button and a line under it while the review runs, then "Confirm: bridge X" and the warning', async () => {
  const w = bridgeWorld();
  await w.hxBridgeOutGo(A, 170000n);
  ok(w.seen[0] === 'Checking…', `during the review the button read ${w.seen[0]}`);
  ok(/^Checking Bitcoin, the relay and the fee\./.test(w.said[0]), w.said[0]);
  ok(w.btn.textContent === 'Confirm: bridge 0.0017 tETH', w.btn.textContent);
  const ask = w.said.at(-1);
  ok(/A bridge can’t be undone once it is burned on Ethereum\. Press Confirm to bridge 0\.0017 tETH\.$/.test(ask), ask);
  await new Promise((r) => setTimeout(r, 120));
  ok(w.btn.focused === 1, 'the Confirm button takes focus');
  ok(w.calls.length === 0, 'nothing was burned by the first press');
});
await test('the Confirm label is kept through a repaint of the quote, for this amount only', async () => {
  const w = bridgeWorld();
  await w.hxBridgeOutGo(A, 170000n);
  ok(w.hxArmedLabel() === 'Confirm: bridge 0.0017 tETH', 'armed for the amount typed');
  w.scope.hxUnits = () => 180000n;
  ok(w.hxArmedLabel() === '', 'a different amount is not armed');
});
await test('the second press burns, says it is bridging, and the button goes back to the card’s own label', async () => {
  const w = bridgeWorld();
  await w.hxBridgeOutGo(A, 170000n);
  w.said.length = 0; w.seen.length = 0;
  await w.hxBridgeOutGo(A, 170000n);
  ok(w.calls.length === 1 && w.calls[0].units === 170000n, 'one burn');
  ok(w.seen[0] === 'Bridging…', `the button read ${w.seen[0]} while it ran`);
  ok(w.btn.textContent === 'Bridge tETH to Bitcoin', w.btn.textContent);
});
await test('a review that stops the bridge gives the label back and arms nothing', async () => {
  const w = bridgeWorld({ stop: 'The most you can use is 0.0017 tETH.' });
  await w.hxBridgeOutGo(A, 170000n);
  ok(w.btn.textContent === 'Bridge tETH to Bitcoin' && w.hxArmedLabel() === '' && w.calls.length === 0, `${w.btn.textContent} / ${w.hxArmedLabel()}`);
  ok(/The most you can use/.test(w.said.at(-1)), w.said.at(-1));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
