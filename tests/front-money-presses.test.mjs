// Presses on the landing page that move money, and what they say first (dapp/front/main.js, run as the page has them, with stand-ins for the chain, the relay and the wallet).
//
//   - a deposit with no ETH for the gas: one press says what the relay takes, the next one deposits; one that cannot go through is refused at once
//   - a relay fee no screen has shown is said before it is taken, and the press after that is held to it
//   - a withdrawal from the Tacit chain that waits on Ethereum is offered as it is, with nothing to type
//   - a fee the relay turned down as too low is shown lifted, never paid lifted without being shown
//   - a Bitcoin fee that rose between the two presses is asked about again
//   - a token's deposit comes from the account that holds the token, whoever pays for the rest
//   - a note a job of an earlier visit still has is not offered for another
//   - the totals and the tape on the first screen show what is known, and only that
//
//   node --test tests/front-money-presses.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { lift } from './lib/front-lift.mjs';
import { PL, spanText } from '../dapp/front/tile.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const show = (v, d = 18, max = 4) => { const s = (Number(v) / 10 ** d).toFixed(max); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
const WALLET = '0x1111111111111111111111111111111111111111', KEYADDR = '0x2222222222222222222222222222222222222222', OUT = '0x3333333333333333333333333333333333333333';
// The page around what is lifted. `said`: what the status line got, oldest first. `clock` moves the page's time.
function page(names, over = {}) {
  const said = [], st = {}, clock = { add: 0 };
  class D extends Date { static now() { return Date.now() + clock.add; } }
  const go = { at: {}, getAttribute(k) { return this.at[k] ?? null; } };
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, Promise, BigInt, Number, String, Object, Array, Error, RegExp, Set, Map, Math, JSON, Date: D, E10: 10n ** 10n,
    HX: { tab: 'swap', mode: '', q: null, sf: 'ether', amt: '' }, S: { key: { pubHex: 'aa' }, address: WALLET, wallet: WALLET, acct: { address: KEYADDR } }, P: { scan: {} }, TPX: { v: null }, BR: {}, CH: { pub: 'aa', owed: null, kept: [] }, TACP: { on: false }, PROVE_AT: {},
    SWC: { el: { querySelector: () => go }, card: { working() {}, clear() { said.push('[amount cleared]'); } } },
    html: (s, ...v) => s.reduce((a, x, i) => a + x + (v[i] ?? ''), ''), say: (e, t) => { if (t) said.push(String(t)); }, errText: (e) => e.message, txLink: (h) => h, toast() {},
    fmt: show, parseUnits: (t, d) => BigInt(Math.round(Number(t) * 1e6)) * 10n ** BigInt(d) / 10n ** 6n, strip: (h) => String(h).replace(/^0x/, ''), short: (a) => String(a).slice(0, 8), word: (v) => BigInt(v).toString(16).padStart(64, '0'), addrWord: (a) => String(a).replace(/^0x/, '').padStart(64, '0'),
    wordAt: (h, i) => BigInt('0x' + (String(h).replace(/^0x/, '').slice(i * 64, i * 64 + 64) || '0')), your: (via = 'wallet') => (via === 'tacit' ? 'this key’s address' : 'your wallet'), payer: () => 'wallet', payingAccount: async () => WALLET, recipientOf: (x) => x,
    busy: async (b, f) => f(ctx.run), hxMoveSlot: () => st, hxMoveAfter() {}, hxQuote() {}, openSheet() {}, waitRanOut: () => false, walletDeclined: (e) => e?.code === 4001, cancelled: (e) => e?.code === 4001, ownNow: () => false, freeNotes: (n) => n || [], kNote: (n) => 'n:' + n.leaf,
    txFail: (run, e, x) => said.push('ERR ' + x.message), chainSaid: (m) => Object.assign(new Error(m), { said: true }), hxWalletBals() {}, homeStakeActive: () => false, tcardQuoteSoon() {}, dashSoon() {}, rerender() {}, paintAct() {}, getUx: async () => ({}), walletPriv: () => 'P', scanPrivate: async () => {}, loadTacHoldings: async () => {}, ...over });
  ctx.globalThis = ctx;
  ctx.run = { go(o) { ctx.run.to = o; }, say: (e, t) => said.push(String(t)), take() {}, check() {}, wait: () => ({}), fail: (e, x) => said.push('ERR ' + x.message), to: null };
  vm.runInContext(lift(...names), ctx);
  return { ctx, said, clock, go: (code) => vm.runInContext(code, ctx) };
}

// ── a deposit with no ETH ──
function deposit({ held = 1000, fee = 5, open = true } = {}) {
  const sent = [], t = { slug: 'usdc', sym: 'USDC', dec: 6, token: '0xa0', router: '0xb0' }, U = (x) => BigInt(x) * 10n ** 6n;
  const p = page(['payTakes', 'tokDepositSend', 'RPLAN', 'depositNow', 'hxDepositGo'], {
    payDepositsOpen: () => open, TOKEN_POOLS: [t], HX_WPAY: {}, hxDevSlug: () => 'usdc', hxChain: () => null, PB: { at: {} }, SEL: { balanceOf: '70a08231' }, ethCall: async () => '0x' + U(held).toString(16).padStart(64, '0'),
    getDeviceMods: async () => ({ routerDeposit() {} }), relayDeposit: async () => ({ fee: U(fee), gasPrice: 1n }), payFromRelay: (x, amount, plan) => ({ plan }), payFromTok: () => assert.fail('the wallet has no ETH to pay with'),
    tokenWallet: async () => ({ connect(x) { this.by = x; }, deposit(o) { sent.push([Number(o.amount) / 1e6, Number(this.by.plan.fee) / 1e6]); return '0xhash'; } }), tokenPull: async () => assert.fail('no approval from an account with no ETH'),
    waitTx: async () => ({}), payBals: async () => {}, tokenSync: async () => {}, rewardPop() {}, hxPts: () => null });
  return { ...p, sent, press: async (amt) => { await p.go(`hxDepositGo('paytok', ${JSON.stringify(String(amt))})`); await tick(); } };
}
test('a deposit from a wallet with no ETH: the first press says what the relay takes and keeps the amount, the second one deposits at that fee', async () => {
  const p = deposit();
  await p.press(100);
  assert.match(p.said.at(-1), /No ETH in your wallet for the gas: the relay would send this deposit and take about 5 USDC for it\. Press again to deposit that way\./);
  assert.deepEqual(p.sent, []); assert.ok(!p.said.includes('[amount cleared]'), 'what was typed stays for the press that follows');
  await p.press(100);
  assert.deepEqual(p.sent, [[100, 5]], 'and that press deposits'); assert.ok(p.said.includes('[amount cleared]'));
  await p.press(100);
  assert.equal(p.sent.length, 1, 'the next deposit has its fee said again');
});
test('what was said is for that deposit only, and for three minutes', async () => {
  const p = deposit();
  await p.press(100); await p.press(200);
  assert.deepEqual(p.sent, [], 'another amount has its own first press');
  p.clock.add = 181e3; await p.press(200);
  assert.deepEqual(p.sent, [], 'a fee said too long ago is read again'); await p.press(200);
  assert.deepEqual(p.sent, [[200, 5]]);
});
test('a pool that takes nothing new: a press says so, and nothing is asked of the wallet or the relay', async () => {
  const p = deposit({ open: false });
  await p.press(100); await p.press(100);
  assert.match(p.said.at(-1), /The Pay pool takes no new deposits\. Nothing was sent\./); assert.ok(!/Press again/.test(p.said.join(' ')));
  assert.deepEqual(p.sent, []);
});
test('a deposit the relay would not take is refused on the first press, not offered and then refused', async () => {
  const small = deposit(); await small.press(19);
  assert.match(small.said.at(-1), /more than a quarter of this deposit\. Deposit more, or add a little ETH\./); assert.ok(!/Press again/.test(small.said.join(' ')));
  const all = deposit({ held: 100 }); await all.press(100);
  assert.match(all.said.at(-1), /Leave about 5 USDC for the network fee/); assert.ok(!/Press again/.test(all.said.join(' ')));
  await small.press(20); assert.match(small.said.at(-1), /Press again/, 'at four times the fee it is offered');
});

// ── a relay fee no screen has shown ──
const ux = (fee) => ({ quoteOpFee: async () => fee.now, quoteUnwrapFee: (u, tk, { minFee }) => ({ fee: BigInt(minFee) }) });
const FEES = ['feeAgreed', 'FEE_SAID', 'feeShown', 'feeSaid'];
function outOf(kind, fee) {
  const sent = [], t = ux(fee), r = { sym: 'USDT', tdec: 6, ticker: 'cUSDT' };
  const names = { xout: ['hxXOutGo'], unwrap: ['hxUnwrapGo'], send: ['hxSendPoolGo'] }[kind];
  const p = page([...FEES, ...names], { getUx: async () => t, outRow: () => r, xtDec: () => 6, xtOf: () => r, spendable: () => 10n ** 12n, exitKind: () => 'unwrap', feeFloor: () => 1n, xtOutQuote: async () => ({ fee: fee.now, warn: false }), hxSendQuote: async () => ({ fee: fee.now, minFee: fee.now, own: false }),
    assetOutNow: async (o) => sent.push(Number(o.fee)), unwrapNow: async (o) => sent.push(Number(o.x.fee)), hxSendOf: () => ['', 'USDT', '', 2], hxPressAt: () => 'same', hxSendRun: (f) => f(p.ctx.run), $: () => null, hxSendClear() {}, hxSendAfter() {} });
  p.ctx.P.scan = { eth: { notes: [{ value: 10n ** 12n }] } };
  p.ctx.HX.sf = 'xpusdt';
  return { ...p, sent, press: (q) => { p.ctx.HX.q = q; return p.go({ xout: 'hxXOutGo(5000000n)', unwrap: 'hxUnwrapGo(5000000n)', send: `hxSendPoolGo('cusdt', 5000000n, '${OUT}', true)` }[kind]); } };
}
for (const kind of ['xout', 'unwrap', 'send']) test(`${{ xout: 'a token taken out', unwrap: 'private ETH taken out', send: 'a private balance sent to an address' }[kind]}: a fee the card never showed is said, and the next press takes it`, async () => {
  const fee = { now: 1_500_000n }, p = outOf(kind, fee);
  await p.press(null);
  assert.deepEqual(p.sent, []); assert.match(p.said.at(-1), kind === 'unwrap' ? /The relay’s fee is 0\.015 ETH, out of what you take\. Press again/ : /The relay’s fee is 1\.5 USDT, out of what you (take|send)\. Press again/);
  await p.press(null); assert.deepEqual(p.sent, [1_500_000], 'the press that follows goes at the figure said');
  fee.now = 4_000_000n; await p.press(null); assert.equal(p.sent.length, 1, 'a fee that has jumped since is not taken'); assert.match(p.said.at(-1), /fee moved while this was open/);
  const q = outOf(kind, { now: 1_500_000n }); await q.press({ fee: 1_500_000n, eth: 0.05 }); assert.deepEqual(q.sent, [1_500_000], 'a fee that was on the card needs no second press');
  const own = outOf(kind, { now: 0n }); if (kind !== 'unwrap') { await own.press(null); assert.deepEqual(own.sent, [0], 'no fee, nothing to say'); }
});
test('“Withdraw now” on a bridge that arrived says what the relay takes and where the rest goes, then is held to it', async () => {
  const fee = { now: 200_000_000n }, sent = [], note = { value: '10000000000', leaf: 'aa' }, rec = { id: 'b1' }, plans = [];
  const t = { ...ux(fee), unwrap: async (o) => sent.push([o.recipient, Number(o.feeOpts.minFee) / 1e8]) };
  const p = page([...FEES, 'brAct'], { getUx: async () => t, brUx: async () => ({ list: () => [rec] }), brTk: () => 'TAC', brXa: () => ({}), $: () => ({}), brAmt: () => '100 TAC', brPlanOf: () => null, brPrivateNote: () => note, relayRefused: () => false, offerSelf() {}, exitGo() {}, brPlanSet: (...a) => plans.push(a), viewAddr: (x) => x, brFail: (e) => e });
  const press = () => p.go("brAct(run, 'public', 'b1')");
  await press(); assert.deepEqual(sent, []); assert.match(p.said.at(-1), /The relay takes 2 TAC, and 98 TAC goes to 0x111111\. Press “Withdraw now” again to send it\./); assert.deepEqual(plans, [], 'nothing is recorded as done');
  fee.now = 210_000_000n; await press(); assert.deepEqual(sent, [[WALLET, 2]], 'a step up is paid at the figure said');
  const q = { now: 200_000_000n }; fee.now = q.now; p.clock.add = 200e3; await press(); assert.equal(sent.length, 1, 'said too long ago: said again');
});

// ── a fee in its own decimals ──
test('a fee that went up is named in its asset’s own decimals: 1.5 USDT, not 0.015', async () => {
  const t = ux({ now: 1_500_000n });
  const p = page(['feeAgreed', 'assetOutNow'], { getUx: async () => t, POOL_TK: { cusdt: 'cUSDT' }, shownAs: () => 'USDT', xtDec: (k) => (k === 'cusdt' ? 6 : 8), noteFor: async () => ({ value: 5_000_000n, leaf: 'a' }) });
  await assert.rejects(p.go(`assetOutNow({ run, k: 'cusdt', units: 5000000n, recipient: '${OUT}', as: 'USDT', fee: 700000n, line: () => null })`), /now 1\.5 USDT, up from 0\.7\./);
});

// ── the Tacit chain ──
function chain({ owed = 0n, now = owed, mode = 'chainout' } = {}) {
  const sent = [], quotes = [], c = { owed: async () => now, withdrawCalldata: (w) => 'paid to ' + w, quote: async () => ({ most: 10n ** 12n }) };
  const p = page(['chainOwed', 'chainOwedIs', 'chainWaits', 'hxMoveFixed', 'hxChainQuote', 'hxChainOutGo', 'chainOutRun'], { chainClient: async () => c, hxWalletBal: () => null, chainOn: () => true, chainHeld: () => 5n * 10n ** 8n, chainQuote: async () => ({ holders: 1n, fee: 1n }), chainFeeRow: () => null, chainMergeRow: () => null, chainProveSay: () => 'a minute', chainAhead() {}, chainSettle: async () => {}, chainFailed() {},
    hxQuote: () => quotes.push(1), runTx: (run, h) => h, waitTx: async () => ({}), sendTx: async (x) => { sent.push(x.data); return '0xhash'; } });
  p.ctx.HX.mode = mode; p.ctx.CH = { pub: 'aa', owed, cfg: { blocks: '0xblocks' } };
  return { ...p, sent, quotes, c };
}
test('a withdrawal that landed and was not paid out is on the card as it is: nothing to type, one press sends it, and then the card is an ordinary one again', async () => {
  const p = chain({ owed: 25n * 10n ** 17n });
  const q = await p.go("hxChainQuote('chainout', null)");
  assert.equal(q.all, true); assert.equal(q.out, '2.5'); assert.match(q.line, /2\.5 TAC from an earlier withdrawal waits on Ethereum\. This sends it to your wallet\./);
  assert.equal(p.go('hxMoveFixed()'), true, 'the amount field is not asked for');
  await p.go('hxChainOutGo(null)');
  assert.deepEqual(p.sent, ['paid to ' + WALLET]); assert.match(p.said.at(-1), /Done\..*2\.5 TAC is in your wallet/);
  assert.equal(p.go('hxMoveFixed()'), false); assert.ok(p.quotes.length, 'the card reads its quote again');
  assert.equal((await p.go("hxChainQuote('chainout', 100000000n)")).all, undefined);
});
test('one the leader has paid out meanwhile sends nothing, and one being paid out is not offered', async () => {
  const p = chain({ owed: 10n ** 18n, now: 0n });
  await p.go('hxChainOutGo(null)'); assert.deepEqual(p.sent, []); assert.match(p.said.at(-1), /Nothing waits for your wallet on Ethereum now\./); assert.equal(p.go('chainWaits()'), false);
  const q = chain({ owed: 10n ** 18n }); q.ctx.CH.paying = 1; assert.equal(q.go('hxMoveFixed()'), false);
  const none = chain(); await none.go('hxChainOutGo(null)'); assert.deepEqual(none.said, [], 'with nothing waiting a press needs an amount');
});
function into({ refuse = 1 } = {}) {
  const asked = [], note = { value: 10n ** 11n, leaf: 'a' };
  const t = { quoteOpFee: async () => 10n ** 8n, quoteUnwrapFee: (u, tk, { minFee }) => ({ fee: BigInt(minFee) }), nextWrapIndex: async () => 1, buildWrap: () => ({ commit: '0xc' }), releaseWrapIndex() {}, unwrap: async (o) => { asked.push(Number(o.feeOpts.minFee) / 1e8); if (asked.length <= refuse) throw new Error('fee below the current floor'); } };
  const c = { inboxState: async () => ({ swept: false, held: asked.length > refuse ? 10n ** 30n : 0n }), shield: async () => ({ inbox: async () => '0xinbox', offer: async () => ({ kept: { id: 'k' } }), submit: async () => {}, fee: 0n }), forget: async () => {}, resubmit: async () => {} };
  const p = page([...FEES, 'feeFloor', 'CHLIFT', 'chainLift', 'hxChainInQuote', 'hxChainInGo', 'chainInRun'], { getUx: async () => t, chainClient: async () => c, chainCap: async () => null, chainOn: () => false, chainOverCap: () => false, chainFeeRow: () => null, chainProveSay: () => '', CHAIN_PROVE_S: 1, proveBar: () => () => {}, noteFor: async () => note, spendable: () => 10n ** 11n,
    chainSlow: () => () => {}, chainWaiting() {}, chainKeptRead() {}, chainSettle: async () => {}, chainScan() {}, chainFailed() {}, relayRefused: () => false, jobSaid: () => false, sleep: async () => {} });
  p.ctx.P.scan = { tac: { notes: [note] } };
  return { ...p, asked, quote: () => p.go('hxChainInQuote(100000000000n)'), press: async () => { p.ctx.HX.q = await p.go('hxChainInQuote(100000000000n)'); await p.go('hxChainInGo(100000000000n)'); } };
}
test('a fee the relay turned down: the press stops with the new figure, the card then shows it, and the next press pays that one', async () => {
  const p = into();
  assert.equal(Number((await p.quote()).fee) / 1e8, 1);
  await p.press(); assert.deepEqual(p.asked, [1], 'the lifted fee is not paid by the press that showed the lower one'); assert.match(p.said.at(-1), /The relay fee is now 2 TAC, up from 1\. Check it and press again\./);
  assert.equal(Number((await p.quote()).fee) / 1e8, 2, 'the card shows the fee that goes through');
  await p.press(); assert.deepEqual(p.asked, [1, 2]); assert.match(p.said.join(' '), /Moved\./);
  p.clock.add = 601e3; assert.equal(Number((await p.quote()).fee) / 1e8, 1, 'ten minutes later the relay’s own quote stands again');
});
test('a flow that goes on by itself pays at most twice the quote, and a press with no fee on the card says it first', async () => {
  const p = into({ refuse: 9 }); await p.go('chainInRun(run, null, 100000000000n)');
  assert.deepEqual(p.asked, [1, 2], 'one lift, then it stops');
  const q = into({ refuse: 0 }); q.ctx.HX.q = null; await q.go('hxChainInGo(100000000000n)');
  assert.deepEqual(q.asked, []); assert.match(q.said.at(-1), /The relay’s fee is 1 TAC, out of what you move\. Press again to move it\./);
  await q.go('hxChainInGo(100000000000n)'); assert.deepEqual(q.asked, [1]);
});

// ── a bridge from Bitcoin ──
test('the second press of a bridge from Bitcoin goes at about the fee the first one said; a fee up by more than a tenth, or other notes, are said again', () => {
  const p = page(['hxSureRose'], { feeRose: (now, seen) => now > seen + seen / 10n });
  const ask = (fee, n = 1, key = 'k') => p.go(`hxSureRose('${key}', ${fee}, ${n})`);
  assert.equal(ask(1000), null, 'nothing said yet'); assert.equal(ask(1090), false, 'within a tenth it goes');
  assert.equal(ask(1101), true, 'above it, it is said'); assert.equal(ask(1101), false, 'and the press after that goes');
  assert.equal(ask(1101, 2), true, 'another number of notes'); assert.equal(ask(1101, 2, 'other'), null, 'another bridge has its own first press');
  p.clock.add = 181e3; assert.equal(ask(1101, 2, 'other'), null, 'and so has one three minutes on');
});

// ── who a deposit comes from ──
test('a token in the connected wallet is deposited from that wallet when this key’s own address pays for the rest', async () => {
  const sent = [], owners = [], r = { addr: '0xtok', sym: 'PEPE', dec: 18, ticker: 'x', registered: true };
  const t = { cfg: { router: '0xrouter' }, buildWrap: () => ({ commit: '0xc' }), router: { wrapWithPermitCalldata: (o) => 'permit', wrapWithPermit2Calldata: () => 'permit2' } };
  const over = { payer: () => 'tacit', payingAccount: async () => KEYADDR, chainNow: () => 1, rpc: async () => '0x', revertText: () => '', canBatch: async () => false, MAX256: 1n, SEL: { allowance: 'dd62ed3e' }, PERMIT2_ADDR: '0xp2', permit2Args: async ({ via }) => { owners.push(via); return { permit2: {} }; }, xtToken: () => ({}), ethCall: async () => '0x' + 'f'.repeat(64),
    permitFromTacit: (p) => assert.fail('signed by this key for ' + p.owner), evm: { signErc2612: async (p) => { owners.push(p.owner); return { v: 27, r: '0x', s: '0x' }; } }, ensureChain: async () => {}, PERMIT_WAIT: {}, sendTx: async (x) => { sent.push([x.data, x.via]); return '0xh'; } };
  const withPermit = page(['permitSig', 'xtWrapDeposit'], { ...over, xtPermitOf: async () => ({ name: 'Pepe', version: '1' }) });
  withPermit.ctx.t = t; withPermit.ctx.r = r; await withPermit.go("xtWrapDeposit(t, 'P', r, 5n, 'wallet', null, 1, run)");
  assert.deepEqual(owners, [WALLET], 'the permit is the token holder’s'); assert.deepEqual(sent, [['permit', 'wallet']]);
  const without = page(['permitSig', 'xtWrapDeposit'], { ...over, xtPermitOf: async () => null });
  without.ctx.t = t; without.ctx.r = r; await without.go("xtWrapDeposit(t, 'P', r, 5n, 'wallet', null, 1, run)");
  assert.deepEqual(owners.slice(1), ['wallet']); assert.deepEqual(sent[1], ['permit2', 'wallet']);
});
test('the deposit cap is asked with the ETH a call carries', async () => {
  const seen = [], p = page(['sendTx'], { assertNotPausedDeposit: (x) => { seen.push(x); throw new Error('Up to 1 ETH per deposit for now.'); } });
  await assert.rejects(p.go("sendTx({ to: '0xrouter', data: '0x859a9cee', value: 2n * 10n ** 18n, via: 'tacit' })"), /Up to 1 ETH/); assert.equal(seen[0].value, 2n * 10n ** 18n);
});

// ── a job of an earlier visit ──
test('a note a job of an earlier visit still has is not offered, until the job ends, another half hour passes, or the page left it', () => {
  const row = { kind: 'job', pub: 'aa', status: 'queued', at: Date.now() - 60e3, notes: ['n:1'] }, ACT = { items: [row] };
  const p = page(['ROW_HOLD_MS', 'rowHolds', 'taken'], { RUNS: new Set(), holds: () => false, ACT, ended: (x) => ['settled', 'failed'].includes(x.status) }), taken = (k = 'n:1') => p.go(`taken('${k}')`);
  assert.equal(taken(), true); assert.equal(taken('n:2'), false, 'only its own notes');
  row.status = 'failed'; assert.equal(taken(), false, 'a job that failed gives it back'); row.status = 'queued';
  row.left = true; assert.equal(taken(), false); row.left = false;
  row.pub = 'bb'; assert.equal(taken(), false, 'another key’s job has no say'); row.pub = 'aa';
  p.clock.add = 31 * 60e3; assert.equal(taken(), false, 'a job nobody hears of does not hold it for good');
});

// ── the first screen's figures ──
test('a price one read did not bring stays for an hour, and with no price of ETH the totals are left as they stand', () => {
  const p = page(['PX_LAST', 'pxKept']); const kept = (v) => p.go(`pxKept('ethBtc', ${v})`);
  assert.equal(kept(null), null, 'never read'); assert.equal(kept(0.03), 0.03); assert.equal(kept(null), 0.03); assert.equal(kept(0), 0.03, 'an empty answer is no price');
  p.clock.add = 3601e3; assert.equal(kept(null), null, 'an hour on it is not known');
  const n = { textContent: '$1.20M in the pools · 900 private transactions' }, usd = { textContent: '$1.20M', parentElement: { hidden: false } };
  const hero = page(['plAll', 'usdK', 'plSum', 'plHero'], { PL_ALL: 0, $: (s) => ({ '#hero-pl-n': n, '#lv-usd': usd })[s] || null, $$: () => [], plStats: () => hero.ctx.now, now: { all: 0, full: false, spends: 0 }, TILE: { figs: null }, grp: String, TX_SHOWN: '', heroFarm: () => null, LPS2: {}, lpPerUsd: () => 1 });
  hero.go('plHero()'); assert.match(n.textContent, /1\.20M/, 'with no price of ETH there is no total: what stands is left'); assert.equal(usd.textContent, '$1.20M');
  hero.ctx.now = { all: 12000, full: true, spends: 950 }; hero.go('plHero()'); assert.equal(n.textContent, '$12k in the pools · 950 private transactions'); assert.equal(usd.textContent, '$12k');
  hero.ctx.now = { all: 9000, full: false, spends: 951 }; hero.go('plHero()'); assert.equal(n.textContent, '$12k in the pools · 951 private transactions', 'a later read that misses a pool does not lower the total'); assert.equal(usd.textContent, '$12k');
  hero.ctx.now = { all: 11000, full: true, spends: 951 }; hero.go('plHero()'); assert.equal(usd.textContent, '$11k', 'one that has them all does');
  hero.ctx.PL_ALL = 0; hero.ctx.now = { all: 9000, full: false, spends: 1 }; hero.go('plHero()'); assert.equal(usd.textContent, '$9.0k', 'on a first visit the total counts up as the pools are read');
  hero.ctx.TILE.figs = { all: 10500 }; hero.go('plHero()'); assert.equal(usd.textContent, '$11k', 'and on a later one it starts at what it last was');
});
// The pools' figures as plStats and sfFigs make them: Starfish's four coins from its node, the Tide Pool's four from Ethereum, what the V1 pools hold from the stats read.
function pools(over = {}) {
  const kept = [], e8 = (x) => String(BigInt(Math.round(x * 1e8))), wei = (x) => String(BigInt(Math.round(x * 1e6)) * 10n ** 12n);
  const sf = { pools: [1, 2, 3, 4].map((asset) => ({ asset, pool: e8(asset === 4 ? 1 : 1000) })) }, tide = { apr: {}, days: {}, eth: { 1: wei(1), 2: wei(2), 4: wei(3) }, units: { 3: e8(500) } };
  const p = page(['plUsd', 'plStats', 'plAll', 'usdK', 'plGain', 'plApr', 'plChip', 'sfFigs'], {
    PL_ALL: 0, FIGS_KEPT: '', PL, spanText, grp: String, TILE: { figs: null }, keepFigs: (v) => kept.push(JSON.parse(JSON.stringify(v))), pxUsd: (v) => ({ eth: v?.eth || null, tac: v?.tac || null }), sfGain: () => null, sfpApr: () => null, txAll: () => 7,
    SF: { state: sf }, TIDEY: { v: tide }, NUMS_KEY: 'n', store: { get: () => ({ v: { held: { v1: wei(1), evm: wei(1) } } }) }, TPX: { v: { eth: 1000, tac: 1, wst: 1.2 } }, ...over });
  return { ...p, kept, sf, tide, paint: () => p.go('TILE.figs = sfFigs(plStats())') };
}
test('a total is of every pool or it is not shown: one that was not read is never counted as empty', () => {
  const p = pools(), st = p.go('plStats()');
  // Starfish: 1000 ETH, 1000 TAC, 1000 DAI, 1 wstETH; the Tide Pool: twice the ETH side of three pairs, and 500 BOLD; V1: 2 ETH
  assert.equal(st.sums.sf, 1e6 + 1000 + 1000 + 1200); assert.equal(st.sums.tide, 12000 + 500); assert.equal(st.all, 1003200 + 12500 + 2000); assert.equal(st.full, true);
  assert.deepEqual({ ...p.paint().sums }, { sf: '$1.00M in the pool', tide: '$13k in the pool' }); assert.equal(p.kept.length, 1); assert.equal(p.kept[0].all, st.all);
  // a node that answers for two of the Tide Pool's pools
  p.ctx.TIDEY.v = { apr: {}, days: {}, eth: { 1: p.tide.eth[1] }, units: p.tide.units };
  assert.equal(p.go('plStats()').full, false); assert.deepEqual({ ...p.paint().sums }, { sf: '$1.00M in the pool', tide: '$13k in the pool' }, 'the total stands'); assert.equal(p.kept.length, 1, 'and a short one is never kept');
  assert.equal(p.go('plAll(plStats())'), st.all);
});
test('on a first visit a venue’s total waits for its last pool; an empty pool is a figure, not a gap', () => {
  const p = pools(); p.ctx.TIDEY.v = { apr: {}, days: {}, eth: { 1: p.tide.eth[1] }, units: {} };
  assert.deepEqual({ ...p.paint().sums }, { sf: '$1.00M in the pool', tide: '' }); assert.equal(p.go('plAll(plStats())'), 1003200 + 2000 + 2000, 'the first screen’s counts what is read'); assert.equal(p.kept.length, 0);
  p.ctx.TIDEY.v = { ...p.tide, units: { 3: '0' } }; assert.equal(p.paint().sums.tide, '$12k in the pool'); assert.equal(p.kept.length, 1);
  p.ctx.TPX.v = { eth: 1000, tac: 1, wst: null }; assert.equal(p.go('plStats()').whole.sf, false, 'a coin with no price yet is a gap');
  const none = pools({ store: { get: () => null } }); assert.equal(none.go('plStats()').full, false, 'what the V1 pools hold is a part of the whole'); none.paint(); assert.equal(none.kept[0].all, 0, 'so that total is not kept');
});
test('the tape shows who took coins out of Starfish, not the fee its leader pays itself in every block', async () => {
  const w = (v) => BigInt(v).toString(16).padStart(64, '0'), exit = (a, n, to) => '0x' + w(a) + w(n) + to.slice(2).padStart(64, '0'), LEADER = '0x841d93ae315e3d9af5fd98c09299ca62148ff65d';
  const blocks = [{ height: 9, time: 100, feeTo: LEADER, deposits: [], exits: [exit(2, 5000, LEADER), exit(1, 2 * 10 ** 8, OUT)] }, { height: 10, time: 200, deposits: ['0x' + w(2) + w(3 * 10 ** 8)], exits: [] }];
  const p = page(['SFT', 'readStarfishTape'], { SF: { state: { height: 10 } }, API: '', within: () => null, twoFig: (v) => String(Number(v) / 1e18), fetch: async () => ({ ok: true, json: async () => ({ blocks }) }) });
  assert.deepEqual(Array.from(await p.go('readStarfishTape()'), (e) => [e.what, e.amt]), [['ETH out of Starfish', '2 ETH'], ['TAC into Starfish', '3 TAC']]);
});

// ── what the relay and its front are asked ──
test('whether Bitcoin’s proof has seen a burn is asked on the private route: the question names the burn’s block', () => {
  const asked = [], p = page(['XOC', 'xoCovered'], { API: 'https://api', within: () => null, xaOf: () => null, __tacitRelayFetch: async (u) => { asked.push(u); return { ok: false }; }, fetch: () => assert.fail('asked in the open') });
  p.go("xoCovered({ stage: 'settled', settle: { ethBlock: 123 } })"); assert.deepEqual(asked, ['https://api/reflection/eth-state/covers?block=123']);
});
