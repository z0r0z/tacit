// The front page's Send card sends what was on it when it was pressed, and nothing else (dapp/front/main.js).
//
//   - a payment that went out and is not confirmed yet is not sent again by Enter
//   - an amount, a recipient or a link that changes while the press is still looking something up stops it
//   - a fee that is not the one shown (a relay's, or Bitcoin's) is shown first; a relay that is down is said, and never turned into a payment from the wallet by the same press
//   - a name that could not be looked up is not a name that has no private address, and a name looked up for one coin is looked up again for another
//   - a private payment whose answer was lost stays on the card, and pressing it again finishes that one, also when it took the whole balance
//
// The card's own functions, cut out of the page, with stand-ins for what they ask of the rest of it.
//
//   node tests/front-send-as-shown.test.mjs
import vm from 'node:vm';
import { lift } from './lib/front-lift.mjs';

let bad = 0;
const ok = (c, what, got) => { console.log(`${c === true ? 'ok  ' : 'FAIL'} ${what}${c === true || got === undefined ? '' : ` (${JSON.stringify(got)})`}`); if (c !== true) bad++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await wait(5); } return false; };
const ALICE = '0x1111111111111111111111111111111111111111', BOB = '0x2222222222222222222222222222222222222222', OUT = '0x3333333333333333333333333333333333333333';
const el = (o = {}) => { const at = {}; return { dataset: {}, disabled: false, value: '', textContent: '', hidden: false, isConnected: true, classList: { add() {}, remove() {}, toggle() {} }, getAttribute: (k) => at[k] ?? null, setAttribute: (k, v) => { at[k] = String(v); }, removeAttribute: (k) => { delete at[k]; }, hasAttribute: (k) => k in at, closest: () => null, replaceWith() {}, dispatchEvent() {}, focus() {}, setSelectionRange() {}, ...o }; };
const SEND = ['busy', 'hxNamed', 'hxTo', 'hxRcptKind', 'HX_PAYS', 'HX_ISA', 'HX_HOME', 'hxHomeOf', 'hxSendAt', 'hxPays', 'hxToHint', 'hxToIs', 'hxPartSay', 'hxSendMiss', 'hxSendBtc', 'hxSendWallet', 'hxSendMe', 'hxChainWalletRoute', 'hxSendWay', 'hxUnits', 'hxPoolNamed', 'hxSsKey', 'hxSendSentKey', 'hxSendSentNow', 'hxSendRun', 'hxPressAt', 'HX_MOVED', 'hxSendMoved', 'hxSendClear'];

// The page around the card. `names` is what is lifted beyond SEND; `over` is what one case gives.
function page(names, over = {}) {
  const els = { '#hx-go': el(), '#hx-amt': el(), '#hx-rcpt': el(), '#hx-rc': el() }, log = [], did = [];
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, Date, Promise, BigInt, Number, String, Object, Error, RegExp, Set, Map, URL, URLSearchParams, AbortSignal, Event: class { constructor(t) { this.type = t; } },
    $: (s) => els[s] || null, $$: () => [], document: { createElement: () => el(), documentElement: el() }, window: {}, location: { hash: '', pathname: '/', search: '' }, history: { replaceState() {} }, sessionStorage: { setItem() {} },
    HX: { tab: 'send', send: 'ether', rcpt: '', amt: '', seq: 0 }, S: { key: { pubHex: 'aa', tacit: 'tacit1me' }, address: '0xabc', wallet: null }, P: {}, DEV: {}, TK: {}, XA: {}, HXM: {}, HXD: {}, HXWB: {}, PB: { at: {} }, PROVE_AT: {}, KH: { at: 0, chains: null, ready: null, p: null }, SWC: {}, PFP: { on: false }, TACP: { on: false }, SPXP: false, CHAIN_ON: true, DEPOSITS_PAUSED: false, PL: [],
    INFLIGHT: {}, deferred: new Set(), HX_WTOK: { ether: null, wtac: '0xtac' }, HX_WDEC: {}, HX_XB_BUILTIN: {}, HX_TABS: [['shield'], ['swap'], ['send'], ['earn']], HX_HEAD: [], HX_MEET: new Set(), HX_BR: {}, E10: 10n ** 10n, SEL: { transfer: 'a9059cbb' }, SCAN: 'https://etherscan.io', MEMPOOL: 'https://mempool.space', SATS_DUST: 546n, ASSET_SEND_SATS: 2000n, scanGate: null, hxRcT: 0, hxRcSeq: 1,
    payDepositsOpen: () => false, signing: false, signStep: null, chainOn: () => true, chainEthOn: () => false, hxChainEth: () => false, knownWallet: () => null, otherWallet: () => null, walletDeclined: () => false, signWords: () => '', walletMoved() {},
    sheetOf: () => '', newRun: () => ({ keys: new Set(), jobs: [], txs: [], go() {} }), endRun() {}, rerender() {}, toast() {}, hxInView() {}, matchMedia: () => ({ matches: true }), paintHx() {}, paintHxQ() {},
    html: (s, ...v) => s.reduce((a, x, i) => a + x + (v[i] ?? ''), ''), say: (e, v) => { if (e) e.textContent = String(v); if (v) log.push(String(v)); }, sayErr: (e, x) => log.push('ERR ' + x.message), errText: (e) => e.message, mount: (e, v) => log.push(String(v)),
    hxIsLp: () => false, hxSendSf: () => false, hxSendShut: () => false, isStealthMeta: (a) => /^st:eth:0x[0-9a-f]+$/i.test(a), hxSendTake() {}, HX_DEVK: {}, hxBtcX: () => null, hxPayP: () => null, hxDev: () => null, hxSendOf: (k) => [k, 'ETH', 'eth', 6], hxSendList: () => [['ether', 'ETH'], ['ctac', 'TAC']], xtAddr: () => null, xtOf: () => null, hxRcptLane: () => null, recipientOf: (x) => x, hxGateSync() {}, hxSub() {}, hxHave() {}, hxRecentAdd() {}, hxTyped() {}, hxWalletBals() {}, hxQuote() {}, hxQuoteSoon() {}, hxSendAfter() {}, hxKeepAmt: (f) => f(), hxHomeRequest: () => true, hxSetTab: (t) => { ctx.HX.tab = t; }, hxPressSay() {}, hxPressErr: (e) => log.push('ERR ' + e.message),
    hxAskAmt: () => log.push('asks for an amount'), hxAskTo: () => log.push('asks for a recipient'), hxHeldOf: () => [10n ** 20n, 18, 'ETH'], your: () => 'your wallet', addrWord: (x) => x, word: (x) => x, short: (x) => x, viewAddr: (x) => String(x).slice(0, 12), addressId: () => 'ID', chainFull: () => '', txLink: (h) => h,
    fmt: (v, d = 18) => String(Number(v) / 10 ** d), plain: (v, d = 8) => String(Number(v) / 10 ** d), parseUnits: (t, d) => BigInt(Math.round(Number(t) * 1e8)) * 10n ** BigInt(d - 8), hxDec: () => 8,
    sendTx: async (x) => { did.push(`${x.to} ${Number(x.value) / 1e18}`); return '0xhash' + did.length; }, waitTx: async () => ({}), ...over });
  vm.runInContext(lift(...SEND, ...names), ctx);
  return { ctx, els, log, did, go: (code) => vm.runInContext(code, ctx), busy: () => els['#hx-go'].getAttribute('aria-busy') === 'true' };
}

{ // five minutes without a confirmation: the page keeps the button shut, and Enter is the same press
  const t = page(['pendingSent', 'txFail', 'hxWalletSend', 'hxSendGo'], { waitTx: async (h) => { throw Object.assign(new Error('Still pending.'), { pending: true, hash: h }); } });
  Object.assign(t.ctx.HX, { rcpt: ALICE, amt: '1' });
  t.go('hxSendGo()'); await until(() => t.did.length && !t.ctx.HX.sending);
  ok(t.did.length === 1 && t.els['#hx-go'].disabled, 'a payment that is still unconfirmed keeps the button shut');
  t.go('hxSendGo()'); await wait(30);
  ok(t.did.length === 1, 'and Enter does not send it again', t.did);
  t.ctx.HX.amt = '2'; t.go('hxSendGo()'); await until(() => t.did.length === 2);
  ok(t.did[1] === `${ALICE} 2`, 'another amount is another payment', t.did);
}

const NAMES = { 'alice.eth': ALICE, 'mallory.eth': BOB };
const named = () => {
  let give; const t = page(['hxSendPin', 'pendingSent', 'txFail', 'hxWalletSend', 'hxSendGo'], { nameAddrM: (raw) => new Promise((r) => { give = () => r({ address: NAMES[raw], name: raw }); }) });
  Object.assign(t.ctx.HX, { rcpt: 'alice.eth', amt: '0.1', rcName: { raw: 'alice.eth', k: 'ether', name: 'alice.eth', address: ALICE } });
  return { ...t, answer: async () => { await until(() => give); give(); await wait(40); } };
};
{ const t = named(); t.go('hxSendGo()'); await t.answer(); ok(t.did.join() === `${ALICE} 0.1`, 'a name that still points where it did is paid', t.did); }
{ const t = named(); t.go('hxSendGo()'); t.ctx.HX.amt = '10'; await t.answer();
  ok(!t.did.length && /changed after you pressed Send, so nothing was sent/.test(t.log.at(-1)), 'an amount typed while the name is looked at again stops the send', t.did); }
{ const t = named(); t.go('hxSendGo()'); Object.assign(t.ctx.HX, { rcpt: 'mallory.eth', rcName: { raw: 'mallory.eth', k: 'ether', name: 'mallory.eth', address: BOB } }); await t.answer();
  ok(!t.did.length && /nothing was sent/.test(t.log.at(-1)), 'so does another recipient', t.did); }

// A payment link opened while signed out waits for the sign-in. The one that comes may be the sign-in of a payment the user filled in themselves.
const LINK = 'tacit1' + 'q'.repeat(90) + 'mallory';
const linked = async (fill, open = false) => {
  const t = page(['hxSendPin', 'pendingSent', 'txFail', 'hxWalletSend', 'hxSendGo', 'chainWantAt', 'chainWantLater', 'chainWantGo', 'hxPreset', 'hxSignIn'], { askKey: () => t.ctx.signs(),
    payDepositsOpen: () => open, nameAddrM: async (raw) => ({ address: BOB, name: raw }), S: { key: null, address: '0xabc', wallet: '0xabc', provider: {} }, devResolve: async () => { await wait(60); return { bp: 'bp1bob' }; } });
  t.ctx.hxChainPayGo = (u, to) => t.did.push(`pays ${Number(u) / 1e8} to ${to}`); t.ctx.hxSendDepositGo = (k, a, to) => t.did.push(`deposits ${a} ${k} for ${to}`);
  t.ctx.signs = async () => { await wait(5); t.ctx.S.key = { pubHex: 'aa', tacit: 'tacit1me' }; setTimeout(() => { if (t.ctx.HX.chainWant) t.go('chainWantGo()'); }, 0); };      // as setKey does
  t.go(`chainWantLater('send:ctac', '5', ${JSON.stringify(LINK)}); HX.rcpt = HX.chainWant.to; hxPreset('send'); HX.chainWant.at = chainWantAt();`);
  await fill(t); return t;
};
{ const t = await linked(async (t) => { Object.assign(t.ctx.HX, { send: 'ether', rcpt: 'bob.eth', amt: '0.01', rcRes: { raw: 'bob.eth', k: 'ether', r: { bp: 'bp1bob', name: 'bob.eth' } } }); t.go('hxSendGo()'); await until(() => t.did.length); await wait(30); }, true);
  ok(t.did.join() === 'deposits 0.01 ether for bob.eth', 'the payment that was filled in goes, not the one of a link opened earlier', t.did); }
{ const t = await linked(async (t) => { Object.assign(t.ctx.HX, { send: 'ether', rcpt: 'bob.eth', amt: '0.01', rcName: { raw: 'bob.eth', k: 'ether', name: 'bob.eth', address: BOB } }); t.go('hxSendGo()'); await until(() => t.did.length); await wait(30); });
  ok(t.did.join() === `${BOB} 0.01` && !t.ctx.S.key, 'with no pool to pay into, the name is paid from the wallet, with no sign-in and still not the link', t.did); }
{ const t = await linked(async (t) => { await t.ctx.signs(); await wait(30); });
  ok(!t.did.length && t.ctx.HX.send === 'ctac' && t.ctx.HX.rcpt === LINK && t.ctx.HX.amt === '5', 'on a card nobody touched, the link’s request is filled in, and waits for a press', [t.did, t.ctx.HX.rcpt, t.ctx.HX.amt]); }

{ // Bitcoin: the amount and the fee of the press
  let quote = async () => ({ fee: 282 }), balances = () => wait(0); const sent = [];
  const t = page(['hxSendBtcGo', 'hxBtcFee', 'hxBtcFeeOf', 'hxSendBtcQuote', 'hxSendSees', 'btcTxLink', 'btcSentSay', 'btcSendErr'], { BTC: { pub: 'aa', got: 3, sats: 50_000_000n, silent: 0n }, BTC_LEFT: new Map(), fmt: (v, d) => String(Number(v) / 10 ** d), parseUnits: (s, d) => BigInt(Math.round(Number(s) * 10 ** d)), sleep: () => wait(0),
    loadBtc: () => balances(), btcRouteM: async (raw) => ({ kind: 'plain', to: raw, address: raw }), withKey: async (fn) => fn({ quoteSatsSend: (to, v) => quote(to, v) }), btcSendNow: async (x) => { sent.push({ v: Number(x.v), to: x.raw, maxFee: x.maxFee }); if (x.maxFee < 200) throw Object.assign(new Error('The Bitcoin fee went up.'), { said: true, feeRose: true }); return { txid: 'd'.repeat(64), resent: false }; } });
  const A = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  Object.assign(t.ctx.HX, { send: 'btc', rcpt: A, amt: '0.001' });
  t.go('hxSendBtcGo("btc", HX.rcpt)'); await until(() => /Press again/.test(t.log.at(-1)));
  ok(!sent.length && /about 282 sats\. Press again to send/.test(t.log.at(-1)), 'Bitcoin: nothing goes before its fee was shown', [sent, t.log.at(-1)]);
  const fee = () => t.go('hxSendBtcQuote()').rc[1];
  ok(JSON.stringify(fee()) === '["Network fee","≈ 282 sats, on top"]', 'the card has a row for it', fee());
  let held; balances = () => new Promise((r) => { held = r; });
  t.go('hxSendBtcGo("btc", HX.rcpt)'); await until(() => held); t.ctx.HX.amt = '0.1'; held(); balances = () => wait(0); await until(() => sent.length);
  ok(sent[0]?.v === 100000 && sent[0].maxFee === 282, 'the send is the amount of the press, held to the fee that was shown', sent);
  await until(() => !t.ctx.HX.sending); Object.assign(t.ctx.HX, { rcpt: A, amt: '0.002' }); quote = async () => { throw new Error('Failed to fetch'); };
  fee(); await wait(20);
  ok(fee()[1] === 'in BTC, on top', 'a fee that could not be read is not said as a figure', fee());
  quote = async () => ({ fee: 301 }); await wait(20); fee(); await until(() => /301/.test(fee()[1]));
  ok(fee()[1] === '≈ 301 sats, on top', 'and it is asked for again, and shown, with no press', fee());
  await until(() => !t.ctx.HX.btcAsk); t.ctx.HX.amt = '0.3'; quote = async () => { throw new Error('insufficient sats'); }; fee(); await until(() => t.ctx.HX.btcFee?.short);
  ok(/Not enough BTC for this and its Bitcoin fee/.test(t.go('hxSendBtcQuote()').line), 'a payment whose fee does not fit says so before the press');
}

{ // a relay's fee, and a relay that is down
  let fee = 75_300_000_000_000n, ready = true; const C = { chainId: 1, keeper: 'https://relay.example/1/relay', explorer: '', slug: 'eth' };
  const t = page(['keeperKey', 'keeperRead', 'keeperDown', 'hxSendSees', 'hxSendDevQuote', 'devOutSend', 'feeAgreed', 'poolOutNow', 'hxSendPoolOutGo'], { DEV: { chain: C, bal: 10n ** 18n, self: false, quote: null, gq: {} }, hxChain: () => C, hxPayP: () => ({ chain: C, slug: 'eth', sym: 'ETH', dec: 18, dp: 7 }), devBal: () => 10n ** 18n, hxDevFee: async () => fee,
    fetch: async () => ({ ok: ready, status: ready ? 200 : 503, json: async () => ({ ready, chains: { 1: ready } }) }), within: () => undefined, payBals: async () => {}, deviceSync: async () => {}, setDeviceChain() {}, payingAccount: async () => '0xME', getDeviceMods: async () => ({ mergePlan: () => [] }), keeperTrouble: () => false, waitRanOut: () => false, txFail: (r, s, e) => t.log.push('FAIL ' + e.message), keeperTx: (h) => h, payFrom: () => '',
    deviceWallet: async () => ({ notes: () => [{ v: 10n ** 18n }], quote: async () => ({ fee }), connect() {}, withdraw: async ({ to, amount, maxFee, via }) => { if (via !== 'self' && fee > maxFee) throw Object.assign(new Error('The relay fee went up'), { feeMoved: fee }); t.did.push(`${via === 'self' ? 'from the wallet' : 'by the relay'} ${Number(amount) / 1e18} to ${to}`); return '0xhash'; } }) });
  const press = async () => { t.ctx.HX.amt = '0.5'; t.go('hxSendPoolOutGo(hxChain(), HX.amt, HX.rcpt)'); await wait(20); await until(() => !t.ctx.HX.sending); };
  Object.assign(t.ctx.HX, { send: 'pp', rcpt: OUT });
  await press();
  ok(!t.did.length && /The relay fee is 0\.0000753 ETH, on top of the amount\. ?.*press again/.test(t.log.at(-1).replace(/<[^>]*>/g, '')), 'pool payment: a fee nobody showed yet is shown, not taken', [t.did, t.log.at(-1)]);
  t.ctx.DEV.quote = null; await press();
  ok(t.did.join() === `by the relay 0.5 to ${OUT}`, 'pressed again, it goes', t.did);
  t.did.length = 0; t.ctx.DEV.quote = null; fee *= 20n; await press();
  ok(!t.did.length && /now 0\.001506 ETH, up from 0\.0000753/.test(t.log.at(-1)), 'a fee twenty times the one shown is not taken', [t.did, t.log.at(-1)]);
  t.did.length = 0; t.ctx.DEV.quote = null; ready = false; t.ctx.KH.at = 0; t.ctx.KH.ready = null; t.ctx.KH.chains = null; await press();
  ok(!t.did.length && /not taking payments right now/.test(t.log.at(-1)), 'a relay that is down: the press that asked for a private payment sends nothing', [t.did, t.log.at(-1)]);
  ok(/your wallet, the address and the amount/.test(JSON.stringify(t.go('hxSendSees()'))), 'and the card says what the chain would see then', t.go('hxSendSees()'));
  await press();
  ok(t.did.join() === `from the wallet 0.5 to ${OUT}`, 'which is what the next press does', t.did);
}

{ // a private payment that went out while its answer was lost, and took the whole balance with it
  const C = { chainId: 1, keeper: '', explorer: '', slug: 'eth' }, LAST = ' This is the payment from your last press: it went out once.';
  let bal = 5n * 10n ** 17n, lost = true;
  const t = page(['hxSendPin', 'keeperKey', 'keeperRead', 'keeperDown', 'devOutSend', 'feeAgreed', 'poolOutNow', 'hxSendPoolOutGo', 'hxSendGo', 'hxAgain', 'hxHaveSend'], { DEV: { chain: C, self: true, quote: null, gq: {} }, hxChain: () => C, hxPayP: () => ({ chain: C, slug: 'eth', sym: 'ETH', dec: 18, dp: 7 }), devBal: () => bal, devBehind: () => false,
    payBals: async () => {}, deviceSync: async () => {}, setDeviceChain() {}, payingAccount: async () => '0xME', keeperTrouble: () => false, waitRanOut: () => false, txFail: (r, s, e) => t.log.push('FAIL ' + e.message), keeperTx: (h) => h, payFrom: () => '', hxHeldOf: () => [bal, 18, 'ETH'], hxSendLabel: () => 'Send', hxSendNone: () => 'nothing to send', hxSendPriv: () => '', hxInUse: () => 0n, hxBtcPending: () => 0n, xtCrossedRead() {},
    getDeviceMods: async () => ({ mergePlan: (n, want) => (n.reduce((a, v) => a + v, 0n) >= want ? [] : null), lastPress: (h) => (h === '0xfirst' ? LAST : '') }),
    deviceWallet: async () => ({ notes: () => (bal ? [{ v: bal }] : []), connect() {}, unanswered: (kind, to, amount) => (!lost && kind === 'withdraw' && to === OUT && amount === 5n * 10n ** 17n ? 'You pressed this before.' : ''),
      withdraw: async ({ to, amount, once }) => { t.did.push(`${Number(amount) / 1e18} to ${to}${once === true ? ', kept' : ''}`); if (!lost) return '0xfirst'; lost = false; bal = 0n; throw Object.assign(new Error('No answer came back. Press again to finish it.'), { said: true, maybeSent: true, again: true }); } }) });
  const go = t.els['#hx-go'], have = () => t.go("hxHaveSend({ hidden: false }, 'aa')"), press = async () => { t.go('hxSendGo()'); await wait(20); await until(() => !t.ctx.HX.sending); have(); };
  Object.assign(t.ctx.HX, { send: 'pp', rcpt: OUT, amt: '0.5' });
  await press();
  ok(t.did.join() === `0.5 to ${OUT}, kept` && /Press again to finish it/.test(t.log.at(-1)), 'a lost answer: the wallet was asked to keep the payment, and the card says to press again', [t.did, t.log.at(-1)]);
  ok(t.ctx.HX.amt === '0.5' && !go.disabled, 'the amount stays, and the button is open with an empty balance', [t.ctx.HX.amt, go.disabled]);
  t.ctx.HX.amt = '0.4'; have(); await press();
  ok(t.did.length === 1 && go.disabled, 'another amount is another payment, which an empty balance holds', t.did);
  t.ctx.HX.amt = '0.5'; have(); await press();
  ok(t.did.length === 2 && t.did[1] === t.did[0] && t.log.some((x) => x.includes(`Withdrawn.${LAST}`)), 'the same press again asks for the same payment, and says it is the one from before', [t.did, t.log.at(-1)]);
  t.ctx.HX.amt = '0.5'; have(); await press();
  ok(t.did.length === 2 && go.disabled, 'once it is known to be out, an empty balance holds the card again', t.did);
}

{ // who a name is: read, unread, and read for another coin
  const shown = []; let resolve, recipient, asked = 0;
  const t = page(['HX_RCTRY', 'hxRcptChain', 'hxRcptCheck'], { setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 1)), tacitLanes: () => ({ chain: {} }), tacitIsMine: () => false, resolveToM: async (...a) => { asked++; return resolve(...a); }, chainRecipient: () => recipient(), nameAddrM: async () => ({ name: 'alice.wei', address: ALICE }), hxRcptChanged() {}, isStealthMeta: () => false, chainStealthExits: () => false, hxPoolRcpt: async () => ({}), hxSendChainAuto: () => false, hxLockAhead() {}, mount: (e, v) => shown.push(String(v)) });
  const look = async () => { shown.length = 0; t.ctx.HX.rcName = t.ctx.HX.rcChain = null; t.go('hxRcptCheck()'); await wait(40); t.go('clearTimeout(hxRcT); hxRcSeq++'); return shown[0]; };
  const tacit = { address: 'tacit1alice', name: 'alice.wei', pubHex: 'bb' };
  Object.assign(t.ctx.HX, { send: 'ctac', rcpt: 'alice.wei' });
  resolve = async () => tacit; recipient = async () => ({});
  ok(/on the Tacit chain/.test(await look()) && !t.ctx.HX.rcName, 'a name with a Tacit address is paid there');
  resolve = async () => { throw Object.assign(new Error('The names could not be read.'), { code: 'rpc' }); };
  ok(/could not be looked up just now/.test(await look()) && !t.ctx.HX.rcName, 'names that cannot be read: the public address is not offered instead', [shown[0], t.ctx.HX.rcName]);
  resolve = async () => tacit; recipient = async () => { throw Object.assign(new Error('could not be read'), { unread: true }); };
  ok(/could not be looked up just now/.test(await look()) && !t.ctx.HX.rcName, 'nor when the chain’s own registry cannot be read', [shown[0], t.ctx.HX.rcName]);
  recipient = async () => { throw new Error('not opened'); };
  ok(/leaves the Tacit chain there as public TAC/.test(await look()) && t.ctx.HX.rcName?.address === ALICE, 'a name that has not opened the chain is offered its public address, said as public', shown[0]);
  t.ctx.HX.rcName = { raw: 'alice.wei', k: 'ctac', name: 'alice.wei', address: ALICE }; t.ctx.HX.send = 'eth'; asked = 0; shown.length = 0;
  t.go('hxRcptCheck()'); await wait(40);
  ok(asked === 1 && t.go('hxRcptKind()') === '' && /tacit1alice/.test(shown.at(-1)), 'with the coin changed to a private one the name is looked up again, and has its private address', [asked, shown.at(-1), t.go('hxRcptKind()')]);
}

console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
