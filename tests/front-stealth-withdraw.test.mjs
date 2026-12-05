// The front page's Send form takes a stealth meta-address for TAC on the Tacit chain (dapp/front/main.js hxRcptKind, hxSendFit, hxRcptChain,
// hxSendChainQuote, chainPayRun). A st:eth:0x… meta-address, or an 0x address with the "one-time address" toggle on, is quoted as a withdrawal,
// is not proved ahead to the public address, and reaches chainClient().withdrawStealth with the text as typed.
//
// Before this branch the form did not refuse a st:eth: text (hxRcptKind gave '' and hxSendFit no warning) but showed nothing under the field,
// quoted it as a payment on the chain, and had nothing that could pay it. The first test reads the code at the branch point to show that.
//
// The functions are cut out of the page and run against stand-ins, as tests/front-tac-taproot-send.test.mjs does.
//
// Run: node tests/front-stealth-withdraw.test.mjs

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { frontPage } from './lib/front-page.mjs';
import { isMeta, parseMeta } from '../dapp/stealth-withdraw.js';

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

const fitSrc = (src) => cut(src, 'const hxRcptKind = ', 'async function hxSendOutQuote(');
const fitScope = (HX) => ({ HX, hxNamed: () => false, hxSendBtc: () => false, hxBtcX: () => false, hxSendOf: () => ['', 'TAC'], recipientOf: () => {}, SPXP: false });

await test('at the branch point a st:eth: text was not refused, but nothing under the field named it and it was quoted as a payment', async () => {
  const old = execFileSync('git', ['show', '7a50cb7:dapp/front/main.js'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  const HX = { rcpt: META, send: 'ctac' };
  const f = run(fitSrc(old), fitScope(HX), 'hxRcptKind, hxSendFit');
  ok(f.hxRcptKind() === '' && f.hxSendFit() === '', 'it was refused before');
  const shown = [];
  const ch = run(cut(old, 'function hxRcptChain(', 'const HX_RECENT'), { HX, html, viewAddr: (a) => a, addressId: () => '', tacitLanes: () => null, tacitIsMine: () => false }, 'hxRcptChain');
  ch.hxRcptChain(META, false, (w, v) => shown.push([w, v.s]));
  ok(shown.length === 0, 'it showed a line before');
  ok(/const out = hxRcptKind\(\) === 'eth', held/.test(old) && !/withdrawStealth/.test(old), 'the quote and the run already knew meta-addresses');
});

await test('a st:eth: meta-address is not refused, and the line under the field names a one-time address', async () => {
  const HX = { rcpt: META_OK, send: 'ctac' };
  ok(isMeta(META_OK) && parseMeta(META_OK), 'the test meta-address does not read');
  const f = run(fitSrc(page), fitScope(HX), 'hxRcptKind, hxSendFit');
  ok(f.hxRcptKind() === '' && f.hxSendFit() === '', 'the form refuses it');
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
const quoteRun = async (HX) => {
  const kinds = [], ahead = [];
  const q = run(quoteSrc, {
    HX, html, isStealthMeta: isMeta, $: () => null, chainWarm: () => {}, chainHeld: () => 10n ** 10n, CH: {},
    chainQuote: async (k) => { kinds.push(k); return { most: 10n ** 10n, holders: 0n, fee: 0n }; }, chainAhead: (...a) => ahead.push(a),
    hxRcptKind: () => (/^0x[0-9a-fA-F]{40}$/.test(HX.rcpt) ? 'eth' : ''), hxTo: () => HX.rcpt, fmt: String, chainFeeRow: () => null,
    feeShareRow: () => null, hxSendSees: () => [], chainMergeRow: () => null, chainProveSay: () => 'about a minute',
    chainPqExits: () => !!HX.pqExits, chainStealthExits: () => HX.stealthExits !== false,
  }, 'hxSendChainQuote');
  const r = await q.hxSendChainQuote(25n * 10n ** 8n);
  return { kinds, ahead, they: r.rc[0]?.[1] || '' };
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

const payRun = async (HX, raw) => {
  const calls = [];
  const c = { withdrawStealth: async (input, units, o) => { calls.push(['stealth', input, units, o]); return { landing: null }; } };
  const f = run(cut(page, 'async function chainPayRun(', 'async function hxChainInGo('), {
    HX, html, isStealthMeta: isMeta, chainClient: async () => c, chainNotTo: (a) => calls.push(['notTo', a]), say: () => {}, proveBar: () => () => {},
    CHAIN_PROVE_S: 1, chainHanded: async (fn, st, b, l) => fn({}), viewAddr: (a) => a, fmt: String, toast: () => {}, chainScan: () => {},
    chainSentLine: () => {}, chainAheadFlush: () => { calls.push(['plain']); throw new Error('plain path'); }, chainFailed: () => {},
    chainPqExits: () => !!HX.pqExits, chainStealthExits: () => HX.stealthExits !== false,
  }, 'chainPayRun');
  await f.chainPayRun({ go: () => {}, fail: (st, e) => calls.push(['fail', e.message]) }, {}, 25n * 10n ** 8n, raw);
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
  ok(/sx\.onchange = \(e\) => \{ HX\.stealth = !!e\.target\.checked; hxStealthNote\(\); hxQuoteSoon\(true\); \}/.test(page), 'the toggle does not keep its state, or does not show the note');
  ok(/import \{ isMeta as isStealthMeta, parseMeta as parseStealthMeta \} from '\/stealth-withdraw\.js(\?cb=[0-9a-f]+)?'/.test(page), 'the import');
});

await test('the PQ toggle is off by default, hidden unless the node advertises pqExits, and keeps its state', async () => {
  ok(/id="hx-pq-l"\$\{HX\.send === 'ctac' && chainPqExits\(\) \? '' : html` hidden`\}><input type="checkbox" id="hx-pq"\$\{HX\.stealthPq \? html` checked` : ''\}\$\{chainPqExits\(\) \? '' : html` disabled`\}>/.test(page), 'the PQ toggle markup');
  ok(/Use a post-quantum one-time address \(ERC-8441 scheme 3\)/.test(page), 'the PQ toggle label');
  ok(/pq\.onchange = \(e\) => \{ HX\.stealthPq = !!e\.target\.checked; hxQuoteSoon\(true\); \}/.test(page), 'the PQ toggle does not keep its state');
  ok(/pqExits === true/.test(page) && /function chainPqWarm\(/.test(page), 'the front does not wait for GET /state pqExits');
  ok(/const chainPqExits = \(\) => !!CHP\.on;/.test(page), 'pqExits does not start off');
  ok(/const chainStealthExits = \(\) => !!CHP\.st;/.test(page) && /id="hx-stealth-l"\$\{HX\.send === 'ctac' && chainStealthExits\(\)/.test(page), 'the plain stealth toggle is hidden until the node says its leader announces');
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
