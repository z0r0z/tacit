// Exercise the actual panel and dialog renderers without a wallet or a network.
import { makeConfidentialRelay } from '../dapp/confidential-relay.js';
import * as cards from '../dapp/shop/cards.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { keccak_256 as hash } from '@noble/hashes/sha3';
import { rpcFetch } from '../dapp/private-route.js';
import { BOARDS, privateOrder, boxAddress, shopReceipt, openShopReceipt, checkShopReceipt, amountText } from '../dapp/shop/cards.js';

const source = name => readFileSync(new URL('../dapp/shop/' + name, import.meta.url), 'utf8');
const app = source('cards-app.js');
function section(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  return app.slice(start, end);
}
const shop = BOARDS[0].shop;
function sample(eth) {
  const order = privateOrder({ id: '0x' + '12'.repeat(32), recipient: '0x' + '34'.repeat(20), eth, price: 10n ** 18n, now: 1800000000 });
  const box = boxAddress(shop, order, hash);
  return { order, box, text: shopReceipt(shop, order, box) };
}

function panel(send = async () => { throw Error('down'); }, priv = { forgetPaymentDetails() {}, paymentWarning: () => "" }) {
  const { document } = new JSDOM(source('index.html').match(/<details id="shop-recovery"[\s\S]*?<\/details>/)[0]).window;
  const root = document.querySelector('details'), file = root.querySelector('input');
  const C = { sf: [], pick: 'a', busy: 'a', list: [{ id: 'a', listing: {} }], cmp: {}, to: '' };
  const calls = { direct: 0, sealed: 0 };
  const route = { walletRpcFetch(chain, opts) {
    assert.equal(chain, 1);
    return rpcFetch('https://gateway.invalid', { ...opts,
      send: async (...args) => { calls.sealed++; return send(...args); },
      fetchImpl: async () => { calls.direct++; throw Error('direct'); },
    });
  } };
  const script = section('  const STEPS =', '  // The address is looked at') +
    section('  function receiptPanel(', '  const receipts = receiptPanel').replace(/await import\('\/private-route.js[^']*'\)/, 'route') +
    section('  function chainPanel()', '  async function buy(id, eth)') +
    'const receipts = receiptPanel(root); ({ receipts, buyPanel, chainPanel })';
  const ui = runInNewContext(script, {
    priv, render() {}, document, root, C, route, shopReceipt, openShopReceipt, checkShopReceipt, amountText, keccak: async () => hash,
    buyEarns: () => 0, renderModal() {}, esc: String, full: String, TAC_MARK: '', SHIELD_SM: '', SHIELD: '', PATH: '', cardName: () => 'card',
    sideNow: () => 'private', wayNow: () => 'private', waysHere: () => [['private', 'ETH', '']], panelWords: () => ({}),
  });
  return { ...ui, C, calls, root, check: root.querySelector('[data-check]'), result: root.querySelector('[data-result]'),
    select(text) {
      Object.defineProperty(file, 'files', { configurable: true, value: [{ size: text.length, text: async () => text }] });
      return file.onchange();
    } };
}

test('a tETH retry and redraw reuse one panel download, with a button only during the current proof', () => {
  const { receipts, root, buyPanel, C } = panel(), { order, box } = sample(true);
  for (let i = 0; i < 2; i++) {
    assert.doesNotMatch(buyPanel(), /data-proof-receipt/);
    receipts.capture()(shop, order, box);
    for (const step of [1, 2]) {
      C.step = step;
      assert.equal(buyPanel().match(/data-proof-receipt/g)?.length, 1);
    }
    assert.equal(root.querySelectorAll('[data-downloads] button').length, 1);
    receipts.endProof();
  }
  assert.doesNotMatch(buyPanel(), /data-proof-receipt/);
});

test('account reset removes the TAC save prompt and invalidates earlier captures', () => {
  const { receipts, chainPanel, C, root } = panel(), { order, box } = sample(false);
  C.chain = { state: 'waiting', box, price: order.pay, to: order.recipient, name: 'card', link: 'link' };
  const capture = receipts.capture();
  capture(shop, order, box);
  assert.match(chainPanel(), /data-savereceipt/);
  receipts.clear();
  capture(shop, order, box);
  assert.doesNotMatch(chainPanel(), /data-savereceipt|Save order receipt/);
  assert.match(chainPanel(), /no longer has a receipt/);
  assert.equal(root.querySelector('[data-downloads]').childElementCount, 0);
});

test('import is local and a failed private lookup never falls back to a direct node', async () => {
  const f = panel();
  await f.select(sample(true).text);
  assert.deepEqual(f.calls, { sealed: 0, direct: 0 });
  await f.check.onclick();
  assert.deepEqual(f.calls, { sealed: 1, direct: 0 });
  assert.match(f.result.textContent, /Status unknown/);
});

test('forgetting or replacing a receipt during a lookup suppresses the late result and further reads', async () => {
  for (const forget of [false, true]) {
    let release;
    const f = panel(() => new Promise(resolve => { release = resolve; }));
    await f.select(sample(true).text);
    const pending = f.check.onclick();
    if (forget) f.root.querySelector('[data-clear]').click();
    else await f.select(sample(false).text);
    release(Response.json({ jsonrpc: '2.0', id: 1, result: '0x2000000' }));
    await pending;
    assert.equal(f.check.disabled, forget);
    assert.equal(f.result.textContent, '');
    assert.deepEqual(f.calls, { sealed: 1, direct: 0 });
  }
});

// Bind the real page handlers to a panel. Drive wallet events rather than calling clear/endProof directly.
function checkout() {
  const f = panel(), { C, receipts } = f;
  const W = { account: 'alice' };
  const noop = () => {};
  C.busy = null; C.to = 'recipient'; C.tab = 'cards';
  let change;
  const priv = { paymentWarning: () => '' };
  const handlers = runInNewContext(
    section('  function purchaseBanner()', '  async function buy(id, eth)') +
    section('  C.account = W.account', '  setInterval(() => { if (C.tab') +
    '({ buyOnChain, buyPrivately, buyFromStarfish, sfSwitch })', {
      C, W, receipts, priv, readBids: noop, buyEarns: () => 0, cheer: noop, modal: { replaceChildren: noop }, conn: { wallet: { onChange(cb) { change = cb; } } },
      render: noop, renderMine: noop, readShelf: noop, scanMine: noop, setTimeout: noop,
      shopFor: () => shop, cardName: () => 'card', isAddress: () => false, pressed: id => { C.noteAt = id; },
      esc: String, say: message => { C.note = message; }, TAC: '',
    });
  return { ...f, ...handlers, priv, switchTo(account) { W.account = account; change(); } };
}

test('switching accounts drops a displayed TAC order, its payment address and receipt', async () => {
  const f = checkout(), { order, box } = sample(false);
  let stopped, notify;
  f.priv.prepareChain = async ({ onOrder }) => {
    onOrder(shop, order, box);
    return { box, recipient: order.recipient, watch(cb, stop) { notify = cb; stopped = stop; return new Promise(() => {}); } };
  };
  await f.buyOnChain('a');
  f.switchTo('ALICE');
  assert.equal(f.C.chain.box, box);
  assert.ok(f.receipts.has(box));
  f.switchTo('bob');
  assert.equal(f.C.chain, null);
  assert.ok(stopped());
  assert.equal(f.receipts.has(box), false);
  notify('arrived');
  assert.equal(f.C.done, null);
});

test('a late order cannot restore a panel or receipt after switching away and back', async () => {
  for (const eth of [false, true]) {
    const f = checkout(), { order, box } = sample(eth);
    let finish;
    f.priv.prepareChain = f.priv.buy = ({ onOrder, say }) => new Promise(resolve => {
      finish = () => { say('old'); onOrder(shop, order, box); resolve({ box, recipient: order.recipient }); };
    });
    const waiting = eth ? f.buyPrivately('a') : f.buyOnChain('a');
    f.switchTo(null); f.switchTo('alice'); finish();
    await waiting;
    assert.equal(f.C.note, '');
    assert.equal(f.C.done, null);
    assert.equal(f.C.chain, null);
    assert.equal(f.receipts.has(box), false);
  }
});

test('a real buy handler retires the proof button on failure but keeps the receipt', async () => {
  const f = checkout(), { order, box } = sample(true);
  f.priv.buy = async ({ onOrder }) => {
    onOrder(shop, order, box);
    assert.match(f.receipts.proofButton(), /Save private receipt/);
    throw Error('proof refused');
  };
  await f.buyPrivately('a');
  assert.equal(f.C.note, 'proof refused');
  assert.equal(f.receipts.proofButton(), '');
  assert.ok(f.receipts.has(box));
});

// Exercise the actual order POST → receipt → payment sequence with a synthetic pool.
function privateCheckout(failure) {
  const { order, box } = sample(true);
  const calls = [];
  const src = source('cards-private.js');
  const code = src.slice(src.indexOf('const API ='));
  const make = runInNewContext(code.replace('export const ENDED', 'const ENDED').replace('export function makePrivateBuy', 'function makePrivateBuy') + '\nmakePrivateBuy',
    { ...cards, probeOrder: () => order });
  const ux = {
    balance: async () => ({ byAsset: { [cards.TETH_ID]: { notes: [{ value: 10n ** 20n }] } } }),
    quoteOpFee: async () => 1n, quoteUnwrapFee: () => ({ fee: 1n }),
    async sendUnwrap() { calls.push('pay'); if (typeof failure === 'function') return failure(); throw failure; },
  };
  const priv = make({
    conn: { W: {} }, esc: String, now: () => 1800000000,
    loadHash: async () => ({ keccak_256: hash }), loadUx: async () => ({ getUx: async () => ux }),
    loadKey: async () => ({ makeKeySession: () => ({ unlocked: true, priv: () => null }) }),
    loadRoute: async () => ({
      walletRpcFetch: () => async () => Response.json({ result: '0x' + (calls.includes('pay') ? order.recipient : box).slice(2).padStart(64, '0') }),
      apiFetch: () => async () => { calls.push('post'); return Response.json({ ok: true }); },
    }),
  });
  const x = { id: order.listing, sig: '0x', listing: {
    collection: '0x' + '11'.repeat(20), seller: '0x' + '22'.repeat(20), payTo: '0x' + '33'.repeat(20),
    priceEth: order.pay, priceTac: 0n, nonce: 1n, tokenId: 1n, expiry: order.deadline,
    ethCommit: cards.ZERO32, tacCommit: cards.ZERO32,
  } };
  const buy = (extra = {}) => priv.buy({ x, shop, to: order.recipient, say() {},
    onOrder(s, o, b) { calls.push(shopReceipt(s, o, b)); }, ...extra });
  return { priv, calls, buy, x };
}

test('tETH captures a usable receipt before payment and refuses repeats after an uncertain relay result', async () => {
  for (const reason of ['settle timed out (box offline or backlogged)', 'status polling for job 1 failed', 'relay lost the job']) {
    const { buy, priv, calls, x } = privateCheckout(Error(reason));
    await assert.rejects(buy(), /may still settle.*Do not pay again.*receipt/);
    assert.equal(openShopReceipt(calls[1], hash).order.listing, x.id);
    assert.ok(priv.paymentWarning(x.id));
    assert.ok(priv.used.includes(sample(true).order.recipient));
    assert.equal(priv.paymentWarning('other listing'), '');
    await assert.rejects(buy(), /Do not pay again/);
    assert.deepEqual(calls, ['post', calls[1], 'pay']);
  }
});

test('a definite proof refusal stays retryable and a switch before submission stops payment', async () => {
  const { buy, priv, calls, x } = privateCheckout(Error('proof refused'));
  await assert.rejects(buy(), /proof refused/);
  assert.equal(priv.paymentWarning(x.id), '');
  let valid = true;
  await assert.rejects(buy({ current: () => valid, onOrder() { valid = false; } }), /Account changed/);
  assert.equal(calls.filter(c => c === 'pay').length, 1);
});

test('real relay failures retain broadcast uncertainty and settled memo warnings', async () => {
  const txHash = '0x' + 'ab'.repeat(32);
  for (const [status, warning] of [
    [{ status: 'failed', error: 'broadcast and possibly still pending: ' + txHash }, /may still settle/],
    [{ status: 'failed', error: 'stale root', broadcastHashes: [txHash] }, /may still settle/],
    [{ status: 'settled', txHash }, /settled.*memos differ.*opening/],
    [{ status: 'failed', error: 'stale root', broadcastHashes: [] }, null],
  ]) {
    const relay = makeConfidentialRelay({ base: 'https://test.invalid', fetchImpl: async () => Response.json(status),
      checkEmittedMemos: async () => ({ ok: false, mismatched: [{ index: 0 }] }) });
    const { buy, priv, calls, x } = privateCheckout(async () => {
      const result = await relay.waitForSettle('job');
      await relay.verifyEmittedMemos(result, ['leaf'], ['memo']);
    });
    await assert.rejects(buy(), warning || /stale root/);
    assert.equal(!!priv.paymentWarning(x.id), !!warning);
    if (status.status === 'settled') {
      assert.ok(priv.paymentWarning(x.id).includes(txHash));
      priv.forgetPaymentDetails();
      assert.ok(!priv.paymentWarning(x.id).includes(txHash));
    }
    await assert.rejects(buy({ to: '0x' + '77'.repeat(20) }), warning ? /Do not pay again/ : /stale root/);
    assert.equal(calls.filter(c => c === 'pay').length, warning ? 1 : 2);
  }
});

test('settlement across an account switch blocks a second recipient without revealing the first', async () => {
  let current = true;
  const { buy, priv, calls, x } = privateCheckout(() => { current = false; });
  const result = await buy({ current: () => current });
  assert.equal(await result.arrived, true);
  assert.equal(current, false);
  assert.match(priv.paymentWarning(x.id), /settled.*Do not pay again/);
  assert.ok(!priv.paymentWarning(x.id).includes(result.recipient));
  await assert.rejects(buy({ to: '0x' + '77'.repeat(20) }), /Do not pay again/);
  assert.equal(calls.filter(c => c === 'pay').length, 1);
});

test('a throwing memo verifier preserves settlement and never renders an untrusted hash', async () => {
  for (const txHash of ['0x' + '12'.repeat(32), '<bad>']) {
    const relay = makeConfidentialRelay({ base: '', checkEmittedMemos() { throw Error('decode'); } });
    const { buy, calls } = privateCheckout(() => relay.verifyEmittedMemos({ status: 'settled', txHash }, ['leaf'], ['memo']));
    await assert.rejects(buy(), e => {
      assert.match(e.message, /settled.*could not be verified.*opening/);
      assert.equal(e.message.includes(txHash), txHash !== '<bad>');
      return true;
    });
    await assert.rejects(buy(), /Do not pay again/);
    assert.equal(calls.filter(c => c === 'pay').length, 1);
  }
});

test('a blocked listing replaces payment controls and rejects public form and all private handlers', async () => {
  const f = checkout();
  const noop = () => '';
  let submit, presses = 0;
  f.priv.paymentWarning = () => 'blocked';
  const view = runInNewContext(section('  function viewListing(x)', '  // A card nobody') +
    section("  modal.addEventListener('submit'", '  // ── a private buy:') + 'viewListing', {
      C: f.C, W: {}, priv: f.priv, modal: { addEventListener(_, fn) { submit = fn; } },
      sfLines: noop, sfOf: () => [], sameAddress: () => false, esc: String, headHtml: noop, stepHtml: noop, keyOf: noop,
      floorPlace: noop, addrLink: noop, untilText: noop, lastLine: noop, offersHtml: noop,
      historyHtml: noop, linksHtml: noop, aboutHtml: noop, wayNow: () => 'eth', buy() { presses++; },
    });
  assert.match(view(f.C.list[0]), /role="status">blocked/);
  submit({ preventDefault() {}, target: { id: 'payform' } });
  assert.equal(presses, 0);
  for (const handler of [f.buyPrivately, f.buyOnChain, f.buyFromStarfish]) {
    let reads = 0;
    f.priv.paymentWarning = () => { reads++; return 'blocked'; };
    Object.defineProperty(f.C, 'to', { configurable: true, get() { throw Error('blocked before address read'); } });
    await handler('a');
    assert.equal(reads, 1);
  }
});

test('only explicit acknowledgement of a full refund for this settled box releases the listing', async () => {
  const { buy, priv, calls, x } = privateCheckout(() => {});
  const paid = await buy();
  await paid.arrived;
  const receipt = openShopReceipt(calls[1], hash);
  assert.equal(priv.acknowledgeRefund({ ...receipt, box: 'other' }), null);
  const f = panel(async (_, init) => {
    const { method, params } = JSON.parse(init.body);
    const block = '0x2000000';
    let result = '0x0';
    if (method === 'eth_blockNumber') result = block;
    if (method === 'eth_getBlockByNumber') result = { number: block, timestamp: '0xffffffff' };
    if (method === 'eth_getLogs') {
      const { address, topics } = params[0];
      result = topics[1] === receipt.key ? [{ address, topics, blockNumber: block,
        data: '0x' + receipt.order.pay.toString(16).padStart(64, '0') + '0'.repeat(128) }] : [];
    }
    return Response.json({ jsonrpc: '2.0', id: 1, result });
  }, priv);
  f.C.busy = null;
  await f.select(calls[1]);
  await f.check.onclick();
  assert.match(f.result.textContent, /verified the full refund/);
  assert.ok(priv.paymentWarning(x.id));
  const stale = f.result.querySelector('button');
  await f.check.onclick();
  stale.click();
  assert.ok(priv.paymentWarning(x.id));
  f.result.querySelector('button').click();
  assert.equal(priv.paymentWarning(x.id), '');
  assert.equal(calls.filter(c => c === 'pay').length, 1);
});

test('Starfish can still report a failed buy after switching the page account', async () => {
  const f = checkout();
  f.priv.buyStarfish = async () => {
    f.switchTo('bob');
    throw Object.assign(new Error('alice holds 0 TAC'), { html: true, shortBalance: true });
  };
  await f.buyFromStarfish('a');
  assert.equal(f.C.noteAt, 'a');
  assert.match(f.C.note, /not enough Starfish TAC/i);
  assert.doesNotMatch(f.C.note, /alice|holds 0/);
  assert.equal(f.C.to, '');
});

test('the Starfish switch instruction survives a switch, unrelated notes do not', async () => {
  const f = checkout();
  f.priv.anotherStarfish = async () => {};
  f.C.noteAt = 'a';
  await f.sfSwitch();
  f.switchTo('bob');
  assert.equal(f.C.noteAt, 'a');
  assert.match(f.C.note, /press Pay again/);
  f.C.note = 'private detail';
  f.switchTo('charlie');
  assert.equal(f.C.noteAt, null);
  assert.equal(f.C.note, '');
});
