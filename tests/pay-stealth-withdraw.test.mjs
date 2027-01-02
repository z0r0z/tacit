// The Withdraw form's one-time address option on /pay/eth/ (dapp/pay-stealth.js, wired in dapp/pay/eth/index.html formWithdraw): which typed recipients it takes, what the
// form says of each before an amount, how an 0x address's registration is read (ERC-6538), and that the form asks the relay to price the gas the wallet's withdrawStealth
// really needs. The send itself is evm-pool-wallet.js withdrawStealth, proved on Ethereum with real funds (12-06) and by the Tacit chain's own tests.
//   node --test tests/pay-stealth-withdraw.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oneTimeWay, recipientSays, lookupTarget, metaShort, metaLeft, registrations, ONE_TIME_GAS, WORDS, isAddress } from '../dapp/pay-stealth.js';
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

test('the option a pasted meta-address ticked goes when the meta has left the field, and not while any of one is still there', () => {
  assert.equal(metaLeft(''), true, 'the field was cleared');
  assert.equal(metaLeft(null), true);
  assert.equal(metaLeft(ADDR), true, 'an ordinary address took its place');
  assert.equal(metaLeft('alice.wei'), true, 'a name took its place');
  assert.equal(metaLeft('0x12'), true, 'half an address');
  assert.equal(metaLeft(ST), false, 'the meta is there');
  assert.equal(metaLeft(`  ${ST}\n`), false, 'with what a paste carries around it');
  assert.equal(metaLeft(META), false, 'a bare meta, which the form also takes as one');
  assert.equal(metaLeft(OFF_CURVE), false, 'a meta-looking paste that does not read is still being fixed');
  assert.equal(metaLeft(ST.slice(0, 30)), false, 'part of one, being typed or mended: it stays');
  assert.equal(metaLeft('st:eth:'), false, 'just the prefix');
  assert.equal(metaLeft(PQ), false, 'a post-quantum one is refused in words, not unticked');
  // the two sides never meet: whatever ticks the option (a meta that reads) is never "left", so the form cannot tick and untick in turn
  for (const raw of [ST, META, ` ${ST} `]) assert.ok(oneTimeWay(raw, false) === 'meta' && metaLeft(raw) === false);
});

test('registrations: an address is asked after once a minute, its answer stays on the form while it is read again, and a read that fails does not take it away', async () => {
  let t = 0, asked = [];
  const changed = [];
  const later = () => { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; };
  const pending = [];
  const reg = registrations({ now: () => t, changed: () => changed.push(t) });
  const ask = (name) => () => { asked.push(name); const d = later(); pending.push(d); return d.p; };
  const tick = () => new Promise((r) => setImmediate(r));
  const state = (k, a) => reg.get(k, a).state;

  // the first read: "wait" until it answers, then the answer; asked once however often the form redraws meanwhile
  assert.equal(state('a', ask('a1')), 'wait');
  assert.equal(state('a', ask('a1b')), 'wait');
  assert.equal(state('a', ask('a1c')), 'wait');
  assert.deepEqual(asked, ['a1'], 'one read in flight, not one per redraw');
  pending.shift().res({ ok: true, meta: META, from: 'registry' }); await tick();
  assert.equal(changed.length, 1, 'the form is told');
  assert.equal(state('a', ask('never')), 'ok');
  t = 59_999;
  assert.equal(state('a', ask('never')), 'ok', 'trusted for a minute without another read');
  assert.deepEqual(asked, ['a1']);

  // the minute is up: the answer the form has already read stays while it is read again (once), and the new answer replaces it
  t = 60_001;
  assert.equal(state('a', ask('a2')), 'ok', 'still the answer already shown, not a "wait" that darkens the button');
  assert.equal(state('a', ask('a2b')), 'ok');
  assert.deepEqual(asked, ['a1', 'a2'], 'read again once, not at every redraw');
  pending.shift().res({ ok: false, why: 'none', text: WORDS.none }); await tick();
  assert.equal(state('a', ask('never')), 'none', 'a changed registration shows once the new read answers');
  assert.equal(changed.length, 2);

  // a refresh that fails leaves the answer standing, and asks again after eight seconds, not another minute
  t = 130_000;
  assert.equal(state('a', ask('a3')), 'none');
  pending.shift().rej(new Error('http 503')); await tick();
  assert.equal(state('a', ask('never')), 'none', 'a node that did not answer does not turn "not registered" into "could not read"');
  assert.equal(changed.length, 3);
  t = 130_000 + 7_999;
  assert.equal(state('a', ask('never')), 'none');
  t = 130_000 + 8_001;
  assert.equal(state('a', ask('a4')), 'none');
  assert.deepEqual(asked, ['a1', 'a2', 'a3', 'a4'], 'asked again after the eight seconds');
  pending.shift().res({ ok: true, meta: META, from: 'registry' }); await tick();
  assert.equal(state('a', ask('never')), 'ok');

  // an address never read: a failed first read shows as "read" (the form says it could not be read), and is asked again after eight seconds
  asked = [];
  t = 500_000;
  assert.equal(state('b', ask('b1')), 'wait');
  pending.shift().rej(new Error('offline')); await tick();
  assert.equal(state('b', ask('never')), 'read');
  t += 7_999;
  assert.equal(state('b', ask('never')), 'read');
  t += 2;
  assert.equal(state('b', ask('b2')), 'wait', 'nothing was ever read for it, so the form shows that it is asking again');
  pending.shift().res({ ok: true, meta: META, from: 'registry' }); await tick();
  assert.equal(state('b', ask('never')), 'ok');
  assert.deepEqual(asked, ['b1', 'b2']);

  // an answer without a shape is "could not read", never a crash, and a throw in the ask is the same
  assert.equal(state('c', () => Promise.resolve(undefined)), 'wait'); await tick();
  assert.equal(state('c', ask('never')), 'read');
  assert.equal(state('d', () => { throw new Error('sync'); }), 'wait'); await tick();
  assert.equal(state('d', ask('never')), 'read');

  // never more than `max` addresses kept
  const small = registrations({ max: 3, now: () => t });
  for (const k of ['p', 'q', 'r', 's']) { small.get(k, () => new Promise(() => {})); }
  let asks = 0;
  small.get('p', () => { asks++; return new Promise(() => {}); });
  assert.equal(asks, 1, 'the oldest was let go, so it is read afresh');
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
  assert.ok(/withdrawAndCall\(\{ intent, amount: a, via, maxFee, onStep, once: once && \['stealth', to, a\], back \}\)/.test(wallet), 'and withdrawStealth passes it no gas of its own');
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
  assert.ok(/W\.withdrawStealth\(\{ to: raw, amount: a, via, maxFee: via \? null : capOf\(fee\), onStep: step, once: true \}\)/.test(go), 'withdrawStealth gets the typed recipient, the amount and the capped fee, and keeps a payment nobody answered for');
  assert.ok(/OT\.lookupTarget\(raw, rpc\)/.test(go) && /if \(!found\.ok\) throw/.test(go), 'the recipient is read again before anything is proved, and a refusal sends nothing');
  assert.ok(/e\?\.feeMoved != null\) Object\.assign\(OTQ/.test(go), 'a fee that moved is taken as the new one, so pressing again does not fail the same way');
  assert.ok(/rememberOneTime\(r\.hash, \{ to: r\.to, who \}\)/.test(go), 'the payment is remembered by its transaction');
  assert.ok(!/withdrawStealth\(\{[^}]*pq/.test(go), 'no post-quantum option from here');
});

test('the page: registrations come from the module’s cache (kept while read again), the option a pasted meta ticked goes with it, and a mistyped capital is said as such', () => {
  const form = page.slice(page.indexOf('function formWithdraw(f)'), page.indexOf('const MAX_NOTE_FEE_PERCENT'));
  // registrations: the module's cache, made when the module loads; nothing in the page drops an answer on a timer
  assert.ok(/OTQ\.reg = m\.registrations\(\{ changed: \(\) => FORM\.check\?\.\(\) \}\)/.test(page), 'the cache is made when the module loads, and the form is told when an answer arrives');
  assert.ok(/const oneReg = \(raw\) => OTQ\.reg\.get\(`\$\{c\.chainId\}:\$\{lc\(raw\)\}`, \(\) => rpcOn\(c\)\.then\(\(rpc\) => OT\.lookupTarget\(raw, rpc\)\)\);/.test(form), 'an address is asked of the registry through it');
  assert.ok(!/OTQ\.reg\.(delete|set)\(/.test(page) && !/setTimeout\(\(\) => OTQ\.reg/.test(page), 'and no answer is dropped on a timer, which made the form say "Looking up…" again');
  // the option a pasted meta-address ticked: marked as the address's doing, the reader's own click is not, and it goes when the meta does (before anything else is said)
  assert.ok(/S\.oneTime = true; S\.oneAuto = true; renderForm\(\)/.test(form), 'a pasted meta ticks the option and marks it as its own doing');
  assert.ok(/otBox\.onchange = \(\) => \{ S\.oneTime = otBox\.checked; S\.oneAuto = false; renderForm\(\); \};/.test(form), 'a click on the option is the reader’s choice, and stays');
  const untick = form.indexOf('if (S.oneAuto && S.oneTime && !S.busy && OT?.metaLeft(raw)) { S.oneAuto = S.oneTime = false; return queueMicrotask(renderForm); }');
  assert.ok(untick > form.indexOf('const check = () => {') && untick < form.indexOf('const nm = '), 'the option is unticked first thing in the form’s check, never in the middle of a payment (S.busy)');
  // a mistyped capital: the checksum is said before the registry is asked, and again by the Withdraw button before anything is proved
  assert.ok(/const sumBad = !l2 && !!OT && oneOn\(\) && OT\.isAddress\(raw\) && badSum\(raw\);/.test(form), 'the checksum of an 0x address with the option on is checked');
  assert.ok(/reg: oneOn\(\) && OT\.isAddress\(raw\) && !sumBad \? oneReg\(raw\) : undefined/.test(form), 'before the registry is asked about it');
  assert.ok(form.indexOf('if (sumBad) return bad(SUM_MSG);') > form.indexOf('const sumBad = ') && form.indexOf('if (sumBad) return bad(SUM_MSG);') < form.indexOf('if (ots) return oneCheck'), 'and the form says so, as it does everywhere else on the page');
  const go = form.slice(form.indexOf('go.onclick = '));
  assert.ok(go.indexOf("if (way === 'addr' && badSum(raw)) throw new Error(SUM_MSG);") > go.indexOf('const way = oneWay();') && go.indexOf("if (way === 'addr' && badSum(raw)) throw new Error(SUM_MSG);") < go.indexOf('OT.lookupTarget(raw, rpc)'), 'the button refuses it too, before the registry is read');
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

test('a relay whose own rules refuse the spend hands it to the next relay; the copy-a-note button works after the status is redrawn', () => {
  const wallet = readFileSync(new URL('dapp/evm-pool-wallet.js', ROOT), 'utf8'), page = readFileSync(new URL('dapp/pay/eth/index.html', ROOT), 'utf8');
  // 12-06: an outside relay quoted a one-time withdrawal, then refused it ("only one-call canonical bridge intents"), and the wallet stopped there
  assert.ok(/const ruled = \[400, 403, 422\]\.includes\(r\.status\) && !\/revert\|StaleRoot/.test(wallet), 'a 400, 403 or 422 that is not the pool refusing it');
  assert.ok(/if \(ruled \|\| r\.status === 429 \|\| r\.status === 503/.test(wallet), 'asks q.failover() for the next relay, as a full relay does');
  // the status line is saved and written back as HTML when the form redraws, so a listener on the button itself is lost
  assert.ok(/const keepStatus = status\.innerHTML;/.test(page), 'the page redraws #status from its HTML');
  assert.ok(/OT_NOTE = `I sent you \$\{exact\(a\)\} ETH at a one-time address/.test(page), 'the note is kept where the click reads it');
  assert.ok(/document\.addEventListener\('click', \(e\) => \{ if \(e\.target\.closest\?\.\('#f-otnote'\) && OT_NOTE\) copy\(OT_NOTE/.test(page), 'one listener on the document copies it');
  assert.ok(!/\$\('#f-otnote'\)\?\.addEventListener/.test(page), 'and none on the button');
});
