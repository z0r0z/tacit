// The vaults' activity record (worker/src/shop-vault-activity.js): what it reads is the page's own vaults, a transaction is one line, and a pass goes on from where the last one stopped.
import assert from 'node:assert/strict';
import { VAULTS } from '../dapp/shop/vault-core.js';
import { VAULT_SAY, vaultSaid } from '../dapp/shop/book-core.js';
import { makeVaultActivity, foldLogs, SETS, TRANSFER, SWAP, ADD, REMOVE, TAC, FROM_BLOCK } from '../worker/src/shop-vault-activity.js';

const low = (x) => x?.toLowerCase();
assert.deepEqual(Object.keys(SETS), Object.keys(VAULTS));
for (const [k, v] of Object.entries(VAULTS)) { assert.equal(SETS[k].vault, low(v.vault)); assert.equal(SETS[k].pool, low(v.pool)); assert.match(SETS[k].nft, /^0x[0-9a-f]{40}$/); }

const w = (x) => BigInt(x).toString(16).padStart(64, '0'), t = (a) => '0x' + w(a), h = (n) => '0x' + n.toString(16), E = 10n ** 18n, who = '0x' + '9'.repeat(40);
const { nft, vault, pool } = SETS.habit;
const log = (block, i, address, topics, data = [], ts = 1000 + block) => ({ blockNumber: h(block), logIndex: h(i), transactionHash: '0x' + w(block), address, topics, data: '0x' + data.map(w).join(''), ...(ts ? { blockTimestamp: h(ts) } : {}) });
const moved = (block, i, from, to, id) => log(block, i, nft, [TRANSFER, t(from), t(to), t(id)]);
// (the vault's token is token0 here: its address is under TAC's)
const first = BigInt(vault) < BigInt(TAC);
const rows = foldLogs([
  moved(5, 0, who, vault, 7), moved(5, 1, who, vault, 8), log(5, 2, pool, [SWAP, t(vault), t(who)], [2n * E, 190n * E]),
  log(6, 0, pool, [SWAP, t(TAC), t(who)], [99n * E, E]), moved(6, 1, vault, who, 7),
  log(7, 0, pool, [ADD, t(who)], first ? [E, 90n * E, 9n] : [90n * E, E, 9n]),
  log(8, 0, pool, [REMOVE, t(who)], first ? [9n, E, 90n * E] : [9n, 90n * E, E]),
  { ...moved(9, 0, who, vault, 1), removed: true }, moved(9, 1, who, who, 2),
]).habit;
const S = (x) => String(x);
assert.deepEqual(rows.map(({ tx, block, ts, ...r }) => r), [
  { in: ['7', '8'], sell: [S(2n * E), S(190n * E)] }, { buy: [S(E), S(99n * E)], out: ['7'] }, { add: [S(E), S(90n * E)] }, { rem: [S(E), S(90n * E)] },
]);

// a pass in windows, from a node that does not date its logs; the next goes on from there and a look inside a minute reads nothing
const store = new Map(), kv = { get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v) };
let head = FROM_BLOCK + 25, clock = 1e9, asked = [], down = false;
const chain = [moved(FROM_BLOCK + 2, 0, who, vault, 3), moved(FROM_BLOCK + 22, 0, vault, who, 3)].map(({ blockTimestamp, ...l }) => l);
const rpc = async (m, [q]) => {
  if (down) throw new Error('down');
  if (m === 'eth_blockNumber') return h(head);
  if (m === 'eth_getBlockByNumber') return { timestamp: h(77) };
  asked.push([Number(q.fromBlock), Number(q.toBlock)]);
  const any = (want, got) => want == null || [want].flat().includes(got);
  return chain.filter((l) => Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock) && [q.address].flat().includes(l.address) && q.topics.every((x, i) => any(x, l.topics[i])));
};
const a = makeVaultActivity({ kv, rpc, logSpan: 10, now: () => clock });
assert.equal(await a.view('habit'), null);
await a.tick();
clock += 20e3;
let v = await a.view('habit');
assert.equal(v.to, head - 3);
assert.deepEqual(v.rows.map((r) => [r.in, r.out, r.ts]), [[undefined, ['3'], 77], [['3'], undefined, 77]]);
const n = asked.length; await a.tick(); assert.equal(asked.length, n, 'within a minute');
down = true; clock += 61e3; head += 5; await a.tick();
assert.equal((await a.view('habit')).rows.length, 2, 'a node that does not answer leaves the record');
down = false; await a.tick(); assert.deepEqual(asked.at(-1), [v.to + 1, head - 3]);
assert.deepEqual((await a.view('zombi')).rows, []);
assert.deepEqual((await a.view()).rows.map((r) => r.v), ['habit', 'habit']);
assert.deepEqual(Object.keys(VAULT_SAY), Object.keys(VAULTS));
for (const [k, v] of Object.entries(VAULTS)) assert.deepEqual(VAULT_SAY[k], [v.symbol, v.many]);
assert.deepEqual(vaultSaid({ out: ['7'], buy: ['5', '9'] }, 'habit', String), [{ text: '#7 taken out' }, { text: '5 vHABIT bought', tac: '9' }]);
{ // one bought from the vault or sold to it in a single transaction is said as that; one for which far more or less than its token changed hands is not
  const e = 10n ** 18n, of = (n, d = 100n) => String((n * e) / d), say = (r) => vaultSaid(r, 'habit', String).map((x) => `${x.text}${x.tac ? ` ${x.tac}` : ''}`).join(', ');
  assert.equal(say({ out: ['7'], buy: [of(92n), '140'] }), '#7 bought 140'); assert.equal(say({ in: ['7'], sell: [of(87n), '110'] }), '#7 sold 110'); assert.equal(say({ in: ['7', '8', '9'], sell: [of(261n), '300'] }), '3 nuns sold 300');
  assert.match(say({ out: ['7'], buy: [of(210n), '300'] }), /^#7 taken out, .* vHABIT bought 300$/); assert.match(say({ in: ['7', '8', '9'], sell: [of(50n), '60'] }), /^3 nuns deposited, .* vHABIT sold 60$/); assert.match(say({ in: ['7'], out: ['8'], buy: [of(92n), '140'] }), /#7 deposited, #8 taken out, /); assert.match(say({ in: ['7'], sell: [of(87n), '110'], add: [of(1n), '2'] }), /^#7 deposited, .* to the pool$/);
}
assert.deepEqual(vaultSaid({ buy: ['5', '9'], add: ['5', '9'] }, 'habit', String), [{ text: '5 vHABIT + 9 TAC to the pool' }], 'the trade inside an add is not told twice');
console.log('shop vault activity: ok');
