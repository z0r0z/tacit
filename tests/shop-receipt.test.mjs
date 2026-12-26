import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 as hash } from '@noble/hashes/sha3';
import { BOARDS, privateOrder, boxAddress, orderKeyOf, shopReceipt, openShopReceipt, checkShopReceipt,
  CARD_TOPICS, CARD_TOPICS_V2, owedData, nftBalanceData, CARDS_CHAIN } from '../dapp/shop/cards.js';

const w = n => BigInt(n).toString(16).padStart(64, '0');
const unit = 10n ** 18n;
const block = '0x2000000';
function sample(board, eth) {
  const order = privateOrder({ id: '0x' + w(22), recipient: '0x' + 'ab'.repeat(20), price: unit, eth, now: 1800000000 });
  const box = boxAddress(board.shop, order, hash);
  const text = shopReceipt(board.shop, order, box);
  const r = openShopReceipt(text, hash);
  assert.deepEqual(r, { order, board, key: orderKeyOf(order, hash), box });
  return r;
}

function reader(r, { sold, refund, held = 0n, owed = 0n, expired = false } = {}) {
  return async (method, params) => {
    if (method === 'eth_blockNumber') return block;
    if (method === 'eth_getBlockByNumber') return { number: block, timestamp: '0x' + (r.order.deadline + BigInt(expired)).toString(16) };
    const [q, tag] = params;
    if (method === 'eth_getLogs') {
      const v2 = r.board.version === '2';
      assert.equal(q.address, r.board.shop);
      assert.equal(q.toBlock, block);
      assert.equal(BigInt(block) - BigInt(q.fromBlock), 9599n);
      const sale = q.topics[0] === (v2 ? CARD_TOPICS_V2 : CARD_TOPICS).sold;
      if (!sale) assert.equal(q.topics[0], '0x32825a4d268a504a9d63b61c057d65d4356d5b312ff744d19d2c3f2c52b6782b');
      assert.equal(q.topics[1], sale ? r.order.listing : r.key);
      if (sale ? !sold : !refund) return [];
      const data = sale ? [sold, r.order.recipient, Number(r.order.eth), unit, 0, ...(v2 ? [0, 0] : []), 0]
        : [r.order.eth ? refund : 0, r.order.eth ? 0 : refund, 0];
      return [{ address: q.address, topics: q.topics, blockNumber: block, data: '0x' + data.map(w).join('') }];
    }
    assert.equal(tag, block);
    if (method === 'eth_getBalance') { assert.equal(q, r.box); return '0x' + held.toString(16); }
    assert.equal(method, 'eth_call');
    if (q.to === CARDS_CHAIN) { assert.equal(q.data, owedData(r.box)); return '0x' + w(owed); }
    assert.equal(q.data, nftBalanceData(r.box));
    return '0x' + w(held);
  };
}

for (const board of BOARDS) for (const eth of [true, false]) {
  test(`shop ${board.version} ${eth ? 'ETH' : 'TAC'} restores without a board entry and matches only the exact order`, async () => {
    const r = sample(board, eth);
    const check = opts => checkShopReceipt(r, reader(r, opts));
    assert.match(await check({ sold: r.key }), /Delivery recorded/);
    assert.doesNotMatch(await check({ sold: 1 }), /Delivery recorded/);
    assert.match(await check({}), /Awaiting confirmation/, 'deadline equality is still live');
    assert.match(await check({ expired: true }), /Deadline passed.*unconfirmed/);
    assert.match(await check({ held: 1n }), /below the order amount/);
    if (!eth) assert.match(await check({ owed: unit }), /Payment detected. 1 TAC/);
    assert.match(await check({ refund: unit, held: unit }), /Refund recorded for 1 .*Payment detected/);
    const altered = change => {
      const read = reader(r, { sold: r.key, refund: unit });
      return checkShopReceipt(r, async (method, params) => {
        const result = await read(method, params);
        if (method === 'eth_getLogs') change(result[0]);
        return result;
      });
    };
    for (const index of [1, 2, 3]) {
      const status = await altered(log => {
        if (log.topics[1] !== r.order.listing) return;
        const data = log.data.slice(2).match(/.{64}/g);
        data[index] = w(index === 2 ? Number(!eth) : 7);
        log.data = '0x' + data.join('');
      });
      assert.doesNotMatch(status, /Delivery recorded/, 'sale must match recipient, currency and price');
      assert.match(status, /Refund recorded/);
    }
    for (const id of [r.order.listing, r.key]) {
      for (const patch of [{ removed: true }, { address: r.box }, { topics: ['0x', id] },
        { blockNumber: '0x1' }, { blockNumber: '0x2000001' }, { data: '0x' }]) {
        await assert.rejects(altered(log => { if (log.topics[1] === id) Object.assign(log, patch); }));
      }
    }
    const snapshot = reader(r);
    await assert.rejects(checkShopReceipt(r, async (m, p) => m === 'eth_getBlockByNumber'
      ? { number: '0x1', timestamp: '0x1' } : snapshot(m, p)));
    await assert.rejects(checkShopReceipt(r, async () => null));
    await assert.rejects(checkShopReceipt(r, async () => { throw Error('offline'); }));
  });
}
test('receipt is constrained to the supported format and locally checked', () => {
  const { board, order, box } = sample(BOARDS[0], true);
  const text = shopReceipt(board.shop, { ...order, privateKey: 'excluded' }, box);
  assert.ok(!text.includes('excluded'));
  for (const patch of [{ chain: 10 }, { shop: order.recipient }, { box: order.recipient }, { eth: false },
    { deadline: '1234567890' }, { pay: '1' }, { pay: true }, { endpoint: 'unknown' }]) {
    assert.throws(() => openShopReceipt(JSON.stringify({ ...JSON.parse(text), ...patch }), hash));
  }
  assert.throws(() => openShopReceipt(' '.repeat(2048), hash));
});

test('only a single exact expired ETH refund without balance or sale qualifies for acknowledgement', async () => {
  for (const board of BOARDS) for (const eth of [true, false]) {
    const r = sample(board, eth);
    for (const change of [{}, { expired: false }, { held: 1n }, { sold: r.key }, { refund: unit - 1n }, { refund: unit * 2n }, { duplicate: true }]) {
      const read = reader(r, { expired: true, refund: unit, ...change });
      let eligible = false;
      await checkShopReceipt(r, async (...args) => {
        const value = await read(...args);
        return change.duplicate && Array.isArray(value) ? value.concat(value) : value;
      }, () => { eligible = true; });
      assert.equal(eligible, eth && !Object.keys(change).length);
    }
  }
});
