// The front page's public TAC / ETH farm position (dapp/front/main.js loadPrecision). With nobody signed in, the reads of "your" stake are not asked for, so their places in the answers hold other
// things (the block number): they must read as nothing, or a visitor is shown a position to claim and withdraw that is not theirs. The function is taken from the page's source and run over stand-ins.
// Run: `node tests/farm-signed-out.test.mjs`   (offline, instant)
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const at = main.indexOf('async function loadPrecision() {');
assert.ok(at > 0, 'loadPrecision is in dapp/front/main.js');
const src = main.slice(at, main.indexOf('\n}\n', at) + 2);

const BLOCK = 23_456_789n;
// `signedIn`: the address the page holds, or null for a visitor. Every call is answered with its own number (100 + its place), the block number with BLOCK.
async function load(signedIn) {
  const asked = [];
  const env = {
    S: { address: signedIn, wallet: null, acct: null },
    precisionSeq: 0, FARM: {}, TACB: {}, PUBX: {}, CLOCK: {},
    ADDR: { precisionPool: 'pool', precisionFarm: 'farm', multicall: 'mc', tac: 'tac', tacbtc: 'tb', tacusd: 'tu', tacd: 'td', tace: 'te' },
    SEL: new Proxy({}, { get: (_, k) => `${String(k)}|` }),
    addrWord: (a) => a, RPCS: [], notLight: () => [], seenFloor: () => 0, now: () => 1_700_000_000, gasNow: () => Promise.resolve(1n), dashSoon: () => {},
    wordAt: (hex) => BigInt(hex),
    multicall: async (calls) => { asked.push(...calls); return calls.map((c, i) => `0x${(c.data.startsWith('blockNumber') ? BLOCK : BigInt(100 + i)).toString(16)}`); },
    readFrom: async (_, fn) => fn(null, false),
  };
  const run = new Function('env', `with (env) { return (${src}); }`)(env);
  const x = await run();
  return { x, asked, env };
}

const visitor = await load(null);
assert.equal(visitor.asked.length, 9, 'a visitor is asked about the pool and the farm only (and the block), not about a stake of their own');
for (const k of ['staked', 'earned', 'tac', 'allowance', 'lp', 'lpAllow']) assert.equal(visitor.x[k], 0n, `a visitor's ${k} is nothing, not whatever else sits in that place`);
assert.deepEqual(visitor.x.mine, { eth: 0n, tac: 0n }, 'and so a visitor holds nothing in the farm');
assert.equal(visitor.x.who, null);
assert.equal(visitor.env.FARM.precision, visitor.x, 'the page keeps that answer');

const someone = await load('0x' + 'ab'.repeat(20));
const place = (i) => BigInt(100 + i);
assert.deepEqual(['staked', 'earned', 'tac', 'allowance', 'lp', 'lpAllow'].map((k) => someone.x[k]), [8, 9, 10, 11, 12, 13].map(place), 'with an address the six reads are the six answers that follow the pool\'s');
assert.ok(someone.x.staked > 0n && someone.x.mine.eth > 0n, 'and a real stake is still shown');

console.log('farm-signed-out: all checks passed');
