// TacitShop's private-buy board (worker/src/shop-board.js) and the settle relay's pass over it (worker-relay/src/lib/shop-solver.js): the ids the board computes
// against the contract's own, what a posted entry must be, how orders are kept and served, and when the relay fills, refunds, leaves or clears an order.
//   node --test tests/shop-board.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listingId, orderKey, checkShopEntry, makeShopBoard, sellerSigned, orderFinished, SHOP_BOARD } from '../worker/src/shop-board.js';
import * as secp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { makeShopSolver, fillCall, refundCall } from '../worker-relay/src/lib/shop-solver.js';
import { boardEntry } from '../dapp/shop/cards.js';

const SHOP = '0x00000000000000000000000000000000000000AA';
const L = { collection: '0x000000000000765241E6295cd414DEaBd647A1a1', tokenId: '1001410', seller: '0x1111111111111111111111111111111111111111', priceTac: '50000000000000000000', priceEth: '20000000000000000',
  tacCommit: '0x' + 'aa'.repeat(32), ethCommit: '0x' + 'bb'.repeat(32), payTo: '0x2222222222222222222222222222222222222222', expiry: '1800000000', nonce: '3' };
const O = { listing: '0x' + 'dd'.repeat(32), recipient: '0x3333333333333333333333333333333333333333', eth: true, pay: '20000000000000000', refundCommit: '0x' + 'ee'.repeat(32), refundTo: '0x4444444444444444444444444444444444444444', deadline: '1800003600' };
// a seller with a real key: the board takes only a listing its seller signed
const KEY = hexToBytes('11'.repeat(32));
const SELLER = '0x' + bytesToHex(keccak_256(secp.getPublicKey(KEY, false).slice(1)).slice(12));
const sign65 = async (id, key = KEY) => { const g = await secp.signAsync(hexToBytes(id.slice(2)), key); return '0x' + g.toCompactHex() + (27 + g.recovery).toString(16); };
const LS = { ...L, seller: SELLER };
const SIG = await sign65(listingId(LS, SHOP));

test('the ids are the contract\'s: listingId (from TacitShop.listingId on a compiled shop at 0x…AA) and orderKey (cast keccak of abi.encode)', () => {
  assert.equal(listingId(L, SHOP), '0x71364d68995f0343394f35482d25e02b8d105c7503cb4cf6ef5523986f3688b1');   // chain id 1
  assert.equal(orderKey(O), '0xd660619d0d547bfe52889f0c49d94bfa0195b9c8db72f4c8154dc5d8c3decc12');
  assert.notEqual(listingId(L, '0x00000000000000000000000000000000000000Ab'), listingId(L, SHOP), 'another shop, another id');
});

const now = 1700000000;
const good = () => ({ listing: { ...LS }, sig: SIG, order: { ...O, listing: listingId(LS, SHOP), deadline: String(now + 3600) } });

test('what a posted entry must be', () => {
  const chk = (x) => checkShopEntry(x, { shop: SHOP, now });
  assert.equal(chk(good()), null);
  const bad = (f, re) => { const x = good(); f(x); assert.match(chk(x) || '', re); };
  bad((x) => { x.order.listing = '0x' + '12'.repeat(32); }, /not for this listing/);
  bad((x) => { x.order.pay = '1'; }, /price/);
  bad((x) => { x.order.eth = false; x.order.pay = L.priceEth; }, /price/);
  bad((x) => { x.order.deadline = String(now + 10); }, /deadline/);
  bad((x) => { x.order.deadline = String(now + 30 * 86400); }, /deadline/);
  bad((x) => { x.order.recipient = SHOP; }, /cannot pay the shop/);
  bad((x) => { x.order.refundTo = '0x' + '0'.repeat(40); }, /no address/);
  bad((x) => { x.sig = '0x1234'; }, /signature/);
  bad((x) => { x.listing.priceEth = '-1'; }, /not a number/);
  bad((x) => { x.order.eth = 'yes'; }, /true or false/);
  bad((x) => { x.listing.expiry = String(now - 1); x.order.listing = listingId(x.listing, SHOP); }, /ended/);
  assert.match(chk(null), /no entry/);
});

// The royalty shop (TacitShopV2): its listings say two more things and are signed under its own domain.
const SHOP2 = '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef';
const L2 = { ...LS, feeBps: '50', royaltyBps: '250' };
const both = { shop: SHOP, shopV2: SHOP2 };
test('the royalty shop: a listing\'s id under its own domain, and a private order for it on the same board', async () => {
  const live = { ...L, feeBps: '50', royaltyBps: '250' }, id = '0x886dfc3bda674d694cc59ce868da5c022737b41ea0e1a250ec87106443766b2f';   // listingId on the deployed shop
  assert.equal(listingId(live, SHOP2), id);
  assert.notEqual(listingId({ ...live, royaltyBps: '251' }, SHOP2), id, 'the royalty is part of what is signed');
  assert.notEqual(listingId({ ...live, feeBps: '0' }, SHOP2), id, 'so is the fee');
  assert.notEqual(listingId(L, SHOP2), id, 'without its two rates it is another listing');
  const lid = listingId(L2, SHOP2), sig2 = await sign65(lid), entry = () => ({ listing: { ...L2 }, sig: sig2, order: { ...O, listing: lid, deadline: String(now + 3600) } });
  const chk = (f = () => {}, over = {}) => { const x = entry(); f(x); return checkShopEntry(x, { ...both, now, ...over }); };
  assert.equal(chk(), null);
  assert.match(chk(() => {}, { shopV2: null }), /takes no private orders here/, 'a board that knows only the first shop refuses it before anyone pays');
  assert.match(chk((x) => { delete x.listing.royaltyBps; delete x.listing.feeBps; }), /not for this listing/, 'a page that leaves the rates out is refused');
  assert.match(chk((x) => { delete x.listing.feeBps; }), /not a rate/);
  assert.match(chk((x) => { x.listing.feeBps = '10001'; }), /not a rate/);
  assert.match(chk((x) => { x.listing.royaltyBps = '-1'; }), /not a rate/);
  assert.match(chk((x) => { x.listing.royaltyBps = '0'; }), /not for this listing/, 'a royalty cut out of a signed listing');
  for (const s of [SHOP, SHOP2]) { assert.match(chk((x) => { x.order.recipient = s; }), /cannot pay the shop/); assert.match(chk((x) => { x.order.refundTo = s; }), /cannot pay the shop/); }
  const board = makeShopBoard({ kv: memKv(), ...both, now: () => now });
  assert.equal((await board.post(entry(), { client: 'n:a' })).ok, true); assert.equal((await board.post(good(), { client: 'n:a' })).ok, true);
  const rows = await board.list(50), two = rows.find((e) => e.listing.royaltyBps), one = rows.find((e) => !e.listing.royaltyBps);
  assert.deepEqual([two.listing.feeBps, two.listing.royaltyBps, two.shop], ['50', '250', SHOP2.toLowerCase()]);
  assert.equal(one.shop, SHOP.toLowerCase()); assert.ok(!('feeBps' in one.listing), 'the first shop\'s listing is kept as it was signed');
  assert.equal(listingId(two.listing, SHOP2), lid, 'what the relay is served still hashes to the signed listing');
  // what the page posts is what the board takes
  const l2 = { ...L2, tokenId: BigInt(L2.tokenId), priceTac: BigInt(L2.priceTac), priceEth: BigInt(L2.priceEth), expiry: BigInt(L2.expiry), nonce: BigInt(L2.nonce), feeBps: 50, royaltyBps: 250 };
  const x = entry(), fromPage = boardEntry(l2, sig2, { ...x.order, pay: BigInt(x.order.pay), deadline: BigInt(x.order.deadline) });
  assert.equal(checkShopEntry(JSON.parse(JSON.stringify(fromPage)), { ...both, now }), null);
});

const memKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };

test('the board takes a listing only with its seller\'s signature (a key\'s, or a seller contract\'s ERC-1271 answer)', async () => {
  const id = listingId(LS, SHOP);
  assert.equal(await sellerSigned(SELLER, id, SIG), true);
  assert.equal(await sellerSigned('0x' + '12'.repeat(20), id, SIG), false, 'another seller');
  assert.equal(await sellerSigned(SELLER, id, await sign65(id, hexToBytes('22'.repeat(32)))), false, 'another key');
  assert.equal(await sellerSigned(SELLER, id, SIG.slice(0, -2) + '01'), false, 'v must be 27 or 28, as the shop reads it');
  const board = makeShopBoard({ kv: memKv(), shop: SHOP, now: () => now });
  const other = good(); other.sig = '0x' + 'cc'.repeat(64) + '1b';
  assert.match((await board.post(other, { client: 'n:a' })).error, /not signed by its seller/);
  const asked = [];
  const viaContract = makeShopBoard({ kv: memKv(), shop: SHOP, now: () => now, contractSig: async (seller, lid, sig) => { asked.push([seller, lid, sig]); return sig.length > 132; } });
  const long = good(); long.sig = '0x' + 'ab'.repeat(200);
  assert.equal((await viaContract.post(long, { client: 'n:a' })).ok, true, 'a contract seller that answers yes is listed');
  assert.deepEqual(asked[0], [SELLER.toLowerCase(), id, long.sig]);
  assert.equal((await viaContract.post(good(), { client: 'n:a' })).ok, true, 'a key\'s signature needs no chain read');
  assert.equal(asked.length, 1);
  const down = makeShopBoard({ kv: memKv(), shop: SHOP, now: () => now, contractSig: async () => null });
  assert.match((await down.post(long, { client: 'n:a' })).error, /could not be checked/);
});

test('posts at once all reach the index under the store\'s lock', async () => {
  const kv = memKv(); let chain = Promise.resolve();
  kv.withJsonLock = (key, init, fn) => { const run = chain.then(async () => { const v = kv.m.has(key) ? JSON.parse(kv.m.get(key)) : init; await new Promise((r) => setTimeout(r, 1)); const out = await fn(v); kv.m.set(key, JSON.stringify(out)); return out; }); chain = run.catch(() => {}); return run; };
  const board = makeShopBoard({ kv, shop: SHOP, now: () => now });
  const xs = Array.from({ length: 5 }, (_, i) => { const y = good(); y.order.deadline = String(now + 3600 + i); return y; });
  const rs = await Promise.all(xs.map((y, i) => board.post(y, { client: `n:${i}` })));
  assert.ok(rs.every((r) => r.ok && !r.existing));
  assert.equal(JSON.parse(kv.m.get('shop:index')).length, 5);
  assert.equal((await board.list(50)).length, 5);
});

test('the board keeps an entry\'s own fields, serves them in turns, and keeps them a week past the deadline for a refund', async () => {
  let t = now;
  const kv = memKv(), board = makeShopBoard({ kv, shop: SHOP, now: () => t });
  const x = good(); x.extra = 'dropped';
  const r = await board.post(x, { client: 'n:a' });
  assert.equal(r.ok, true); assert.equal(r.id, orderKey(x.order));
  assert.deepEqual(await board.post(x, { client: 'n:a' }), { ok: true, id: r.id, existing: true });
  const [e] = await board.list();
  assert.equal(e.id, r.id); assert.equal(e.extra, undefined); assert.equal(e.order.recipient, O.recipient.toLowerCase()); assert.equal(e.listing.priceEth, L.priceEth);
  for (let i = 0; i < SHOP_BOARD.livePerClient - 1; i++) { const y = good(); y.order.deadline = String(now + 3600 + i + 1); assert.equal((await board.post(y, { client: 'n:a' })).ok, true); }
  const over = good(); over.order.deadline = String(now + 9999);
  assert.match((await board.post(over, { client: 'n:a' })).error, /as many orders waiting/);
  assert.equal((await board.post(over, { client: 'n:b' })).ok, true, 'another client still may');
  t = now + 7200;                     // past every deadline: still served (the relay refunds them), and a client's live count is free again
  assert.equal((await board.list(50)).length, SHOP_BOARD.livePerClient + 1);
  await board.post(good(), { client: 'n:c' }).catch(() => {});   // any write after the deadlines
  { const y = good(); y.order.deadline = String(t + 3600); await board.post(y, { client: 'n:d' }); }
  const idx = JSON.parse(kv.m.get('shop:index'));
  assert.ok(idx.filter((e) => e.until <= t).every((e) => e.c === null) && idx.some((e) => e.until > t && e.c === 'n:d'), 'a client tag is dropped once its order is past its deadline, kept while live');
  t = now + 3600 + SHOP_BOARD.keepSecs + 99999;
  assert.equal((await board.list(50)).length, 0, 'a week past its deadline an order is not served');
  t = now;
  await board.remove(r.id);
  assert.equal(await board.get(r.id), null);
});

test('the relay fills a paid order, refunds a dead one, leaves an unpaid one, and clears what is finished', async () => {
  const sent = [], cleared = [];
  const orders = [{ id: '0x01', ...good() }, { id: '0x02', ...good() }, { id: '0x03', ...good() }, { id: '0x04', ...good() }];
  const state = { '0x01': 'paid', '0x02': 'dead', '0x03': 'unpaid', '0x04': 'paid' };
  const mk = (over = {}) => makeShopSolver({
    listOrders: async () => orders,
    simulateFill: async (x) => { if (state[x.id] !== 'paid') throw new Error('Underpaid'); return 250000n; },
    simulateRefund: async (x) => { if (state[x.id] !== 'dead') throw new Error('NotYet'); return 90000n; },
    gasPrice: async () => 10n ** 9n,
    send: async (x, kind) => { sent.push(`${kind} ${x.id}`); state[x.id] = 'done'; return '0xtx'; },
    clear: async (x) => { cleared.push(x.id); },
    ...over,
  });
  const s = mk();
  assert.equal(await s.pass(), true); assert.deepEqual(sent, ['fill 0x01']);
  assert.equal(await s.pass(), true); assert.deepEqual(sent, ['fill 0x01', 'refund 0x02'], 'one call a pass; the dead order is paid back');
  assert.equal(await s.pass(), true); assert.deepEqual(sent, ['fill 0x01', 'refund 0x02', 'fill 0x04'], 'the unpaid one is passed over, the next paid one filled');
  assert.equal(await s.pass(), false, 'nothing left to send');
  assert.ok(cleared.includes('0x03'), 'an order with nothing to do is offered to the board to clear (the board checks the chain)');
  assert.ok(cleared.includes('0x01') && cleared.includes('0x02'), 'a sent order is cleared');

  const capped = []; state['0x01'] = 'paid';
  const c = mk({ gasPrice: async () => 10n ** 12n, send: async (x, k) => { capped.push(k); return '0x'; }, maxGasWei: 10n ** 15n, listOrders: async () => [orders[0]] });
  assert.equal(await c.pass(), false); assert.deepEqual(capped, [], 'a call over the gas cap is not sent');
});

test('an order is finished when its box is empty and was taken from, or its deadline has passed', () => {
  const now = 1_000_000, f = (empty, collected, deadline) => orderFinished({ empty, collected, deadline: String(deadline) }, now);
  assert.equal(f(true, true, now + 600), true);    // filled or refunded
  assert.equal(f(true, false, now + 600), false);  // nothing in yet: a payment on its way can still land, whatever became of the listing
  assert.equal(f(true, false, now - 1), true);     // nothing came in time
  assert.equal(f(false, true, now - 1), false);    // money in the box: the relay still has a refund to send
  assert.equal(f(false, false, now + 600), false);
});

test('the calls the relay makes', () => {
  const x = good();
  const f = fillCall(x), r = refundCall(x);
  assert.equal(f.functionName, 'fill'); assert.equal(f.args[0].priceEth, 20000000000000000n); assert.equal(f.args[1], SIG); assert.equal(f.args[2].eth, true); assert.equal(f.args[2].deadline, BigInt(x.order.deadline));
  assert.equal(r.functionName, 'refund'); assert.equal(r.args[0].pay, 20000000000000000n);
});
