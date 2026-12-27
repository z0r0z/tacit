// The relay's swap desk (server/starfish-swap.mjs) over a stand-in for the relay and the chain: what it takes, what it sends and when, what it never sends,
// that a restart forgets nothing, and that its selectors and paths are the wallet's and the private route's. The same against the live router on a fork, with
// the wallet's own intents: tests/starfish-swap-relay-fork.mjs.
//   node tests/starfish-swap-relay.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { CALLS, CORE, SWAP_ROUTER02, SWAP_TOKENS, SWAP_GAS, ANNOUNCE_GAS, SEAL_MAX, SWAP_CARRIED, SEL, parseIntent, parseSeal, encodeIntent, escrowAddress, makeStarfishSwaps, memSwapStore, withStarfishSwaps } from '../server/starfish-swap.mjs';
import { Refusal } from '../server/starfish-move.mjs';
import { API_CARRIED } from '../server/sealed-api.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const RELAY = '0x' + '5e'.repeat(20), TO_BOX = '0x' + '70'.repeat(20), FROM_BOX = '0x' + 'f0'.repeat(20), OTHER = '0x' + '6b'.repeat(20), ZERO = '0x' + '00'.repeat(20);
const DAI = SWAP_TOKENS[3], IMPL = '0x' + 'c1'.repeat(20);
const hexOf = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));

// the relay and the chain: what escrows hold, what ran, gas, prices, the relay's own sends
function world() {
  const w = {
    t: 1_800_000_000_000, held: new Map(), eth: new Map(), owed: new Map(), ran: new Set(), base: 10n ** 9n, prio: 10n ** 8n, weiPer: { 1: 10n ** 18n, 3: 5n * 10n ** 14n, 4: 12n * 10n ** 17n },
    bal: 10n ** 17n, est: 400_000n, estReturn: 90_000n, reverts: null, ready: true, sends: [], jobs: new Map(), busy: false,
    announces: [], announceState: 'mined', refuse: null,   // (an announcement is mined at once here unless a test says otherwise, so `sends` is the runs and returns)
    escrowAsks: [], plainSims: [], sealedSims: [], impl: IMPL,   // what the router was asked about escrows, and which node simulated what (by selector)
  };
  // the router's own rule for an escrow (a clone of its box code at the intent's salt), which the relay computes for itself
  w.escrowOf = (i) => escrowAddress(encodeIntent(parseIntent(i)), IMPL);
  const estimate = (p) => {
    assert.equal(p[0].from, RELAY); assert.equal(p[0].to, CALLS);
    const run = p[0].data.slice(2, 10) === SEL.execute;
    if (run && w.reverts) throw Object.assign(new Error(w.reverts), { revert: true });
    return '0x' + (run ? w.est : w.estReturn).toString(16);
  };
  w.own = {
    call: async (to, data) => {
      const s = data.slice(2, 10), last = '0x' + data.slice(-40);
      if (to === CALLS && s === SEL.boxImpl) return '0x' + word(w.impl);
      if (to === CALLS && s === SEL.escrowOf) { assert.equal(data.slice(10, 74), word(32)); w.escrowAsks.push(data); return '0x' + word(escrowAddress(data.slice(74), IMPL)); }
      if (to === CALLS && s === SEL.ran) return '0x' + word(w.ran.has(last) ? 1 : 0);
      if (to === CORE && s === SEL.owed) return '0x' + word(w.owed.get(last) || 0n);
      if (s === SEL.balanceOf) return '0x' + word(w.held.get(`${to}:${last}`) || 0n);
      throw new Error('unexpected read ' + s);
    },
    rpc: async (m, p) => {
      if (m === 'eth_getBalance') return '0x' + (p[0] === RELAY ? w.bal : w.eth.get(p[0]) || 0n).toString(16);
      if (m === 'eth_estimateGas') { w.plainSims.push(p[0].data); return estimate(p); }
      throw new Error('unexpected ' + m);
    },
    // the endpoints a sealed send goes through, asked to simulate it
    rpcSealed: async (m, p) => { assert.equal(m, 'eth_estimateGas'); w.sealedSims.push(p[0].data); return estimate(p); },
    gas: async () => ({ base: w.base, prio: w.prio, least: w.base + w.prio, most: 2n * w.base + w.prio }),
    weiPer: async (asset) => w.weiPer[Number(asset)],
    ready: () => w.ready,
    send: async (o) => {
      // as the relay's own send: one at a time
      if (w.busy || [...w.jobs.values()].some((j) => j.state === 'sent' || j.state === 'queued')) throw new Refusal(409, 'the relay has sends in flight');
      if (o.label === 'swap-announce') { const a = { id: 'an' + w.announces.length, state: w.announceState, txHash: '0x' + 'a'.repeat(64) }; w.announces.push(o); w.jobs.set(a.id, a); return a; }
      if (w.refuse) throw w.refuse;
      const id = 'id' + w.sends.length, job = { id, state: 'sent', txHash: '0x' + (w.sends.length + 1).toString(16).padStart(64, '0') };
      w.sends.push(o); w.jobs.set(id, job); return job;
    },
    job: (id) => w.jobs.get(id),
  };
  w.rows = new Map();
  w.desk = () => makeStarfishSwaps({ own: w.own, relay: RELAY, store: memSwapStore(w.rows), now: () => w.t, passMs: 0, log: () => {} });
  w.secs = () => BigInt(Math.floor(w.t / 1000));
  return w;
}
const AMOUNT = 2000n * 10n ** 18n, BOUNTY = 2n * 10n ** 18n;
// an intent as the wallet keeps it: DAI out through SwapRouter02, paid to a box, the rest and a refund to the box of the coin that left
const intent = (w, over = {}) => {
  const k = over.k ?? 0; delete over.k;
  return {
    asset: '0x' + word(3), amount: String(AMOUNT), bounty: String(BOUNTY),
    calls: [{ target: SWAP_ROUTER02, value: '0', token: DAI, amount: String(AMOUNT - BOUNTY), push: false, data: '0xb858183f' + word(32) + word(k) }],
    outTokens: [], minOuts: [], to: TO_BOX, refund: FROM_BOX, deadline: String(w.secs() + 7200n), nonce: String(1000 + k), canceller: RELAY, ...over,
  };
};
const ethIntent = (w, over = {}) => intent(w, { asset: '0x' + word(1), amount: String(10n ** 18n), bounty: String(10n ** 15n), calls: [{ target: SWAP_ROUTER02, value: String(10n ** 18n - 10n ** 15n), token: ZERO, amount: '0', push: false, data: '0xac9650d8' + word(32) }], ...over });
const fund = (w, i, amount = BigInt(i.amount)) => { const e = w.escrowOf(i); if (BigInt(i.asset) === 1n) w.eth.set(e, amount); else w.held.set(`${SWAP_TOKENS[Number(BigInt(i.asset))]}:${e}`, amount); return e; };
const mine = (w, k = w.sends.length - 1, state = 'mined') => { w.jobs.get('id' + k).state = state; };
const settle = () => new Promise((ok) => setImmediate(ok));   // (a hand-over's announcement is not waited for by `submit`)
// a sealed copy as the wallet makes one: a tag, and bytes the relay cannot read
const sealOf = (k = 0, size = 380) => ({ tag: '0x' + (0xa0 + (k % 64)).toString(16).repeat(20), data: '0x' + Array.from({ length: size }, (_, j) => ((j * 31 + k * 7 + 5) & 255).toString(16).padStart(2, '0')).join('') });
// what is published for one: a record in the router's shape that names no swap, addressed to the tag, carrying the copy
const carrier = (seal) => ({ asset: '0x' + word(0), amount: '0', bounty: '0', calls: [{ target: ZERO, value: '0', token: ZERO, amount: '0', push: false, data: seal.data }], outTokens: [], minOuts: [], to: seal.tag, refund: seal.tag, deadline: '0', nonce: '0', canceller: ZERO });
const published = (seal) => `0x${SEL.announce}${word(32)}${encodeIntent({ ...carrier(seal), amount: 0n, bounty: 0n, deadline: 0n, nonce: 0n, calls: [{ target: ZERO, value: 0n, token: ZERO, amount: 0n, push: false, data: seal.data }] })}`;
const refuses = async (p, status, re) => { await assert.rejects(p, (e) => e instanceof Refusal && e.status === status && (!re || re.test(e.message))); };

await check('its selectors are the wallet\'s, and its contracts the page\'s', async () => {
  const wallet = readFileSync(new URL('../dapp/starfish/wallet/starfish-v2-wallet.js', import.meta.url), 'utf8');
  const sels = /const CALLS_SEL = Object\.freeze\(\{ escrowOf: '([0-9a-f]{8})', announce: '[0-9a-f]{8}', execute: '([0-9a-f]{8})', refund: '([0-9a-f]{8})' \}\)/.exec(wallet);
  assert.deepEqual([SEL.escrowOf, SEL.execute, SEL.refund], sels.slice(1));
  assert.equal(/OWED_SELECTOR = '([0-9a-f]{8})', RAN_SELECTOR = '([0-9a-f]{8})'/.exec(wallet).slice(1).join(), [SEL.owed, SEL.ran].join());
  const cfg = readFileSync(new URL('../dapp/starfish/wallet/starfish-v2.js', import.meta.url), 'utf8').toLowerCase();
  for (const a of [CALLS, CORE]) assert.ok(cfg.includes(a), `${a} is one of the page's contracts`);
  assert.ok(wallet.toLowerCase().includes(SWAP_ROUTER02));
  // every pair the wallet swaps has its gas here, and no other
  const pairs = [...wallet.matchAll(/^  '([134]>[134])': \{ path: uniPath\(/gm)].map((m) => m[1]).sort();
  assert.deepEqual(Object.keys(SWAP_GAS).sort(), pairs);
});

await check('it takes the wallet\'s swap and nothing shaped otherwise', async () => {
  const w = world();
  assert.equal(parseIntent(intent(w)).calls[0].amount, AMOUNT - BOUNTY);
  assert.equal(parseIntent(ethIntent(w)).calls[0].value, 10n ** 18n - 10n ** 15n);
  const call = intent(w).calls[0];
  for (const [name, bad] of [
    ['TAC', { asset: '0x' + word(2) }], ['no asset', { asset: '0x' + word(9) }], ['no bounty', { bounty: '0' }], ['a bounty of everything', { bounty: String(AMOUNT) }],
    ['two calls', { calls: [call, call] }], ['no call', { calls: [] }], ['another target', { calls: [{ ...call, target: OTHER }] }], ['a push', { calls: [{ ...call, push: true }] }],
    ['another token', { calls: [{ ...call, token: SWAP_TOKENS[4] }] }], ['more than the exit', { calls: [{ ...call, amount: String(AMOUNT) }] }], ['ETH with a token exit', { calls: [{ ...call, value: '1' }] }],
    ['another function', { calls: [{ ...call, data: '0xdeadbeef' + word(1) }] }], ['no data', { calls: [{ ...call, data: '0x' }] }], ['an output swept', { outTokens: [ZERO], minOuts: ['1'] }],
    ['no refund address', { refund: ZERO }], ['a number as text', { amount: '0x10' }], ['a negative', { nonce: '-1' }],
  ]) assert.throws(() => parseIntent(intent(w, bad)), (e) => e instanceof Refusal && e.status === 400, name);
  assert.throws(() => parseIntent(ethIntent(w, { calls: [{ ...ethIntent(w).calls[0], token: DAI }] })), Refusal);
  assert.throws(() => parseIntent(null), Refusal);
});

await check('the quote is the pair\'s gas at twice the base fee, in the coin that leaves', async () => {
  const w = world(), d = w.desk();
  const q = await d.quote(3, 1);
  assert.equal(q.relay, RELAY); assert.equal(q.ready, true);
  const wei = (SWAP_GAS['3>1'] + ANNOUNCE_GAS) * (2n * w.base + w.prio);   // the run, and publishing the intent
  const up = (x, y) => (x + y - 1n) / y;
  assert.equal(BigInt(q.bounty), up(up(wei * 10n ** 18n, w.weiPer[3]), 10n ** 10n) * 10n ** 10n);
  assert.equal(BigInt((await d.quote(1, 4)).bounty), (SWAP_GAS['1>4'] + ANNOUNCE_GAS) * (2n * w.base + w.prio));
  await refuses(d.quote(3, 3), 400);
  await refuses(d.quote(2, 1), 400);
  w.t += 13_000; w.bal = 10n ** 12n;
  assert.equal((await d.quote(3, 1)).ready, false, 'a relay short of ETH is not ready');
});

await check('a swap is kept once, and one that cannot pay for its run is refused', async () => {
  const w = world(), d = w.desk();
  const a = await d.submit({ intent: intent(w) }, 'c1');
  assert.equal(a.state, 'waiting'); assert.equal(a.escrow, w.escrowOf(intent(w)));
  assert.equal((await d.submit({ intent: intent(w) }, 'c2')).escrow, a.escrow);
  assert.equal(d.jobs.size, 1); assert.equal(w.rows.size, 1);
  await refuses(d.submit({ intent: intent(w, { k: 1, bounty: '1000' }) }, 'c1'), 402);
  await refuses(d.submit({ intent: intent(w, { k: 2, deadline: String(w.secs() + 13n * 3600n) }) }, 'c1'), 400, /deadline/);
  await refuses(d.submit({ intent: intent(w, { k: 3, deadline: String(w.secs() - 3n * 86400n) }) }, 'c1'), 400, /deadline/);
  await refuses(d.submit({ intent: { ...intent(w), calls: [] } }, 'c1'), 400);
  for (let k = 10; k < 40; k++) await d.submit({ intent: intent(w, { k }) }, 'c9');
  await refuses(d.submit({ intent: intent(w, { k: 99 }) }, 'c9'), 429);
});

await check('it runs a swap once its exit has landed, privately, and is done when the run is mined', async () => {
  const w = world(), d = w.desk(), i = intent(w);
  await d.submit({ intent: i }, 'c');
  await d.pass();
  assert.equal(w.sends.length, 0, 'nothing is sent before the exit lands');
  assert.equal(d.jobs.get(w.escrowOf(i)).why, 'waiting for its block');
  fund(w, i);
  await d.pass();
  assert.equal(w.sends.length, 1);
  const s = w.sends[0];
  assert.equal(s.to, CALLS); assert.equal(s.quiet, true); assert.equal(s.aside, true); assert.equal(s.label, 'swap');
  assert.equal(s.data, `0x${SEL.execute}${word(32)}${encodeIntent(parseIntent(i))}`);
  assert.equal(BigInt(s.until), w.secs() + 180n, 'a private send holds the relay\'s nonce no longer than three minutes');
  assert.equal(d.jobs.get(w.escrowOf(i)).state, 'sending');
  await d.pass();
  assert.equal(w.sends.length, 1, 'one send while it is out');
  mine(w); w.ran.add(w.escrowOf(i)); w.held.clear();
  await d.pass();
  const j = d.jobs.get(w.escrowOf(i));
  assert.equal(j.state, 'ran'); assert.equal(j.txHash, '0x' + '1'.padStart(64, '0'));
  await d.pass();
  assert.equal(w.sends.length, 1);
});

await check('an exit the core credited (not pushed) counts, and an ETH exit is read as ETH', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = ethIntent(w, { k: 5 });
  await d.submit({ intent: i }, 'c'); await d.submit({ intent: e }, 'c');
  w.owed.set(w.escrowOf(i), AMOUNT);
  fund(w, e);
  await d.pass();
  assert.equal(w.sends.length, 1, 'one send at a time');
  mine(w, 0);
  await d.pass();
  assert.equal(w.sends.length, 2);
  assert.deepEqual(w.sends.map((s) => s.data.slice(2, 10)), [SEL.execute, SEL.execute]);
});

await check('a price past the floor waits, and the exit is returned once its deadline has passed', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = w.escrowOf(i);
  await d.submit({ intent: i }, 'c');
  fund(w, i);
  w.reverts = 'execution reverted: Too little received';
  await d.pass();
  assert.equal(w.sends.length, 0);
  assert.match(d.jobs.get(e).why, /price is past/);
  w.reverts = null; w.t += 7201e3;
  await d.pass();
  assert.equal(w.sends.length, 1);
  const s = w.sends[0];
  assert.equal(s.data, `0x${SEL.refund}${word(64)}${DAI.slice(2).padStart(64, '0')}${encodeIntent(parseIntent(i))}`);
  assert.equal(s.label, 'swap-return'); assert.equal(s.quiet, true, 'a second past the deadline a block stamped before it can still run the swap: the return is not shown');
  assert.equal(d.jobs.get(e).state, 'returning');
  mine(w); w.held.clear();
  await d.pass();
  assert.equal(d.jobs.get(e).state, 'returned');
});

await check('gas dearer than the bounty waits, then runs at half once it has waited a quarter of an hour', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = w.escrowOf(i);
  await d.submit({ intent: i }, 'c');
  fund(w, i);
  // the bounty is worth 2 DAI = 1e15 wei; the run costs 400,000 gas
  w.base = 4n * 10n ** 9n;
  await d.pass();
  assert.equal(w.sends.length, 0); assert.equal(d.jobs.get(e).why, 'waiting for cheaper gas');
  w.t += 16 * 60e3;
  await d.pass();
  assert.equal(w.sends.length, 1, 'at up to twice the bounty once it has waited');
  const w2 = world(), d2 = w2.desk(), i2 = intent(w2);
  await d2.submit({ intent: i2 }, 'c'); fund(w2, i2);
  w2.base = 9n * 10n ** 9n; w2.t += 16 * 60e3; await d2.pass(); w2.t += 16 * 60e3; await d2.pass();
  assert.equal(w2.sends.length, 0, 'never at more than twice the bounty');
});

await check('an exit that paid short is returned early only as its canceller, and dust is not an exit', async () => {
  const w = world(), d = w.desk(), i = intent(w), o = intent(w, { k: 1, canceller: OTHER }), dust = intent(w, { k: 2 });
  for (const x of [i, o, dust]) await d.submit({ intent: x }, 'c');
  fund(w, i, AMOUNT - 10n ** 10n); fund(w, o, AMOUNT - 10n ** 10n); fund(w, dust, 5n);
  await d.pass();
  assert.equal(w.sends.length, 1);
  assert.equal(w.sends[0].data.slice(2, 10), SEL.refund);
  assert.ok(w.sends[0].data.endsWith(encodeIntent(parseIntent(i))));
  assert.match(d.jobs.get(w.escrowOf(o)).why, /returned after its deadline/);
  assert.equal(d.jobs.get(w.escrowOf(dust)).why, 'waiting for its block');
  mine(w); w.held.delete(`${DAI}:${w.escrowOf(i)}`);
  w.t += 7201e3;
  await d.pass();
  assert.equal(w.sends.length, 2, 'the other is returned after its deadline, the dust never');
  assert.ok(w.sends[1].data.endsWith(encodeIntent(parseIntent(o))));
  mine(w); await d.pass(); await d.pass();
  assert.equal(w.sends.length, 2);
  assert.equal(d.jobs.get(w.escrowOf(dust)).why, 'its exit has not landed');
});

await check('a run that someone else made, or that was returned from the page, ends it with nothing sent', async () => {
  const w = world(), d = w.desk(), i = intent(w), o = intent(w, { k: 1 });
  await d.submit({ intent: i }, 'c'); await d.submit({ intent: o }, 'c');
  fund(w, i); w.busy = true;
  await d.pass();
  assert.equal(d.jobs.get(w.escrowOf(i)).funded, true);
  w.ran.add(w.escrowOf(i)); w.ran.add(w.escrowOf(o)); w.held.clear(); w.busy = false;
  await d.pass();
  assert.equal(d.jobs.get(w.escrowOf(i)).state, 'ran'); assert.equal(d.jobs.get(w.escrowOf(o)).state, 'ran');
  const w2 = world(), d2 = w2.desk(), x = intent(w2);
  await d2.submit({ intent: x }, 'c'); fund(w2, x); w2.busy = true; await d2.pass(); w2.held.clear(); w2.busy = false; await d2.pass();
  assert.equal(d2.jobs.get(w2.escrowOf(x)).state, 'waiting', 'one empty read is not taken for a return');
  w2.t += 91_000; await d2.pass();
  assert.equal(d2.jobs.get(w2.escrowOf(x)).state, 'returned');
  assert.equal(w.sends.length + w2.sends.length, 0);
});

await check('a restart forgets nothing: a swap out when it stopped is read from the chain', async () => {
  const w = world(), d = w.desk(), i = intent(w), o = intent(w, { k: 1 });
  await d.submit({ intent: i }, 'c'); await d.submit({ intent: o }, 'c');
  fund(w, i);
  await d.pass();
  assert.equal(w.sends.length, 1);
  // a new process: the relay's own job list is empty, the store is not
  w.jobs.clear(); w.ran.add(w.escrowOf(i)); w.held.clear();
  const d2 = w.desk();
  await d2.pass();
  assert.equal(d2.jobs.get(w.escrowOf(i)).state, 'ran');
  assert.equal(d2.jobs.get(w.escrowOf(o)).state, 'waiting');
  fund(w, o);
  await d2.pass();
  assert.equal(w.sends.length, 2);
  // and one whose send was lost goes again
  w.jobs.clear();
  const d3 = w.desk();
  await d3.pass();
  assert.equal(w.sends.length, 3);
  assert.equal(d3.jobs.get(w.escrowOf(o)).sends, 2);
});

await check('runs that were mined and reverted stop the running for the day, not the returning', async () => {
  const w = world(), d = w.desk();
  const list = [0, 1, 2, 3].map((k) => intent(w, { k }));
  for (const x of list) { await d.submit({ intent: x }, 'c'); fund(w, x); }
  for (let k = 0; k < 3; k++) { await d.pass(); assert.equal(w.sends.length, k + 1); mine(w, k, 'reverted'); }
  await d.pass(); await d.pass();
  assert.equal(w.sends.length, 3, 'no fourth run today');
  assert.equal((await d.quote(3, 1)).ready, false);
  assert.match(d.jobs.get(w.escrowOf(list[3])).why, /not running swaps/);
  w.t += 7201e3;
  await d.pass();
  assert.equal(w.sends.length, 4); assert.equal(w.sends[3].label, 'swap-return');
  // the next day it runs again
  mine(w, 3); w.held.delete(`${DAI}:${w.escrowOf(list[3])}`);
  w.t += 86400e3;
  const late = intent(w, { k: 9 });
  await d.submit({ intent: late }, 'c'); fund(w, late);
  await d.pass(); await d.pass();
  assert.ok(w.sends.some((s) => s.label === 'swap' && s.data.endsWith(encodeIntent(parseIntent(late)))));
  assert.equal((await d.quote(3, 1)).ready, true);
});

await check('a day has its count of returns, and one swap its tries', async () => {
  const w = world(), d = w.desk(), list = Array.from({ length: 26 }, (_, k) => intent(w, { k }));
  for (const [k, x] of list.entries()) { await d.submit({ intent: x }, `c${k % 3}`); fund(w, x); }
  w.reverts = 'execution reverted: Too little received';
  w.t += 7201e3;
  // each return is mined and its escrow emptied before the next pass
  for (let k = 0; k < 30; k++) {
    await d.pass();
    if (w.sends.length > k) { mine(w, k); const x = list.find((i) => w.sends[k].data.endsWith(encodeIntent(parseIntent(i)))); w.held.delete(`${DAI}:${w.escrowOf(x)}`); }
  }
  assert.equal(w.sends.length, 24, 'no more than a day\'s returns');
  assert.equal([...d.jobs.values()].filter((j) => j.state === 'returned').length, 24);
  assert.equal([...d.jobs.values()].filter((j) => /returns for today/.test(j.why || '')).length, 2);
  // a return that keeps failing to land is tried twice, then left to its owner
  const w2 = world(), d2 = w2.desk(), x = intent(w2);
  await d2.submit({ intent: x }, 'c'); fund(w2, x); w2.t += 7201e3;
  for (let k = 0; k < 4; k++) { await d2.pass(); if (w2.sends.length > k) mine(w2, k, 'dropped'); }
  assert.equal(w2.sends.length, 2);
  assert.match(d2.jobs.get(w2.escrowOf(x)).why, /its owner can/);
  // and again the next day: an escrow that holds its coin is never left for good
  w2.t += 86400e3;
  await d2.pass();
  assert.equal(w2.sends.length, 3); assert.equal(w2.sends[2].label, 'swap-return');
});

await check('a swap first handed over at its deadline takes no more than half the day\'s returns', async () => {
  const w = world(), d = w.desk();
  // (handed over 20 minutes before their deadline: never by the page, which hands a swap over as it makes it, two hours ahead)
  const list = Array.from({ length: 14 }, (_, k) => intent(w, { k, deadline: String(w.secs() + 1200n) }));
  for (const [k, x] of list.entries()) { await d.submit({ intent: x }, `c${k % 3}`); fund(w, x); }
  const real = intent(w, { k: 50 });
  await d.submit({ intent: real }, 'c'); fund(w, real);
  w.reverts = 'execution reverted: Too little received';
  w.t += 7201e3;
  for (let k = 0; k < 20; k++) {
    await d.pass();
    if (w.sends.length > k) { mine(w, k); const x = [...list, real].find((i) => w.sends[k].data.endsWith(encodeIntent(parseIntent(i)))); w.held.delete(`${DAI}:${w.escrowOf(x)}`); }
  }
  assert.equal(w.sends.length, 13, 'twelve of the late ones, and the one handed over in time');
  assert.equal(d.jobs.get(w.escrowOf(real)).state, 'returned');
  assert.equal([...d.jobs.values()].filter((j) => /returns for today/.test(j.why || '')).length, 2);
});

await check('a swap’s sealed copy is published on Ethereum when it is handed over, once, and again if that did not land; the swap itself never is', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = w.escrowOf(i), seal = sealOf(1);
  await d.submit({ intent: i, seal }, 'c'); await settle();
  assert.equal(w.announces.length, 1);
  const a = w.announces[0];
  assert.equal(a.to, CALLS); assert.equal(a.label, 'swap-announce'); assert.equal(a.aside, true); assert.ok(!a.quiet && !a.sealed, 'it moves nothing and shows nothing: it needs no private send');
  assert.equal(a.data, published(seal));
  // nothing of the swap is in what was published: not the intent, not its addresses, not its call
  const plain = encodeIntent(parseIntent(i));
  assert.ok(!a.data.includes(plain) && !a.data.includes(plain.slice(64, 400)));
  for (const x of [TO_BOX, FROM_BOX, RELAY, SWAP_ROUTER02, DAI]) assert.ok(!a.data.toLowerCase().includes(x.slice(2).toLowerCase()), x);
  assert.ok(!a.data.includes(i.calls[0].data.slice(2)));
  assert.equal(SEL.announce, /const CALLS_SEL = Object\.freeze\(\{ escrowOf: '[0-9a-f]{8}', announce: '([0-9a-f]{8})'/.exec(readFileSync(new URL('../dapp/starfish/wallet/starfish-v2-wallet.js', import.meta.url), 'utf8'))[1], 'the wallet reads back what this publishes');
  await d.pass(); await d.pass();
  assert.equal(d.jobs.get(e).announced, true); assert.equal(w.announces.length, 1, 'published once');
  // handed over again, with another copy of the same swap: not published again, and the first copy is the one kept
  await d.submit({ intent: i, seal: sealOf(2) }, 'c2'); await settle(); await d.pass();
  assert.equal(w.announces.length, 1); assert.deepEqual(d.jobs.get(e).seal, seal);
  // one whose announcement was dropped goes again at a later pass
  const w2 = world(), d2 = w2.desk(), x = intent(w2);
  w2.announceState = 'dropped';
  await d2.submit({ intent: x, seal }, 'c'); await settle();
  await d2.pass();
  assert.equal(w2.announces.length, 2);
  w2.announceState = 'mined'; await d2.pass(); await d2.pass();
  assert.equal(w2.announces.length, 3); assert.equal(d2.jobs.get(w2.escrowOf(x)).announced, true);
  assert.ok(w2.announces.every((p) => p.data === published(seal)));
  // one that ran before it was published needs none
  const w3 = world(), d3 = w3.desk(), y = intent(w3);
  w3.busy = true;
  await d3.submit({ intent: y, seal }, 'c'); await settle();
  assert.equal(w3.announces.length, 0);
  w3.busy = false; w3.ran.add(w3.escrowOf(y));
  await d3.pass(); await d3.pass();
  assert.equal(d3.jobs.get(w3.escrowOf(y)).state, 'ran'); assert.equal(w3.announces.length, 0);
});

await check('a swap handed over with no sealed copy is not published while it can run: only after its deadline, when all it can do is pay its owner back', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = fund(w, i);
  w.reverts = 'execution reverted: Too little received';
  await d.submit({ intent: i }, 'c'); await settle();
  for (let k = 0; k < 4; k++) await d.pass();
  assert.equal(w.announces.length, 0, 'funded, waiting on its price, and still not in the open');
  // a later hand-over that brings the copy: published at the next pass, as the copy
  const seal = sealOf(3);
  await d.submit({ intent: i, seal }, 'c'); await d.pass(); await d.pass();
  assert.equal(w.announces.length, 1); assert.equal(w.announces[0].data, published(seal));
  // one that never gets a copy: the intent itself goes out only once its deadline has passed
  const w2 = world(), d2 = w2.desk(), x = intent(w2), e2 = fund(w2, x);
  w2.reverts = 'execution reverted: Too little received'; w2.refuse = new Refusal(503, 'the relay is not sending just now');   // (so the return does not go first)
  await d2.submit({ intent: x }, 'c'); await settle();
  w2.t += 7199_000; await d2.pass(); await d2.pass();
  assert.equal(w2.announces.length, 0, 'a second before its deadline');
  // (nor in the two minutes after it: a block stamped at or before the deadline can still run the swap)
  w2.t += 2_000; await d2.pass(); await d2.pass();
  assert.equal(w2.announces.length, 0, 'a second after its deadline');
  w2.t += 118_000; await d2.pass(); await d2.pass();
  assert.equal(w2.announces.length, 0, 'two minutes after its deadline');
  w2.t += 2_000; await d2.pass(); await d2.pass();
  assert.equal(w2.announces.length, 1);
  assert.equal(w2.announces[0].data, `0x${SEL.announce}${word(32)}${encodeIntent(parseIntent(x))}`);
  assert.ok(e && e2);
});

await check('a sealed copy is taken only in its shape and size', async () => {
  const w = world(), d = w.desk(), i = intent(w);
  assert.equal(parseSeal(undefined), null); assert.equal(parseSeal(null), null);
  assert.deepEqual(parseSeal({ tag: '0x' + 'AB'.repeat(20), data: '0x' + 'CD'.repeat(40) }), { tag: '0x' + 'ab'.repeat(20), data: '0x' + 'cd'.repeat(40) });
  const bad = [{}, { tag: ZERO, data: '0x' + '11'.repeat(40) }, { tag: '0x12', data: '0x' + '11'.repeat(40) }, { tag: sealOf().tag }, { tag: sealOf().tag, data: '0x' }, { tag: sealOf().tag, data: '0x' + '11'.repeat(29) },
    { tag: sealOf().tag, data: '0x' + '11'.repeat(SEAL_MAX + 1) }, { tag: sealOf().tag, data: '0x' + '1'.repeat(81) }, { tag: sealOf().tag, data: '0xzz' + '11'.repeat(40) }, 'x', 7];
  for (const seal of bad) await refuses(d.submit({ intent: i, seal }, 'c'), 400, /sealed copy/);
  assert.equal(d.jobs.size, 0, 'nothing was taken');
  await d.submit({ intent: i, seal: sealOf(0, SEAL_MAX) }, 'c'); await settle();
  assert.equal(w.announces.length, 1);
});

await check('a run, and a return made while the swap could still run, are sent only where no searcher sees them; a return after the deadline needs no such care', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = fund(w, i);
  await d.submit({ intent: i, seal: sealOf(4) }, 'c'); await settle(); await d.pass(); await d.pass();
  const run = w.sends.find((s) => s.data.startsWith('0x' + SEL.execute));
  assert.ok(run, 'it ran'); assert.equal(run.sealed, true); assert.equal(run.quiet, true); assert.equal(run.label, 'swap');
  // paid short, with this relay its canceller: returned early, and the return carries a swap that could still be run
  const w2 = world(), d2 = w2.desk(), x = intent(w2); fund(w2, x, BigInt(x.amount) - 10n);
  await d2.submit({ intent: x, seal: sealOf(5) }, 'c'); await settle(); await d2.pass(); await d2.pass();
  const early = w2.sends.find((s) => s.data.startsWith('0x' + SEL.refund));
  assert.ok(early, 'it was returned'); assert.equal(early.sealed, true); assert.equal(early.quiet, true);
  // just past its deadline a block stamped before it can still run the swap: the return goes with the same care
  const w3 = world(), d3 = w3.desk(), y = intent(w3); fund(w3, y);
  w3.reverts = 'execution reverted: Too little received';
  await d3.submit({ intent: y, seal: sealOf(6) }, 'c'); await settle();
  w3.t += 7201_000; await d3.pass(); await d3.pass();
  const justPast = w3.sends.find((s) => s.data.startsWith('0x' + SEL.refund));
  assert.ok(justPast, 'it was returned'); assert.equal(justPast.sealed, true); assert.equal(justPast.quiet, true);
  // two minutes past it nothing can run it: the return goes like any other send
  const w4 = world(), d4 = w4.desk(), z = intent(w4); fund(w4, z);
  w4.reverts = 'execution reverted: Too little received';
  await d4.submit({ intent: z, seal: sealOf(7) }, 'c'); await settle();
  w4.t += 7321_000; await d4.pass(); await d4.pass();
  const lateBack = w4.sends.find((s) => s.data.startsWith('0x' + SEL.refund));
  assert.ok(lateBack, 'it was returned'); assert.ok(!lateBack.sealed && !lateBack.quiet);
  assert.ok(e);
});

await check('no ordinary node is shown a swap that can still run: its escrow is computed here, and its run is simulated only where it is sent', async () => {
  const w = world(), d = w.desk();
  const list = [intent(w, { k: 1 }), intent(w, { k: 2 }), ethIntent(w, { nonce: '77' })];
  for (const [k, x] of list.entries()) { fund(w, x); await d.submit({ intent: x, seal: sealOf(k) }, 'c'); await settle(); }
  for (let k = 0; k < 8; k++) { await d.pass(); if (w.sends.length > k) mine(w, k); }
  assert.ok(w.sends.filter((s) => s.data.startsWith('0x' + SEL.execute)).length >= 3, 'each ran');
  // the router was asked for one escrow, of an intent that is nobody's; every swap's own was computed
  assert.equal(w.escrowAsks.length, 1);
  for (const x of list) assert.ok(!w.escrowAsks[0].includes(encodeIntent(parseIntent(x))));
  for (const a of [TO_BOX, FROM_BOX, SWAP_ROUTER02]) assert.ok(!w.escrowAsks[0].toLowerCase().includes(a.slice(2).toLowerCase()));
  for (const x of list) assert.equal(d.jobs.get(w.escrowOf(x)).escrow, w.escrowOf(x));
  // every simulation of a run went to the sealed endpoints, none to the ordinary node
  assert.ok(w.sealedSims.length >= 3 && w.sealedSims.every((data) => data.startsWith('0x' + SEL.execute)));
  assert.deepEqual(w.plainSims.filter((data) => data.startsWith('0x' + SEL.execute)), []);
  // a relay whose computed address is not the router's takes no swap
  const bad = world(); bad.impl = '0x' + 'd2'.repeat(20);
  const origCall = bad.own.call;
  bad.own.call = async (to, data) => (to === CALLS && data.slice(2, 10) === SEL.escrowOf ? '0x' + word('0x' + 'ee'.repeat(20)) : origCall(to, data));
  await refuses(bad.desk().submit({ intent: intent(bad), seal: sealOf(9) }, 'c'), 502, /cannot place/);
  // a return after the deadline's margin is simulated by the ordinary node (nothing can run the swap by then); an early one by the sealed endpoints
  const late = world(), dl = late.desk(), y = intent(late); fund(late, y);
  late.reverts = 'execution reverted: Too little received';
  await dl.submit({ intent: y, seal: sealOf(3) }, 'c'); await settle();
  late.t += 7321_000; await dl.pass(); await dl.pass();
  assert.ok(late.plainSims.some((data) => data.startsWith('0x' + SEL.refund)));
  const early = world(), de = early.desk(), q = intent(early); fund(early, q, BigInt(q.amount) - 10n);
  await de.submit({ intent: q, seal: sealOf(4) }, 'c'); await settle(); await de.pass(); await de.pass();
  assert.ok(early.sealedSims.some((data) => data.startsWith('0x' + SEL.refund)));
  assert.deepEqual(early.plainSims.filter((data) => data.startsWith('0x' + SEL.refund)), []);
});

await check('a day publishes 120 swaps before their exit lands; one whose escrow holds its coin is published whatever the count', async () => {
  const w = world(), d = w.desk();
  const list = Array.from({ length: 122 }, (_, k) => intent(w, { k }));
  for (const [k, x] of list.entries()) { await d.submit({ intent: x, seal: sealOf(k) }, `c${k % 10}`); await settle(); }
  assert.equal(w.announces.length, 120);
  await d.pass();
  assert.equal(w.announces.length, 120);
  fund(w, list[121]); w.reverts = 'execution reverted: Too little received';
  for (let k = 0; k < 5; k++) await d.pass();   // (forty swaps are looked at in a pass)
  assert.equal(w.announces.length, 121);
  assert.equal(w.announces[120].data, published(sealOf(121)));
});

await check('a relay that is not sending says so, so the page offers its owner the way to finish; one that is only busy says nothing', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = w.escrowOf(i);
  await d.submit({ intent: i }, 'c'); await settle(); fund(w, i);
  w.refuse = new Refusal(503, 'the relay is not sending just now');
  await d.pass();
  assert.equal(w.sends.length, 0);
  assert.match(d.jobs.get(e).why, /not sending just now: its owner can, from the page/);
  // it sends again once it can
  w.refuse = null;
  await d.pass();
  assert.equal(w.sends.length, 1); assert.equal(d.jobs.get(e).state, 'sending');
  const w2 = world(), d2 = w2.desk(), x = intent(w2);
  await d2.submit({ intent: x }, 'c'); await settle(); fund(w2, x);
  w2.busy = true;
  await d2.pass();
  assert.doesNotMatch(d2.jobs.get(w2.escrowOf(x)).why || '', /its owner/);
});

await check('a funded escrow that reads empty once is still run; a swap whose escrow holds its coin outlives its two days, one that never landed does not', async () => {
  const w = world(), d = w.desk(), i = intent(w), e = w.escrowOf(i);
  await d.submit({ intent: i }, 'c'); await settle(); fund(w, i);
  w.busy = true; await d.pass(); w.busy = false;
  assert.equal(d.jobs.get(e).funded, true);
  // (a node a few blocks behind answers for a moment)
  const held = new Map(w.held); w.held.clear();
  await d.pass();
  assert.equal(d.jobs.get(e).state, 'waiting');
  for (const [k, v] of held) w.held.set(k, v);
  w.t += 20_000;
  await d.pass();
  assert.equal(w.sends.length, 1); assert.equal(w.sends[0].label, 'swap');
  assert.equal(d.jobs.get(e).emptyAt, undefined);
  // three days on: the one whose return keeps being dropped is still held, and still tried; the one that never landed is gone
  const w2 = world(), d2 = w2.desk(), kept = intent(w2), gone = intent(w2, { k: 1 });
  await d2.submit({ intent: kept }, 'c'); await d2.submit({ intent: gone }, 'c'); await settle(); fund(w2, kept);
  w2.reverts = 'execution reverted: Too little received';
  await d2.pass();
  w2.t += 3 * 86400e3 + 7201e3;
  await d2.pass();
  assert.ok(d2.jobs.has(w2.escrowOf(kept))); assert.ok(!d2.jobs.has(w2.escrowOf(gone)));
  assert.ok(w2.rows.has(w2.escrowOf(kept))); assert.ok(!w2.rows.has(w2.escrowOf(gone)));
  assert.equal(w2.sends.at(-1).label, 'swap-return');
});

await check('over HTTP: its three calls, and nothing else', async () => {
  const w = world(), d = w.desk();
  const ask = async (method, url, body) => {
    const req = Object.assign(Readable.from(body == null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { method, url, headers: {}, socket: { remoteAddress: '10.0.0.1' } });
    let status = 0, text = '';
    await d.handle(req, { writeHead: (s) => { status = s; }, end: (t) => { text = t || ''; } });
    return { status, json: text ? JSON.parse(text) : null };
  };
  assert.ok(d.owns({ url: '/starfish-move/swap' })); assert.ok(d.owns({ url: '/starfish-move/swap-quote-3-1' })); assert.ok(d.owns({ url: '/starfish-move/swap/0xabc' }));
  assert.ok(!d.owns({ url: '/starfish-move/quote' })); assert.ok(!d.owns({ url: '/starfish-move/swaps' })); assert.ok(!d.owns({ url: '/starfish-move/complete' }));
  const q = await ask('GET', '/starfish-move/swap-quote-4-1');
  assert.equal(q.status, 200); assert.equal(q.json.relay, RELAY); assert.match(q.json.bounty, /^\d+$/);
  for (const [m, u] of [['GET', '/starfish-move/swap-quote-2-1'], ['GET', '/starfish-move/swap'], ['POST', '/starfish-move/swap-quote-3-1'], ['DELETE', '/starfish-move/swap'], ['GET', '/starfish-move/swap/0x12']]) assert.equal((await ask(m, u)).status, 404, `${m} ${u}`);
  assert.equal((await ask('GET', '/starfish-move/swap-quote-3-3')).status, 400);
  const i = intent(w), p = await ask('POST', '/starfish-move/swap', { intent: i });
  assert.equal(p.status, 200); assert.deepEqual(p.json, { escrow: w.escrowOf(i), state: 'waiting', why: 'waiting for its block' });
  assert.deepEqual((await ask('GET', `/starfish-move/swap/${w.escrowOf(i)}`)).json, p.json);
  assert.equal((await ask('GET', `/starfish-move/swap/0x${'ab'.repeat(20)}`)).status, 404);
  assert.equal((await ask('POST', '/starfish-move/swap', 'not json')).status, 400);
  assert.equal((await ask('POST', '/starfish-move/swap', { intent: { ...i, calls: [] } })).status, 400);
  assert.equal((await ask('POST', '/starfish-move/swap', 'x'.repeat(9000))).status, 413);
});

await check('the private route carries it, on the server and on the page, and the relay answers the rest as before', async () => {
  const paths = [['GET', '/starfish-move/swap-quote-3-1'], ['GET', '/starfish-move/swap-quote-1-4'], ['POST', '/starfish-move/swap'], ['GET', `/starfish-move/swap/0x${'ab'.repeat(20)}`]];
  for (const [m, p] of paths) assert.ok(API_CARRIED.some(([mm, re]) => mm === m && re.test(p)), `${m} ${p}`);
  const page = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
  for (const [, re] of SWAP_CARRIED) assert.ok(page.includes(String(re)), `the page's route list has ${re}`);
  const w = world(), seen = [];
  const move = Object.assign(async (req) => { seen.push(req.url); }, { relay: RELAY, boxes: '0xb', own: w.own });
  const both = withStarfishSwaps(move, { env: {}, store: memSwapStore(), passMs: 0, log: () => {} });
  assert.equal(both.relay, RELAY); assert.equal(both.own, w.own); assert.ok(both.swaps);
  await both({ url: '/starfish-move/quote', method: 'GET' });
  assert.deepEqual(seen, ['/starfish-move/quote']);
  let status = 0;
  await both(Object.assign(Readable.from([]), { url: '/starfish-move/swap-quote-3-1', method: 'GET', headers: {} }), { writeHead: (s) => { status = s; }, end: () => {} });
  assert.equal(status, 200); assert.equal(seen.length, 1);
  assert.equal(withStarfishSwaps(null, {}), null);
  assert.equal(withStarfishSwaps(move, { env: { STARFISH_MOVE_SWAPS: '0' } }), move);
});

console.log(`${n} checks passed`);
