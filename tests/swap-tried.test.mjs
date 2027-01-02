// dapp/swap/tried.js and the card's use of it (card.js `tryRoutes`, `honest`): what an aggregator's route pays is seen by running it, as nobody, before the press, and the list goes by that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeTrials } from '../dapp/swap/tried.js';

const card = readFileSync(new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
const word = (v) => BigInt(v).toString(16).padStart(64, '0'), pad = (a) => a.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const k = (h) => '0x' + Buffer.from(keccak_256(Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex')))).toString('hex');
const ETH = '0x' + '0'.repeat(40), ROUTER = '0x000000000000fb114709235f1ccbffb925f600e4', TOKEN = '0x' + 'aa'.repeat(20);

// ── the module ──
// A token that keeps its balances by `at` ({ balance(holder), allowed(holder, spender) } -> slot), on a chain that applies a state override as a node does.
const KEEPS = {
  'Solidity mappings (balances 9, allowances 10)': { balance: (h) => k(pad(h) + word(9)), allowed: (h, s) => k(pad(s) + k(pad(h) + word(10)).slice(2)) },
  'Vyper mappings (balances 3, allowances 4)': { balance: (h) => k(word(3) + pad(h)), allowed: (h, s) => k(k(word(4) + pad(h)).slice(2) + pad(s)) },
  'OpenZeppelin named storage': { balance: (h) => k(pad(h) + '52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00'), allowed: (h, s) => k(pad(s) + k(pad(h) + '52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace01').slice(2)) },
  Solady: { balance: (h) => k(h.slice(2) + '87a211a2'.padStart(24, '0')), allowed: (h, s) => k(h.slice(2) + '7f5e9f20'.padStart(24, '0') + s.slice(2)) },
  'somewhere else': { balance: () => '0x' + word(777), allowed: () => '0x' + word(778) },
};
function chain({ keeps = KEEPS['Solidity mappings (balances 9, allowances 10)'], route = () => 5n } = {}) {
  const seen = { runs: [], asked: 0, down: false }, read = (o, slot) => BigInt(o?.state?.[TOKEN]?.stateDiff?.[slot] || 0);
  const t = makeTrials({
    keccak: keccak_256, spender: ROUTER,
    batch: async (calls, o) => { seen.asked++; if (seen.down) throw new Error('Failed to fetch'); return calls.map((c) => { const a = c.data.slice(10), h = '0x' + a.slice(24, 64); return '0x' + word(read(o, c.data.startsWith('0x70a08231') ? keeps.balance(h) : keeps.allowed(h, '0x' + a.slice(88)))); }); },
    ethCall: async (to, data, block, o) => {
      const eth = BigInt(o.state?.[o.from]?.balance || 0), held = read(o, keeps.balance(o.from)), allowed = read(o, keeps.allowed(o.from, ROUTER));
      seen.runs.push({ to, data, block, ...o, eth, held, allowed });
      const r = route({ eth, held, allowed });
      if (r instanceof Error) throw r;
      return '0x' + word(r);
    },
  });
  return { t, seen };
}
const make = (me) => ({ to: ROUTER, data: '0x' + pad(me), value: 7n });
const refused = Object.assign(new Error('execution reverted'), { rpc: true, revert: true }), lost = new Error('Failed to fetch');

test('paying in ETH, the route is run from an address made up for the run, which holds the ETH for the call only', async () => {
  const { t, seen } = chain({ route: ({ eth }) => (eth >= 7n ? 42n : refused) });
  assert.deepEqual(await t.run({ tokenIn: ETH, amountIn: 7n, make }), { paid: 42n }); await t.run({ tokenIn: ETH, amountIn: 7n, make });
  const [a, b] = seen.runs;
  assert.notEqual(a.from, b.from); assert.equal(a.data, '0x' + pad(a.from), 'and it is the one paid');
  assert.deepEqual([a.block, a.value, Object.keys(a.state)], ['latest', 7n, [a.from]]); assert.equal(seen.asked, 0);
});
for (const [how, keeps] of Object.entries(KEEPS)) test(`paying in a token that keeps its balances by ${how}`, async () => {
  const { t, seen } = chain({ keeps, route: ({ held, allowed }) => (held === 7n && allowed === 7n ? 42n : refused) }), pay = () => t.run({ tokenIn: TOKEN, amountIn: 7n, make: (me) => ({ to: ROUTER, data: '0x' + pad(me), value: 0n }) });
  if (how === 'somewhere else') { assert.equal(await pay(), null, 'not run, so nothing is said of its routes'); assert.equal(seen.runs.length, 0); await pay(); assert.equal(seen.asked, 1); return; }
  assert.deepEqual(await pay(), { paid: 42n }); await pay();
  assert.equal(seen.asked, 1, 'where it keeps them is found once'); assert.equal(Object.keys(seen.runs[0].state[TOKEN].stateDiff).length, 2, 'and only those two are written for a run'); assert.ok(!('value' in seen.runs[0]));
});
test('a route the chain refuses would fail; a node that does not answer says nothing, and is asked again', async () => {
  assert.deepEqual(await chain({ route: () => refused }).t.run({ tokenIn: ETH, amountIn: 7n, make }), { fails: true });
  assert.equal(await chain({ route: () => lost }).t.run({ tokenIn: ETH, amountIn: 7n, make }), null);
  assert.equal(await chain().t.run({ tokenIn: ETH, amountIn: 7n, make: () => null }), null);
  const { t, seen } = chain(); seen.down = true;
  assert.equal(await t.run({ tokenIn: TOKEN, amountIn: 7n, make }), null); seen.down = false; assert.deepEqual(await t.run({ tokenIn: TOKEN, amountIn: 7n, make }), { paid: 5n });
});

// ── the card ──
// `lanes`: { id: { says, firm (what its route names; null: no route), pays (null: it would fail; 'down': no node answered) } }; `own`: what our own route pays, `ownRuns`: whether it would
function quoting({ lanes, own = null, ownRuns = true, hold = null, kyberRoom = true } = {}) {
  const S = { slip: 50, pay: 'eth', get: 'dai', hold: !!hold, want: hold, pick: hold, busy: false }, clock = { at: 5_000_000 }, did = { firm: [], shown: [], control: 0 }, timers = [];
  const src = card.slice(card.indexOf('const AVOID = new Map()'), card.indexOf('// A used-up allowance.')) + card.slice(card.indexOf('const TRIES = 3'), card.indexOf('const poolNet = ')).replace(/const trialsLoad = .*\n/, '');
  const names = { S, Date: { now: () => clock.at }, lc: (x) => String(x).toLowerCase(), now: () => Math.floor(clock.at / 1000), setTimeout: (f) => { timers.push(f); }, isEth: (x) => x === 'eth', R: { ZROUTER: 'z' }, netOf: (r) => Number(r.out), askable: (v) => v.id !== 'kyber' || kyberRoom,
    SV: { solverOf: (id) => ({ id, fwd: `fwd-${id}` }), firm: async (id) => { did.firm.push(id); const l = lanes[id], out = l.firm === undefined ? l.says : l.firm; return out == null ? null : { router: id, data: '0x', out: BigInt(out) }; }, snwapCall: (c) => ({ to: 'z', lane: c.router, minOut: c.minOut, value: c.amountIn }) }, checkSnwapCall: () => '',
    trialsLoad: async () => ({ ready: async () => {}, run: async ({ make }) => { const tx = make('0xme'); if (!tx.lane) { did.control++; return ownRuns ? { paid: 1n } : { fails: true }; } const p = lanes[tx.lane].pays; return p === 'down' ? null : p == null ? { fails: true } : { paid: BigInt(p) }; } }) };
  const made = new Function(...Object.keys(names), `${src}; return { tryRoutes, honest, shunned, inOrder, TRIED };`)(...Object.values(names));
  let live = true;
  const quote = async (amountIn = 100n) => {
    const sq = { tokenIn: 'eth', tokenOut: 'dai', amountIn }, rows = [], show = () => { made.inOrder(rows); did.shown.push(rows.map((r) => `${r.k}:${r.out}${r.ran ? '*' : ''}`).join(' ')); };
    const trial = made.tryRoutes(rows, sq, { live: () => live, show });
    if (own) rows.push({ k: 'own', out: BigInt(own), agg: { callData: '0x', value: amountIn } });
    for (const [id, l] of Object.entries(lanes)) if (l.says && !made.shunned(id, 'eth', 'dai')) { rows.push(made.honest({ k: id, out: BigInt(l.says), sv: { id } }, sq)); show(); trial.look(); }
    const before = trial.busy(); timers.splice(0).forEach((f) => f());
    for (let i = 0; i < 40; i++) await null;
    await new Promise((r) => setTimeout(r, 5));
    return { rows, trial, before, top: () => rows[0]?.k };
  };
  return { S, did, clock, quote, ...made, over: () => { live = false; } };
}
test('the list goes by what the routes paid, not by what they named', async () => {
  const c = quoting({ lanes: { paraswap: { says: 214224, firm: 214220, pays: 213673 }, kyber: { says: 214199, pays: 213671 }, '0x': { says: 214131, pays: 214131 }, '1inch': { says: 213580, pays: 213580 } }, own: 214100 });
  const q = await c.quote();
  assert.equal(c.did.shown.at(-1), '0x:214131* own:214100 paraswap:213673* kyber:213671* 1inch:213580');
  assert.deepEqual(c.did.firm, ['paraswap', 'kyber', '0x'], 'the fourth names less than our own route pays, so it is not run'); assert.equal(c.did.control, 0);
  assert.ok(c.did.shown.every((x) => /^(own:214100|0x:214131\*)/.test(x)), `the first place never goes to a price nobody can have: ${c.did.shown.map((x) => x.split(' ')[0])}`);
  assert.ok(q.rows[0].firm.f && q.rows[0].note === 'tested');
});
test('a route nobody has run takes the first place only from one it names over 1% more than, or when there is no sure one', async () => {
  const { inOrder } = quoting({ lanes: {} }), named = (k, out, o = {}) => ({ k, out: BigInt(out), sv: { id: k }, ...o }), own = { k: 'own', out: 10000n, agg: {} }, order = (...rows) => inOrder(rows).map((r) => r.k).join(' ');
  assert.equal(order(named('a', 10090), own, named('b', 9990)), 'own a b'); assert.equal(order(named('a', 10110), own), 'a own');
  assert.equal(order(named('a', 10090, { ran: true }), own), 'a own'); assert.equal(order(named('a', 10090, { trust: true }), own), 'a own', 'nor is one held back that cannot be run');
  assert.equal(order(named('b', 9000), named('a', 9100)), 'a b');
  const far = quoting({ lanes: { a: { says: 12000, pays: 11900 } }, own: 10000 }); await far.quote(); assert.match(far.did.shown[0], /^a:12000 /); assert.match(far.did.shown.at(-1), /^a:11900\* /);
});
test('a route that would fail leaves the list, and the aggregator is left out of the pair for a while; the next one is run in its place', async () => {
  const c = quoting({ lanes: { a: { says: 1000, pays: null }, b: { says: 999, firm: null }, c: { says: 998, pays: 997 }, d: { says: 996, pays: 995 } }, own: 990 });
  assert.equal((await c.quote()).top(), 'c');
  assert.equal(c.did.shown.at(-1), 'c:997* d:995* own:990');
  c.clock.at += 61_000; assert.deepEqual([c.shunned('a', 'eth', 'dai'), c.shunned('b', 'eth', 'dai'), c.shunned('a', 'eth', 'usdc')], [true, false, false], 'five minutes for a route that fails, one for no route');
});
test('when every route fails, our own says whether any can run; when that fails too, nothing is said of any', async () => {
  const one = quoting({ lanes: { a: { says: 1000, pays: null } }, own: 990 });
  assert.equal((await one.quote()).top(), 'own'); assert.equal(one.did.control, 1);
  const none = quoting({ lanes: { a: { says: 1000, pays: null }, b: { says: 999, pays: null } }, own: 990, ownRuns: false });
  assert.equal((await none.quote()).rows.length, 3); assert.ok(!none.shunned('a', 'eth', 'dai'));
  const lone = quoting({ lanes: { a: { says: 1000, pays: null } } });
  assert.equal((await lone.quote()).rows.length, 1, 'the only route there is stays: the press says why it does not go');
});
test('a run that no node answered leaves the route as it was', async () => {
  const c = quoting({ lanes: { a: { says: 1000, pays: 'down' }, b: { says: 999, pays: 999 } }, own: 990 });
  assert.equal((await c.quote()).top(), 'a', 'by what it names, which is all there is'); assert.ok(!c.shunned('a', 'eth', 'dai'));
});
test('the next amount starts from what the routes paid, with no run for three minutes, and with one after that or for a very different amount', async () => {
  const c = quoting({ lanes: { a: { says: 1000, pays: 990 }, b: { says: 995, pays: 995 } }, own: 900 });
  await c.quote(100n); assert.deepEqual(c.did.firm.splice(0), ['a', 'b']);
  await c.quote(150n); assert.deepEqual(c.did.firm.splice(0), []); assert.equal(c.did.shown.splice(0).at(-1), 'b:995* a:990* own:900');
  await c.quote(350n); assert.deepEqual(c.did.firm.splice(0), ['b', 'a'], 'over twice the amount: run again'); assert.ok(!c.did.shown.splice(0).some((x) => /a:1000/.test(x)), 'and from the honest figures');
  c.clock.at += 181_000; await c.quote(350n); assert.equal(c.did.firm.splice(0).length, 2); c.did.shown.splice(0);
  await c.quote(5000n); assert.ok(c.did.shown.some((x) => /a:1000/.test(x)), 'for an amount nothing like it, nothing is assumed');
});
test('a price nobody has run counts as one still to come from the start, so the card keeps it dim; with no run to be had, it is said for good', async () => {
  const c = quoting({ lanes: { a: { says: 1000, pays: 990 } } }), q = await c.quote();
  assert.deepEqual([q.before, q.trial.busy(), c.did.shown], [1, 0, ['a:1000', 'a:1000', 'a:990*']]);
  const ours = await quoting({ lanes: { a: { says: 1000, pays: 990 } }, own: 995 }).quote(); assert.deepEqual([ours.before, ours.trial.busy()], [0, 0], 'our own goes first: nothing on the card waits');
  const k = quoting({ lanes: { kyber: { says: 1000, pays: 990 } }, kyberRoom: false }), z = await k.quote();
  assert.deepEqual([z.before, z.trial.busy(), k.did.shown, k.did.firm], [1, 0, ['kyber:1000', 'kyber:1000'], []], 'said once more, now with nothing to wait for');
});
test('a route picked by hand stays on the list, KyberSwap is run only while it has a request to spare, and a result that comes too late changes nothing', async () => {
  const held = quoting({ lanes: { a: { says: 1000, pays: null }, b: { says: 999, pays: 999 } }, hold: 'a' });
  assert.ok((await held.quote()).rows.some((r) => r.k === 'a'));
  const k = quoting({ lanes: { kyber: { says: 1000, pays: 990 }, b: { says: 999, pays: 999 } }, kyberRoom: false });
  await k.quote(); assert.deepEqual(k.did.firm, ['b']);
  const late = quoting({ lanes: { a: { says: 1000, pays: 990 } } }); late.over();
  assert.equal((await late.quote()).rows[0].out, 1000n); assert.deepEqual(late.did.firm, [], 'nor is anything run for it');
});
