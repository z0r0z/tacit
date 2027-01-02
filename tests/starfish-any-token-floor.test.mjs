// What a private swap to another token is held to (starfish-v2-wallet.js `anyOutCheck`): priced on Uniswap v3 as before, and where that carries too little, on the token's other markets too: its pools against
// USDC and its Uniswap v2 pair, the last only for a token that arrives whole. And, for an amount they do not carry, the most of it that they do (`anyOutMost`).
// The real module over a stand-in market, three nodes to ask; nothing is read from a real one.
//   node --test tests/starfish-any-token-floor.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const { configureV2Wallet, anyOutCheck, anyOutMost } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const WETH = 'c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', USDC = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', DAI = '6b175474e89094c44da98b954eedeac495271d0f', WST = '7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0', TAC = 'a1313eb9f3a445606d9583bcac3ebeb56a858279';
const QUOTER = '0x61ffe014ba17989e743c5f6cb21bf9697530b21e', V2 = '0x7a250d5630b4cf539739df2c5dacb4c659f2488d', DETECTOR = '0xbc708b192552e19a088b4c4b8772aeea83bcf760';
const TOK = '12'.repeat(20), E18 = 10n ** 18n, ETH = 1, w = (v) => BigInt(v).toString(16).padStart(64, '0');
const revert = () => { throw new Error('execution reverted'); };

// A market: `v3` pools { 'a>b:fee': [in reserve, out reserve] } as pools of two coins would quote them, a `v2` pair of the token with WETH, what the detector says of it (`takes`: buy, sell, on any transfer,
// passing it on failed, a sale failed). `fails(node, to, data)` is true for a read that node does not answer.
function market({ v3 = {}, v2 = null, takes = [0, 0, 0, 0, 0], tac = null, fails = () => false }) {
  const asked = [], out = ([x, y], dx) => y * dx / (x + dx);
  const hop = (a, f, b, dx) => { const p = v3[`${a}>${b}:${f}`]; return p ? out(p, dx) : revert(); };
  const answer = (to, d) => {
    if (to === QUOTER) { const wei = BigInt('0x' + d.slice(8 + 64, 8 + 128)), n = Number(BigInt('0x' + d.slice(8 + 128, 8 + 192))) * 2; let path = d.slice(8 + 192, 8 + 192 + n), dx = wei;
      while (path.length > 40) { dx = hop(path.slice(0, 40), parseInt(path.slice(40, 46), 16), path.slice(46, 86), dx); path = path.slice(46); } return '0x' + w(dx) + w(0); }
    if (to === V2) { assert.equal(d.slice(8 + 64 * 3 + 24, 8 + 64 * 4), WETH); return v2 && d.endsWith(TOK) ? '0x' + w(32) + w(2) + w(BigInt('0x' + d.slice(8, 72))) + w(out(v2, BigInt('0x' + d.slice(8, 72)))) : revert(); }
    if (to === DETECTOR) { assert.equal(d.slice(8, 8 + 192), TOK.padStart(64, '0') + WETH.padStart(64, '0') + w(10000)); return v2 ? '0x' + takes.map(w).join('') : revert(); }
    if (tac && d.startsWith('2adaa389')) return '0x' + '0155358241411db868ba714ae7c83a27087e3d6e'.padStart(64, '0') + w(BigInt('0x' + d.slice(8 + 64 * 4, 8 + 64 * 5)) * tac / E18);
    return revert();
  };
  configureV2Wallet({ chainId: 1, owner: () => '0x' + 'bb'.repeat(20), read: async () => null, readEach: async (to, data) => {
    asked.push({ to: to.toLowerCase(), data }); const nth = asked.length;
    return [0, 1, 2].map((n) => { if (fails(n, to.toLowerCase(), data, nth)) return null; try { return answer(to.toLowerCase(), data.slice(2).toLowerCase()); } catch (e) { if (/reverted/.test(e.message)) return null; throw e; } });
  } });
  return { asked, of: (to) => asked.filter((a) => a.to === to).length };
}
const check = (o, wei = E18, asset = ETH, token = '0x' + TOK) => { const m = market(o); return anyOutCheck(asset, token, wei).then((r) => ({ ...r, m })); };
const deep = [10_000n * E18, 30_000_000n * E18], shallow = [5n * E18, 15_000n * E18];

test('a token one Uniswap v3 pool carries is priced as it was, with nothing else asked', async () => {
  const r = await check({ v3: { [`${WETH}>${TOK}:3000`]: deep }, v2: [20_000n * E18, 90_000_000n * E18] });
  assert.equal(r.quoted, 30_000_000n * E18 * E18 / (10_001n * E18)); assert.equal(r.floor, r.quoted * 97n / 100n); assert.equal(r.thin, false);
  assert.equal(r.m.asked.length, 8); assert.equal(r.m.of(QUOTER), 8);
});
test('`once` is the first look alone: a good answer is the same one, and a poor one is given as it is, with no second look', async () => {
  const look = (o, wei) => { const m = market(o); return anyOutCheck(ETH, '0x' + TOK, wei ?? E18, { once: true }).then((r) => ({ ...r, m })); };
  const good = await look({ v3: { [`${WETH}>${TOK}:3000`]: deep } }); assert.equal(good.quoted, 30_000_000n * E18 * E18 / (10_001n * E18)); assert.equal(good.thin, false); assert.equal(good.m.asked.length, 8);
  const thin = await look({ v3: { [`${WETH}>${TOK}:3000`]: shallow } }, 3n * E18); assert.equal(thin.thin, true); assert.equal(thin.m.asked.length, 8);
});
test('a token whose market is its Uniswap v2 pair is priced there, and held to 3% under it', async () => {
  for (const v3 of [{}, { [`${WETH}>${TOK}:3000`]: shallow }]) {
    const r = await check({ v3, v2: deep });
    assert.equal(r.quoted, 30_000_000n * E18 * E18 / (10_001n * E18)); assert.equal(r.floor, r.quoted * 97n / 100n); assert.equal(r.thin, false);
  }
});
test('a token that keeps a share of each transfer is not priced on v2: its floor could never be paid', async () => {
  for (const takes of [[400, 400, 0, 1, 1], [51, 51, 0, 0, 0], [10, 10, 1, 0, 0], [0, 0, 0, 1, 0]]) assert.equal((await check({ v2: deep, takes })).floor, 0n, String(takes));
  for (const takes of [[30, 30, 0, 0, 1], [0, 0, 0, 0, 0]]) assert.ok((await check({ v2: deep, takes })).floor > 0n, String(takes));
});
test('and it is two nodes that say a token arrives whole, with none that says otherwise', async () => {
  assert.ok((await check({ v2: deep, fails: (n, to) => to === DETECTOR && n === 0 })).floor > 0n);
  assert.equal((await check({ v2: deep, fails: (n, to) => to === DETECTOR && n < 2 })).floor, 0n);
  configureV2Wallet({ chainId: 1, owner: () => '0x' + 'bb'.repeat(20), read: async () => null, readEach: async (to, d) => { to = to.toLowerCase();
    if (to === V2) return [0, 1, 2].map(() => '0x' + w(32) + w(2) + d.slice(10, 74) + w(BigInt('0x' + d.slice(10, 74)) * 3000n)); if (to === DETECTOR) return [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [500, 500, 0, 0, 0]].map((t) => '0x' + t.map(w).join('')); return [null, null, null]; } });
  assert.equal((await anyOutCheck(ETH, '0x' + TOK, E18)).floor, 0n);
});
test('a token whose deep pool is against USDC is priced through it, from each coin', async () => {
  const usd = { [`${WETH}>${USDC}:500`]: [50_000n * E18, 150_000_000_000_000n], [`${USDC}>${TOK}:3000`]: [20_000_000_000_000n, 20_000_000n * E18], [`${WST}>${WETH}:100`]: [90_000n * E18, 110_000n * E18], [`${DAI}>${USDC}:100`]: [90_000_000n * E18, 90_000_000_000_000n] };
  for (const [asset, wei] of [[1, E18], [4, E18], [3, 3000n * E18]]) { const r = await check({ v3: usd }, wei, asset); assert.ok(r.floor > 2_900n * E18 && !r.thin, `asset ${asset}: ${r.floor}`); }
  const tac = await check({ v3: usd, tac: E18 / 1000n }, 1000n * E18, 2); assert.ok(tac.floor > 2_900n * E18 && !tac.thin, 'TAC, by way of its own pool');
});
test('the v2 pair is asked for what the coin is worth in ETH, whichever coin it is', async () => {
  for (const [asset, wei, v3, tac] of [[4, E18, { [`${WST}>${WETH}:100`]: [90_000n * E18, 108_000n * E18] }], [3, 3000n * E18, { [`${DAI}>${USDC}:100`]: [90_000_000n * E18, 90_000_000_000_000n], [`${USDC}>${WETH}:500`]: [90_000_000_000_000n, 30_000n * E18] }], [2, 1000n * E18, {}, E18 / 1000n]]) {
    const r = await check({ v3, v2: deep, tac }, wei, asset), eth = asset === 4 ? 1.2 : 1; assert.ok(Math.abs(Number(r.quoted) / 1e18 - 3000 * eth) < 10, `asset ${asset}: ${r.quoted}`); assert.equal(r.thin, false);
  }
});
test('a refusal is read once more: a read that failed in passing makes no token too thin or without a price', async () => {
  const v3 = { [`${WETH}>${TOK}:3000`]: deep, [`${WETH}>${TOK}:10000`]: shallow }, f3000 = `${WETH}000bb8${TOK}`;
  // (the deep pool's answer for the whole amount is lost on two nodes in the first look, and the shallow pool's is all there is)
  const whole = (d) => d.includes(f3000) && BigInt('0x' + d.slice(10 + 64, 10 + 128)) === E18;
  const r = await check({ v3, fails: (n, to, d, nth) => nth <= 8 && n < 2 && whole(d) }); assert.equal(r.thin, false); assert.equal(r.quoted, 30_000_000n * E18 * E18 / (10_001n * E18));
  const none = await check({ v3, fails: (_n, _to, _d, nth) => nth <= 8 }); assert.ok(none.floor > 0n && !none.thin);
});
test('a token that is thin everywhere is said to be, with what a tenth of the amount buys', async () => {
  const r = await check({ v3: { [`${WETH}>${TOK}:3000`]: shallow }, v2: shallow });
  assert.equal(r.thin, true); assert.equal(r.tenth, 15_000n * E18 * (E18 / 10n) / (5n * E18 + E18 / 10n)); assert.ok(r.quoted < r.tenth * 10n * 98n / 100n);
  assert.deepEqual(await anyOutCheck(ETH, '0x' + TOK, 0n), { quoted: 0n, tenth: 0n, floor: 0n, thin: false });
  assert.ok(!('small' in r), 'the Starfish card keeps its own `small` beside these figures: a swap too little for its fees');
});
test('TAC is still priced from its own pool, and WETH from the way to it', async () => {
  assert.equal((await check({ tac: 1000n * E18 }, E18, 1, '0x' + TAC)).quoted, 1000n * E18);
  const r = await check({ v3: { [`${WST}>${WETH}:100`]: [90_000n * E18, 108_000n * E18] } }, E18, 4, '0x' + WETH); assert.ok(r.floor > E18 && !r.thin); assert.equal(r.m.of(V2), 0);
});
test('a token seen to need its other markets is looked at in all of them at once from then on; one that only lost a read is not', async () => {
  const other = '0x' + '34'.repeat(20), v3 = { [`${WETH}>${'34'.repeat(20)}:3000`]: deep };
  let m = market({ v3, fails: (_n, _to, _d, nth) => nth <= 8 }); await anyOutCheck(ETH, other, E18); assert.equal(m.asked.length, 8 + 20);
  m = market({ v3 }); await anyOutCheck(ETH, other, E18); assert.equal(m.asked.length, 8, 'its own pool carries it');
  const usd = { [`${WETH}>${USDC}:500`]: [50_000n * E18, 150_000_000_000_000n], [`${USDC}>${'34'.repeat(20)}:3000`]: [20_000_000_000_000n, 20_000_000n * E18] };
  m = market({ v3: usd }); await anyOutCheck(ETH, other, E18); assert.equal(m.asked.length, 8 + 20);
  m = market({ v3: usd }); const r = await anyOutCheck(ETH, other, E18); assert.ok(r.floor > 0n && !r.thin); assert.equal(m.asked.length, 20, 'one look, not two');
});
test('the most of an amount that the pools carry is found near its limit and inside it, in two rounds of few quotes', async () => {
  // (a pool of two coins holding R of the one paid in carries R / 44 within the 2%; one whose depth ends at a price carries a fiftieth more than that depth)
  const R = (n) => ({ [`${WETH}>${TOK}:3000`]: [n * E18, 3000n * n * E18] }), usd = { [`${WETH}>${USDC}:500`]: [50_000n * E18, 150_000_000_000_000n], [`${USDC}>${TOK}:3000`]: [120_000_000_000n, 120_000n * E18] };
  for (const [what, o, wei, limit] of [['a little too much', { v3: R(40n) }, E18, 40 / 44], ['far too much', { v3: R(40n) }, 30n * E18, 40 / 44], ['on v2', { v2: [40n * E18, 120_000n * E18] }, 5n * E18, 40 / 44], ['through USDC', { v3: usd }, 7n * E18, 40 / 44],
    ['two hundred times too much', { v3: R(10n) }, 40n * E18, 10 / 44], ['two pools, one cheaper and small', { v3: { ...R(400n), [`${WETH}>${TOK}:100`]: [4n * E18, 12_200n * E18] } }, 20n * E18, 400 / 44]]) {
    const r = await check(o, wei); assert.equal(r.thin, true, what); assert.ok(r.ways.length >= 1 && r.ways.length <= 3, what);
    const m = market(o), most = await anyOutMost(ETH, '0x' + TOK, wei, r), got = Number(most) / 1e18;
    assert.ok(got > limit * 0.6 && got < limit, `${what}: ${got} of ${limit}`); assert.ok(m.asked.length <= 40, `${what}: ${m.asked.length} quotes`);
    assert.equal((await anyOutCheck(ETH, '0x' + TOK, most)).thin, false, `${what}: and it is taken`);
  }
});
test('where not a ten-thousandth of it is carried, or the nodes stop answering, no amount is named', async () => {
  const o = { v3: { [`${WETH}>${TOK}:3000`]: [E18 / 10n, 300n * E18] } }, r = await check(o, 30n * E18); assert.equal(r.thin, true);
  market(o); assert.equal(await anyOutMost(ETH, '0x' + TOK, 30n * E18, r), 0n);
  const p = { v3: { [`${WETH}>${TOK}:3000`]: [40n * E18, 120_000n * E18] } }, q = await check(p, 5n * E18); market({ ...p, fails: () => true }); assert.equal(await anyOutMost(ETH, '0x' + TOK, 5n * E18, q), null, 'and it is not said that there is none');
});
