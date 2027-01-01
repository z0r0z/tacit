// The front page's Send form takes a stealth meta-address for TAC on the Tacit chain (dapp/front/main.js hxRcptKind, hxSendMiss, hxRcptChain,
// hxSendChainQuote, chainPayRun). A st:eth:0x… meta-address, or an 0x address with the "one-time address" toggle on, is quoted as a withdrawal,
// is not proved ahead to the public address, and reaches chainClient().withdrawStealth with the text as typed.
//
// Before this branch the form did not refuse a st:eth: text (hxRcptKind gave '' and hxSendFit no warning) but showed nothing under the field,
// quoted it as a payment on the chain, and had nothing that could pay it. The first test runs a copy of the code at the branch point to show that.
//
// The functions are cut out of the page and run against stand-ins, as tests/front-tac-taproot-send.test.mjs does.
//
// Run: node tests/front-stealth-withdraw.test.mjs

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { frontPage } from './lib/front-page.mjs';
import { isMeta, parseMeta, moveMinimumWei, TAC_UNIT } from '../dapp/stealth-withdraw.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const page = frontPage(join(ROOT, 'dapp/index.html'));
let pass = 0, fail = 0;
const test = async (label, fn) => { try { await fn(); console.log(`  PASS  ${label}`); pass++; } catch (e) { console.log(`  FAIL  ${label}: ${e.message}`); fail++; } };
const J = (x) => JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v));
const ok = (c, m) => { if (!c) throw new Error(m); };
const cut = (src, from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length);
  if (a < 0 || b < 0) throw new Error(`cannot find ${JSON.stringify(from)} .. ${JSON.stringify(to)}`);
  return src.slice(a, b);
};
const run = (src, scope, expose) => new Function('scope', `with (scope) { ${src}\nreturn { ${expose} }; }`)(new Proxy(scope, { has: (t, k) => typeof k === 'string' && k in t }));
const html = (s, ...v) => ({ s: s.reduce((a, x, i) => a + x + (i < v.length ? (v[i]?.s ?? String(v[i])) : ''), '') });

const META = 'st:eth:0x02' + '11'.repeat(32) + '03' + '22'.repeat(32);
// a meta-address that reads: the SDK's worked example in tests/tacit-stealth-withdraw.test.mjs
const META_OK = 'st:eth:0x023be430d8668638a68ff14b443d0751feb962baac1ef8b19f7689b98ab7372672021e1d22fe68906d331fbf56d8d377da2c5ee96af9ff18773cdd62ba0e997282a3';
const ADDR = '0x' + 'ab'.repeat(20);

// how the form reads a recipient, with its own table of who each balance pays
const missSrc = (src) => cut(src, 'const HX_PAYS = ', 'const hxToHint = ') + cut(src, 'const hxRcptKind = ', 'async function hxSendOutQuote(');
const fitScope = (HX) => ({ HX, hxNamed: () => false, hxSendBtc: () => false, hxBtcX: () => false, hxSendOf: () => ['', 'TAC'], recipientOf: () => {}, SPXP: false });
const COINS = [['sfeth', 'ETH'], ['ctac', 'TAC'], ['ether', 'ETH']], HOMES = { starfish: 'Starfish', pay: 'Pay pool', chain: 'Tacit chain', v1: 'V1 pool' };
const missScope = (HX) => ({ ...fitScope(HX), payDepositsOpen: () => false, hxChainWalletRoute: () => false, isStealthMeta: isMeta, hxSendOf: (k = HX.send) => COINS.find(([x]) => x === k), hxSendList: () => COINS, hxSendHid: () => false, hxIsLp: () => false, hxSendWallet: (k) => k === 'ether', hxTo: () => HX.rcpt,
  hxHomeOf: (k) => ({ sfeth: 'starfish', ctac: 'chain' }[k] || 'v1'), hxHeldOf: () => null, hxPlaceOf: (_, k) => (k === 'ether' ? 'wallet' : 'private'), HX_SENDKIND: { sfeth: 'eth', ctac: 'tac', ether: 'eth' }, HX_HOME: HOMES });

// The form's code at the branch point (7a50cb7 dapp/front/main.js), word for word: never run, only its text is read. It is kept here because a CI checkout holds the newest commit
// alone, with no history to read it from; where the history is there, the first test checks this copy against it.
const BEFORE = function () {
const hxRcptKind = (r = HX.rcpt) => (/^0x[0-9a-fA-F]{40}$/.test(r) || hxNamed(r) ? 'eth' : /^(bc1[a-z0-9]{20,}|sp1[a-z0-9]{40,})$/i.test(r) || /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(r) ? 'btc' : '');
function hxSendFit() {
  const r = hxRcptKind();
  if (r === 'btc' && HX.send === 'ctac') return 'TAC on the Tacit chain goes to a tacit1 or an 0x address. For a Bitcoin address, pay from the TAC page.';
  if (r === 'eth' && hxSendBtc()) return `That is an Ethereum address. To pay it, choose ${SPXP ? 'private SPX or tETH' : 'tETH, TAC, cUSD or cBTC'}.`;
  if (r === 'eth') { try { recipientOf(hxTo()); } catch (e) { return e.message; } }
  if (r === 'btc' && (HX.send === 'tacb' || hxBtcX(HX.send))) return `${hxSendOf()[1]} on Bitcoin goes to a tacit1 address or a name. A Bitcoin address takes BTC.`;
  if (r === 'btc' && HX.send !== 'btc') return 'That is a Bitcoin address. To pay it, choose BTC.';
  return '';
}
function hxRcptChain(raw, full, show) {
  if (/\.(eth|wei|gwei)$/i.test(raw)) {
    hxRcT = setTimeout(async () => {
      const my = hxRcSeq, r = await resolveToM(raw).catch(() => null), lanes = r?.address ? tacitLanes(r.address) : null;
      if (my !== hxRcSeq) return;
      if (lanes && await chainRecipient(lanes).then(() => true, () => false) && (HX.rcChain = { raw, to: r.address })) return my === hxRcSeq && show(false, html`${raw} → <span class="mono">${viewAddr(r.address, 10)}</span> · on the Tacit chain`);
      const a = await nameAddrM(raw).catch(() => null);
      if (my !== hxRcSeq) return;
      if (!a) return show(true, html`${raw} has no Tacit address on the Tacit chain and no Ethereum address.`);
      HX.rcName = { raw, name: a.name, address: a.address };
      show(false, html`${a.name} → <span class="mono">${viewAddr(a.address, 8)}</span> · leaves the Tacit chain there as public TAC`);
      hxRcptChanged(); hxQuote();
    }, 450);
    return;
  }
  if (!/^tacit1/i.test(raw)) { if (full) show(true, html`TAC on the Tacit chain goes to a tacit1 or an 0x address, or a name. Paste theirs.`); return; }
  const lanes = tacitLanes(raw);
  if (!lanes) { if (full) show(true, html`That Tacit address does not read. Copy it again, whole.`); return; }
  if (tacitIsMine(lanes)) return show(true, html`That is your own Tacit address.`);
  hxRcT = setTimeout(() => {
    chainRecipient(lanes).then(() => show(false, html`<span class="mono">${viewAddr(raw, 10)}</span> · ID <b class="num">${addressId(raw)}</b> · on the Tacit chain`),
      () => show(true, html`This Tacit address has not opened the Tacit chain yet. They open their Tacit wallet once, then it can be paid.`));
  }, 450);
}
async function hxSendChainQuote(units) {
  const out = hxRcptKind() === 'eth', held = chainHeld(), q = await chainQuote(out ? 'withdraw' : 'pay', units).catch(() => null), most = q?.most ?? held;
}
}.toString();

await test('at the branch point a st:eth: text was not refused, but nothing under the field named it and it was quoted as a payment', async () => {
  const fit = cut(BEFORE, 'const hxRcptKind = ', 'function hxRcptChain('), chain = cut(BEFORE, 'function hxRcptChain(', 'async function hxSendChainQuote('), out = "const out = hxRcptKind() === 'eth', held";
  const git = spawnSync('git', ['show', '7a50cb7:dapp/front/main.js'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (git.status === 0) ok([fit, chain, out].every((x) => git.stdout.includes(x.trimEnd())) && !/withdrawStealth/.test(git.stdout), 'the copy kept here is not the code at 7a50cb7, or that code already knew withdrawStealth');
  else console.log('  note: 7a50cb7 is not in this checkout, so the copy of its code kept here was not compared with it');
  const HX = { rcpt: META, send: 'ctac' };
  const f = run(fit, fitScope(HX), 'hxRcptKind, hxSendFit');
  ok(f.hxRcptKind() === '' && f.hxSendFit() === '', 'it was refused before');
  const shown = [];
  const ch = run(chain, { HX, html, viewAddr: (a) => a, addressId: () => '', tacitLanes: () => null, tacitIsMine: () => false }, 'hxRcptChain');
  ch.hxRcptChain(META, false, (w, v) => shown.push([w, v.s]));
  ok(shown.length === 0, 'it showed a line before');
  ok(BEFORE.includes(out) && /chainQuote\(out \? 'withdraw' : 'pay', units\)/.test(BEFORE), 'the quote already knew meta-addresses');
});

await test('a st:eth: meta-address is not refused, and the line under the field names a one-time address', async () => {
  const HX = { rcpt: META_OK, send: 'ctac' };
  ok(isMeta(META_OK) && parseMeta(META_OK), 'the test meta-address does not read');
  const f = run(missSrc(page), missScope(HX), 'hxRcptKind, hxToIs, hxSendMiss');
  ok(f.hxRcptKind() === '' && f.hxToIs() === 'stealth' && f.hxSendMiss() === null, 'the form refuses it');
  HX.send = 'sfeth';
  const miss = f.hxSendMiss();
  ok(miss?.to === 'ctac' && /stealth address\. It is paid from the Tacit chain\./.test(miss.say), `a coin that does not pay it says so and names the one that does: ${JSON.stringify(miss)}`);
  HX.send = 'ctac';
  const shown = [];
  const ch = run(cut(page, 'function hxRcptChain(', 'const HX_RECENT'), { HX, html, isStealthMeta: isMeta, parseStealthMeta: parseMeta, viewAddr: (a) => a, addressId: () => '', tacitLanes: () => null, tacitIsMine: () => false }, 'hxRcptChain');
  ch.hxRcptChain(META_OK, false, (w, v) => shown.push([w, v.s]));
  ok(shown.length === 1 && shown[0][0] === false && /one-time address/.test(shown[0][1]), `shown ${JSON.stringify(shown)}`);
  shown.length = 0;
  const broken = 'st:eth:0x05' + '11'.repeat(32) + '03' + '22'.repeat(32);
  ch.hxRcptChain(broken, false, (w, v) => shown.push([w, v.s]));
  ok(isMeta(broken) ? shown.length === 1 && shown[0][0] === true : shown.length === 0, `a meta-address that does not read: ${JSON.stringify(shown)}`);
});

const quoteSrc = cut(page, 'async function hxSendChainQuote(', 'const hxLockAhead = ');
// the page's own fmt, so what the sender is shown is what the page would show
const pageFmt = run(cut(page, 'function fmt(v, dec = 18, max = 4) {', 'function parseUnits('), {}, 'fmt').fmt;
const quoteRun = async (HX, { quote = null, units = 25n * 10n ** 8n } = {}) => {
  const kinds = [], ahead = [];
  const q = run(quoteSrc, {
    HX, html, isStealthMeta: isMeta, moveMinimumWei, STEALTH_UNIT: TAC_UNIT, $: () => null, chainWarm: () => {}, chainHeld: () => 10n ** 10n, CH: {},
    chainQuote: async (k) => { kinds.push(k); return quote ? quote(k) : { most: 10n ** 10n, holders: 0n, fee: 0n }; }, chainAhead: (...a) => ahead.push(a),
    hxRcptKind: () => (/^0x[0-9a-fA-F]{40}$/.test(HX.rcpt) ? 'eth' : ''), hxTo: () => HX.rcpt, fmt: pageFmt, chainFeeRow: () => null,
    feeShareRow: () => null, hxSendSees: () => [], chainMergeRow: () => null, chainProveSay: () => 'about a minute',
    chainPqExits: () => !!HX.pqExits, chainStealthExits: () => HX.stealthExits !== false,
  }, 'hxSendChainQuote');
  const r = await q.hxSendChainQuote(units);
  return { kinds, ahead, they: r.rc[0]?.[1] || '', rc: r.rc, warn: r.warn, line: r.line };
};

await test('the quote is a withdrawal for a meta-address and for an 0x address with the toggle on, and nothing is proved ahead for them', async () => {
  let r = await quoteRun({ rcpt: META_OK, send: 'ctac' });
  ok(r.kinds[0] === 'withdraw-stealth' && !r.ahead.length && /one-time/.test(r.they), J(r));
  r = await quoteRun({ rcpt: ADDR, send: 'ctac', stealth: true });
  ok(r.kinds[0] === 'withdraw-stealth' && !r.ahead.length && /one-time/.test(r.they), J(r));
  r = await quoteRun({ rcpt: ADDR, send: 'ctac', stealth: false });
  ok(r.kinds[0] === 'withdraw' && r.ahead.length === 1 && /public/.test(r.they) && !/one-time/.test(r.they), J(r));
  r = await quoteRun({ rcpt: META_OK, send: 'ctac', stealthPq: true, pqExits: true });
  ok(r.kinds[0] === 'withdraw-stealth-pq' && !r.ahead.length && /post-quantum/.test(r.they) && /scheme 3/.test(r.they), J(r));
  r = await quoteRun({ rcpt: META_OK, send: 'ctac', stealthPq: true, pqExits: false });
  ok(/one-time/.test(r.they) && !/post-quantum/.test(r.they), 'PQ copy without the node flag: ' + J(r));
  r = await quoteRun({ rcpt: ADDR, send: 'ctac', stealth: true, stealthExits: false });
  ok(r.kinds[0] === 'withdraw' && r.ahead.length === 1 && !/one-time/.test(r.they), 'no stealth option when the node does not say its leader announces: ' + J(r));
});

// what a recipient needs at the one-time address to move a payment on: the leader's sweep fee 0.12 TAC and a fifth over it, and the least a shield can carry
// (the chain's own fee 0.0666 TAC and a hair over it): 0.211 TAC
const MOVE = { sweepFee: 12n * 10n ** 16n, fee: 6_660_000n, minUnits: 6_700_000n };
const withMove = (extra = {}) => async () => ({ most: 10n ** 10n, holders: 0n, fee: 0n, move: MOVE, ...extra });

await test('a one-time payment below what the recipient needs to move it carries a warning with that figure, rounded up; one at or over it carries none', async () => {
  const st = { rcpt: META_OK, send: 'ctac' };
  const heads = (r) => r.rc.filter((x) => x && x[0] === 'Heads up');
  // 0.1 TAC: under 0.211
  let r = await quoteRun(st, { quote: withMove(), units: 10n ** 7n });
  ok(heads(r).length === 1 && heads(r)[0][2] === 'warn' && /about 0\.211 TAC at the one-time address/.test(heads(r)[0][1]) && /waits there/.test(heads(r)[0][1]), J(r.rc));
  // the same for an 0x address with the toggle on
  r = await quoteRun({ rcpt: ADDR, send: 'ctac', stealth: true }, { quote: withMove(), units: 10n ** 7n });
  ok(heads(r).length === 1, J(r.rc));
  // one unit under the least, and the least itself
  const least = (moveMinimumWei(MOVE.sweepFee, MOVE.minUnits) + TAC_UNIT - 1n) / TAC_UNIT;
  ok(least === 21_100_000n, String(least));
  r = await quoteRun(st, { quote: withMove(), units: least - 1n });
  ok(heads(r).length === 1, 'one unit under');
  r = await quoteRun(st, { quote: withMove(), units: least });
  ok(heads(r).length === 0, 'the least itself');
  r = await quoteRun(st, { quote: withMove(), units: 25n * 10n ** 8n });
  ok(heads(r).length === 0, '25 TAC');
  // a figure that does not come out even is shown rounded UP, so sending what is shown always clears it (0.21060001 TAC is shown as 0.2107, not 0.2106)
  r = await quoteRun(st, { quote: withMove({ move: { ...MOVE, minUnits: 6_660_001n } }), units: 10n ** 7n });
  ok(heads(r).length === 1 && /about 0\.2107 TAC/.test(heads(r)[0][1]), J(r.rc));
  // no warning for a plain withdrawal or a payment, whatever they hold, and none when the quote names no move
  r = await quoteRun({ rcpt: ADDR, send: 'ctac', stealth: false }, { quote: withMove(), units: 10n ** 7n });
  ok(heads(r).length === 0, 'a plain withdrawal');
  r = await quoteRun(st, { quote: async () => ({ most: 10n ** 10n, holders: 0n, fee: 0n }), units: 10n ** 7n });
  ok(heads(r).length === 0, 'a client that names no move');
  // not while the send itself is refused for being over what the sender holds
  r = await quoteRun(st, { quote: withMove({ most: 10n ** 6n }), units: 10n ** 7n });
  ok(r.warn === true && heads(r).length === 0 && r.rc.length === 0, J(r));
});

await test('a leader that does not announce stealth exits is said so before anything is proved: the quote\'s error is the line, and nothing is quoted below it', async () => {
  const st = { rcpt: META_OK, send: 'ctac' };
  const err = Object.assign(new Error('No leader is announcing stealth exits right now, so nothing was sent: the recipient could not find the payment.'), { noAnnounce: true });
  let r = await quoteRun(st, { quote: async () => { throw err; } });
  ok(r.warn === true && r.line === err.message && r.rc.length === 0 && !r.ahead.length, J(r));
  // any other failure of the quote is no such line (the quote is simply missing, as before)
  r = await quoteRun(st, { quote: async () => { throw new Error('the leader did not answer'); } });
  ok(r.line !== 'the leader did not answer' && r.rc.length > 0, J(r));
  // and a plain withdrawal or payment is never told that a leader is not announcing
  r = await quoteRun({ rcpt: ADDR, send: 'ctac', stealth: false }, { quote: async () => { throw err; } });
  ok(r.line !== err.message, J(r));
});

const payRun = async (HX, raw) => {
  const calls = [];
  const c = { withdrawStealth: async (input, units, o) => { calls.push(['stealth', input, units, o]); return { landing: null }; } };
  const f = run(cut(page, 'async function chainPayRun(', 'async function hxChainInGo('), {
    HX, html, isStealthMeta: isMeta, chainClient: async () => c, chainNotTo: (a) => calls.push(['notTo', a]), say: () => {}, proveBar: () => () => {},
    CHAIN_PROVE_S: 1, chainHanded: async (fn, st, b, l) => fn({}), viewAddr: (a) => a, fmt: String, toast: () => {}, chainScan: () => {},
    chainSentLine: () => {}, chainAheadFlush: () => { calls.push(['plain']); throw new Error('plain path'); }, chainFailed: () => {},
    chainPqExits: () => !!HX.pqExits, chainStealthExits: () => HX.stealthExits !== false,
  }, 'chainPayRun');
  await f.chainPayRun({ go: () => {}, fail: (st, e) => calls.push(['fail', e.message]) }, {}, 25n * 10n ** 8n, raw, { stealth: !!HX.stealth, stealthPq: !!HX.stealthPq });      // (the switches as they stood at the press: hxChainPayGo)
  return calls;
};

await test('the send hands a meta-address, or an 0x address with the toggle on, to withdrawStealth as typed; with the toggle off it is a plain withdrawal', async () => {
  let c = await payRun({ stealth: false }, META_OK);
  ok(c.length === 1 && c[0][0] === 'stealth' && c[0][1] === META_OK, J(c));
  c = await payRun({ stealth: true }, ADDR);
  ok(c[0][0] === 'notTo' && c[1][0] === 'stealth' && c[1][1] === ADDR, J(c));
  c = await payRun({ stealth: false }, ADDR);
  ok(c.some((x) => x[0] === 'plain') && !c.some((x) => x[0] === 'stealth'), J(c));
});

await test('the Send button passes the typed text through, and the toggle is drawn for TAC on the Tacit chain and keeps its state', async () => {
  ok(/if \(k === 'ctac'\) return S\.key && u \? hxChainPayGo\(u, hxRcptKind\(\) === 'eth' \? hxTo\(\) : HX\.rcpt\)/.test(page), 'the ctac send does not pass HX.rcpt');
  ok(/id="hx-stealth-l"\$\{HX\.send === 'ctac' && chainStealthExits\(\) \? '' : html` hidden`\}><input type="checkbox" id="hx-stealth"\$\{HX\.stealth \? html` checked` : ''\}>/.test(page), 'the toggle markup');
  ok(/sx\.onchange = \(e\) => \{ HX\.stealth = !!e\.target\.checked; if \(!HX\.stealth && HX\.stealthPq\) \{ HX\.stealthPq = false;[^}]*\} hxStealthNote\(\); hxQuoteSoon\(true\); \}/.test(page), 'the toggle does not keep its state, does not clear the PQ one with it, or does not show the note');
  ok(/import \{ isMeta as isStealthMeta, parseMeta as parseStealthMeta(, [A-Za-z_]+( as [A-Za-z_]+)?)* \} from '\/stealth-withdraw\.js(\?cb=[0-9a-f]+)?'/.test(page), 'the import');
  ok(/import \{[^}]*\bmoveMinimumWei\b[^}]*\} from '\/stealth-withdraw\.js/.test(page), 'the Send tab reads the Move minimum from stealth-withdraw.js, the one place it is worked out');
});

await test('the PQ toggle is off by default, hidden unless the node advertises pqExits, and keeps its state', async () => {
  ok(/id="hx-pq-l"\$\{HX\.send === 'ctac' && chainPqExits\(\) \? '' : html` hidden`\}><input type="checkbox" id="hx-pq"\$\{HX\.stealthPq \? html` checked` : ''\}\$\{chainPqExits\(\) \? '' : html` disabled`\}>/.test(page), 'the PQ toggle markup');
  ok(/Use a post-quantum one-time address \(ERC-8441 scheme 3\)/.test(page), 'the PQ toggle label');
  ok(/pq\.onchange = \(e\) => \{ HX\.stealthPq = !!e\.target\.checked; if \(HX\.stealthPq && !HX\.stealth\) \{ HX\.stealth = true;[^}]*\} hxQuoteSoon\(true\); \}/.test(page), 'the PQ toggle does not keep its state, or does not turn the one-time box on with it (PQ on a plain withdrawal would be sent plain)');
  ok(/pqExits === true/.test(page) && /function chainPqWarm\(/.test(page), 'the front does not wait for GET /state pqExits');
  ok(/const chainPqExits = \(\) => !!CHP\.on;/.test(page), 'pqExits does not start off');
  ok(/const chainStealthExits = \(\) => !!CHP\.st;/.test(page) && /id="hx-stealth-l"\$\{HX\.send === 'ctac' && chainStealthExits\(\)/.test(page), 'the plain stealth toggle is hidden until the node says its leader announces');
});

await test('a wallet with no PQ ID yet is not remembered as having none: one turned on in this page load is read at once', async () => {
  const f = cut(page, 'const pqReady = () => {', 'const withPq = ');
  ok(/\.then\(\(v\) => \{ if \(!v && PQK\.pub === pub\) PQK\.pub = null; return v; \}\)/.test(f), 'a null answer is cached for the page\u2019s life');
  ok(/PQK\.v = pq && root \? \{ pq, root \} : null/.test(f), 'a found root is still cached');
});

await test('a stealth send with the PQ toggle on passes { pq: true } to withdrawStealth, and without it pq stays off', async () => {
  let c = await payRun({ stealth: false, stealthPq: true, pqExits: true }, META_OK);
  ok(c.length === 1 && c[0][0] === 'stealth' && c[0][1] === META_OK && c[0][3]?.pq === true, J(c));
  c = await payRun({ stealth: true, stealthPq: true, pqExits: true }, ADDR);
  ok(c[0][0] === 'notTo' && c[1][0] === 'stealth' && c[1][1] === ADDR && c[1][3]?.pq === true, J(c));
  c = await payRun({ stealth: false, stealthPq: true, pqExits: false }, META_OK);
  ok(c[0][0] === 'stealth' && !c[0][3]?.pq, 'PQ stays off when the node does not advertise: ' + J(c));
  c = await payRun({ stealth: false, stealthPq: false, pqExits: true }, META_OK);
  ok(c[0][0] === 'stealth' && !c[0][3]?.pq, 'PQ stays off when the toggle is off: ' + J(c));
  c = await payRun({ stealth: false, stealthPq: true, pqExits: true }, ADDR);
  ok(c.some((x) => x[0] === 'plain') && !c.some((x) => x[0] === 'stealth'), 'PQ does not turn a plain withdrawal into a stealth one: ' + J(c));
});

await test('the privacy note shows for a meta-address, and for an 0x address only with the toggle on, and only for TAC on the Tacit chain', async () => {
  const src = cut(page, 'const HX_STEALTH_NOTE = ', '// Private receive (stealth-inbox.js');
  const at = (HX) => { const el = { hidden: true }; const f = run(src, { HX, isStealthMeta: isMeta, $: (q) => (q === '#hx-stealth-note' ? el : null) }, 'hxStealthOn, hxStealthNote, HX_STEALTH_NOTE'); f.hxStealthNote(); return { on: f.hxStealthOn(), shown: !el.hidden, note: f.HX_STEALTH_NOTE }; };
  let r = at({ send: 'ctac', rcpt: META_OK });
  ok(r.on && r.shown, J(r));
  ok(/one-time address/.test(r.note) && /amount and the time stay public/.test(r.note) && /ERC-6538/.test(r.note) && /nothing is sent/.test(r.note), 'the note does not say what stays public and what happens with no registration');
  ok(!/[\u2013\u2014]/.test(r.note), 'no dashes in the copy');
  ok(at({ send: 'ctac', rcpt: ADDR, stealth: true }).shown, 'an 0x address with the toggle on');
  ok(!at({ send: 'ctac', rcpt: ADDR, stealth: false }).shown, 'an 0x address with the toggle off is a plain withdrawal');
  ok(!at({ send: 'ctac', rcpt: 'tacit1abc', stealth: true }).shown, 'a payment on the chain');
  ok(!at({ send: 'eth', rcpt: META_OK }).shown, 'another asset');
  ok(/id="hx-stealth-note"\$\{hxStealthOn\(\) \? '' : html` hidden`\}>\$\{HX_STEALTH_NOTE\} <a href="#private-receive">Private receive<\/a>/.test(page), 'the note markup and its link');
  ok(/hxRcptCheck\(\); hxRecentPaint\(\); hxHave\(\); hxStealthNote\(\); \}/.test(page), 'typing does not update the note');
});

await test('#private-receive opens the recipient\'s view (stealth-inbox.js), loaded only then, and asks for the wallet first', async () => {
  const opened = [], toasts = [], sheets = [];
  const f = run(cut(page, 'async function stealthInboxOpen(', 'var CH = null;'), { S: { key: null }, toast: (t) => toasts.push(t), openSheet: (n) => sheets.push(n) }, 'stealthInboxOpen');
  await f.stealthInboxOpen();
  ok(toasts.length === 1 && sheets[0] === 'wallet' && !opened.length, 'a locked wallet is not asked to open first');
  ok(/if \(h === 'private-receive'\) \{ history\.replaceState\(null, '', location\.pathname \+ location\.search\); stealthInboxOpen\(\)/.test(page), 'the route');
  ok(/import\('\/stealth-inbox\.js\?cb=[0-9a-f]{8}'\)/.test(page) && !/^import .*stealth-inbox/m.test(page), 'stealth-inbox.js is loaded only when opened');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
