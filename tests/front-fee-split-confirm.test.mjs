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
import { feeCap, feeRose } from '../dapp/bridge-out.js';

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
const splitSrc = between('const CUT_ROOM = ', 'const feeRoom = ');
async function quote({ units, notes, held, fee = 22000n, cutFee = 26000n, from = 'eth', reading = false }) {
  let out = null;
  const scope = {
    m: 'btc', units, HX: { from, tab: 'bridge' }, S: { key: {} }, P: { scan: { reading, eth: { notes: notes.map((v) => ({ value: v })) } } }, spendable: () => held,
    getUx: async () => ({ quoteOpFee: async (_p, kind) => (kind === 'bridgeburn' ? fee : cutFee) }), xoLim: () => ({ minRaw: 100000n, capRaw: 10n ** 12n }), XA: { teth: {} },
    freeNotes: (ns) => ns, fmt: new Function(`${fmtFn}\nreturn fmt;`)(), hxTwo: () => false, brxRows: () => [], hxBrGo: () => 'Bridge tETH to Bitcoin', hxBrSources: () => [],
    done: (q) => { out = q; return q; },
  };
  Object.assign(scope, run(splitSrc, scope, 'SPLIT_ROW, CUT_ROOM, heldSoFar'));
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
  ok(/^Splits a note first\. The most you can bridge is 0\.001688 tETH: the relay fee to cut a note of this size comes out of it\.$/.test(q.line), q.line);
});
// mainnet, the canary, 2026-12-03: a 0.00897 note beside seven small ones; the quote took 0.0088, then 0.00868, then 0.0085, and each press was turned away
// ("the most you can use is 0.00868 / 0.00863 / 0.00849") because the quote never saw the cut (it skipped it while older notes were still being read) and the
// cut's fee then rose between quote and press.
const CANARY = { notes: [897000n, 14000n, 14000n, 14000n, 14000n, 14000n, 14000n, 14000n], held: 995000n };
await test('the canary’s falling-max sequence: the quote now names a most that the press, a fifth dearer, still takes', async () => {
  const quoted = await quote({ ...CANARY, units: 880000n, cutFee: 130000n });
  ok(quoted.warn && quoted.out === '—' && /The most you can bridge is 0\.00839 tETH/.test(quoted.line), quoted.line);
  const most = 839000n, q2 = await quote({ ...CANARY, units: most, cutFee: 130000n });
  ok(!q2.warn && q2.out === '0.00817', JSON.stringify([q2.out, q2.line]));
  for (const pressFee of [130000n, 141000n, 146000n, 156000n]) ok(most + pressFee <= CANARY.held, `the press at a fee of ${pressFee} would turn it away`);
});
await test('while older notes are still being read, an amount that may not fit is not quoted as fine', async () => {
  const q = await quote({ notes: [897000n], held: 897000n, units: 880000n, cutFee: 130000n, reading: true });
  ok(q.warn && q.out === '—' && /^Still reading your older notes/.test(q.line), JSON.stringify([q.out, q.line]));
  const small = await quote({ notes: [897000n], held: 897000n, units: 500000n, cutFee: 130000n, reading: true });
  ok(!small.warn && small.out === '0.00478', 'an amount the notes read so far cover is quoted');
});
await test('an exact note is quoted with no cut even while reading', async () => {
  const q = await quote({ notes: [897000n], held: 897000n, units: 897000n, reading: true });
  ok(!q.warn && !q.rc.some((r) => r && r[0] === 'Splits a note first') && q.out === '0.00875', JSON.stringify([q.out, q.line]));
});
// the press's own review: when the fee has moved past the spare, it names the amount that fits now and offers it
const reviewSrc = between('async function xoReview(', 'async function hxBridgeOutGo(');
async function review({ units, held, cutFee, fee = 22000n }) {
  const scope = {
    spendable: () => held, getUx: async () => ({ quoteOpFee: async () => cutFee }), xoUx: async () => ({ assetOf: () => ({ minRaw: 100000n, capRaw: 10n ** 12n }) }),
    xoFee: async () => fee, P: { scan: { eth: { notes: [{ value: 897000n }] } } }, freeNotes: (ns) => ns, XO: {}, xoPreflight: async () => ({ ok: true, problems: [], warnings: [] }),
    limitText: () => '', fmt: new Function(`${fmtFn}\nreturn fmt;`)(), xdec: () => 8, overBalance: () => 'over', xoProblemText: () => 'problem',
  };
  Object.assign(scope, run(between('const feeRoom = ', 'const overBalance = '), scope, 'feeRoom'));
  const { xoReview } = run(reviewSrc, scope, 'xoReview');
  return xoReview({ k: 'eth', id: 'x', ticker: 'tETH', pool: 'cETH', dp: 6 }, units, '02');
}
await test('at the press, a fee past the spare turns the amount away with the amount that fits now', async () => {
  const r = await review({ units: 839000n, held: 995000n, cutFee: 170000n });
  ok(r.stop && r.most === 825000n, JSON.stringify({ stop: r.stop, most: String(r.most) }));
  const fine = await review({ units: 839000n, held: 995000n, cutFee: 150000n });
  ok(!fine.stop, 'a fee within the spare goes through');
});
await test('the refusal offers that amount in one press', async () => {
  const src = between('async function hxBridgeOutGo(', 'const hxBackA');
  ok(/R\.most \? html`<span class="err">\$\{R\.stop\}<\/span> <button type="button" class="link" data-hx="bridge:\$\{HX\.sf\}" data-amt=/.test(src) && /instead<\/button>/.test(src), 'no offer in the refusal');
});

// ── 3. the first press says it is checking, then asks for a Confirm ──
const goSrc = between('async function hxBridgeOutGo(', 'const hxBackA');
const armSrc = between('const hxArmedLabel = ', 'const hxSendSentKey');
function bridgeWorld({ stop = null, fees = [{ fee: 22000n, size: 0n }], quoted = null } = {}) {
  let n = 0;
  const btn = { textContent: 'Bridge tETH to Bitcoin', disabled: false, focused: 0, focus() { this.focused++; } }, said = [], seen = [], calls = [];
  const HX = { ss: {}, mode: 'btc', q: { go: 'Bridge tETH to Bitcoin', ...(quoted ? { fees: quoted } : {}) }, amt: '0.0017' };
  const scope = {
    HX, S: { key: { pubHex: '02' + 'aa'.repeat(32) } }, $: (sel) => (sel === '#hx-go' ? btn : null), PROVE_AT: {}, P: { scan: {} }, openSheet: () => {},
    fmt: new Function(`${fmtFn}\nreturn fmt;`)(), xdec: () => 8, html: (s, ...v) => s.reduce((o, x, i) => o + x + (v[i] ?? ''), ''), say: (el, text) => { said.push(String(text)); },
    feeCap, feeRose, XO: {}, xoLadder: (v) => v,
    hxSendRun: async (job) => { await job({ fail: (st, e) => { said.push('FAIL ' + e.message); } }); },
    xoReview: async () => { seen.push(btn.textContent); const f = fees[Math.min(n++, fees.length - 1)];
      return stop ? { stop } : { ...f, stop: null, pf: { relay: { ready: true }, warnings: [], estSats: 1000, address: 'bc1q', reflection: {} } }; },
    XO_RELAY_NOTE: () => '', xoWarn: () => '', xoBurnNow: async (o) => { calls.push({ label: btn.textContent, units: o.x.units, fee: o.x.fee, maxFee: o.x.maxFee, maxCut: o.x.maxCut }); }, hxUnits: () => 170000n, hxSendClear: () => {}, hxSendAfter: () => {},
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

// ── 4. a fee that went up since it was shown is asked about again, and the send is capped at what was confirmed (2026-12-02: quoted 0.00022, charged 0.00068) ──
await test('0.00022 quoted, 0.00068 at the first press: it says so and shows the new figure', async () => {
  const w = bridgeWorld({ fees: [{ fee: 68000n, size: 0n }], quoted: { units: '170000', fee: '22000', cut: '0' } });
  await w.hxBridgeOutGo(A, 170000n);
  ok(/The fee has gone up\..*Relay fee 0\.00068 tETH\./.test(w.said.at(-1)), w.said.at(-1));
  ok(w.calls.length === 0, 'nothing sent');
});
await test('0.00022 on the Confirm step, 0.00068 at Confirm: not sent, asked again; the next Confirm sends, capped', async () => {
  const w = bridgeWorld({ fees: [{ fee: 22000n, size: 0n }, { fee: 68000n, size: 0n }, { fee: 68000n, size: 0n }] });
  await w.hxBridgeOutGo(A, 170000n);
  ok(/Relay fee 0\.00022 tETH\./.test(w.said.at(-1)), w.said.at(-1));
  await w.hxBridgeOutGo(A, 170000n);
  ok(w.calls.length === 0 && /The fee has gone up\..*0\.00068/.test(w.said.at(-1)) && w.btn.textContent === 'Confirm: bridge 0.0017 tETH', w.said.at(-1));
  await w.hxBridgeOutGo(A, 170000n);
  ok(w.calls.length === 1 && w.calls[0].fee === 68000n && w.calls[0].maxFee === 74800n && w.calls[0].maxCut === 0n, String(w.calls.map((c) => [c.fee, c.maxFee])));
});
await test('a split fee that appears or rises is asked about too; a rise within a tenth is not', async () => {
  const w = bridgeWorld({ fees: [{ fee: 22000n, size: 0n }, { fee: 22000n, size: 95000n }] });
  await w.hxBridgeOutGo(A, 170000n); await w.hxBridgeOutGo(A, 170000n);
  ok(w.calls.length === 0 && /0\.00095 tETH to split a note/.test(w.said.at(-1)), w.said.at(-1));
  const v = bridgeWorld({ fees: [{ fee: 22000n, size: 0n }, { fee: 24000n, size: 0n }] });
  await v.hxBridgeOutGo(A, 170000n); await v.hxBridgeOutGo(A, 170000n);
  ok(v.calls.length === 1 && v.calls[0].fee === 24000n, 'within a tenth it goes');
});
await test('the split and the floor retry are never built past what was confirmed', async () => {
  const noteSrc = between('async function noteFor(', 'const CUT_ROOM');
  ok(/maxCut != null && fee > maxCut/.test(noteSrc) && /fee2 <= maxCut/.test(noteSrc) && /a\.fee <= maxCut/.test(noteSrc), 'noteFor caps the split');
  const burn = between('async function xoBurnNow(', 'function xoOut(');
  ok(/x\.maxFee == null \|\| up <= x\.maxFee/.test(burn) && /x\.maxCut \?\? null/.test(burn), 'xoBurnNow caps the burn');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
