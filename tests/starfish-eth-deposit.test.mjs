// ETH-funded beta deposits, offline. Use the shipped WASM asset terms and the
// wallet's deposit path. Stand in for proving, Ethereum, the leader and signing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import { initSync } from '../dapp/starfish/wallet/tacit_wallet_v2.js';

register('data:text/javascript,' + encodeURIComponent(`
  const root = ${JSON.stringify(new URL('../dapp/', import.meta.url).href)};
  export function resolve(spec, context, next) {
    return next(spec.startsWith('/starfish/wallet/') ? root + spec.slice(1) : spec, context);
  }
`));
initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { __test: wallet } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const word = n => BigInt(n).toString(16).padStart(64, '0');
const arg = (data, i) => BigInt('0x' + data.slice(10 + i * 64, 74 + i * 64));
const owner = '0x' + '11'.repeat(20), swapZap = '0x' + '22'.repeat(20), swapZapTac = '0x' + '33'.repeat(20);
const price = 10n ** 16n, unit = 10n ** 10n, want = 100_000_000n, fee = 10_000n;
const pool = 500_000_000n, id = 'cd'.repeat(32);

// Exact-output routes from TacitV2SwapZap.t.sol. The last V2 word
// distinguishes Sushi from Uniswap even when both quote the same price.
function quote(asset, amount, max, sushi = false) {
  const route = asset === 4 ? 'c391b381' + word(swapZap) + word(amount)
    : '6e0a4f98' + [swapZap, 1, 0, asset, amount, 0, sushi ? (1n << 256n) - 1n : 2_000_000_000].map(word).join('');
  const encoded = word(route.length / 2) + route.padEnd(Math.ceil(route.length / 64) * 64, '0');
  return { encoded, result: '0x' + [0, 0, 0, 0, 224, 0, max].map(word).join('') + encoded };
}

function setup(asset, { after = price, room = pool, disagree = false, loseSecond = false, cancel = false, switched = false } = {}) {
  const events = [], sent = [], quotes = [], storage = new Map();
  const info = { events, sent, quotes };
  globalThis.localStorage = {
    getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
  };
  globalThis.__tacitV2 = { routeFetch: async (url, opts) => {
    const path = new URL(url).pathname;
    const ok = body => ({ ok: true, status: 200, json: async () => body });
    if (path.endsWith('/fee')) return ok({ assets: [{ asset, depositFee: String(fee) }] });
    if (path.endsWith('/state')) return ok({ height: 1 });
    if (path.endsWith('/spend') && opts.method === 'POST') { events.push('post'); return ok({ id, status: 'queued' }); }
    if (path.endsWith('/receipt/' + id)) return ok({ id, status: 'landed', height: 2 });
    throw new Error('unexpected request ' + path);
  } };
  wallet.configure({
    owner, chainId: 1, contracts: { swapZap, swapZapTac },
    read: async (_, data) => {
      assert.equal(data.slice(2, 10), '6cc6a48c');
      return '0x' + word(pool + room);
    },
    readEach: async (to, data) => {
      const sel = data.slice(2, 10);
      const pair = x => [x, x, null];
      if (sel === 'b5217bb4') return pair('0x' + word(pool) + word(pool));
      // tac() points to switchedTac() only after the token switch.
      const token = { '60a0d00d': switched ? 6 : 2, e6fa71d8: 6, e0bab4c4: 3, d9fb643a: 4, '34ec6c91': 5 }[sel];
      if (token) return pair('0x' + word(token));
      if (loseSecond && info.proof) return [null, null, null];
      const max = info.proof ? after : price;
      if (sel === '9b5be290') {
        assert.equal(to, swapZapTac);
        const split = arg(data, 1);
        if (split === 5000n) quotes.push(arg(data, 0));
        const cost = '0x' + word(split === 5000n ? max : max * 2n);
        return disagree ? [cost, null, null] : pair(cost);
      }
      assert.equal(sel, 'e7798987');
      assert.equal(arg(data, 0), BigInt(swapZap));
      assert.equal(arg(data, 3), BigInt(asset));
      const amount = arg(data, 4);
      quotes.push(amount);
      const q = quote(asset, amount, max);
      info.route = q.encoded;
      return disagree ? [q.result, quote(asset, amount, max, true).result, null] : pair(q.result);
    },
    sendTx: async tx => { events.push('send'); sent.push(tx); return '0x' + 'ee'.repeat(32); },
  });
  const signer = {
    shortAddress: () => 'tacit2:' + 'ab'.repeat(32), counters: () => [1n, 0],
    deposit(terms, shares, amount, paid, refund) {
      events.push('prove');
      info.proof = { amount, shares, paid, net: terms.paidOut(shares - paid), refund };
      return { depositAmount: () => amount, depositShares: () => shares,
        body: () => new Uint8Array(32).fill(7), payload: () => new Uint8Array(200).fill(1) };
    },
  };
  info.run = () => wallet.deposit(signer, asset, want, { kind: 'eth-swap',
    confirm: review => { events.push('confirm'); info.review = review; return !cancel; },
  });
  return info;
}

for (const [asset, symbol] of [[2, 'TAC'], [3, 'DAI'], [4, 'wstETH']]) {
  test('ETH buys the requested private ' + symbol + ' plus fees within the approved maximum', async () => {
    const f = setup(asset, { after: price * 101n / 100n });
    const result = await f.run();
    assert.deepEqual(f.events, ['confirm', 'prove', 'post', 'send']);
    const { amount, shares, paid, net, refund } = f.proof;
    assert.equal('0x' + Buffer.from(refund).toString('hex'), owner);
    assert.equal(paid, fee);
    assert.ok(amount > want && net >= want && net - want <= 1n);
    assert.deepEqual(f.quotes, [amount * unit, amount * unit]);
    assert.equal(result.receipt.status, 'landed');
    const [tx] = f.sent;
    const tac = asset === 2;
    assert.equal(tx.to, tac ? swapZapTac : swapZap);
    // Both allow a 1% rise. TAC also adds 0.3% slippage to its raw cost.
    assert.equal(tx.value, tac ? 10130300000000000n : 10100000000000000n);
    // The confirmation rounds the maximum up to six decimal places.
    assert.ok(f.review.note.includes('You pay at most ' + (tac ? '0.010131' : '0.0101') + ' ETH'));
    assert.equal(tx.data.slice(0, 10), '0xe6d51f19');
    assert.deepEqual([0, 1, 2, 3, 4].map(i => arg(tx.data, i)),
      [BigInt(asset), shares, amount, BigInt('0x' + '07'.repeat(32)), BigInt(owner)]);
    assert.equal(arg(tx.data, 6), 224n);
    assert.equal(tx.data.slice(10 + 7 * 64), tac ? word(32) + word(5000) : f.route);
  });
  test(symbol + ' price above the confirmed ceiling stops before posting or signing', async () => {
    const f = setup(asset, { after: price * 101n / 100n + 1n });
    await assert.rejects(f.run(), /ETH price moved/);
    assert.deepEqual(f.events, ['confirm', 'prove']);
  });
}

test('switched TAC refuses ETH funding before quoting or proving', async () => {
  const f = setup(2, { switched: true });
  await assert.rejects(f.run(), /Paying with ETH is not available for TAC.*Nothing was sent\. Pay with TAC/);
  assert.deepEqual(f.quotes, []);
  assert.deepEqual(f.events, []);
});

test('a cheaper second quote reduces the ETH sent', async () => {
  const f = setup(3, { after: price / 2n });
  await f.run();
  assert.equal(f.sent[0].value, price / 2n);
});

test('lost quotes after proving stop the deposit before posting', async () => {
  const f = setup(4, { loseSecond: true });
  await assert.rejects(f.run(), /no ETH price/);
  assert.deepEqual(f.events, ['confirm', 'prove']);
});

test('the requested DAI fits but buying the fee too would exceed the cap', async () => {
  const f = setup(3, { room: want });
  await assert.rejects(f.run(), /over the live DAI cap/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.quotes, []);
});

test('cancelling an ETH quote stops before proving', async () => {
  const f = setup(4, { cancel: true });
  await assert.rejects(f.run(), /Cancelled/);
  assert.deepEqual(f.events, ['confirm']);
});

for (const [asset, label] of [[2, 'one TAC price'], [3, 'equal DAI prices from different venues']]) {
  test(label + ' cannot establish agreement', async () => {
    const f = setup(asset, { disagree: true });
    const refusal = asset === 2 ? /two Ethereum nodes agree/ : /could not be checked on two Ethereum endpoints/;
    await assert.rejects(f.run(), refusal);
    assert.deepEqual(f.events, []);
  });
}
