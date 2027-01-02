// A collection's vault (contracts/src/NFTVault.sol) and the Precision pool its shares trade in: the calls, and the arithmetic of the contracts done here to the last unit, so an amount being
// typed is priced without asking a node. Nothing here reads the page or the network: shop/vault.js does. Every plan comes with floors, so a price that has moved since refuses instead of filling.
// `pool`: the one we opened for it (block 26732598), traded in until the vault's lister names another.
export const VAULTS = { habit: { vault: '0x00000000693Fe15869a74b28AEeA6bAEd5a98696', pool: '0x06B80cf1681df627DA6fa7ef61D433a3005F02F4', symbol: 'vHABIT', one: 'nun', many: 'nuns' },
  zombi: { vault: '0x00000000134f7731dcfbA5D91802972Fd51Eb6D9', pool: '0x5fd60070d894f87e753bcf6b906f04c0f90d1fd9', symbol: 'vZOMBI', one: 'zombi', many: 'zombis' },
  milady: { vault: '0x000000004F59A6066bfbbC262Bb0beDD2a0a58C8', symbol: 'vMIL', one: 'Milady', many: 'Miladys', deep: 100n * 10n ** 36n },
  aeon: { vault: '0x0000000071374BD6709d80C6c9ad1F7F6Fae2C5f', symbol: 'vAEON', one: 'AEON', many: 'AEONs', a: 'an', deep: 100n * 10n ** 36n },
  zorgz: { vault: '0x000000000266a6391F4630BeBe6d35171753946e', pool: '0x1FAe4B61568243e2512C73F6018f784F10208442', symbol: 'vzzz', one: 'zOrg', many: 'zOrgz', title: 'zOrgz' } };      // (title: where the plural opens a label, if a capital would spoil it)
export const SEEDER = '0x0000000000017e47B85F2c557eF47f28053087A2', LISTER = '0x0000000000022255514bA2371FC710a6072a200C', POOLS = '0x000000Eb27B557aB426d9E99cFd54EC455799e81', BUYBACK = '0x0000000000022F56840b15bFE2d47Bcbcb65Eb10';
export const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', TAC_ETH = '0x0155358241411dB868BA714aE7c83A27087e3D6E', ETH = '0x' + '0'.repeat(40);
export const ZROUTER = '0x000000000000FB114709235f1ccBFfb925F600e4';   // an approval given by signature goes through it
export const E18 = 10n ** 18n, PIPS = 1000000n, EXIT_FEE = E18 / 20n, PROTOCOL_FEE = E18 / 100n;
export const POOL_FEE = 10000n;                       // what a pool opened here charges: 1%
export const MOST = 100;                              // NFTs in one transaction: a hundred is about 7M gas, under half of what one transaction may use
export const SIDE = { both: 0, shares: 1, quote: 2 };

// ── calls ──
const w = (v) => BigInt(v).toString(16).padStart(64, '0'), a = (x) => String(x).slice(2).toLowerCase().padStart(64, '0');
const list = (ids) => w(ids.length) + ids.map(w).join('');
// the words of a call in order, an array where a list of NFTs goes: its place holds where the list starts, and the list itself follows the words
function call(sel, words) {
  let head = '', tail = '';
  for (const x of words) { if (Array.isArray(x)) { head += w(32 * words.length + tail.length / 2); tail += list(x); } else head += x; }
  return sel + head + tail;
}
export const depositData = (ids, to) => call('0xf2cac920', [ids, a(to)]);
export const withdrawData = (ids, to) => call('0xb8f4bd7b', [ids, a(to)]);
export const seedData = ({ nft, ids, quote = TAC, amount, fee = POOL_FEE, to, deadline }) => call('0xb7f2f660', [a(nft), w(0), ids, a(quote), w(amount), w(fee), a(to), w(deadline)]);
// (with `sig`, the seeder's `…WithPermit`: the signature stands in for the approval, and is for the same deadline)
const signedCall = (plain, signed, words, sig) => call(sig ? signed : plain, sig ? [...words, w(sig.v), sig.r.slice(2), sig.s.slice(2)] : words);
export const addData = ({ nft, pool, via = ETH, minQuote = 0n, ids = [], shares = 0n, amount = 0n, minLP, to, deadline, sig }) =>
  signedCall('0x68050ce8', '0xe502372a', [a(nft), a(pool), a(via), w(minQuote), ids, w(shares), w(amount), w(minLP), a(to), w(deadline)], sig);
export const buyData = ({ nft, pool, via = ETH, minQuote = 0n, shares = 0n, amount = 0n, ids = [], minShares, to, deadline, sig }) =>
  signedCall('0x2e4f375c', '0xc9e1061e', [a(nft), a(pool), a(via), w(minQuote), w(shares), w(amount), ids, w(minShares), a(to), w(deadline)], sig);
export const removeData = ({ nft, pool, lp, side = SIDE.both, ids = [], minShares = 0n, minAmount = 0n, to, deadline, sig }) =>
  signedCall('0xb1ad1038', '0xc6e77512', [a(nft), a(pool), w(lp), w(side), ids, w(minShares), w(minAmount), a(to), w(deadline)], sig);
// A swap in one transaction with no approval before it: zRouter takes the signature, then pays the pool through the pools' own factory, which trusts its executor.
const bytesArg = (hex) => { const h = hex.slice(2); return w(h.length / 2) + h + '0'.repeat((64 - (h.length % 64)) % 64); };
const snwap = (tokenIn, amountIn, to, tokenOut, least, data) => '0x5f3bd1c8' + [a(tokenIn), w(amountIn), a(to), a(tokenOut), w(least), a(POOLS), w(224)].join('') + bytesArg(data);
function multicall(datas) {
  const items = datas.map(bytesArg);
  let at = 32 * items.length;
  const heads = items.map((x) => { const h = w(at); at += x.length / 2; return h; });
  return '0xac9650d8' + w(32) + w(items.length) + heads.join('') + items.join('');
}
export function signedSwapData({ pool, tokenIn, tokenOut, amount, least, who, sig, deadline }) {
  const route = [a(pool), a(who), a(tokenIn), w(amount), w(least), a(who), a(who)].join('');
  return multicall(['0x7ac2ff7b' + a(tokenIn) + w(amount) + w(deadline) + w(sig.v) + sig.r.slice(2) + sig.s.slice(2),
    snwap(ETH, 0n, who, tokenOut, 0n, '0xaa7e39b3' + route), snwap(tokenIn, amount, who, tokenOut, least, '0xcd45b154' + route)]);
}
const checkpoint = (who, token, route) => snwap(ETH, 0n, who, token, 0n, '0xaa7e39b3' + route), settle = '0xcd45b154', sweepData = (token, amount, to) => '0xcb019b84' + [a(token), w(0), w(amount), a(to)].join('');
// The token sold for ETH in one transaction: through its own pool into TAC, which zRouter holds until the next call, and that through TAC/ETH. The pools' factory takes an exact amount, so the
// least the first swap may give is what goes on (`least`), and the TAC over it is the seller's. Each swap has its own floor, and nothing stays behind.
export function sellForEthData({ pool, token, amount, least, leastEth, who, sig = null, deadline = 0n }) {
  const one = [a(pool), a(who), a(token), w(amount), w(least), a(ZROUTER), a(who)].join(''), two = [a(TAC_ETH), a(who), a(TAC), w(least), w(leastEth), a(who), a(who)].join('');
  return multicall([...(sig ? ['0x7ac2ff7b' + a(token) + w(amount) + w(deadline) + w(sig.v) + sig.r.slice(2) + sig.s.slice(2)] : []),
    checkpoint(who, TAC, one), snwap(token, amount, ZROUTER, TAC, least, settle + one),
    checkpoint(who, TAC, two), sweepData(TAC, least, POOLS), snwap(ETH, 0n, who, ETH, leastEth, settle + two), sweepData(TAC, 0n, who)]);
}
// an approval a signature can stand in for: who it lets in, and what the action becomes once signed
const bySwap = (step, pool, tokenIn, tokenOut, amount, least, who) => step.map((c) => ({ ...c, permit: { token: tokenIn, spender: ZROUTER, value: amount,
  use: (act, sig, deadline) => ({ ...act, to: ZROUTER, data: signedSwapData({ pool, tokenIn, tokenOut, amount, least, who, sig, deadline }) }) } }));
const bySeeder = (step, token, value, build, args) => step.map((c) => ({ ...c, permit: { token, spender: SEEDER, value, deadline: args.deadline, use: (act, sig) => ({ ...act, data: build({ ...args, sig }) }) } }));
export const swapData = (tokenIn, amountIn, minOut, to) => call('0xa6220b66', [a(tokenIn), w(amountIn), w(minOut), a(to)]);
export const approveData = (spender, amount) => call('0x095ea7b3', [a(spender), w(amount)]);
export const approveAllData = (operator) => call('0xa22cb465', [a(operator), w(1)]);
const READ = { held: '0xa285aed7', supply: '0x18160ddd', r0: '0x443cb4bc', r1: '0x5a76f25e', fee: '0xddca3f43', lo: '0x5c5ac485', hi: '0x87e43840', hook: '0x7f5a7c7b', creator: '0x17773ebb' };
export const NAME = '0x06fdde03', noncesData = (who) => call('0x7ecebe00', [a(who)]);
export const textAt = (hex) => { const h = String(hex || '').slice(2), n = Number('0x' + (h.slice(64, 128) || '0')); return new TextDecoder().decode(new Uint8Array((h.slice(128, 128 + 2 * n).match(/../g) || []).map((x) => parseInt(x, 16)))); };
export const balanceData = (who) => call('0x70a08231', [a(who)]), allowanceData = (who, to) => call('0xdd62ed3e', [a(who), a(to)]), allowedAllData = (who, to) => call('0xe985e9c5', [a(who), a(to)]);
export const ethBalanceData = (who) => call('0x4d2301cc', [a(who)]), ownerData = (id) => call('0x6352211e', [w(id)]);
export const routeData = (vault) => call('0x988c8dcb', [a(vault)]), pairData = (x, y, n = 100) => call('0x84cc5873', [a(x), a(y), w(0), w(n)]);
// a pool's own record of its trades: the last `n` bars of `period` seconds (it keeps 256 of 300 and 256 of 14400), as words that trade/tape.js reads
export const tapeData = (period, n = 256) => call('0x29a65241', [w(period), w(n)]);

// ── answers ──
const word = (hex, i = 0) => { const s = String(hex || '').replace(/^0x/, '').slice(64 * i, 64 * (i + 1)); return s.length === 64 ? BigInt('0x' + s) : null; };
export const num = (hex, i = 0) => word(hex, i);
export const addressAt = (hex, i = 0) => { const v = word(hex, i); return v === null || v >> 160n ? null : '0x' + v.toString(16).padStart(40, '0'); };
const listed = (hex, at) => { const n = word(hex, 1); return n === null || n > 1000n ? [] : Array.from({ length: Number(n) }, (_, i) => at(hex, 2 + i)); };
export const addressesIn = (hex) => listed(hex, addressAt).filter(Boolean), wordsIn = (hex) => listed(hex, word).filter((x) => x !== null);
export const same = (x, y) => !!x && !!y && String(x).toLowerCase() === String(y).toLowerCase();
// what a pool is asked, and the pool the answers make: { address, first (whether the shares are its token0), r0, r1, supply, fee, lo, hi }, or null for one that does not answer
export const poolCalls = (pool) => ['r0', 'r1', 'supply', 'fee', 'lo', 'hi', 'hook', 'creator'].map((k) => ({ to: pool, data: READ[k] }));
export function poolFrom(address, first, out) {
  const [r0, r1, supply, fee, lo, hi, hook, creator] = out.map((x) => word(x));
  if ([r0, r1, supply, fee, lo, hi].some((x) => x === null)) return null;
  return { address, first, r0, r1, supply, fee, lo, hi, plain: hook === 0n && creator === 0n };
}
export const vaultCalls = (vault) => [{ to: vault, data: READ.supply }, { to: vault, data: READ.held }];
// The pool the page trades in: the first of `named` that is open (the one the vault's own lister prices it by, once one is set, then ours). With none, the deepest of the pair's, leaving out a pool
// that charges more than 3%, pays part of its fees elsewhere, or is small. Anyone may open a pool at any price: a small one at a silly price costs next to nothing to put there, and someone would
// sell into it. How deep a pool is does not change with its price, so a trade never moves the page to another one. DEEP is about four NFTs and their TAC when each is worth a hundred.
export const DEEP = 1600n * E18 * E18, depth = (p) => p.r0 * p.r1;
const deepest = (pools) => pools.sort((x, y) => (depth(y) > depth(x) ? 1 : depth(y) < depth(x) ? -1 : 0))[0] || null;
export function pickPool(pools, named = [], deep = DEEP) {      // (a collection whose one NFT is worth far more than a hundred TAC sets `deep` lower: one NFT opens its pool)
  const open = pools.filter((p) => p && p.supply > 0n && p.r0 > 0n && p.r1 > 0n);
  return named.map((a) => open.find((p) => same(p.address, a))).find(Boolean) || deepest(open.filter((p) => p.plain && p.fee <= 30000n && depth(p) >= deep));
}
// the pool besides that one in which this wallet has a share (`mine`), if any: whatever the page trades in, what someone put in can be taken out here
export const otherPool = (pools, main) => deepest(pools.filter((p) => p && p.mine > 0n && !same(p.address, main?.address)));

// Every vault at once, for the shelf: what each holds and what one of its NFTs costs in TAC at the pool its own page trades in (null while it has none).
export async function readVaults(many, kinds = Object.keys(VAULTS)) {
  const first = (v) => BigInt(v) < BigInt(TAC);
  const got = await many(kinds.flatMap((k) => { const v = VAULTS[k].vault; return [...vaultCalls(v), { to: POOLS, data: first(v) ? pairData(v, TAC) : pairData(TAC, v) }, { to: LISTER, data: routeData(v) }]; }));
  const found = kinds.map((k, i) => {
    const [supply, held, list, route] = got.slice(4 * i, 4 * i + 4), named = [same(addressAt(route, 1), TAC_ETH) ? addressAt(route) : null, VAULTS[k].pool].filter(Boolean), at = addressesIn(list);
    for (const x of named) if (!at.some((p) => same(p, x))) at.push(x);
    return { k, named, at, vault: { supply: num(supply), held: num(held) }, ok: list !== null };
  });
  const out = await many(found.flatMap((f) => f.at.flatMap(poolCalls)));
  let i = 0;
  return Object.fromEntries(found.map((f) => {
    const pools = f.at.map((p) => poolFrom(p, first(VAULTS[f.k].vault), out.slice(i, (i += 8))));
    if (!f.ok || f.vault.supply === null || f.vault.held === null) return [f.k, null];
    const pool = pickPool(pools, f.named, VAULTS[f.k].deep), { supply, held } = f.vault;
    return [f.k, { address: VAULTS[f.k].vault, held: Number(held), pool, price: pool ? (priceOf(pool) * (supply && held ? sharesFor(f.vault, 1) : E18)) / E18 : null, ...oneFor({ nft: VAULTS[f.k].vault, vault: { address: VAULTS[f.k].vault, supply, held }, pool }) }];
  }));
}

// The API's last reading of the vaults (worker/src/shop-vault-state.js) as something to ask instead of the chain: the contracts' own answers, call by call, and null for one it does not have.
export const answersOf = (reads) => async (calls) => calls.map((c) => reads[`${c.to}:${c.data}`.toLowerCase()] ?? null);

// What taking one out costs and putting one in sells for through the pool, both in TAC with every fee in. Null where the vault or pool cannot do it, or where so
// much of the worth is lost to the fee and the price that it is no price to quote.
const NOBODY = { address: ETH, shares: 0n, tac: 10n ** 30n, eth: 0n, lp: 0n, allow: {}, nfts: {} };
export function oneFor(S) {
  if (!S.pool || !S.vault.supply) return { buy: null, sell: null };
  const o = { ids: [1n], slip: 0, deadline: 0n }, fair = (p) => (p.error === undefined && p.lost < 0.15 ? p.tac : null);
  return { buy: fair(planTake(S, NOBODY, { ...o, pay: 'tac' })), sell: fair(planPut(S, NOBODY, { ...o, sell: true })) };
}

// ── the vault's shares ──
const up = (x, y) => (x + y - 1n) / y, min = (x, y) => (x < y ? x : y);
export function sqrt(n) { if (n < 2n) return n; let x = 1n << BigInt((n.toString(2).length + 1) >> 1); for (;;) { const y = (x + n / x) >> 1n; if (y >= x) return x; x = y; } }
// shares that `n` NFTs put in now would mint
export const sharesFor = (v, n) => (v.supply === 0n ? BigInt(n) * E18 : (BigInt(n) * v.supply) / v.held);
// shares it costs to take `n` out now, fee and all; null when the vault cannot give that many (one NFT always stays)
export function costOf(v, n) {
  let supply = v.supply, left = v.held, cost = 0n;
  if (BigInt(n) >= left) return n === 0 ? 0n : null;
  for (let i = 0; i < n; i++) {
    const worth = up(supply, left--), one = worth + up(worth * EXIT_FEE, E18);
    supply -= one - (worth * PROTOCOL_FEE) / E18; cost += one;
  }
  return cost;
}
// what the vault's lister has to hold before an NFT can be taken out for the TAC buyback (NFTVaultLister.mark): the cost of one, less the protocol's own part of the fee, which comes straight back
export const toSell = (v) => { const c = costOf(v, 1); return c === null ? null : c - (up(v.supply, v.held) * PROTOCOL_FEE) / E18; };
// the most NFTs these shares take out
export function coveredBy(v, shares) { let n = 0; while (n < MOST) { const c = costOf(v, n + 1); if (c === null || c > shares) break; n++; } return n; }

// ── the pool ──
// `sell`: the shares go in and TAC comes out; otherwise TAC (or, for the TAC/ETH pool, ETH) goes in. A pool's reserve and what its price band adds to it, both ways.
function sides(p, zeroIn) {
  const v0 = (p.supply * E18) / p.hi, v1 = (p.supply * p.lo) / E18;
  return zeroIn ? { rIn: p.r0, rOut: p.r1, vIn: v0, vOut: v1 } : { rIn: p.r1, rOut: p.r0, vIn: v1, vOut: v0 };
}
const inBand = (p, x, y) => { if (x === 0n) return false; const r = (y * E18 * E18) / x; return r >= p.lo * p.lo && r < (p.hi + 1n) * (p.hi + 1n); };
// what `amountIn` buys, and the pool after it: { out, next }; null for an amount the pool would refuse
export function swap(p, zeroIn, amountIn) {
  if (!p || !(amountIn > 0n)) return null;
  const { rIn, rOut, vIn, vOut } = sides(p, zeroIn), priced = (amountIn * (PIPS - p.fee)) / PIPS, out = (priced * (rOut + vOut)) / (rIn + vIn + priced);
  if (out === 0n || out > rOut) return null;
  const x = rIn + vIn + amountIn, y = rOut + vOut - out;
  if (!(zeroIn ? inBand(p, x, y) : inBand(p, y, x))) return null;
  return { out, next: { ...p, r0: zeroIn ? p.r0 + amountIn : p.r0 - out, r1: zeroIn ? p.r1 - out : p.r1 + amountIn } };
}
// the least that has to go in for `want` to come out; null when the pool does not hold that much
export function amountFor(p, zeroIn, want) {
  if (!p || !(want > 0n)) return want === 0n ? 0n : null;
  const { rIn, rOut, vIn, vOut } = sides(p, zeroIn);
  if (want >= rOut) return null;
  const priced = up(want * (rIn + vIn), rOut + vOut - want);
  let x = up(priced * PIPS, PIPS - p.fee);
  for (let i = 0; i < 4; i++) { const r = swap(p, zeroIn, x); if (!r) return null; if (r.out >= want) return x; x++; }
  return null;
}
export const sellShares = (p, shares) => swap(p, p.first, shares), buyShares = (p, tac) => swap(p, !p.first, tac), tacFor = (p, shares) => amountFor(p, !p.first, shares);
export const tacForEth = (te, wei) => swap(te, true, wei)?.out ?? null, ethForTac = (te, tac) => amountFor(te, true, tac), ethFromTac = (te, tac) => swap(te, false, tac)?.out ?? null;
// TAC for one share, times 1e18, before any fee; ETH for one TAC the same way
export const priceOf = (p) => { const { rIn, rOut, vIn, vOut } = sides(p, p.first); return ((rOut + vOut) * E18) / (rIn + vIn); };
export const ethPerTac = (te) => { const { rIn, rOut, vIn, vOut } = sides(te, false); return ((rOut + vOut) * E18) / (rIn + vIn); };

// The seeder's own split of what is added (NFTVaultSeeder._swapToRatio): part of the side over the pool's ratio is swapped, then both go in.
function swapPart(a0, b0, rIn, rOut, cIn, cOut, fee) {
  const d = rOut + b0;
  if (d === 0n) return 0n;
  const x = (a0 * rOut - b0 * rIn) / d;
  if (x === 0n) return 0n;
  const g = PIPS - fee, m = (cOut * (a0 + rIn)) / d, k = PIPS * cIn + g * (m - x);
  return min((sqrt(k * k + 4n * PIPS * g * x * cIn) - k) / (2n * g), a0);
}
// adding `shares` and `tac`: { lp, back: what comes back of each, value: in TAC at the price before, what it is worth once the price is back there, move: how far the price goes }
export function quoteAdd(p, shares, tac) {
  if (!p || shares + tac === 0n) return null;
  const v0 = (p.supply * E18) / p.hi, v1 = (p.supply * p.lo) / E18, S = p.first ? [p.r0, p.r0 + v0] : [p.r1, p.r1 + v1], Q = p.first ? [p.r1, p.r1 + v1] : [p.r0, p.r0 + v0];
  let s = shares, q = tac, now = p;
  if (s * Q[0] > q * S[0]) { const x = swapPart(s, q, S[0], Q[0], S[1], Q[1], p.fee), r = sellShares(p, x); if (r) { s -= x; q += r.out; now = r.next; } }
  else { const x = swapPart(q, s, Q[0], S[0], Q[1], S[1], p.fee), r = buyShares(p, x); if (r) { q -= x; s += r.out; now = r.next; } }
  const [rs, rq] = now.first ? [now.r0, now.r1] : [now.r1, now.r0], lp = min((s * now.supply) / rs, (q * now.supply) / rq);
  if (lp === 0n) return null;
  const at = priceOf(p), usedS = up(lp * rs, now.supply), usedQ = up(lp * rq, now.supply), back = { shares: s - usedS, tac: q - usedQ };
  // (trading brings the price back to where it was, and what the pool then holds is 2 * sqrt(reserves multiplied * price): what that takes is a cost of adding one side alone, like the fee)
  const value = (2n * sqrt((((rs + usedS) * at) / E18) * (rq + usedQ)) * lp) / (now.supply + lp) + worth(p, back.shares, back.tac);
  return { lp, back, value, move: Number(((priceOf(now) - at) * 1000000n) / at) / 1e6 };
}
// what `lp` takes out, on the side asked for: { shares, tac }
export function quoteRemove(p, lp, side = SIDE.both) {
  if (!p || !(lp > 0n) || lp > p.supply) return null;
  const x0 = (lp * p.r0) / p.supply, x1 = (lp * p.r1) / p.supply, left = { ...p, r0: p.r0 - x0, r1: p.r1 - x1, supply: p.supply - lp };
  let shares = p.first ? x0 : x1, tac = p.first ? x1 : x0;
  if (side === SIDE.shares) { const r = buyShares(left, tac); if (r) { shares += r.out; tac = 0n; } }
  else if (side === SIDE.quote) { const r = sellShares(left, shares); if (r) { tac += r.out; shares = 0n; } }
  return { shares, tac };
}

// ── floors ──
// `slip`: how much worse than the quote is still taken, in thousandths (10 is 1%)
export const less = (x, slip) => (x * BigInt(1000 - slip)) / 1000n, more = (x, slip) => up(x * BigInt(1000 + slip), 1000n);
// `seen`: the plan that was on the screen when the button was pressed. What is sent is worked out from the chain as it is by then, and never asks for more, nor settles for less, than that one said.
const MOVED = 'The price has moved. Look at it again.', floorOf = (x, slip, was) => (was > less(x, slip) ? was : less(x, slip)), capOf = (x, was) => (was !== undefined && x > was ? was : x);
// The part of what goes in that does not come out again, both counted in TAC at the prices before the trade: the pools' fees and how far the trade itself moves them. 0.03 is 3%.
export const lost = (put, got) => (put > got && put > 0n ? Number(((put - got) * 1000000n) / put) / 1e6 : 0);
const worth = (p, shares, tac) => (shares * priceOf(p)) / E18 + tac, inTac = (te, wei) => (wei * E18) / ethPerTac(te);

// ── plans: what each button sends ──
// `S`: { nft, vault: { address, supply, held }, pool, te (the TAC/ETH pool) }; `me`: { address, shares, tac, eth, lp, allow: { sharesSeeder, sharesPool, tacSeeder, lpSeeder }, nfts: { vault, seeder } }.
// A plan is { calls: [{ to, data, value, what, step }], ... figures } or { error }. `step` marks a call that only allows the next one.
const fail = (error) => ({ error });
const allowNfts = (S, me, whom, word1) => (me.nfts?.[whom] ? [] : [{ to: S.nft, data: approveAllData(whom === 'vault' ? S.vault.address : SEEDER), what: `let the ${whom === 'vault' ? 'vault' : 'pool helper'} take the ${word1} you choose (once)`, step: true }]);
const allow = (token, have, spender, amount, what) => (amount === 0n || (have ?? 0n) >= amount ? [] : [{ to: token, data: approveData(spender, amount), what, step: true }]);

const few = (p, need, name) => `The pool holds ${text(p.first ? p.r0 : p.r1)} ${name.symbol}, and this takes ${text(need)}.`;
// Take NFTs out of the vault. The wallet's own shares go first (`own`: use them); what is missing is bought in the pool with ETH or TAC, and what is bought over comes back as shares.
export function planTake(S, me, { ids, pay = 'eth', own = true, slip = 10, deadline, seen, name = VAULTS.habit }) {
  const n = ids.length, cost = costOf(S.vault, n);
  if (!n) return fail(`Pick ${name.a || 'a'} ${name.one}.`);
  if (n > MOST) return fail(`Take up to ${MOST} at a time.`);
  if (cost === null) return fail(`One ${name.one} always stays in the vault.`);
  const use = own ? min(me.shares, cost) : 0n, need = cost - use;
  if (need === 0n) return { calls: [{ to: S.vault.address, data: withdrawData(ids, me.address), value: 0n, what: `take ${n === 1 ? `the ${name.one}` : `${n} ${name.many}`} out` }], cost, use, need, over: 0n, tac: 0n, eth: 0n, lost: 0 };
  if (!S.pool) return fail(`You need ${text(cost)} ${name.symbol} for that, and there is no pool to buy it in yet.`);
  const exact = tacFor(S.pool, need);
  if (exact === null) return fail(few(S.pool, need, name));
  let tac = capOf(more(exact, slip), pay === 'eth' ? undefined : seen?.tac), eth = 0n;
  const approve = allow(S.vault.address, me.allow?.sharesSeeder, SEEDER, use, `let the pool helper use ${text(use)} ${name.symbol}`), base = { nft: S.nft, pool: S.pool.address, shares: use, ids, minShares: need, to: me.address, deadline };
  const calls = [];
  let args = null;
  if (pay === 'eth') {
    eth = ethForTac(S.te, tac);
    if (!eth) return fail('The TAC/ETH pool does not hold that much.');
    eth = capOf(eth, seen?.eth); tac = tacForEth(S.te, eth) ?? 0n;       // (one wei of ETH buys more than one of TAC)
    args = { ...base, via: TAC_ETH, minQuote: exact };
    calls.push({ to: SEEDER, data: buyData(args), value: eth, what: `buy ${n === 1 ? `the ${name.one}` : `${n} ${name.many}`}` });
  } else {
    args = { ...base, amount: tac };
    calls.push(...allow(TAC, me.allow?.tacSeeder, SEEDER, tac, `let the pool helper use ${text(tac)} TAC`), { to: SEEDER, data: buyData(args), value: 0n, what: `buy ${n === 1 ? `the ${name.one}` : `${n} ${name.many}`}` });
  }
  if (tac < exact) return fail(MOVED);
  const got = buyShares(S.pool, tac)?.out;
  if (!got) return fail(few(S.pool, need, name));
  calls.unshift(...bySeeder(approve, S.vault.address, use, buyData, args));
  return { calls, cost, use, need, over: got - need, tac: pay === 'eth' ? 0n : tac, eth, lost: lost(pay === 'eth' ? inTac(S.te, eth) : tac, worth(S.pool, got, 0n)) };
}
// Buy shares with an amount of ETH or TAC.
export function planBuyShares(S, me, { amount, pay = 'eth', slip = 10, deadline, seen, name = VAULTS.habit }) {
  if (!S.pool) return fail('There is no pool yet.');
  if (!(amount > 0n)) return fail('Name an amount.');
  const tac = pay === 'eth' ? tacForEth(S.te, amount) : amount, got = tac && buyShares(S.pool, tac)?.out;
  if (!got) return fail('That amount is too small, or more than the pool can fill.');
  const least = floorOf(got, slip, seen?.least), base = { nft: S.nft, pool: S.pool.address, minShares: least, to: me.address, deadline }, what = `buy ${text(got)} ${name.symbol}`;
  if (got < least) return fail(MOVED);
  const calls = pay === 'eth' ? [{ to: SEEDER, data: buyData({ ...base, via: TAC_ETH, minQuote: less(tac, slip) }), value: amount, what }]
    : [...bySwap(allow(TAC, me.allow?.tacSeeder, SEEDER, amount, `let the pool helper use ${text(amount)} TAC`), S.pool.address, TAC, S.vault.address, amount, least, me.address), { to: SEEDER, data: buyData({ ...base, amount }), value: 0n, what }];
  return { calls, got, least, tac, lost: lost(pay === 'eth' ? inTac(S.te, amount) : tac, worth(S.pool, got, 0n)) };
}
// The same buys paid from coin held in Starfish (vault-starfish.js): it leaves as one exit of ETH or TAC, and the relay runs the buy once that has landed, tens of
// minutes on. So the price may have moved: the buy asks for what it must get and spends everything it is sent, and what it buys over that comes back as shares.
export const STAR_MOST = 3;                         // NFTs in one such buy (server/starfish-swap.mjs `BUY_MOST`)
export function planStar(S, { what = 'nft', pay = 'eth', ids = [], amount = 0n, slip = 50, name = VAULTS.habit }) {
  if (!S.pool) return fail('There is no pool yet.');
  if (what === 'token') {
    if (!(amount > 0n)) return fail('Name an amount.');
    const tac = pay === 'eth' ? tacForEth(S.te, amount) : amount, got = tac && buyShares(S.pool, tac)?.out;
    if (!got) return fail('That amount is too small, or more than the pool can fill.');
    return { what, pay, ids: [], spend: amount, got, least: less(got, slip), minQuote: pay === 'eth' ? less(tac, slip) : 0n, tac, lost: lost(pay === 'eth' ? inTac(S.te, amount) : tac, worth(S.pool, got, 0n)) };
  }
  const n = ids.length, cost = costOf(S.vault, n);
  if (!n) return fail(`Pick ${name.a || 'a'} ${name.one}.`);
  if (n > STAR_MOST) return fail(`From Starfish, take up to ${STAR_MOST} at a time.`);
  if (cost === null) return fail(`One ${name.one} always stays in the vault.`);
  const exact = tacFor(S.pool, cost);
  if (exact === null) return fail(few(S.pool, cost, name));
  let tac = more(exact, slip), spend = tac;
  if (pay === 'eth') { spend = ethForTac(S.te, tac); if (!spend) return fail('The TAC/ETH pool does not hold that much.'); tac = tacForEth(S.te, spend) ?? 0n; }
  const got = buyShares(S.pool, tac)?.out ?? 0n, paid = pay === 'eth' ? inTac(S.te, spend) : tac;
  return { what, pay, ids, spend, got, least: cost, cost, over: got > cost ? got - cost : 0n, minQuote: pay === 'eth' ? exact : 0n, tac, lost: lost(paid, worth(S.pool, got, 0n)) };
}
/// The one call of the intent that runs `p` with `wei` of the coin (the exit less the relay's fee), paid to `to`.
export function starCalls(S, p, { wei, to, deadline }) {
  const eth = p.pay === 'eth';
  const data = buyData({ nft: S.nft, pool: S.pool.address, via: eth ? TAC_ETH : ETH, minQuote: p.minQuote, amount: eth ? 0n : wei, ids: p.ids, minShares: p.least, to, deadline });
  return [{ target: SEEDER, value: eth ? wei : 0n, token: eth ? ETH : TAC, amount: eth ? 0n : wei, push: false, data }];
}
// Put NFTs in for shares, and with `sell` trade those shares for TAC at once.
export function planPut(S, me, { ids, sell = false, pay = 'tac', slip = 10, seen, name = VAULTS.habit }) {
  const n = ids.length;
  if (!n) return fail(`Pick ${name.a || 'a'} ${name.one} of yours.`);
  if (n > MOST) return fail(`Deposit up to ${MOST} at a time.`);
  const shares = sharesFor(S.vault, n), calls = [...allowNfts(S, me, 'vault', name.many), { to: S.vault.address, data: depositData(ids, me.address), value: 0n, what: `deposit ${n === 1 ? `the ${name.one}` : `${n} ${name.many}`} in the vault` }];
  if (!sell) return { calls, shares, tac: 0n, lost: 0 };
  const s = planSellShares(S, me, { amount: shares, pay, slip, seen, name, fresh: true });
  return s.error ? s : { ...s, calls: [...calls, ...s.calls], shares };
}
export function planSellShares(S, me, { amount, pay = 'tac', slip = 10, seen, name = VAULTS.habit, fresh = false }) {
  if (!S.pool) return fail('There is no pool to sell in yet.');
  if (!(amount > 0n)) return fail('Name an amount.');
  if (!fresh && amount > me.shares) return fail(`You hold ${text(me.shares)} ${name.symbol}.`);
  const got = sellShares(S.pool, amount)?.out;
  if (!got) return fail('That is more than the pool can take.');
  const least = floorOf(got, slip, seen?.least);
  if (got < least) return fail(MOVED);
  if (pay === 'eth') {
    const eth = ethFromTac(S.te, least), leastEth = eth && floorOf(eth, slip, seen?.leastEth), args = { pool: S.pool.address, token: S.vault.address, amount, least, leastEth, who: me.address };
    if (!eth) return fail('That amount is too small, or more than the TAC/ETH pool can fill.');
    if (eth < leastEth) return fail(MOVED);
    const step = allow(S.vault.address, me.allow?.sharesRouter, ZROUTER, amount, `let the router take ${text(amount)} ${name.symbol}`).map((c) => ({ ...c, permit: { token: S.vault.address, spender: ZROUTER, value: amount, use: (act, sig, deadline) => ({ ...act, data: sellForEthData({ ...args, sig, deadline }) }) } }));
    return { calls: [...step, { to: ZROUTER, data: sellForEthData(args), value: 0n, what: `sell ${text(amount)} ${name.symbol} for ETH` }], shares: amount, eth, leastEth, tac: got - least, least, lost: lost(worth(S.pool, amount, 0n), inTac(S.te, eth) + got - least) };
  }
  return { calls: [...bySwap(allow(S.vault.address, me.allow?.sharesPool, S.pool.address, amount, `let the pool take ${text(amount)} ${name.symbol}`), S.pool.address, S.vault.address, TAC, amount, least, me.address), { to: S.pool.address, data: swapData(S.vault.address, amount, least, me.address), value: 0n, what: `sell ${text(amount)} ${name.symbol} for TAC` }],
    shares: amount, tac: got, least, lost: lost(worth(S.pool, amount, 0n), got) };
}
// Add liquidity from any mix of the wallet's NFTs, shares, TAC and ETH.
export function planAdd(S, me, { ids = [], shares = 0n, tac = 0n, eth = 0n, slip = 10, deadline, seen, name = VAULTS.habit }) {
  if (!S.pool) return fail('There is no pool yet.');
  if (ids.length > MOST) return fail(`Add up to ${MOST} ${name.many} at a time.`);
  if (shares > me.shares) return fail(`You hold ${text(me.shares)} ${name.symbol}.`);
  if (tac > me.tac) return fail(`You hold ${text(me.tac)} TAC.`);
  const quoteBought = eth > 0n ? tacForEth(S.te, eth) : 0n;
  if (quoteBought === null) return fail('That amount of ETH is too small, or more than the pool can fill.');
  const s = shares + (ids.length ? sharesFor(S.vault, ids.length) : 0n), t = tac + quoteBought;
  if (s + t === 0n) return fail(`Add ${name.many}, ${name.symbol}, TAC or ETH.`);
  const q = quoteAdd(S.pool, s, t);
  if (!q) return fail('That is too little to add.');
  const least = floorOf(q.lp, slip, seen?.least);
  if (q.lp < least) return fail(MOVED);
  const args = { nft: S.nft, pool: S.pool.address, ...(eth > 0n ? { via: TAC_ETH, minQuote: less(quoteBought, slip) } : {}), ids, shares, amount: tac, minLP: least, to: me.address, deadline };
  const calls = [...(ids.length ? allowNfts(S, me, 'seeder', name.many) : []), ...bySeeder(allow(S.vault.address, me.allow?.sharesSeeder, SEEDER, shares, `let the pool helper use ${text(shares)} ${name.symbol}`), S.vault.address, shares, addData, args), ...allow(TAC, me.allow?.tacSeeder, SEEDER, tac, `let the pool helper use ${text(tac)} TAC`),
    { to: SEEDER, data: addData(args), value: eth, what: 'add the liquidity' }];
  return { calls, ...q, least, shares: s, tac: t, lost: lost(worth(S.pool, s, tac + (eth > 0n ? inTac(S.te, eth) : 0n)), q.value) };
}
export function planRemove(S, me, { lp, side = SIDE.both, ids = [], slip = 10, deadline, seen, name = VAULTS.habit }) {
  if (!S.pool) return fail('There is no pool yet.');
  if (!(lp > 0n) || lp > me.lp) return fail('Name how much to take out.');
  const q = quoteRemove(S.pool, lp, side), half = quoteRemove(S.pool, lp);
  if (!q || !half) return fail('That is too little to take out.');
  const cost = ids.length ? costOf(S.vault, ids.length) : 0n;
  if (cost === null) return fail(`One ${name.one} always stays in the vault.`);
  // (NFTs are paid for from the shares that come out, and the least of those is what has to cover them)
  const least = { shares: side === SIDE.quote ? 0n : floorOf(q.shares, slip, seen?.least?.shares), tac: side === SIDE.shares ? 0n : floorOf(q.tac, slip, seen?.least?.tac) };
  if (q.shares < least.shares || q.tac < least.tac) return fail(MOVED);
  if (cost > least.shares) return fail(`That takes out ${text(q.shares)} ${name.symbol}: enough for ${coveredBy(S.vault, least.shares)} ${name.many}.`);
  const args = { nft: S.nft, pool: S.pool.address, lp, side, ids, minShares: least.shares, minAmount: least.tac, to: me.address, deadline };
  return { calls: [...bySeeder(allow(S.pool.address, me.allow?.lpSeeder, SEEDER, lp, 'let the pool helper take the pool share'), S.pool.address, lp, removeData, args), { to: SEEDER, data: removeData(args), value: 0n, what: 'take the liquidity out' }],
    shares: q.shares - cost, tac: q.tac, cost, least, lost: lost(worth(S.pool, half.shares, half.tac), worth(S.pool, q.shares, q.tac)) };
}
// Open the pool: the wallet's NFTs against `price` TAC for each share they mint.
export function planOpen(S, me, { ids, price, deadline, name = VAULTS.habit }) {
  if (S.pool) return fail('There is a pool already: add to it.');
  if (!ids.length) return fail(`Pick the ${name.many} to deposit.`);
  if (ids.length > MOST) return fail(`Open it with up to ${MOST} ${name.many}, and add the rest after.`);
  if (!(price > 0n)) return fail(`Name the price of one ${name.one} in TAC.`);
  const shares = sharesFor(S.vault, ids.length), tac = (shares * price) / E18, enough = (n) => { const x = sharesFor(S.vault, n); return x * ((x * price) / E18) >= (name.deep || DEEP); };
  if (!enough(ids.length)) { let n = ids.length; while (n <= MOST && !enough(n)) n++; return fail(n > MOST ? 'At that price the pool would be too small to trade in.' : `At that price a pool needs ${n} ${name.many} to be worth trading in.`); }
  if (tac > me.tac) return { ...fail(`That needs ${text(tac)} TAC, and you hold ${text(me.tac)}.`), shares, tac };
  return { calls: [...allowNfts(S, me, 'seeder', name.many), ...allow(TAC, me.allow?.tacSeeder, SEEDER, tac, `let the pool helper use ${text(tac)} TAC`), { to: SEEDER, data: seedData({ nft: S.nft, ids, amount: tac, to: me.address, deadline }), value: 0n, what: 'open the pool' }], shares, tac };
}

// ── the chart ──
// A pool's trades as the price each one left behind, oldest first. An event says what went in and what came out, so its price is the average the trade was made at, the fee inside: by that a small
// buy after a big sale reads as one more drop. In a full-range pool the average, the fee taken off, is halfway (by ratio) between the price before and the one after, so each trade's own is had
// from the price now, newest first; adding and leaving move no price. `head`: { r0, r1, fee } of the pool, read at the last block the events go to; `first`: the shares are its token0.
export const SWAPPED = '0x2a9237ff5aa599ef4c5ee4b1142b53429d5755e2685fe6288b2e3320202115f5';
export function tradesOf(logs, head, first) {
  const keep = 1 - Number(head.fee) / 1e6, out = []; let after = Number(first ? head.r1 : head.r0) / Number(first ? head.r0 : head.r1);
  const list = logs.map((l) => ({ block: Number(l.blockNumber), i: Number(l.logIndex), t: Number(l.blockTimestamp), buy: same('0x' + l.topics[1].slice(26), TAC), got: Number(word(l.data, 0)), gave: Number(word(l.data, 1)) })).sort((x, y) => y.block - x.block || y.i - x.i);
  for (const { t, buy, got, gave } of list) {
    if (!(t > 0 && got > 0 && gave > 0)) return null;
    const paid = buy ? got / gave : gave / got, mid = buy ? paid * keep : paid / keep, was = (mid * mid) / after, open = buy ? Math.min(was, after) : Math.max(was, after);      // (a trade of dust pays a rounded-up fee: a buy never lowers the price, nor a sale raises it)
    out.unshift({ t, open, close: after, low: Math.min(open, after), high: Math.max(open, after), vol: (buy ? gave : got) / 1e18, n: 1, paid }); after = open;
  }
  return out;
}
// The price from `from` to `now` as `n` evenly spaced points, each the last trade's price by then: a pool with a few trades draws across the whole width, not as two dots in the middle.
// With no price before `from` (`before` null) the line starts at the first trade's opening price. A trade's volume and count sit on the point that first shows it; the last point is the price now.
export function linePoints(bars, from, now, before, spot, n = 120) {
  if (!(now > from) || (before === null && !bars.length)) return [];
  const step = (now - from) / (n - 1), out = [];
  let last = before ?? bars[0].open ?? bars[0].close, i = 0;
  while (before !== null && i < bars.length && bars[i].t < from) last = bars[i++].close;
  for (let k = 0; k < n; k++) {
    const t = from + k * step;
    let vol = 0, count = 0;
    while ((k || before !== null) && i < bars.length && (bars[i].t <= t || k === n - 1)) { last = bars[i].close; vol += bars[i].vol; count += bars[i].n; i++; }
    out.push({ t, close: k === n - 1 ? spot : last, vol, n: count });
  }
  return out;
}

// ── words ──
// an amount to read: four significant digits under one, two decimals over a hundred, cut rather than rounded up
export function text(v, dp = null) {
  const n = BigInt(v), s = n < 0n ? -n : n, whole = s / E18, f = (s % E18).toString().padStart(18, '0');
  const places = dp ?? (whole >= 100n ? 2 : whole >= 1n ? 4 : Math.min(18, f.length - f.replace(/^0+/, '').length + 4)), frac = f.slice(0, places).replace(/0+$/, '');
  return `${n < 0n ? '-' : ''}${whole.toString().replace(/\B(?=(\d{3})+$)/g, ',')}${frac ? `.${frac}` : ''}`;
}
// a price as the whole shop says it: to the nearest, with fewer decimals the larger it is
export const sayPrice = (v) => { const dp = v >= 100n * E18 ? 0 : v >= 10n * E18 ? 1 : 2; return text(v + 5n * 10n ** BigInt(17 - dp), dp); };
export const percent = (x) => `${x >= 0.1 ? Math.round(x * 100) : (x * 100).toFixed(1).replace(/\.0$/, '')}%`;
// what a refused call says, by the contracts' own names for it
const SAID = { '0x7dd37f70': 'The price moved past what you allowed.', '0xbb2875c3': 'The price moved past what you allowed.', '0x203d82d8': 'It waited too long. Try again.', '0xbb55fd27': 'The price moved past what you allowed.', '0x37c8a83c': 'That is more than the pool can fill.', '0x1f2a2005': 'That amount is too small.' };
export const refusal = (data) => SAID[String(data || '').slice(0, 10).toLowerCase()] || null;
