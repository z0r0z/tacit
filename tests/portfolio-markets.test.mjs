// The Portfolio did not show liquidity added on the vault page: a wallet with half of the TACE / ETH market (3.2 ETH) saw "No liquidity, farm or loan yet"
// and a total without it (2026-12-13). The page read the farm's pool, its own private pools and the farm, never the vault tokens' markets.
// Now loadMarkets finds every market the factory holds for TACD and TACE (marketPools, leaving out what dapp/vault/pools.js leaves out) and reads the
// wallet's shares in each, started beside the farm read but not waited for; portfolio.js marketRows makes the rows. Pinned here by running the page's own
// functions against a stand-in chain.
//   node --test tests/portfolio-markets.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { frontPage } from './lib/front-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = frontPage(path.join(here, '..', 'dapp', 'index.html'));
const between = (from, to) => {
  const a = page.indexOf(from), b = page.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`cannot find ${JSON.stringify(from)} .. ${JSON.stringify(to)} in dapp/index.html`);
  return page.slice(a, b);
};
const run = (src, scope, expose) => new Function('scope', `with (scope) { ${src}\nreturn { ${expose} }; }`)(new Proxy(scope, { has: (t, k) => typeof k === 'string' && k in t }));

const loadSrc = between('function marketPools() {', 'const loadFarms = (force');
const readFromSrc = between('async function readFrom(', '\n}\n') + '\n}\n';
const stateSrc = between('const MKT = {', 'const mktWho') + between('const mktWho', '\n');
const SEL = Object.fromEntries([...between('const SEL = {', '\n};').matchAll(/(\w+): '([0-9a-f]{8})'/g)].map((m) => [m[1], m[2]]));
const POOLS_JS = readFileSync(path.join(here, '..', 'dapp', 'vault', 'pools.js'), 'utf8');

const hex = (n) => BigInt(n).toString(16).padStart(64, '0');
const addr = (n) => '0x' + n.toString(16).padStart(40, '0');
const word = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const ZERO = addr(0), E18 = 10n ** 18n;
const ADDR = { marketFactory: addr(0xf), tacd: addr(0xd), tace: addr(0xe), usdc: addr(0xc), precisionPool: addr(0x300), multicall: addr(0x3ca) };
const ME = addr(0xa1), ALSO = addr(0xa2);
// the chain: a TACD / USDC market (USDC first), a TACD market against some other token, a TACE / ETH market (ether first), a TACE / ETH market with a hook,
// and a listed pool that does not answer for its tokens
const P_USD = addr(0x101), P_ODD = addr(0x102), P_ETH = addr(0x103), P_HOOK = addr(0x104), P_BAD = addr(0x105);
const SIDES = { [P_USD]: [ADDR.usdc, ADDR.tacd], [P_ODD]: [addr(0x77), ADDR.tacd], [P_ETH]: [ZERO, ADDR.tace], [P_HOOK]: [ZERO, ADDR.tace, addr(0x99)], [P_BAD]: null };
const POOL = { [P_USD]: { r0: 100n * 10n ** 6n, r1: 300n * E18, supply: 10n * E18 }, [P_ETH]: { r0: 6n * E18, r1: E18 / 20n, supply: 60n * E18 }, [ADDR.precisionPool]: { r0: 10n * E18, r1: 40000n * E18, supply: 100n * E18 } };

function world({ who = { wallet: ME, acct: { address: ALSO } }, broken = null, listed = { [ADDR.tacd]: [P_USD, P_ODD], [ADDR.tace]: [P_ETH, P_HOOK, P_BAD] }, hold = false, floor = 0, heads = [], nfts = null } = {}) {
  const log = { reads: 0, slices: [], gates: [], blocks: [] }, clock = { t: 1_800_000_000_000 }, chain = { head: 1000 };
  const shares = { [P_USD]: { [ME]: E18 }, [P_ETH]: { [ME]: 20n * E18, [ALSO]: 10n * E18 }, [ADDR.precisionPool]: { [ALSO]: 5n * E18 } };
  // `heads`: the block each read of the shares is answered at, in turn (a node that is behind answers at an older one)
  const multicall = async (calls, block = 'latest') => {
    log.reads++;
    if (calls.some((c) => c.data.startsWith(SEL.reserve0))) log.blocks.push(block);
    const out = calls.map(({ to, data }) => {
      const sel = data.slice(0, 8), arg = (i) => '0x' + data.slice(8 + 64 * i + 24, 8 + 64 * (i + 1));
      if (broken === sel) return null;
      if (to === ADDR.marketFactory && sel === SEL.countFor) return '0x' + hex((listed[arg(0)] || []).length);
      if (to === ADDR.marketFactory && sel === SEL.sliceFor) {
        log.slices.push(Number(BigInt(arg(2))));
        const l = (listed[arg(0)] || []).slice(Number(BigInt(arg(1))), Number(BigInt(arg(2))));
        return '0x' + hex(32) + hex(l.length) + l.map(word).join('');
      }
      if ([SEL.token0, SEL.token1, SEL.hook].includes(sel)) { const s = SIDES[to] ?? [addr(0x55), addr(0x56)]; return s === null ? null : '0x' + word(s[[SEL.token0, SEL.token1, SEL.hook].indexOf(sel)] || ZERO); }
      if (sel === SEL.reserve0) return '0x' + hex(POOL[to].r0);
      if (sel === SEL.reserve1) return '0x' + hex(POOL[to].r1);
      if (sel === SEL.totalSupply) return '0x' + hex(POOL[to].supply);
      if (sel === SEL.balanceOf) return '0x' + hex(shares[to]?.[arg(0)] ?? 0n);
      if (sel === SEL.blockNumber) return '0x' + hex(heads.length ? heads.shift() : chain.head);
      return '0x' + hex(0);
    });
    // `hold`: a read of the shares waits until the test lets it answer (what it answers is fixed when it is asked)
    if (hold && calls.some((c) => c.data.startsWith(SEL.reserve0))) await new Promise((r) => log.gates.push(r));
    return out;
  };
  const scope = {
    Date: { now: () => clock.t }, ADDR, SEL, ZERO, multicall, RPCS: ['a'], notLight: () => ['b'], seenFloor: () => floor, sleep: (ms) => (ms >= 5e3 ? new Promise(() => {}) : Promise.resolve()), S: { wallet: who.wallet, acct: who.acct }, dashed: 0, PFP: { on: !!nfts }, nftReady: async () => nfts,
    addrWord: word, word: (v) => hex(v), wordAt: (h, i) => BigInt('0x' + String(h).replace(/^0x/, '').slice(i * 64, i * 64 + 64)), strip: (h) => String(h).replace(/^0x/, ''),
  };
  scope.dashSoon = () => { scope.dashed++; };
  const fns = run(readFromSrc + '\n' + stateSrc + '\n' + loadSrc, scope, 'MKT, marketPools, loadMarkets, mktWho, nftHere');
  return { ...fns, scope, log, clock, shares };
}
const tick = () => new Promise((r) => setImmediate(r));
const until = async (ok) => { for (let i = 0; i < 1000 && !ok(); i++) await tick(); assert.ok(ok(), 'the read never got that far'); };

test('the selectors are the vault page\'s, and token0 / token1 / hook are what their names hash to', () => {
  for (const k of ['countFor', 'sliceFor', 'token0', 'token1', 'hook', 'reserve0', 'reserve1', 'totalSupply']) assert.match(POOLS_JS, new RegExp(`\\b${k}: '0x${SEL[k]}'`), k);
  for (const k of ['token0', 'token1', 'hook']) assert.equal(SEL[k], Buffer.from(keccak_256(`${k}()`)).subarray(0, 4).toString('hex'), k);
});

test('every market of TACD against USDC and of TACE against ether is found, with which side the token is; what the vault page leaves out is left out here', async () => {
  const w = world();
  assert.deepEqual(await w.marketPools(), [{ vault: 'usd', pool: P_USD, synthIs0: false }, { vault: 'eth', pool: P_ETH, synthIs0: false }],
    'a market against another token, one with a hook, and one that does not say its tokens are not counted, and they do not hide the others');
});

test('no more than 32 markets of a token are listed', async () => {
  const many = Array.from({ length: 40 }, (_, i) => addr(0x200 + i));
  const w = world({ listed: { [ADDR.tacd]: many, [ADDR.tace]: [P_ETH] } });
  await w.marketPools();
  assert.deepEqual(w.log.slices, [32, 1]);
});

test('the shares of the wallet and of the account behind it are read and added up, for both of them', async () => {
  const w = world();
  await w.loadMarkets();
  assert.equal(w.MKT.who, [ME, ALSO].join());
  assert.deepEqual(w.MKT.held, [
    { vault: 'usd', pool: P_USD, synthIs0: false, r0: 100n * 10n ** 6n, r1: 300n * E18, supply: 10n * E18, mine: E18 },
    { vault: 'eth', pool: P_ETH, synthIs0: false, r0: 6n * E18, r1: E18 / 20n, supply: 60n * E18, mine: 30n * E18 },
    { vault: 'tac', pool: ADDR.precisionPool, r0: 10n * E18, r1: 40000n * E18, supply: 100n * E18, mine: 5n * E18 },
  ]);
  assert.equal(w.MKT.failed, null);
  assert.equal(w.scope.dashed, 1, 'and the page is drawn again');
});

test('the TAC / ETH pool\'s shares are the wallet\'s whichever of the two holds them, and are read when no vault market is listed', async () => {
  const w = world({ listed: {} });
  await w.loadMarkets();
  assert.deepEqual(w.MKT.held.map((m) => [m.vault, m.mine]), [['tac', 5n * E18]], 'the account holds them, the wallet does not');
  w.shares[ADDR.precisionPool][ME] = 2n * E18;
  await w.loadMarkets();
  assert.equal(w.MKT.held[0].mine, 7n * E18, 'both are added up');
});

test('a node that is behind the newest block this page has seen is asked again, and the shares are the newer answer', async () => {
  const w = world({ floor: 1000, heads: [990] });
  await w.loadMarkets();
  assert.equal(w.log.blocks.length, 2, 'the shares were read twice');
  assert.equal(w.log.blocks[0], 'latest');
  const fine = world({ floor: 1000 });
  await fine.loadMarkets();
  assert.equal(fine.log.blocks.length, 1, 'a node that is not behind is asked once');
});

test('the markets are found once and kept for five minutes: a read after that is one request', async () => {
  const w = world();
  await w.loadMarkets();
  assert.equal(w.log.reads, 4, 'count, list, sides, then the shares');
  await w.loadMarkets();
  assert.equal(w.log.reads, 5);
  w.clock.t += 300e3;
  await w.loadMarkets();
  assert.equal(w.log.reads, 9, 'found again after five minutes');
});

test('a read that fails is said to have failed for that wallet, keeps nothing it did not read, and the next read that works clears it', async () => {
  const w = world({ broken: SEL.balanceOf });
  await assert.rejects(w.loadMarkets());
  assert.equal(w.MKT.failed, [ME, ALSO].join());
  assert.equal(w.MKT.who, null);
  assert.equal(w.scope.dashed, 1, 'and the page is drawn again, to say so');
  const f = world({ broken: SEL.countFor });
  await assert.rejects(f.loadMarkets());
  assert.equal(f.MKT.at, 0, 'markets that were not found are looked for again next time');
  const ok = world();
  ok.MKT.failed = [ME, ALSO].join();
  await ok.loadMarkets();
  assert.equal(ok.MKT.failed, null);
});

test('a read that finishes after a newer one is dropped', async () => {
  const w = world({ hold: true });
  const first = w.loadMarkets();
  await until(() => w.log.gates.length >= 1);
  w.shares[P_ETH][ME] = 25n * E18;                     // the wallet adds liquidity; the second read sees it
  const second = w.loadMarkets();
  await until(() => w.log.gates.length >= 2);
  w.log.gates[1]();
  await second;
  w.log.gates[0]();
  await first;
  assert.equal(w.MKT.held.find((m) => m.pool === P_ETH).mine, 35n * E18);
});

test('a read for a wallet that has been switched away from is dropped', async () => {
  const w = world();
  const p = w.loadMarkets();
  w.scope.S.wallet = addr(0xb0); w.scope.S.acct = null;
  await p;
  assert.equal(w.MKT.who, null);
  assert.equal(w.MKT.failed, null);
});

// (front/gallery.js's side of it, as little as it takes: two calls of its own, and what it was given back)
const gallery = () => { const g = { given: [], asked: [], ask: (holders) => { g.asked.push(holders.join()); return { calls: [{ to: addr(0xe1), data: SEL.balanceOf + word(ME) }, { to: addr(0xe2), data: 'deadbeef' }], take: (out) => g.given.push(out) }; } }; return g; };
test('with the Portfolio open its NFTs are counted in the same read, and are given their own answers and no others', async () => {
  const g = gallery(), w = world({ nfts: g });
  await w.loadMarkets();
  assert.equal(w.log.reads, 4, 'count, list, sides, then the shares and the NFTs together');
  assert.deepEqual(g.asked, [[ME, ALSO].join()]);
  assert.deepEqual(g.given, [['0x' + hex(0), '0x' + hex(0)]]);
  assert.equal(w.MKT.held.length, 3); assert.equal(w.MKT.nfts, [ME, ALSO].join());
  const off = world(); await off.loadMarkets(); assert.equal(off.MKT.nfts, null, 'and elsewhere they are not asked about');
});

test('a gallery that comes later than the read waits for it is counted in another one, made when it is there, and in no more than that', async () => {
  const g = gallery(), w = world({ nfts: g }), here = [];
  Object.assign(w.scope, { sleep: async () => {}, nftReady: () => new Promise((r) => here.push(r)), NFTG: { bad: true }, painted: 0, paintPfPage: () => { w.scope.painted++; } });
  await w.loadMarkets();
  assert.equal(w.MKT.held.length, 3, 'the markets did not wait for it'); assert.equal(w.MKT.nfts, null); assert.deepEqual(g.asked, []);
  w.scope.nftReady = async () => g; w.nftHere();
  await until(() => g.given.length === 1);
  await until(() => w.MKT.nfts === [ME, ALSO].join()); assert.equal(w.scope.NFTG.bad, false); assert.equal(w.scope.painted, 1);
  const reads = w.log.reads; w.nftHere(); await tick(); assert.equal(w.log.reads, reads, 'one that came in time, or has been counted, is not read for again');
  w.MKT.nfts = null; w.scope.PFP.on = false; w.nftHere(); await tick(); assert.equal(w.log.reads, reads, 'nor once the page has been left');
  w.scope.PFP.on = true; w.scope.S.wallet = null; w.scope.S.acct = null; w.nftHere(); await tick(); assert.equal(w.log.reads, reads, 'nor is anything without a wallet');
});

test('a market that does not answer does not lose the NFTs, a gallery that cannot be had does not lose the markets, and a wallet switched away from gets neither', async () => {
  const g = gallery(), w = world({ nfts: g, broken: SEL.reserve0 });
  await assert.rejects(w.loadMarkets()); assert.equal(g.given.length, 1); assert.equal(w.MKT.nfts, null, 'and both are asked about again');
  const none = world({ nfts: {} }); none.scope.nftReady = async () => { throw new Error('offline'); };
  await none.loadMarkets(); assert.equal(none.MKT.held.length, 3); assert.equal(none.MKT.nfts, null);
  const h = gallery(), gone = world({ nfts: h, hold: true }), p = gone.loadMarkets();
  await until(() => gone.log.gates.length >= 1); gone.scope.S.wallet = addr(0xb0); gone.scope.S.acct = null; gone.log.gates[0](); await p;
  assert.deepEqual(h.given, []);
});

test('with no wallet nothing is read', async () => {
  const w = world({ who: { wallet: null, acct: null } });
  await w.loadMarkets();
  assert.equal(w.MKT.who, null);
  assert.equal(w.log.reads, 0);
});

test('the farm read starts the market read and does not wait for it; Refresh waits for it', () => {
  const farms = between('async function readFarms(', '\n}\n');
  const start = farms.indexOf('loadMarkets().catch(() => {});'), wait = farms.indexOf('await Promise.allSettled([');
  assert.ok(start > 0 && wait > start, 'started before the farm read is awaited');
  assert.ok(!farms.slice(wait).includes('loadMarkets'), 'and not among what it waits for');
  assert.match(between('function refreshWalletBal() {', '\n}'), /Promise\.allSettled\(\[[^\]]*loadMarkets\(\)\]/);
});

test('the Portfolio counts liquidity as read only once the markets are, and the Positions card says when they are being read or could not be', () => {
  assert.match(between('function mobilePortfolioSummary() {', '\n}'), /lp: [^\n]*&& \(!who \|\| MKT\.who === who\),/);
  const view = between('function pfPageView() {', '\n}\n');
  assert.match(view, /const mw = mktWho\(\)\.join\(\), mkFailed = !!mw && MKT\.failed === mw, mkReading = !!mw && !mkFailed && MKT\.who !== mw;/);
  assert.match(view, /positions\.length \? html`<ul class="wbal">\$\{positions\.map\(row\)\}<\/ul>\$\{pf\.owed\.length \? html`<p class="note">Loans and vaults are listed here, not counted in the total\.<\/p>` : ''\}\$\{mkNote\}` : mkFailed \? mkNote : mkReading \? html`<p class="note">Reading your liquidity…<\/p>` : html`<p class="note">\$\{none\('No liquidity, farm or loan yet\.'/);
  assert.match(between('function dashItems() {', '\n}\n'), /if \(MKT\.who && MKT\.who === mktWho\(\)\.join\(\)\) out\.push\(\.\.\.marketRows\(MKT\.held\)\);/);
});
