import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Run the actual UI callbacks without loading a wallet, a browser or a chain.
const src = readFileSync(new URL('../dapp/shop/cards-app.js', import.meta.url), 'utf8');
const start = src.indexOf('  function purchaseBanner(');
const end = src.indexOf('  async function buy(id, eth)', start);
assert.ok(start >= 0 && end > start);

function fixture() {
  const C = { sf: [], list: [{ id: 'a', listing: { priceTac: 30n } }], to: 'recipient' };
  let notify, finish;
  const result = new Promise(resolve => { finish = resolve; });
  const priv = {
    paymentWarning: () => '',
    buy: async () => ({ recipient: C.to, arrived: result }),
    prepareChain: async () => ({
      recipient: C.to, box: 'box', link: 'wallet-link',
      watch(fn) { notify = fn; return result; },
    }),
  };
  const noop = () => {};
  const app = runInNewContext(src.slice(start, end) + '\n({ purchaseBanner, chainPanel, buyPrivately, buyOnChain })', {
    C, priv, receipts: { capture: noop, endProof: noop, has: () => true }, esc: String, full: String, cardName: () => 'Card', txLink: () => '', TAC: '', TAC_MARK: '',
    pressed: noop, isAddress: () => false, render: noop, renderMine: noop, readShelf: noop, buyEarns: () => 0, cheer: noop,
    shopFor: noop, setTimeout: noop, say(message) { assert.equal(message, ''); },
  });
  return { ...app, C, notify: state => notify(state), async finish(value) { finish(value); await result; } };
}

test('tETH needs confirmed delivery before showing Yours', async () => {
  for (const confirmed of [false, true]) {
    const f = fixture();
    await f.buyPrivately('a');
    assert.match(f.purchaseBanner(), /Waiting to confirm delivery/);
    await f.finish(confirmed);
    const html = f.purchaseBanner();
    assert.match(html, confirmed ? /Yours: Card/ : /Delivery unconfirmed/);
    if (!confirmed) assert.doesNotMatch(html, /Yours:|It went to/);
  }
});

test('TAC expiry never infers nonpayment or promises a refund', async () => {
  for (const paid of [false, true]) {
    const f = fixture();
    await f.buyOnChain('a');
    assert.match(f.chainPanel(), /wallet-link/);
    assert.match(f.chainPanel(), /does not cancel/);
    if (paid) {
      f.notify('landed');
      f.notify('waiting');
      assert.match(f.chainPanel(), /landed on Ethereum/);
      assert.doesNotMatch(f.chainPanel(), /wallet-link|data-copybox|Send exactly/);
    }
    await f.finish('expired');
    const html = f.chainPanel();
    assert.match(html, paid ? /landed on Ethereum/ : /could not confirm payment/);
    assert.match(html, /order expired.*Neither delivery nor a refund has been confirmed/);
    assert.doesNotMatch(html, /wallet-link|data-copybox|Send exactly|nothing was taken|pays it back/);
  }
});

test('TAC delivery replaces the instructions and late callbacks cannot replace another order', async () => {
  const f = fixture();
  await f.buyOnChain('a');
  f.notify('arrived');
  assert.equal(f.C.chain, null);
  assert.match(f.purchaseBanner(), /Yours: Card.*Tacit chain TAC/);
  const other = f.C.chain = { state: 'waiting' };
  f.notify('landed');
  await f.finish('expired');
  assert.deepEqual(other, { state: 'waiting' });
});

test('Starfish tracking stays visible alone and alongside a separate pending tETH purchase', async () => {
  const f = fixture();
  f.C.sf.push({ state: 'waiting', record: { sent: true, name: 'Other', to: 'buyer' } });
  assert.match(f.purchaseBanner(), /Paying for Other.*Starfish TAC/);
  await f.buyPrivately('a');
  assert.equal(f.C.stepWay, 'private');
  assert.match(f.purchaseBanner(), /Waiting to confirm delivery.*Paying for Other/s);
  await f.finish(true);
  assert.match(f.purchaseBanner(), /Yours: Card.*Paying for Other/s);
});
