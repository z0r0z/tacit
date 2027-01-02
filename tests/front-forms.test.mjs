// What the front page's forms do when they are typed in and pressed, with the real sheets (dapp/front/sheets.js) in a page:
//   - an edit takes the button out of play until the check of that edit has run: an answer for the older text cannot put it back
//   - Enter presses the button of the field's own form, and nothing in a search field
//   - Max sends everything only while the field still holds what Max filled in
//   - a Bitcoin send is pressed on a fee that is shown, and a payment nobody answered for is said as open, with its transaction
//   - the shown key is never written into a closed sheet, and the copied one is cleared by a press
//
//   node tests/front-forms.test.mjs
import { boot, type, tick } from './lib/front-sheets-dom.mjs';

let bad = 0;
const ok = (c, what) => { console.log(`${c === true ? 'ok  ' : 'FAIL'} ${what}`); if (c !== true) bad++; };
const PUB = '02' + 'ab'.repeat(32), KEY = '0x2222222222222222222222222222222222222222', OUT = '0x1111111111111111111111111111111111111111', WALLET = '0x3333333333333333333333333333333333333333';
const W = (v) => BigInt(v).toString(16).padStart(64, '0');
const text = (el) => el.textContent.trim().replace(/\s+/g, ' ');
const enter = (window, el) => { const ev = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); el.dispatchEvent(ev); return ev; };
const until = async (f, ms = 4000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await tick(10); } return false; };

{ // a withdrawal: the quote of "2" comes back after the field was changed to "0.2"
  const calls = [], waiting = [];
  const note = { value: 300000000n, leaf: '0xaa' };
  const { H: { $ }, render, window } = boot({
    body: '<dialog class="sheet" id="sheet-eth" open><div id="eth-v1"></div><div id="eth-dev" hidden></div></dialog>',
    over: {
      S: { key: { pubHex: PUB, priv: '11'.repeat(32), mode: 'eth', tacit: 'tacit1x' }, acct: { address: KEY }, address: KEY, wallet: null, provider: null },
      V1: { mode: 'out' }, TAB: { eth: 'v1' }, SW: {}, P: { scan: { eth: { id: '0x1', value: 300000000n, notes: [note] } }, coming: 0n }, HX: {}, OBOX: {}, DEV: { chain: { chainId: 1 } }, XA: { teth: {} }, EXIT_AHEAD: {}, XSEG: {}, PGM: { early: {}, tiers: [] },
      needKey: () => true, spendable: () => 300000000n, freeNotes: () => [note], ownNow: () => false, sealOn: () => true, ownAccount: () => false, hxLive: () => null, takeDraft: () => {}, maxAria: () => '', heldLabel: () => '3 tETH', mine: () => 'My wallet', exitKind: () => 'unwrap',
      getUx: async () => ({ quoteOpFee: () => new Promise((r) => waiting.push(() => r(1000n))), quoteUnwrapFee: () => ({ fee: 1000n }) }), recipientOf: (x) => x,
      unwrapNow: async (o) => { calls.push(String(o.x.units)); }, xbOf: () => ({ pub: PUB, notes: [] }), xbHeld: () => null, xoShown: () => false, noteKeep: async () => 0n, LK: { pub: PUB }, lockList: () => [], BR_DONE: [], brJournal: () => [], xoJournal: () => [], loadLocks: async () => {}, loadBridged: async () => {}, scanPrivate: async () => {}, vouchers: async () => ({}), lastSeen: () => null,
    },
  });
  render.eth();
  const go = $('#o-go'), amt = $('#o-amt');
  $('#o-to').value = OUT; type(window, amt, '2');
  await until(() => waiting.length === 1);
  type(window, amt, '0.2');
  waiting.shift()();                                                   // the answer for "2", in the moment before "0.2" is looked at
  await tick(30);
  go.click(); enter(window, amt); await tick(20);
  ok(calls.length === 0, 'withdraw: an answer for the older amount cannot be pressed after an edit');
  await until(() => waiting.length === 1); waiting.shift()(); await until(() => !go.disabled);
  enter(window, amt); await tick(20);
  ok(calls.join() === '20000000', 'and once the edit was looked at, Enter sends what the field holds');
}

{ // the points sheet: a name typed earlier, then Enter somewhere else
  const sent = [];
  const { H: { $ }, render, window } = boot({
    body: '<dialog class="sheet" id="sheet-pts" open><div id="pts-body"></div></dialog>',
    over: {
      S: { key: { pubHex: PUB, priv: '11'.repeat(32), mode: 'eth', tacit: 'tacit1x' }, acct: { address: KEY }, address: KEY, wallet: null, provider: null },
      PTS: { rows: [{ addr: KEY, label: 'Key address', points: 12, rank: 40, owed: 0n, settled: 0n, claimed: 0n, recent: [], read: true, held: 0n, boost: 1 }], key: KEY, view: 'all', board: Array.from({ length: 30 }, (_, i) => ({ address: '0x' + String(i).padStart(40, '0'), points: 30 - i })), day: null, look: null },
      PGM: { startDay: 0, days: 400, early: { max: 2, half: 1 }, tiers: [], rates: {}, windowHours: 24, rateCap: [], weights: [], caps: [], shareCaps: [], budgets: [], engagement: [], totalWei: 1n, dayWei: 1n }, scheduled: () => null, pct: String, PTS_BOARD: 100, PTS2: new Map(), HOLD: { byKey: {} }, HOLD_CONSENT: 'x',
      pointsWho: () => [[KEY, 'Key address']], ptsEnd: () => 9e12, now: () => 1e9, utcDay: () => 1, dayShort: () => '1 Jan', ptsFmt: String, potTac: () => '300', earnRows: () => [], rateStr: String, tacShort: String, listOr: (x) => x.join(),
      loadPoints: async () => {}, loadSeason2: async () => {}, multicall: async () => ['0x' + W(1), '0x' + W(5n * 10n ** 14n), '0x' + W(0), '0x' + W(0)], ethBalance: async () => 10n ** 18n, payer: () => 'tacit', payingAccount: async () => KEY,
      keccak_256: () => new Uint8Array(32), bytesToHex: (u) => Buffer.from(u).toString('hex'), hexToBytes: (h) => Uint8Array.from(Buffer.from(h, 'hex')), hmac: () => new Uint8Array(32), sha256: null, concatBytes: (...a) => Uint8Array.from(a.flatMap((x) => [...x])), walletPriv: () => new Uint8Array(32),
      UNI: {}, addressFor: () => 'tacit1x', ethCall: async () => '0x' + W(0), chainNow: () => 1e9, SEL: { timestamp: '0f28c97d' }, WNS: '0xwns', ZROUTER: '0x' + '5'.repeat(40), ADDR: { multicall: '0xmc' },
      sendTx: async (o) => { sent.push(o.label); return '0x' + '7'.repeat(64); }, waitTx: () => new Promise(() => {}), txFail() {},
      SEASON2: { start: 0, end: 0 }, ETHERSCAN: (a) => 'https://etherscan.io/address/' + a, addrFlat: (a) => a, sharePct: String, ago: () => 'now', ptsDays: () => 90, holdPayTo: () => null, V: null, BTC: {}, WAL: {},
    },
  });
  render.pts();
  type(window, $('#wei-name'), 'alice');
  await until(() => !$('#wei-go').disabled);
  const find = $('#pl-q'); type(window, find, '0x00'); enter(window, find); await tick(20);
  ok(!$('#wei-go').disabled && sent.length === 0, 'points: Enter in the leaderboard’s search does not register the name typed above');
  const look = $('#pl-look'); type(window, look, '0x' + '9'.repeat(40));
  const ev = enter(window, look); await tick(20);
  ok(!ev.defaultPrevented && sent.length === 0, 'Enter in "Look up an address" is left to its own form');
  enter(window, $('#wei-name')); await until(() => sent.length > 0);
  ok(sent.join() === 'Reserve alice.wei', 'Enter in the name field does register it');
}

{ // the wallet sheet: Max, then another tab, then a small amount
  const sent = [];
  const call = async (m) => (m === 'eth_getBalance' ? '0x' + (10n ** 18n).toString(16) : m === 'eth_getBlockByNumber' ? { baseFeePerGas: '0x' + (10n ** 9n).toString(16) } : '0x0');
  const clip = [];
  const { H: { $, keep }, render, window } = boot({
    body: '<dialog class="sheet" id="sheet-wallet" open><h2 id="wallet-h"></h2><button id="ws-back"></button><button id="ws-help"></button><div id="wallet-body"></div></dialog>',
    over: {
      S: { key: { pubHex: PUB, priv: '11'.repeat(32), mode: 'eth', tacit: 'tacit1' + 'q'.repeat(60) }, acct: { address: KEY, priv: '22'.repeat(32) }, wallet: WALLET, provider: {} },
      WAL: { mode: 'add', asset: 'eth', chain: 1, all: null }, T: null, V: null,
      DEVICE_CHAINS: [{ chainId: 1, name: 'Ethereum', explorer: 'https://etherscan.io' }, { chainId: 8453, name: 'Base', explorer: 'https://basescan.org' }],
      OWNNODE: { ownNodeOn: () => false }, payer: () => 'tacit', rpc: call, chainRpc: async () => call, recipientOf: (x) => x.trim(), l2Balances: async () => [], loadBtc: async () => {}, loadPlain: async () => {}, paintWalletBal() {}, evm: { available: () => true },
      plainAddr: () => 'bc1qexample', loadUnified: async () => {}, btcAddressOf: () => 'bc1q', waitTx: async () => ({}), pendingSent: () => false, sendTx: async (o) => { sent.push(o); return '0x' + '9'.repeat(64); },
      withKey: async () => 'bc1qexample', L2BAL: {}, ACT: { items: [] }, elsewhere: () => [], KEEP_READY: {}, toast() {},
    },
  });
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async (t) => { clip.push(t); } }, configurable: true });
  keep($('#sheet-wallet'), render.wallet);
  const tab = (k) => $(`[data-wal="${k}"]`).click();
  const send = async () => { sent.length = 0; $('#ac-to').value = OUT; $('#ac-go').click(); await until(() => sent.length > 0); await tick(20); return sent[0]; };
  tab('out'); $('#ac-max').click(); await tick(20);
  tab('add'); type(window, $('#ac-mv'), '0.1');
  tab('out');
  ok($('#ac-mv').value === '0.1', 'the amount typed under Add ETH is carried to Send out');
  const a = await send();
  ok(a.sweep === false && a.value === 10n ** 17n, 'an earlier Max does not send everything then');
  $('#ac-max').click(); await tick(20);
  const shown = $('#ac-mv').value, c = await send();
  ok(c.sweep === true && Number(c.value) / 1e18 === Number(shown), 'Max and Send sends everything, and passes the amount that was shown');
  $('#ac-max').click(); await tick(20); type(window, $('#ac-mv'), '0.1');
  ok((await send()).sweep === false, 'an edit after Max sends what was typed');
  tab('out'); type(window, $('#ac-mv'), '0.2'); $('#ac-to').value = OUT; sent.length = 0; enter(window, $('#ac-to')); await until(() => sent.length > 0);
  ok(sent[0]?.value === 2n * 10n ** 17n, 'Enter in the address field presses this form’s Send');

  const sheet = $('#sheet-wallet'), copyKey = $('#w-backup'), showKey = $('#w-reveal'), box = $('#w-secret'), twice = (b) => { b.click(); if (/^Press again/.test(b.textContent)) b.click(); };
  twice(showKey); sheet.open = false; await tick(40);
  ok(box.hidden && box.textContent === '', 'the key is not written into a sheet that was closed meanwhile');
  sheet.open = true; twice(showKey); await until(() => !box.hidden);
  ok(box.textContent.includes('11'.repeat(32)), 'in an open one it is shown');
  sheet.dispatchEvent(new window.Event('close'));
  ok(box.hidden && box.textContent === '', 'and taken out again when the sheet closes');
  twice(copyKey); await until(() => clip.length === 1); await tick(40);
  ok(clip[0] === '11'.repeat(32) && copyKey.textContent === 'Clear clipboard', 'a copied key leaves a button that clears it');
  copyKey.click(); await until(() => clip.length === 2); await tick(5);
  ok(clip[1] === '' && copyKey.textContent === 'Copy key', 'one press of which empties the clipboard');
}

{ // the Bitcoin sheet
  const calls = [], toasts = []; let quote = async () => ({ fee: 282 }), sends = async () => ({ txid: 'e'.repeat(64), resent: false });
  const A = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const { H: { $ }, render, window } = boot({
    body: '<dialog class="sheet" id="sheet-btc" open><div id="btc-body"></div></dialog>',
    over: {
      S: { key: { pubHex: PUB, priv: '11'.repeat(32), mode: 'eth', tacit: 'tacit1x' } }, needKey: () => true, toast: (t) => toasts.push(t),
      BTC: { mode: 'send', asset: 'btc', pub: PUB, at: Date.now(), sats: 5000000n, silent: 0n, pending: 0n, held: [], got: 3, err: null }, SWPAY: { pub: null, list: [] }, BTC_TOKENS: {}, TAC_BTC_ID: 'ff', SATS_DUST: 546n, ASSET_SEND_SATS: 3000n, MEMPOOL: 'https://mempool.space', XA: { tac: {} },
      xbOf: () => ({ pub: PUB, notes: [] }), loadBridged: async () => {}, tacTaproot: () => ({ v: 0n, wait: 0n }), loadSwapPayouts: async () => {}, loadBtc: async () => {}, shareKey: () => 'k', takeDraft() {}, hxLive: () => null,
      btcRouteM: async (raw) => ({ kind: 'addr', to: raw, name: null, shown: raw.slice(0, 12) + '…', address: raw }),
      withKey: async (fn) => fn({ quoteSatsSend: (to, v) => quote(to, v), spIndexLastScanned: () => 0 }),
      btcSendNow: async (o) => { calls.push({ sats: String(o.v), maxFee: o.maxFee }); return sends(); },
    },
  });
  render.btc();
  let give; quote = () => new Promise((r) => { give = r; });
  type(window, $('#bt-to'), A); type(window, $('#bt-amt'), '0.0005');
  await until(() => give);
  ok($('#bt-go').disabled, 'Bitcoin: Send waits while the fee is read');
  give({ fee: 282 }); await until(() => !$('#bt-go').disabled);
  ok(/Bitcoin fee≈ 282 sats/.test(text($('#bt-rcpt'))), 'then the fee is shown');
  quote = async () => { throw new Error('Failed to fetch'); };
  type(window, $('#bt-amt'), '0.0006'); await until(() => /not read/.test(text($('#bt-rcpt'))));
  ok($('#bt-go').disabled, 'a fee that could not be read keeps Send shut');
  quote = async () => ({ fee: 300 });
  $('#bt-fee button').click(); await until(() => !$('#bt-go').disabled);
  const open = Object.assign(new Error('Bitcoin did not answer, so this payment may or may not have gone out.'), { said: true, unsure: true, txid: 'd'.repeat(64) });
  sends = async () => { throw open; };
  $('#bt-go').click(); await until(() => calls.length === 1); await tick(20);
  ok(calls[0].sats === '60000' && calls[0].maxFee === 300, 'try again reads it, and the send is held to the fee that is shown');
  ok(/may or may not/.test(text($('#btc-status'))) && $('#btc-status a')?.href.endsWith('/tx/' + 'd'.repeat(64)), 'a payment nobody answered for is said as open, with its transaction');
  ok($('#bt-amt').value === '0.0006' && !$('#bt-go').disabled, 'and stays in the form, to press again');
  sends = async () => ({ txid: 'd'.repeat(64), resent: true });
  toasts.length = 0; $('#bt-go').click(); await until(() => calls.length === 2); await tick(40);
  ok(/Sent\. This is the payment from your last press/.test(text($('#btc-status'))) && !toasts.length, 'pressed again, it is said to be that payment');
  render.btc();
  type(window, $('#bt-to'), `BITCOIN:${A.toUpperCase()}?AMOUNT=0.001`); await until(() => $('#bt-amt').value === '0.001');
  ok($('#bt-amt').value === '0.001' && $('#bt-to').value === A.toUpperCase(), 'a payment link in capitals fills in its amount too');
}

console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
