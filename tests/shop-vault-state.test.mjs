// The API's reading of the vaults (worker/src/shop-vault-state.js): it holds every answer the page asks for, so the page's own code makes the same figures of it as of the chain.
import assert from 'node:assert/strict';
import { VAULTS, LISTER, POOLS, TAC, TAC_ETH, E18, readVaults, answersOf, vaultCalls, poolCalls, balanceData, routeData, pairData, sayPrice } from '../dapp/shop/vault-core.js';
import { makeVaultState, MANY } from '../worker/src/shop-vault-state.js';
import { decodeBatch, encodeBatch } from '../dapp/trade/batch.js';

const w = (x) => BigInt(x).toString(16).padStart(64, '0'), low = (x) => String(x).toLowerCase(), first = (v) => BigInt(v) < BigInt(TAC), pairOf = (v) => (first(v) ? pairData(v, TAC) : pairData(TAC, v));
const MILADY = '0x' + '7'.repeat(40), table = new Map(), say = (c, ...words) => table.set(low(`${c.to}:${c.data}`), '0x' + words.map(w).join(''));
const pool = (p, r0, r1) => poolCalls(p).forEach((c, i) => say(c, [r0, r1, 5n * E18, 10000n, 0n, 2n ** 160n, 0n, 0n][i]));
const sides = (v, shares, tac) => (first(v) ? [shares, tac] : [tac, shares]);
for (const [k, v] of Object.entries(VAULTS)) {
  const held = { habit: 14n, zombi: 786n, zorgz: 764n }[k] || 0n, [s, n] = vaultCalls(v.vault);
  say(s, held * E18); say(n, held); say({ to: v.vault, data: balanceData(LISTER) }, 3n); say({ to: LISTER, data: routeData(v.vault) }, 0n, 0n);
  const list = k === 'milady' ? [MILADY] : v.pool ? [v.pool] : []; say({ to: POOLS, data: pairOf(v.vault) }, 32n, BigInt(list.length), ...list);
  if (v.pool) pool(v.pool, ...sides(v.vault, 9n * E18, 1300n * E18));
}
pool(MILADY, ...sides(VAULTS.milady.vault, 9n * E18, 9000n * E18)); pool(TAC_ETH, 40n * E18, 60000n * E18);

// a node that answers Multicall3 out of the table
const asked = (data) => { const h = data.slice(10), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * (i + 1)))), n = at(1); return Array.from({ length: n }, (_, i) => { const b = 2 + at(2 + i) / 32, len = at(b + 3); return { to: '0x' + h.slice(64 * b + 24, 64 * (b + 1)), data: '0x' + h.slice(64 * (b + 4), 64 * (b + 4) + 2 * len) }; }); };
const answer = (list) => { let head = '', tail = ''; for (const x of list) { head += w(32 * list.length + tail.length / 2); const d = x ? x.slice(2) : ''; tail += w(x ? 1 : 0) + w(64) + w(d.length / 2) + d; } return '0x' + w(32) + w(list.length) + head + tail; };
let clock = 1e6, reads = 0, down = false;
const looked = [], rpc = async (method, [{ data }]) => { assert.equal(method, 'eth_call'); if (down) throw new Error('down'); reads++; return answer(asked(data).map((c) => table.get(low(`${c.to}:${c.data}`)) ?? null)); };
const chain = async (calls) => decodeBatch(await rpc('eth_call', [{ data: encodeBatch(calls) }]), calls.length);
const state = makeVaultState({ rpc, now: () => clock, inside: async (kind, vault, held) => { looked.push(kind); return kind === 'habit' ? { ids: Array.from({ length: Number(held) }, (_, i) => String(i)) } : null; } });

const v = await state.view(), figures = await readVaults(answersOf(v.reads));
assert.deepEqual(figures, await readVaults(chain));
assert.ok(figures.habit.buy > figures.habit.price && figures.habit.sell < figures.habit.price && figures.milady.pool && figures.aeon.price === null);
// and what the vault's own page asks of it
for (const x of Object.values(VAULTS)) for (const c of [...vaultCalls(x.vault), { to: x.vault, data: balanceData(LISTER) }, { to: POOLS, data: pairOf(x.vault) }, { to: LISTER, data: routeData(x.vault) }, ...poolCalls(x.pool || TAC_ETH), ...poolCalls(TAC_ETH)]) assert.ok((await answersOf(v.reads)([c]))[0], low(`${c.to}:${c.data}`));
assert.equal(v.inside, undefined); assert.equal((await state.view('habit')).inside.ids.length, 14); assert.equal((await state.view('zombi')).inside, undefined);

// one reading serves everyone for a while, a newer one is made behind the answer, and what is inside is read again only when the vault has changed
const n = reads, l = looked.filter((k) => k === 'habit').length;
clock += 5e3; await state.view(); await state.tick(); assert.equal(reads, n);
clock += 20e3; assert.equal((await state.view()).age, 25e3); await state.tick(); await new Promise((r) => setTimeout(r)); assert.ok(reads > n); assert.equal(looked.filter((k) => k === 'habit').length, l);
say(vaultCalls(VAULTS.habit.vault)[1], 15n); clock += 20e3; await state.tick(); assert.equal((await state.view('habit')).inside.ids.length, 15, 'one more was put in');
down = true; clock += 60e3; await state.tick(); assert.equal((await state.view()).age, 60e3, 'a node that does not answer leaves the last reading, and its age says so');
assert.equal(await makeVaultState({ rpc }).view(), null); down = false;
// anyone may open a pool: past a few, that vault is left for the page to read itself
say({ to: POOLS, data: pairOf(VAULTS.milady.vault) }, 32n, BigInt(MANY + 1), ...Array(MANY + 1).fill(MILADY));
assert.equal((await readVaults(answersOf((await makeVaultState({ rpc }).view()).reads))).milady, null);

assert.deepEqual([14301n, 11549n, 1060n, 264n, 287n].map((x) => sayPrice((x * E18) / 100n)), ['143', '115', '10.6', '2.64', '2.87']);
console.log('ok - the vaults as the API reads them');
