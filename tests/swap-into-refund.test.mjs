// dapp/swap/later.js: a swap into a private pool's deposit box names that pool's receive box for deposit-box refunds (one fixed index, watched
// by a wallet restored from the key alone) as the box's refund, never the Tacit key's account.
//   node --test tests/swap-into-refund.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx); return next(spec, ctx); }`));
const { makeLater } = await import('../dapp/swap/later.js');

const HOP = { token: '0x' + '70'.repeat(20), pool: '0x' + '71'.repeat(20), router: '0x' + '72'.repeat(20), id: 'usdc', state: { pool: '0x' + '71'.repeat(20), router: '0x' + '72'.repeat(20) } };
function setup({ balance = 10n ** 18n } = {}) {
  const mem = new Map(), store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const boxes = [], made = [];
  const pool = (hop) => {
    return {
      sync: async () => ({ balance, block: 1, leaves: 0 }), notes: () => [],
      quote: async () => ({ fee: 10n }),
      refundBox: async () => { throw new Error('a deposit box refund takes no sequential index'); },
      intoRefundBox: async () => { const a = '0x' + (hop ? 'e1' : 'e0').repeat(20); boxes.push({ hop: !!hop, a }); return a; },
      depositBox: async (o) => { made.push(o); return { box: '0x' + 'b0'.repeat(20), amount: o.amount, value: o.amount - o.fee, deadline: o.deadline, intent: { refund: o.refund } }; },
    };
  };
  const pools = new Map();
  const walletOf = (hop) => { const k = hop?.pool || 'eth'; if (!pools.has(k)) pools.set(k, pool(hop)); return pools.get(k); };
  const L = makeLater({ keyHex: async () => '11'.repeat(32), signer: {}, ethCall: async () => '0x', store, walletOf,
    ux: async () => { throw new Error('the Tacit account must not be read'); }, chain: { chainId: 1, rpc: ['http://127.0.0.1:1'], keeper: null } });
  return { L, boxes, made };
}

test('a held swap into a token pool keeps a receive box of that pool as its refund and its address', async () => {
  const { L, boxes } = setup();
  const plan = await L.adopt({ swapWei: 1000n, token: HOP.token, sym: 'USDC', dec: 6, feeWei: 1n, into: { hop: HOP } });
  assert.strictEqual(boxes.length, 1);
  assert.ok(boxes[0].hop, 'the box is the destination pool’s');
  assert.strictEqual(plan.into.refund, boxes[0].a.toLowerCase());
  assert.strictEqual(plan.to, boxes[0].a.toLowerCase());
});

test('a held swap refused for its balance takes no refund box', async () => {
  const { L, boxes } = setup({ balance: 5n });
  await assert.rejects(L.adopt({ swapWei: 1000n, token: HOP.token, sym: 'USDC', dec: 6, feeWei: 1n, into: { hop: HOP } }), /holds less/);
  assert.strictEqual(boxes.length, 0);
});

test('depositBoxFor names the pool\'s deposit-box refund box as the deposit box refund, or the refund it is given', async () => {
  const { L, boxes, made } = setup();
  await L.depositBoxFor({ into: { hop: HOP }, floor: 10n ** 6n });
  assert.strictEqual(made[0].refund, boxes[0].a);
  assert.ok(boxes[0].hop, 'the box is the destination pool\u2019s');
  const given = '0x' + 'cc'.repeat(20);
  await L.depositBoxFor({ into: { hop: HOP }, floor: 10n ** 6n, refund: given });
  assert.strictEqual(made[1].refund, given);
});
