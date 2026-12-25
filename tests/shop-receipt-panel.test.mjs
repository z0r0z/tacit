// Exercise the actual panel and dialog renderers without a wallet or a network.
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

function panel(send = async () => { throw Error('down'); }) {
  const { document } = new JSDOM(source('index.html').match(/<details id="shop-recovery"[\s\S]*?<\/details>/)[0]).window;
  const root = document.querySelector('details'), file = root.querySelector('input');
  const C = { pick: 'a', busy: 'a', list: [{ id: 'a', listing: {} }], cmp: {}, to: '' };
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
    document, root, C, route, shopReceipt, openShopReceipt, checkShopReceipt, amountText, keccak: async () => hash,
    renderModal() {}, esc: String, full: String, TAC_MARK: '', SHIELD_SM: '', SHIELD: '', PATH: '', cardName: () => 'card',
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
