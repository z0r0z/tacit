// The Withdraw form's one-time address option on /pay/eth/ (dapp/pay-stealth.js, wired in dapp/pay/eth/index.html formWithdraw): which typed recipients it takes, what the
// form says of each before an amount, how an 0x address's registration is read (ERC-6538), and that the form asks the relay to price the gas the wallet's withdrawStealth
// really needs. The send itself is evm-pool-wallet.js withdrawStealth, proved on Ethereum with real funds (12-06) and by the Tacit chain's own tests.
//   node --test tests/pay-stealth-withdraw.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oneTimeWay, recipientSays, lookupTarget, metaShort, ONE_TIME_GAS, WORDS, isAddress } from '../dapp/pay-stealth.js';
import { stealthCallIntent } from '../dapp/evm-pool-wallet.js';
import { stealthExit, REGISTRY } from '../dapp/stealth-withdraw.js';

const ROOT = new URL('../', import.meta.url);
const page = readFileSync(new URL('dapp/pay/eth/index.html', ROOT), 'utf8');
const wallet = readFileSync(new URL('dapp/evm-pool-wallet.js', ROOT), 'utf8');

// a meta-address that reads: the SDK's worked example (tests/front-stealth-withdraw.test.mjs)
const META = '0x023be430d8668638a68ff14b443d0751feb962baac1ef8b19f7689b98ab7372672021e1d22fe68906d331fbf56d8d377da2c5ee96af9ff18773cdd62ba0e997282a3';
const ST = 'st:eth:' + META;
const OFF_CURVE = 'st:eth:0x02' + '11'.repeat(32) + '03' + '22'.repeat(32);       // 132 hex, but not two points on the curve
const ADDR = '0x' + 'ab'.repeat(20);
const PQ = 'st:eth:0x' + '12'.repeat(1250);

test('a st:eth: meta-address is a one-time payment whatever the option says; an 0x address only with the option on; anything else is an ordinary withdrawal', () => {
  assert.equal(oneTimeWay(ST, false), 'meta');
  assert.equal(oneTimeWay(ST, true), 'meta');
  assert.equal(oneTimeWay(META, false), 'meta', 'the same 66 bytes without the st:eth: prefix');
  assert.equal(oneTimeWay(`  ${ST}\n`, false), 'meta', 'what a paste carries around it');
  assert.equal(oneTimeWay(ADDR, false), null, 'an address with the option off is an ordinary withdrawal');
  assert.equal(oneTimeWay(ADDR, true), 'addr');
  for (const x of ['', null, undefined, '0x', '0x' + 'ab'.repeat(19), 'alice.wei', 'bp1' + 'q'.repeat(60), 'st:eth:0x02' + '11'.repeat(10)]) {
    assert.equal(oneTimeWay(x, true), null, `${String(x).slice(0, 24)} is neither`);
  }
  assert.equal(isAddress(ADDR), true);
  assert.equal(isAddress(ADDR + '0'), false);
});

test('what the form says of the recipient: only a whole meta-address that reads, or an address that registered one, can be paid', () => {
  const says = (o) => recipientSays({ chainId: 1, on: false, reg: undefined, ...o });
  assert.deepEqual(says({ raw: '' }), null, 'nothing typed');
  assert.deepEqual(says({ raw: ADDR }), null, 'an address with the option off is the ordinary form’s to check');
  assert.deepEqual(says({ raw: 'alice.wei', on: true }), null, 'a name still unread is the name check’s');
  assert.deepEqual(says({ raw: '0x12', on: true }), null, 'a half-typed address is the ordinary form’s to say');
  assert.deepEqual(says({ raw: ST }), { ok: 'meta' });
  assert.deepEqual(says({ raw: ST, on: true }), { ok: 'meta' });
  assert.deepEqual(says({ raw: OFF_CURVE }), { err: WORDS.bad }, '132 hex that are not points on the curve');
  assert.deepEqual(says({ raw: 'st:eth:0x02' + '11'.repeat(10) }), { note: WORDS.part }, 'a paste that is not whole yet is told so, not refused');
  assert.deepEqual(says({ raw: 'st:eth:0x' + 'zz' }), { err: WORDS.bad }, 'not hex');
  assert.deepEqual(says({ raw: 'st:eth:0x' + '11'.repeat(70) }), { err: WORDS.bad }, 'too long for one');
  assert.deepEqual(says({ raw: PQ }), { err: WORDS.pq }, 'a post-quantum meta-address is not sent to from here');
  // an 0x address: its registration is asked for, and what comes back is said
  assert.deepEqual(says({ raw: ADDR, on: true }), { wait: WORDS.look }, 'not asked yet');
  assert.deepEqual(says({ raw: ADDR, on: true, reg: { state: 'wait' } }), { wait: WORDS.look });
  assert.deepEqual(says({ raw: ADDR, on: true, reg: { state: 'none' } }), { err: WORDS.none });
  assert.deepEqual(says({ raw: ADDR, on: true, reg: { state: 'read' } }), { err: WORDS.read });
  assert.deepEqual(says({ raw: ADDR, on: true, reg: { state: 'ok' } }), { ok: 'addr' });
  // Ethereum only: the recipient's Private receive scans its Announcer
  for (const raw of [ST, PQ]) assert.deepEqual(says({ raw, chainId: 8453 }), { err: WORDS.chain }, 'a meta-address on another chain');
  assert.deepEqual(says({ raw: ADDR, on: true, chainId: 8453, reg: { state: 'ok' } }), { err: WORDS.chain }, 'an address with the option on, on another chain');
  assert.deepEqual(says({ raw: ADDR, on: false, chainId: 8453 }), null, 'the ordinary form on another chain is untouched');
});

// ERC-6538 stealthMetaAddressOf(address,uint256) → bytes: offset, length, the bytes padded to words
const answer = (meta) => { const b = meta.replace(/^0x/, ''); return '0x' + (32).toString(16).padStart(64, '0') + (b.length / 2).toString(16).padStart(64, '0') + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };

test('an address’s registration is read from the registry; a meta-address is read on the spot; nothing falls back to an ordinary withdrawal', async () => {
  const calls = [];
  const rpc = (reply) => async (method, params) => { calls.push([method, params]); if (reply instanceof Error) throw reply; return reply; };
  const meta = await lookupTarget(ST, rpc(new Error('must not be asked')));
  assert.deepEqual(meta, { ok: true, meta: META, from: 'meta' }, 'a meta-address needs no read');
  assert.equal(calls.length, 0);
  const reg = await lookupTarget(ADDR, rpc(answer(META)));
  assert.deepEqual(reg, { ok: true, meta: META, from: 'registry' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'eth_call');
  assert.equal(calls[0][1][0].to.toLowerCase(), REGISTRY.toLowerCase(), 'asked of the ERC-6538 registry');
  assert.match(calls[0][1][0].data, /^0x[0-9a-f]{8}0{24}abababababababababababababababababababab0{63}1$/, 'for this address, scheme 1');
  assert.deepEqual(await lookupTarget(ADDR, rpc('0x')), { ok: false, why: 'none', text: WORDS.none }, 'nothing registered');
  assert.deepEqual(await lookupTarget(ADDR, rpc(answer('0x' + '00'.repeat(66)))), { ok: false, why: 'none', text: WORDS.none }, 'a registration that is not two points reads as none');
  assert.deepEqual(await lookupTarget(ADDR, rpc(new Error('http 503'))), { ok: false, why: 'read', text: WORDS.read }, 'a node that does not answer is not "none"');
  assert.deepEqual(await lookupTarget(OFF_CURVE, rpc('0x')), { ok: false, why: 'bad', text: WORDS.bad });
  assert.deepEqual(await lookupTarget('alice.wei', rpc('0x')), { ok: false, why: 'bad', text: WORDS.bad }, 'a name is read to its address by the page first');
});

test('the meta-address shows short in the form’s rows', () => {
  assert.equal(metaShort(ST), 'st:eth:0x023be430…2a3'.replace('2a3', ST.slice(-6)));
  assert.equal(metaShort(META), metaShort(ST), 'with or without the prefix');
  assert.ok(metaShort(ST).length < 40);
});

test('the gas the form asks the relay to price is what withdrawStealth asks for: the base and 250,000 for each of the escrow’s two calls (the payment and the announcement)', () => {
  const ex = stealthExit(ST);
  const intent = stealthCallIntent(ex, 10n ** 16n, { refund: ADDR, deadline: 1n, nonce: 1n });
  assert.equal(intent.calls.length, 2, 'a payment and an announcement');
  assert.ok(/450_000 \+ 250_000 \* \(intent\.calls\?\.length \?\? 1\)/.test(wallet), 'withdrawAndCall prices a call intent at the base plus 250,000 a call');
  assert.ok(/withdrawAndCall\(\{ intent, amount: a, via, maxFee, onStep \}\)/.test(wallet), 'and withdrawStealth passes it no gas of its own');
  assert.equal(ONE_TIME_GAS, 450_000 + 250_000 * intent.calls.length);
  assert.equal(ONE_TIME_GAS, 950_000);
});

test('the page: the option is drawn on Ethereum’s address form only, and a one-time payment is quoted, planned and sent as one', () => {
  const form = page.slice(page.indexOf('function formWithdraw(f)'), page.indexOf('const MAX_NOTE_FEE_PERCENT'));
  assert.ok(form.length > 5000, 'found the Withdraw form');
  // drawn: a checkbox on Ethereum, in the address form, and the To: field's hint follows it
  assert.ok(/\$\{c\.chainId === 1 \? html`<label class="chk" id="f-otl"><input type="checkbox" id="f-ot"/.test(form), 'the option is drawn on Ethereum only');
  assert.ok(form.indexOf('id="f-wto"') > 0 && form.indexOf('id="f-ot"') > form.indexOf('id="f-wto"') && form.indexOf('id="f-ot"') < form.indexOf("amountField('f-wamt'"), 'between the To: field and the amount');
  assert.ok(/Withdraw to a one-time address \(ERC-5564\)\. The amount and time stay public\./.test(form), 'the front page’s words for it');
  // priced: for the one-time gas, through the wallet, read again with the fee's own life
  assert.ok(/W\.spendQuote\(OT\.ONE_TIME_GAS\)/.test(form), 'the relay is asked to price the one-time withdrawal’s gas');
  assert.ok(/const feeNow = \(\) => \(l2 \? \(BRIDGE_Q\.fee\[S\.dest\] \?\? null\) : oneWay\(\) \? oneFee\(\) : relayFee\(tab\)\);/.test(form), 'Max and the fee rows use that fee for a one-time payment');
  assert.ok(/const oneFee = \(\) => \(routeOf\(tab\) !== 'relay' \? 0n : OTQ\.chain === c\.chainId \? OTQ\.fee : null\);/.test(form), 'and no relay fee when the wallet sends');
  // planned: whole notes of the large pools are not part of it, and the token row is hidden
  assert.ok(/const notesFor = \(a\) => \(!l2 && !outTok\(\) && !oneWay\(\)/.test(form), 'the large pools’ whole notes are not offered to a one-time payment');
  assert.ok(/orow\.hidden = !!ots/.test(form), 'the Receive as row is hidden while it applies');
  assert.ok(/if \(otBox\) otBox\.disabled = ots\?\.ok === 'meta';/.test(form), 'the option cannot be unticked while a meta-address that reads is in the field (it can be paid that way only)');
  // never a downgrade: with the option on and the module not loaded (still loading, or its fetch failed) the form holds, so an 0x address typed for a one-time
  // payment cannot go out as an ordinary withdrawal to that address
  assert.ok(/if \(c\.chainId === 1 && !l2\) loadOneTime\(\);/.test(form), 'the module is read when the form draws on Ethereum');
  assert.ok(/function loadOneTime\(\) \{\s*if \(OT \|\| OTBUSY \|\| OTERR >= 3 \|\| \(OTERR && Date\.now\(\) - OTAT < 6_000\)\) return;/.test(page) && /if \(OTERR && OTERR < 3\) setTimeout\(\(\) => FORM\.check\?\.\(\), 6_100\)/.test(page), 'and read again, three tries in all and six seconds apart whatever the form does meanwhile, while it cannot be');
  // a module that failed stays failed for its address in the browser (a retry of the same address makes no request): each try asks for a fresh one
  assert.ok(/const ONE_TIME = lazy\(\(\) => import\(OTERR \? `\$\{ONE_TIME_AT\}&r=\$\{OTERR\}` : ONE_TIME_AT\)\);/.test(page), 'and each new try asks for the module at a fresh address');
  const hold = form.indexOf('if (!l2 && !OT && oneOn() && raw) { loadOneTime(); return R.set(');
  assert.ok(hold > form.indexOf('const nm = ') && hold < form.indexOf('const ots = ') && /Loading the one-time address option…/.test(form) && /did not load\. Trying again…/.test(form) && /Reload this page, or turn the option off\./.test(form), 'the form holds before it reads the recipient, and says why');
  assert.ok(form.indexOf('const ots = ') > form.indexOf('const nm = ') && form.indexOf('if (ots) return oneCheck') < form.indexOf('const t = !l2 ? outTok() : null;'), 'a one-time recipient is spoken for before the address and token checks');
  // sent: before the token and whole-note branches, to the wallet's withdrawStealth with the text as typed, under the fee cap, and remembered for Activity
  const go = form.slice(form.indexOf('go.onclick = '));
  const at = (s) => go.indexOf(s);
  assert.ok(at('const way = oneWay();') > 0 && at('const way = oneWay();') < at('const tOut = !l2 ? outTok() : null;') && at('const tOut = ') < at('const px = notesFor(a);'), 'the one-time send comes first');
  assert.ok(at("if (!l2 && !OT && oneOn()) throw new Error('The one-time address option is still loading.") > 0 && at("is still loading.") < at('const way = oneWay();'), 'and the Withdraw button refuses, before it decides which way the payment goes, while the module is not in');
  assert.ok(/W\.withdrawStealth\(\{ to: raw, amount: a, via, maxFee: via \? null : capOf\(fee\), onStep: step \}\)/.test(go), 'withdrawStealth gets the typed recipient, the amount and the capped fee');
  assert.ok(/OT\.lookupTarget\(raw, rpc\)/.test(go) && /if \(!found\.ok\) throw/.test(go), 'the recipient is read again before anything is proved, and a refusal sends nothing');
  assert.ok(/e\?\.feeMoved != null\) Object\.assign\(OTQ/.test(go), 'a fee that moved is taken as the new one, so pressing again does not fail the same way');
  assert.ok(/rememberOneTime\(r\.hash, \{ to: r\.to, who \}\)/.test(go), 'the payment is remembered by its transaction');
  assert.ok(!/withdrawStealth\(\{[^}]*pq/.test(go), 'no post-quantum option from here');
});

test('the page loads the module with a fingerprint that is the file’s own, and Activity names a one-time payment from the record', async () => {
  const m = /const ONE_TIME_AT = '\/pay-stealth\.js\?cb=([0-9a-f]{8})';/.exec(page);
  assert.ok(m, 'the module is imported lazily with a token');
  const { createHash } = await import('node:crypto');
  const want = createHash('sha256').update(readFileSync(new URL('dapp/pay-stealth.js', ROOT))).digest('hex').slice(0, 8);
  assert.equal(m[1], want, 'the token is the first eight hex digits of the file’s sha-256 (npm run build)');
  assert.ok(/one = r\.kind === 'out' && oneSent\(\)\[lc\(r\.tx\)\]/.test(page), 'a withdrawal whose transaction was a one-time payment here');
  assert.ok(/\$\{one \? 'Paid a one-time address' : label\}\$\{one \? html` for <span class="nw">\$\{one\.who\}<\/span>`/.test(page), 'is named so, with who it was for');
});
