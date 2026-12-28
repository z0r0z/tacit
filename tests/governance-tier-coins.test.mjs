// A Bitcoin governance vote proves a balance tier with one proof over at most 8 of the wallet's coins (the worker refuses more), so the most it can
// prove is the sum of the 8 largest. A wallet whose TAC sits in many coins holds more than that, and must be offered only the tiers it can prove,
// and told why when a tier is out of reach (not that it "does not hold that much").
//
// Runs the real dapp/tacit.js: `node tests/governance-tier-coins.test.mjs`

import { JSDOM } from './_jsdom.mjs';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.sessionStorage = dom.window.sessionStorage;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
globalThis.prompt = () => null;
globalThis.alert = () => {};
globalThis.confirm = () => false;
if (!globalThis.crypto) globalThis.crypto = dom.window.crypto;
globalThis.__TACIT_NO_INIT__ = true;
localStorage.setItem('tacit-network-v1', 'mainnet');
const inOpen = [], routed = [];
globalThis.fetch = async (input) => { const url = String(input?.url ?? input); inOpen.push(url); throw new Error('offline: ' + url); };
// A weight proof is posted through the relay API's private-route fetch (dapp/private-route.js apiFetch), never the plain one: this stands in for it.
globalThis.__tacitRelayFetch = async (input) => {
  const url = String(input?.url ?? input);
  if (!/\/governance\/proposal\/.*\/vote/.test(url)) throw new Error('offline: ' + url);
  routed.push(url);
  return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const { secp, sha256 } = await import('../dapp/vendor/tacit-deps.min.js');
const T = await import('../dapp/tacit.js');
const { wallet } = T;
wallet.priv = sha256(new TextEncoder().encode('governance-tier-coins key'));
wallet.pub = secp.getPublicKey(wallet.priv, true);

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond === true) { console.log(`  PASS  ${label}`); pass++; } else { console.log(`  FAIL  ${label}`); fail++; } };

const E8 = 100_000_000n;
const ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
// coins given in TAC; the holdings cache is what a scan leaves
function hold(tac) {
  const utxos = tac.map((a, i) => ({ utxo: { txid: (i + 1).toString(16).padStart(64, '0'), vout: 0 }, amount: BigInt(a) * E8, blinding: 1000n + BigInt(i), commitment: null }));
  const balance = utxos.reduce((s, u) => s + u.amount, 0n);
  T._testInjectHoldingsCache({ fetchedAt: Date.now(), holdings: new Map([[ASSET, { assetIdHex: ASSET, ticker: 'TAC', decimals: 8, balance, utxos, ghosts: [], inflated: [], pending: [], unverified: [] }]]) });
  return T.governanceApi();
}
const vote = async (g, tierTac) => { try { await g.votePrivate('ab'.repeat(32), 0, BigInt(tierTac) * E8); return { ok: true }; } catch (e) { return { e }; } };

// 12 coins of 1,000: 12,000 TAC held, the largest 8 hold 8,000
{
  const g = hold(Array(12).fill(1000));
  const c = g.tacCoins();
  ok(c.coins === 12 && c.total === 12000n * E8 && c.provable === 8000n * E8 && c.maxCoins === 8, 'tacCoins: 12 coins, 12,000 held, 8,000 provable, 8 at most');
  const r = await vote(g, 10000);
  ok(r.e && r.e.code === 'gov-too-many-coins' && r.e.coins === 12 && r.e.maxCoins === 8 && r.e.provable === 8000n * E8, `a tier the balance clears but 8 coins do not is refused for the coins (${r.e?.code})`);
  ok(/could not cover tier 10000 TAC/.test(r.e?.message || ''), 'and the message keeps its old start');
  ok((await vote(g, 1000)).ok === true, 'a tier the 8 largest reach goes through');
}
// the balance short of the tier is its own reason
{
  const g = hold([500, 400]);
  const r = await vote(g, 1000);
  ok(r.e && r.e.code === 'gov-short', `a balance under the tier is gov-short (${r.e?.code})`);
}
// no coins read yet (a failed scan) is not "does not hold that much"
{
  T._testInjectHoldingsCache(null);
  const g = T.governanceApi();
  const r = await vote(g, 1);
  ok(r.e && r.e.code === 'gov-no-coins', `no coins read is gov-no-coins (${r.e?.code})`);
  ok(g.tacCoins().coins === 0 && g.tacCoins().provable === 0n, 'tacCoins on an unread wallet is zero');
}
// one big coin plus small ones: the largest 8 are enough
{
  const g = hold([9000, ...Array(8).fill(250)]);
  ok(g.tacCoins().provable === 9000n * E8 + 7n * 250n * E8, 'a big coin and 8 small: the 8 largest are the big one and 7 small');
  ok((await vote(g, 10000)).ok === true, 'and 10,000 is reachable (9,000 + 7 × 250 = 10,750)');
}
// a proposal opened with a step takes any whole TAC amount (worker govTierOk): the wallet proves the threshold it is asked for, a tier or not
{
  const g = hold([30000, 15300, 40]);
  ok((await vote(g, 25000)).ok === true, 'a mark between two tiers is proved like a tier (25,000 of 45,340)');
  ok((await vote(g, 45340)).ok === true, 'and so is all of it, to the TAC (45,340)');
  const r = await vote(g, 45341);
  ok(r.e && r.e.code === 'gov-short', `one TAC more than the coins hold is gov-short (${r.e?.code})`);
}

// four votes were reachable: each was posted once, through the private route, and none in the open
ok(routed.length === 4 && !inOpen.some((u) => /\/governance\//.test(u)), `the ${routed.length} votes that went through were posted by the private route, none in the open`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
