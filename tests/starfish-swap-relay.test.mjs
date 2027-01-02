// The relay's swap desk (server/starfish-swap.mjs) over a stand-in for the relay and the chain: what it takes, what it sends and when, what it never sends,
// that a restart forgets nothing, and that its selectors and paths are the wallet's and the private route's. The same against the live router on a fork, with
// the wallet's own intents: tests/starfish-swap-relay-fork.mjs.
//   node tests/starfish-swap-relay.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { createHmac } from 'node:crypto';
import { keccak_256, bytesToHex, secp } from '../dapp/vendor/tacit-deps.min.js';
import { CALLS, CORE, SWAP_ROUTER02, SWAP_TOKENS, LIVE_TOKENS, SWAP_GAS, ANNOUNCE_GAS, SEAL_MAX, SWAP_CARRIED, SEL, depositNullifier, pendingKey, signerOf, completeDigestOf, parseIntent, SEEDER, TAC_ETH, BUY_NFTS, BUY_GAS, BUY_MOST, buyData, parseSeal, encodeIntent, escrowAddress, cloneAddress, liveExecuteData, LIVE_ROUTE, TRIAL_CODE, trialSays, makeStarfishSwaps, memSwapStore, withStarfishSwaps } from '../server/starfish-swap.mjs';
import { Refusal, decodeComplete } from '../server/starfish-move.mjs';
import { API_CARRIED } from '../server/sealed-api.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const RELAY = '0x' + '5e'.repeat(20), TO_BOX = '0x' + '70'.repeat(20), FROM_BOX = '0x' + 'f0'.repeat(20), OTHER = '0x' + '6b'.repeat(20), ZERO = '0x' + '00'.repeat(20);
// the two boxes' keys (a box's owner signs its completions), and what the boxes contract calls a completion's digest
const hexKeccak = (hex) => '0x' + bytesToHex(keccak_256(Uint8Array.from(String(hex).match(/../g), (x) => parseInt(x, 16))));
secp.etc.hmacSha256Sync = (key, ...msgs) => { const h = createHmac('sha256', key); for (const m of msgs) h.update(m); return Uint8Array.from(h.digest()); };
const bytesOf = (hex) => Uint8Array.from(String(hex).replace(/^0x/, '').match(/../g), (x) => parseInt(x, 16));
const addressOf = (key) => '0x' + bytesToHex(keccak_256(secp.getPublicKey(bytesOf(key), false).slice(1))).slice(24);
const KEYS = new Map(['71', 'f1', '33'].map((b) => [addressOf(b.repeat(32)), b.repeat(32)]));
const [TO_KEY, FROM_KEY, WRONG_KEY] = [...KEYS.keys()];
const HELPER = '0x' + '4e'.repeat(20), EXEC_IMPL = '0x' + 'e1'.repeat(20), WBTC = '0x' + '2b'.repeat(20), DEST = '0x' + 'de'.repeat(20);
const DAI = SWAP_TOKENS[3], IMPL = '0x' + 'c1'.repeat(20), BOXES = '0x' + 'b0'.repeat(20), UNIT = 10n ** 10n;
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
  const laneOf = (data) => data.slice(10 + 64, 10 + 128).slice(24);   // (of a call to the helper: the route's target)
  const estimate = (p) => {
    assert.equal(p[0].from, RELAY);
    // a trial: the relay's own address, given code for this one question, makes the helper's call for the receiver named and reverts with what came of it (`w.pays`; a lane not in it cannot be seen)
    if (p[0].to === RELAY) {
      assert.equal(p[1], 'latest'); assert.deepEqual(p[2], { [RELAY]: { code: TRIAL_CODE } });
      const d = p[0].data.slice(2), at = (k) => '0x' + d.slice(64 * k + 24, 64 * k + 64); assert.deepEqual([at(0), at(1), at(2)], [WBTC, DEST, HELPER]);
      const lane = laneOf('0x' + d.slice(192)), paid = w.pays.get(lane); w.trials.push(lane);
      if (paid === 'hangs') return new Promise(() => {});
      if (Array.isArray(paid)) return new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('execution reverted'), { revert: true, data: '0x' + word(paid[1]) })), paid[0]));   // (an answer that takes its time)
      if (paid === undefined) throw new Error('rpc method is not whitelisted');
      throw Object.assign(new Error('execution reverted'), { revert: true, data: '0x' + (paid === null ? 'f'.repeat(64) : word(paid)) });
    }
    if (p[0].to === HELPER) {
      if (w.liveReverts.has(laneOf(p[0].data))) throw Object.assign(new Error('execution reverted'), { revert: true });
      return '0x' + (w.liveGas.get(laneOf(p[0].data)) ?? w.est).toString(16);
    }
    assert.equal(p[0].to, CALLS);
    const run = p[0].data.slice(2, 10) === SEL.execute;
    if (run && w.reverts) throw Object.assign(new Error(w.reverts), { revert: true });
    return '0x' + (run ? w.est : w.estReturn).toString(16);
  };
  w.own = {
    call: async (to, data) => {
      const s = data.slice(2, 10), last = '0x' + data.slice(-40);
      // the boxes contract's digest of a completion, and whether the pool still holds a deposit
      if (to === BOXES && s === SEL.epoch) return '0x' + word(0);
      if (to === CORE && s === SEL.pending) return '0x' + word(w.pending.has('0x' + data.slice(10, 74)) ? 1 : 0);
      if (to === HELPER && s === SEL.executorImpl) return '0x' + word(EXEC_IMPL);
      if (to === HELPER && s === SEL.executorOf) return '0x' + word(cloneAddress(EXEC_IMPL, word('0x' + data.slice(-40)), HELPER));
      if (to === WBTC && s === SEL.decimals) return '0x' + word(8);
      if (to === CALLS && s === SEL.boxImpl) return '0x' + word(w.impl);
      if (to === CALLS && s === SEL.escrowOf) { assert.equal(data.slice(10, 74), word(32)); w.escrowAsks.push(data); return '0x' + word(escrowAddress(data.slice(74), IMPL)); }
      if (to === CALLS && s === SEL.ran) return '0x' + word(w.ran.has(last) ? 1 : 0);
      if (to === CORE && s === SEL.owed) return '0x' + word(w.owed.get(last) || 0n);
      if (s === SEL.balanceOf) return '0x' + word(w.held.get(`${to}:${last}`) || 0n);
      if (to === BOXES && s === SEL.boxOf) { w.boxAsks.push(data); return '0x' + word(w.boxes.get(`${BigInt('0x' + data.slice(10, 74))}:${last}`) || ZERO); }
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
      // as the relay's own send: one of its own at a time, and behind completions in flight (they name a box's owner) when it says so
      if (w.busy || [...w.jobs.values()].some((j) => (j.state === 'sent' || j.state === 'queued') && !(o.beside && j.owner))) throw new Refusal(409, 'the relay has sends in flight');
      if (o.label === 'swap-announce') { const a = { id: 'an' + w.announces.length, state: w.announceState, txHash: '0x' + 'a'.repeat(64) }; w.announces.push(o); w.jobs.set(a.id, a); return a; }
      if (w.refuse) throw w.refuse;
      const id = 'id' + w.sends.length, job = { id, state: 'sent', txHash: '0x' + (w.sends.length + 1).toString(16).padStart(64, '0') };
      w.sends.push(o); w.jobs.set(id, job); return job;
    },
    job: (id) => w.jobs.get(id),
    // the relay's completion of a box, as server/starfish-move.mjs `own.complete`: its own checks (a test names the refusal), then `before`, then the send
    boxes: BOXES,
    complete: async (data, { before = null } = {}) => {
      const c = decodeComplete(data), id = 'c:' + data.slice(-40, -8) + data.slice(200, 216);
      const had = w.jobs.get(id);
      if (had && had.state !== 'refused') return had;
      if (w.completeRefuse) throw w.completeRefuse;
      if ([...w.jobs.values()].some((j) => j.owner === c.owner && (j.state === 'sent' || j.state === 'queued'))) throw new Refusal(409, 'a completion of this box is already being sent');
      w.order.push('checked');
      if (before) await before();
      w.order.push('sent');
      const job = { id, state: 'sent', owner: c.owner, txHash: '0x' + (0xc0 + w.completes.length).toString(16).padStart(64, '0') };
      w.completes.push({ data, c, job }); w.jobs.set(id, job); return job;
    },
  };
  w.liveReverts = new Set(); w.liveGas = new Map(); w.pays = new Map(); w.trials = [];
  // the boxes contract's `boxOf`, the completions the relay sent, and the Starfish node: what it was handed and what it says of each spend
  w.pending = new Set(); w.boxes = new Map(); w.boxAsks = []; w.completes = []; w.completeRefuse = null; w.order = [];
  w.nodePosts = []; w.nodeSays = null;
  w.node = async (payload, client) => { w.order.push('node'); w.nodePosts.push({ payload, client }); return w.nodeSays ? w.nodeSays(payload) : { status: 200, body: { id: 'spend' + w.nodePosts.length, status: 'accepted' } }; };
  w.rows = new Map(); w.rungs = new Map();
  w.desk = (o = {}) => makeStarfishSwaps({ own: w.own, relay: RELAY, store: memSwapStore(w.rows, w.rungs), now: () => w.t, passMs: 0, log: () => {}, node: w.node, pageFirstMs: 0, ...o });
  w.secs = () => BigInt(Math.floor(w.t / 1000));
  return w;
}
// the two boxes a DAI swap into ETH names: what it buys is paid to TO_BOX (the box of TO_KEY for ETH), and the DAI goes back to FROM_BOX (FROM_KEY's for DAI)
const boxed = (w) => { w.boxes.set(`1:${TO_KEY}`, TO_BOX); w.boxes.set(`3:${FROM_KEY}`, FROM_BOX); return w; };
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
// a box's signed `complete` call as the wallet makes it (dapp/starfish/wallet/starfish-v2-wallet.js `completeCall`), and the proven spend that goes with it
const TIP = 3n * 10n ** 15n;
const completion = (w, { asset = 1, owner = TO_KEY, amount, refund = TO_BOX, tip = TIP, tipTo = RELAY, until = w.secs() + 7200n + 2400n, shares = amount, signer = owner }) => {
  const addr = (a) => String(a).slice(2).toLowerCase().padStart(64, '0'), body = word(amount * 7n + 1n);
  const digest = completeDigestOf({ asset, shares, amount, body: `0x${body}`, refund, tip, tipTo, validUntil: until }, 0n, BOXES);
  // (an owner no key is held for signs with another's: such a hand-in is refused before its signature is looked at)
  const sg = secp.sign(bytesOf(digest), bytesOf(KEYS.get(signer.toLowerCase()) || KEYS.get(WRONG_KEY)));
  const sig = sg.toCompactHex() + (27 + sg.recovery).toString(16);
  return `0x6cb392d2${word(asset)}${word(owner)}${word(shares)}${word(amount)}${body}${word(refund)}${word(tip)}${word(tipTo)}${word(until)}${word(320)}${word(65)}${sig}${'00'.repeat(31)}`;
};
// the deposit that call makes, as the pool keys it
const held = (data) => pendingKey(decodeComplete(data));
const spendOf = (amount, size = 400) => '0x' + Array.from({ length: size }, (_, j) => Number((amount + BigInt(j)) & 255n).toString(16).padStart(2, '0')).join('');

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

await check('a swap goes out behind deposits in flight, and one that ran out of time behind them has lost none of its tries', async () => {
  const w = world(), d = w.desk(), x = intent(w);
  await d.submit({ intent: x }, 'c'); fund(w, x);
  w.jobs.set('dep', { id: 'dep', state: 'sent', owner: '0x' + '99'.repeat(20) });   // someone moving in
  for (let k = 0; k < 8; k++) { await d.pass(); assert.equal(w.sends.length, k + 1); assert.equal(w.sends[k].beside, true); w.jobs.get('id' + k).behind = 1; mine(w, k, 'dropped'); }
  assert.ok(w.sends.every((s) => s.label === 'swap'));
  assert.equal(d.jobs.get(w.escrowOf(x)).sends, 1);
  // dropped with nothing ahead of it, it is counted as ever
  for (let k = 8; k < 20; k++) { await d.pass(); if (w.sends.length > k) mine(w, k, 'dropped'); }
  assert.equal(w.sends.length, 13);
  assert.match(d.jobs.get(w.escrowOf(x)).why, /its owner can/);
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
  for (const [k, x] of list.entries()) { await d.submit({ intent: x, seal: sealOf(k) }, `c${k % 30}`); await settle(); }
  assert.equal(w.announces.length, 120);
  await d.pass();
  assert.equal(w.announces.length, 120);
  fund(w, list[121]); w.reverts = 'execution reverted: Too little received';
  for (let k = 0; k < 5; k++) await d.pass();   // (forty swaps are looked at in a pass)
  assert.equal(w.announces.length, 121);
  assert.equal(w.announces[120].data, published(sealOf(121)));
});

await check('one caller has six swaps a day published before their coin is there; its later ones are published once it is', async () => {
  const w = world(), d = w.desk(), list = Array.from({ length: 9 }, (_, k) => intent(w, { k }));
  for (const [k, x] of list.entries()) { await d.submit({ intent: x, seal: sealOf(k) }, 'c'); await settle(); }
  assert.equal(w.announces.length, 6);
  await d.pass(); assert.equal(w.announces.length, 6);
  await d.submit({ intent: intent(w, { k: 20 }), seal: sealOf(20) }, 'another'); await settle();
  assert.equal(w.announces.length, 7, 'another caller\'s is published at once');
  fund(w, list[8]); w.reverts = 'execution reverted: Too little received';
  await d.pass();
  assert.equal(w.announces.length, 8); assert.equal(w.announces[7].data, published(sealOf(8)));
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

await check('over HTTP: its calls, and nothing else', async () => {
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
  // a prepared deposit: a body far past a swap's own limit is taken, and the answer says how many are held, never the deposits
  boxed(w);
  const big = spendOf(100n, 120_000), r = await ask('POST', '/starfish-move/swap-arrive', { escrow: w.escrowOf(i), data: completion(w, { amount: 100n }), payload: big });
  assert.equal(r.status, 200); assert.deepEqual(r.json, { ...p.json, holds: { to: 1, back: 0 } });
  assert.deepEqual((await ask('GET', `/starfish-move/swap/${w.escrowOf(i)}`)).json, r.json);
  assert.equal((await ask('POST', '/starfish-move/swap-arrive', { escrow: w.escrowOf(i), data: completion(w, { amount: 100n }), payload: '0x' + 'ab'.repeat(170_000) })).status, 413);
  assert.equal((await ask('POST', '/starfish-move/swap-arrive', { escrow: `0x${'ab'.repeat(20)}`, data: completion(w, { amount: 100n }), payload: big })).status, 404);
  assert.equal((await ask('GET', '/starfish-move/swap-arrive')).status, 404);
  assert.ok(d.owns({ url: '/starfish-move/swap-arrive' }));
});

// ── bringing the coin in: deposits prepared ahead ──
// a DAI swap into ETH: what it buys is paid to TO_BOX (the box of TO_KEY for ETH), and the DAI goes back to FROM_BOX (the box of FROM_KEY for DAI)
const hand = async (d, w, i, amounts, o = {}) => { for (const amount of amounts) await d.arrive({ escrow: w.escrowOf(i), data: completion(w, { amount, ...o }), payload: spendOf(amount) }, 'page'); };
// (a run handed to the relay's send, then mined; the desk then reads the swap as over)
const ranOnce = async (d, w, i) => { fund(w, i); await d.pass(); assert.equal(w.sends.length, 1); mine(w); w.held.delete(`${DAI}:${w.escrowOf(i)}`); w.ran.add(w.escrowOf(i)); await d.pass(); assert.equal(d.jobs.get(w.escrowOf(i)).state, 'ran'); };

await check('the completion it decodes is the wallet\'s, and the box it asks of is the boxes contract\'s', async () => {
  const wallet = readFileSync(new URL('../dapp/starfish/wallet/starfish-v2-wallet.js', import.meta.url), 'utf8');
  assert.match(wallet, /const BOX_SEL = Object\.freeze\(\{ epoch: '[0-9a-f]{8}', complete: '6cb392d2', /);
  const sol = readFileSync(new URL('../contracts/starfish/src/TacitV2Boxes.sol', import.meta.url), 'utf8');
  assert.match(sol, /function boxOf\(bytes32 asset, address owner\) external view returns \(address\)/);
  assert.equal(SEL.boxOf, bytesToHex(keccak_256(new TextEncoder().encode('boxOf(bytes32,address)'))).slice(0, 8));
  const w = world(), c = decodeComplete(completion(w, { amount: 5n }));
  assert.deepEqual([c.asset, c.owner, c.amount, c.refund, c.tip, c.tipTo], [1n, TO_KEY, 5n, TO_BOX, TIP, RELAY]);
});

await check('a prepared deposit is taken only for the swap\'s own boxes, paying this relay, good past the deadline', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await refuses(d.arrive({ escrow, data: completion(w, { amount: 100n }), payload: spendOf(100n) }, 'page'), 404);
  await d.submit({ intent: i }, 'page'); await settle();
  const give = (o = {}, payload = spendOf(o.amount ?? 100n)) => d.arrive({ escrow, data: completion(w, { amount: 100n, ...o }), payload }, 'page');
  await refuses(give({ tipTo: OTHER }), 400, /does not pay this relay/);
  await refuses(give({ refund: OTHER }), 400, /not of this swap’s boxes/);
  await refuses(give({ owner: OTHER }), 400, /not of this swap’s boxes/);            // a key whose ETH box is another
  await refuses(give({ asset: 4 }), 400, /not of this swap’s boxes/);               // the same key's wstETH box is not the one the swap pays
  await refuses(give({ asset: 3 }), 400, /not of this swap’s boxes/);               // what it buys is not the coin that left
  await refuses(give({ asset: 1, owner: FROM_KEY, refund: FROM_BOX }), 400);        // the box of the coin that left takes that coin only
  await refuses(give({ until: w.secs() + 7200n + 599n }), 400, /does not last/);
  await refuses(give({ until: w.secs() + 4n * 3600n + 1n }), 400, /does not last/);
  await refuses(give({ amount: 0n }), 400);
  await refuses(give({}, '0x12'), 400, /not a prepared deposit/);
  await refuses(give({}, 'zz'), 400);
  await refuses(d.arrive({ escrow, data: '0x6cb392d2' + '00'.repeat(40), payload: spendOf(1n) }, 'page'), 400, /not a box completion/);
  assert.equal(w.rungs.size, 0);
  const got = await give();
  assert.deepEqual(got.arrive.to.rungs.map((r) => [r.amount, r.tip, r.bytes]), [['100', String(TIP), 400]]);
  assert.equal(w.rungs.get(`${escrow}:to:100`), spendOf(100n));
  assert.equal(w.boxAsks.filter((x) => x.includes(TO_KEY.slice(2))).length >= 1, true);
  // the same amount again takes the place of the first; another key is not let in beside it
  await give({ tip: TIP + 1n });
  assert.deepEqual(d.jobs.get(escrow).arrive.to.rungs.map((r) => r.tip), [String(TIP + 1n)]);
  w.boxes.set(`1:${OTHER}`, TO_BOX);
  await refuses(give({ owner: OTHER, amount: 99n }), 400, /not of this swap’s boxes/);
  // twelve for what it buys and two for the coin that left, no more
  for (let k = 1; k < 12; k++) await give({ amount: 100n - BigInt(k) });
  await refuses(give({ amount: 50n }), 429, /as many prepared deposits/);
  await d.arrive({ escrow, data: completion(w, { asset: 3, owner: FROM_KEY, refund: FROM_BOX, amount: 1999n }), payload: spendOf(1999n) }, 'page');
  // over HTTP the answer says what is held, never the deposits themselves
  assert.deepEqual(d.jobs.get(escrow).arrive.back.rungs.length, 1);
  // a desk with no node takes none, and says so in its quote
  const bare = w.desk({ node: null });
  await refuses(bare.arrive({ escrow, data: completion(w, { amount: 100n }), payload: spendOf(100n) }, 'page'), 503);
  assert.equal((await bare.quote(3, 1)).arrive, undefined);
  assert.equal((await d.quote(3, 1)).arrive, true);
});

await check('once the swap has run, the largest prepared deposit that fits is sent, the node asked first', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i, seal: sealOf() }, 'page'); await settle();
  await hand(d, w, i, [101n, 100n, 99n, 97n]);
  await d.arrive({ escrow, data: completion(w, { asset: 3, owner: FROM_KEY, refund: FROM_BOX, amount: 1999n }), payload: spendOf(1999n) }, 'page');
  // nothing is sent for a box while its swap has not run
  await d.pass();
  assert.equal(w.completes.length, 0); assert.equal(w.nodePosts.length, 0);
  await ranOnce(d, w, i);
  // the coin that left stays out: its prepared deposit is let go at once
  assert.equal(w.rungs.has(`${escrow}:back:1999`), false);
  // the box holds a little under 100 units and the tip: 99 fits, 100 does not
  w.eth.set(TO_BOX, 100n * UNIT + TIP - 1n);
  w.order.length = 0;
  await d.pass();
  assert.deepEqual(w.order, ['checked', 'node', 'sent']);
  assert.equal(w.completes.length, 1); assert.equal(w.completes[0].c.amount, 99n);
  assert.deepEqual(w.nodePosts.map((x) => x.payload), [spendOf(99n)]);
  // (the node sees one caller for each swap, an address of the range kept for private use, never the relay's own for all)
  assert.match(w.nodePosts[0].client, /^fd53(:[0-9a-f]{4}){7}$/);
  assert.equal(w.nodePosts[0].client, `fd53:${escrow.slice(2, 30).match(/.{4}/g).join(':')}`);
  let j = d.jobs.get(escrow);
  assert.deepEqual([j.in.state, j.in.amount, j.in.txHash], ['sending', '99', w.completes[0].job.txHash]);
  // while it is out nothing else is sent
  await d.pass(); await d.pass();
  assert.equal(w.completes.length, 1); assert.equal(w.nodePosts.length, 1);
  const key = held(w.completes[0].data);
  w.completes[0].job.state = 'mined'; w.eth.set(TO_BOX, UNIT - 1n); w.pending.add(key);
  await d.pass();
  j = d.jobs.get(escrow);
  assert.deepEqual([j.in.state, j.in.over, j.in.amount], ['in', undefined, '99']);
  assert.deepEqual([...w.rungs.keys()], [`${escrow}:to:99`]);   // the others are let go; this one's spend is kept while the pool holds its deposit
  // what a page is told of it: enough to ask the pool for the deposit, and nothing of the spend
  const told = d.shown(d.jobs.get(escrow)).in;
  assert.deepEqual([told.state, told.amount, told.shares, told.body.length, typeof told.at, told.spend], ['in', '99', '99', 66, 'number', undefined]);
  w.t += 61_000; await d.pass();
  assert.equal(w.nodePosts.length, 1, 'not handed again within a few minutes');
  w.t += 3 * 60_000; await d.pass();
  assert.deepEqual(w.nodePosts.map((x) => x.payload), [spendOf(99n), spendOf(99n)], 'a node that dropped it gets it back');
  // a block takes it: the pool no longer holds it. One read is not taken for it
  w.pending.delete(key); w.t += 61_000; await d.pass();
  assert.deepEqual([d.jobs.get(escrow).in.over, w.rungs.size], [undefined, 1]);
  w.pending.add(key); w.t += 61_000; await d.pass();
  w.pending.delete(key); w.t += 61_000; await d.pass();
  assert.equal(d.jobs.get(escrow).in.over, undefined, 'the count starts again after a read that holds it');
  w.t += 61_000; await d.pass();
  j = d.jobs.get(escrow);
  assert.deepEqual([j.in.state, j.in.over], ['in', true]);
  assert.equal(w.rungs.size, 0);
  w.t += 10 * 60_000; await d.pass();
  assert.equal(w.completes.length, 1); assert.equal(w.nodePosts.length, 2);
});

await check('a deposit reclaimed to its box is not reported as in', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  await d.pass();
  w.pending.add(held(w.completes[0].data)); w.completes[0].job.state = 'mined'; w.eth.set(TO_BOX, 0n);
  await d.pass();
  assert.equal(d.jobs.get(escrow).in.state, 'in');
  w.pending.clear(); w.eth.set(TO_BOX, 100n * UNIT); w.t += 121_000; await d.pass(); w.t += 61_000; await d.pass();
  assert.deepEqual([d.jobs.get(escrow).in.state, d.jobs.get(escrow).in.over], ['none', true]);
});

await check('a node that is down, busy or full costs no prepared deposit', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [100n, 99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  for (const say of [{ status: 503, body: { error: 'starting' } }, { status: 429, body: {} }, { status: 502, body: '' }, { status: 400, body: { error: 'the mempool is full' } }]) {
    w.nodeSays = () => say;
    for (let k = 0; k < 8; k++) { w.t += 3 * 60_000; await d.pass(); }
    const j = d.jobs.get(escrow);
    assert.deepEqual([j.in.state, j.in.over, w.completes.length, w.rungs.size], ['wait', undefined, 0, 2], JSON.stringify(say));
    assert.equal(j.arrive.to.rungs.some((r) => r.bad || r.fails), false);
  }
  w.nodeSays = null; w.t += 3 * 60_000; await d.pass();
  assert.equal(w.completes.length, 1); assert.equal(w.completes[0].c.amount, 100n);
});

await check('nothing fitting is not the end: one handed in later is sent', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [120n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  await d.pass();
  assert.equal(d.jobs.get(escrow).in.state, 'unfit');
  await d.arrive({ escrow, data: completion(w, { amount: 99n }), payload: spendOf(99n) }, 'page');
  w.t += 121_000; await d.pass();
  assert.equal(w.completes.length, 1); assert.equal(w.completes[0].c.amount, 99n);
});

await check('nothing handed in replaces a deposit on its way; one the pool will not take is sent back to its one-time address', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  await d.pass();
  const sent = w.completes[0].data;
  await d.arrive({ escrow, data: completion(w, { amount: 99n, shares: 90n }), payload: spendOf(98n) }, 'page');
  assert.equal(d.jobs.get(escrow).arrive.to.rungs.length, 1);
  assert.equal(w.rungs.get(`${escrow}:to:99`).includes(spendOf(98n)), false);
  w.pending.add(held(sent)); w.completes[0].job.state = 'mined'; w.eth.set(TO_BOX, 0n);
  await d.pass();
  assert.equal(d.jobs.get(escrow).in.dep.shares, '99');
  const sends = w.sends.length;
  w.t += 11 * 60_000; await d.pass();
  const back = w.sends.slice(sends).find((x) => x.label === 'swap-reclaim');
  assert.ok(back, 'the relay asks to send it back (its own send refuses unsent while the pool still takes it)');
  assert.equal(back.to, CORE); assert.equal(back.data.slice(2, 10), SEL.reclaim); assert.equal(back.data.length, 10 + 5 * 64);
  assert.ok(back.data.endsWith(TO_BOX.slice(2)));
});

await check('one swap’s prepared deposits are never dropped for another’s, save for one whose exit has landed', async () => {
  const w = boxed(world()), d = w.desk({ rungBytesMax: 1500 }), a = intent(w, { k: 1 }), b = intent(w, { k: 2 }), c = intent(w, { k: 3 });
  for (const x of [a, b, c]) { await d.submit({ intent: x }, 'page'); w.t += 1000; }
  await settle();
  const give = (x, amount) => d.arrive({ escrow: w.escrowOf(x), data: completion(w, { amount }), payload: spendOf(amount) }, 'page');
  await give(a, 100n); await give(a, 99n);
  await refuses(give(b, 98n), 429, /no more/);
  assert.equal(d.jobs.get(w.escrowOf(a)).arrive.to.rungs.length, 2, 'the one already there keeps its own');
  fund(w, c); await d.pass();
  await give(c, 97n); await give(c, 96n);
  assert.equal(d.jobs.get(w.escrowOf(c)).arrive.to.rungs.length, 2);
});

await check('an open page is left to bring its coin in first', async () => {
  const w = boxed(world()), d = w.desk({ pageFirstMs: undefined }), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  await d.pass(); w.t += 2 * 60_000; await d.pass();
  assert.deepEqual([w.completes.length, w.nodePosts.length], [0, 0]);
  w.t += 61_000; await d.pass();
  assert.equal(w.completes.length, 1);
});

await check('a node that does not answer is left alone a while, and no other swap’s send waits on it', async () => {
  const w = boxed(world()), d = w.desk(), a = intent(w, { k: 1 }), b = intent(w, { k: 2 });
  for (const x of [a, b]) { await d.submit({ intent: x }, 'page'); await settle(); await hand(d, w, x, [99n]); }
  // both have run, and both boxes' coin is there
  for (const x of [a, b]) w.ran.add(w.escrowOf(x));
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  w.nodeSays = () => { throw new Error('timed out'); };
  for (const x of [a, b]) d.jobs.get(w.escrowOf(x)).state = 'ran';
  const before = w.nodePosts.length;
  await d.pass();
  assert.equal(w.nodePosts.length, before + 1, 'the second is not posted into the same silence');
});

await check('a hand-in is taken only with the box’s own signature', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await refuses(d.arrive({ escrow, data: completion(w, { amount: 100n, signer: WRONG_KEY }), payload: spendOf(100n) }, 'page'), 400, /not signed/);
  assert.equal(w.rungs.size, 0);
  await d.arrive({ escrow, data: completion(w, { amount: 100n }), payload: spendOf(100n) }, 'page');
  assert.equal(w.rungs.size, 1);
});

await check('a spend the node does not take sends nothing; the next deposit down is tried, and one the leader prices out waits', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [100n, 99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  // the leader asks more than the deposit tips: nothing is sent, and the same deposit is tried again later
  w.nodeSays = () => ({ status: 400, body: { error: 'it tips 5 units of ETH, less than the 9 this leader takes' } });
  await d.pass();
  assert.equal(w.completes.length, 0); assert.equal(w.nodePosts.length, 1);
  assert.deepEqual([d.jobs.get(escrow).in.state, d.jobs.get(escrow).in.why], ['wait', 'waiting for the leader’s fee to come down']);
  await d.pass();
  assert.equal(w.nodePosts.length, 1);             // not asked again at once
  w.t += 121_000;
  // a node that does not answer: the same
  w.nodeSays = () => { throw new Error('down'); };
  await d.pass();
  assert.equal(w.completes.length, 0); assert.equal(w.nodePosts.length, 2);
  assert.equal(d.jobs.get(escrow).arrive.to.rungs.some((r) => r.bad), false);
  w.t += 121_000;
  // refused for what it is (its proof, its anchor): the next one down goes, and it is tried again only after the others
  w.nodeSays = (p) => (p === spendOf(100n) ? { status: 400, body: { error: 'the proof does not verify' } } : { status: 200, body: { id: 'ok99', status: 'accepted' } });
  await d.pass();
  assert.equal(w.completes.length, 0);
  assert.deepEqual(d.jobs.get(escrow).arrive.to.rungs.map((r) => [!!r.bad, r.fails || 0]), [[false, 1], [false, 0]]);
  w.t += 31_000; await d.pass();
  assert.equal(w.completes.length, 1); assert.equal(w.completes[0].c.amount, 99n);
  // an answer with no id, or one that says refused, is not a spend taken
  const w2 = boxed(world()), d2 = w2.desk(), i2 = intent(w2);
  await d2.submit({ intent: i2 }, 'page'); await settle();
  await hand(d2, w2, i2, [100n]);
  await ranOnce(d2, w2, i2);
  w2.eth.set(TO_BOX, 100n * UNIT + TIP);
  w2.nodeSays = () => ({ status: 200, body: { status: 'refused', id: 'x', error: 'spent' } });
  await d2.pass();
  assert.equal(w2.completes.length, 0);
});

await check('gas above its tip waits; a busy box is left alone; what its page brought in is not touched', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [100n, 99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  w.completeRefuse = new Refusal(402, 'the tip no longer covers the gas');
  await d.pass();
  assert.equal(w.nodePosts.length, 0);   // (the relay's own checks come before the node is asked)
  assert.deepEqual([d.jobs.get(escrow).in.state, d.jobs.get(escrow).in.why], ['wait', 'waiting for cheaper gas']);
  w.t += 60_000; await d.pass();
  w.completeRefuse = new Refusal(503, 'the relay is not sending just now');
  w.t += 121_000; await d.pass();
  assert.equal(d.jobs.get(escrow).in.why, 'the relay is not sending just now');
  // its owner's page is completing the box: the relay looks again shortly and sends nothing
  w.completeRefuse = new Refusal(409, 'a completion of this box is already being sent');
  w.t += 121_000; await d.pass();
  assert.equal(d.jobs.get(escrow).arrive.to.rungs.some((r) => r.bad), false);
  // the page's completion landed: the box holds dust and no prepared deposit fits. Nothing is sent, and it is over once the signatures have run out
  w.completeRefuse = null; w.eth.set(TO_BOX, 5n);
  w.t += 31_000; await d.pass();
  assert.deepEqual([d.jobs.get(escrow).in.state, d.jobs.get(escrow).in.over, w.rungs.size], ['unfit', undefined, 2]);
  w.t += 3 * 3600e3; await d.pass(); await d.pass();
  assert.deepEqual([d.jobs.get(escrow).in.state, d.jobs.get(escrow).in.over], ['none', true]);
  assert.equal(w.completes.length, 0); assert.equal(w.rungs.size, 0);
  // an empty box is taken for brought in only when it still reads empty a while later
  const w2 = boxed(world()), d2 = w2.desk(), i2 = intent(w2), e2 = w2.escrowOf(i2);
  await d2.submit({ intent: i2 }, 'page'); await settle();
  await hand(d2, w2, i2, [100n]);
  await ranOnce(d2, w2, i2);
  await d2.pass();
  assert.equal(d2.jobs.get(e2).in.over, undefined);
  w2.eth.set(TO_BOX, 100n * UNIT + TIP);          // (the node that read it empty was a few blocks behind)
  await d2.pass();
  assert.equal(w2.completes.length, 1);
  // a completion that would not go through (the rate left it behind): the others are tried, each only a few times, and then it is left to the page
  const w3 = boxed(world()), d3 = w3.desk(), i3 = intent(w3), e3 = w3.escrowOf(i3);
  await d3.submit({ intent: i3 }, 'page'); await settle();
  await hand(d3, w3, i3, [100n, 99n, 98n, 97n, 96n, 95n]);
  await ranOnce(d3, w3, i3);
  w3.eth.set(TO_BOX, 100n * UNIT + TIP);
  w3.completeRefuse = new Refusal(400, 'the completion would not go through now');
  for (let k = 0; k < 24; k++) { w3.t += 31_000; await d3.pass(); if (k === 11) assert.equal(d3.jobs.get(e3).in.over, undefined, 'twelve refusals in, it is still trying'); }
  w3.t += 31_000; await d3.pass();
  assert.deepEqual([d3.jobs.get(e3).in.state, d3.jobs.get(e3).in.over, d3.jobs.get(e3).in.tries], ['unfit', undefined, 0]);
  w3.t += 3 * 3600e3; await d3.pass(); await d3.pass();
  assert.deepEqual([d3.jobs.get(e3).in.state, d3.jobs.get(e3).in.over], ['none', true]);
  assert.equal(w3.completes.length, 0);
});

await check('a completion mined and reverted is not sent twice; one lost with a restart is read from the box', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [100n, 99n]);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  await d.pass();
  assert.equal(w.completes[0].c.amount, 100n);
  w.completes[0].job.state = 'reverted';
  await d.pass(); await d.pass(); await d.pass();
  // (the relay answers the same call with the send it had: that deposit is given up and the next one goes)
  assert.deepEqual(w.completes.map((x) => x.c.amount), [100n, 99n]);
  // the relay restarts while the second is out: its send is not known any more, the box no longer covers it, so it went through
  const d2 = w.desk();
  w.jobs.clear(); w.eth.set(TO_BOX, UNIT + 7n); w.pending.add(held(w.completes[1].data));
  await d2.pass();
  const j = d2.jobs.get(escrow);
  assert.deepEqual([j.in.state, j.in.over, j.in.amount], ['in', undefined, '99']);
  assert.equal(w.completes.length, 2);
  // and one restarted before anything was sent goes on from what the store holds
  const w2 = boxed(world()), i2 = intent(w2);
  let d3 = w2.desk();
  await d3.submit({ intent: i2 }, 'page'); await settle();
  await hand(d3, w2, i2, [100n]);
  await ranOnce(d3, w2, i2);
  d3 = w2.desk();
  w2.eth.set(TO_BOX, 100n * UNIT + TIP);
  await d3.pass();
  assert.equal(w2.completes.length, 1); assert.deepEqual(w2.nodePosts.map((x) => x.payload), [spendOf(100n)]);
});

await check('a swap that came back has the coin that left brought in by its own prepared deposit', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [100n]);
  const back = (AMOUNT - 10n ** 16n) / UNIT;
  await d.arrive({ escrow, data: completion(w, { asset: 3, owner: FROM_KEY, refund: FROM_BOX, amount: back, tip: 10n ** 16n }), payload: spendOf(back) }, 'page');
  fund(w, i);
  w.reverts = 'Too little received';
  await d.pass();
  assert.equal(w.sends.length, 0);
  // its time runs out: the relay returns it, and the DAI is in its own box again
  w.t += 7200_000 + 121_000; w.reverts = null;
  await d.pass();
  assert.equal(w.sends.length, 1); assert.equal(w.sends[0].label, 'swap-return');
  mine(w); w.held.delete(`${DAI}:${escrow}`); w.held.set(`${DAI}:${FROM_BOX}`, AMOUNT);
  await d.pass();
  assert.equal(d.jobs.get(escrow).state, 'returned');
  // (what was prepared for the coin it would have bought is let go)
  assert.equal(w.rungs.has(`${escrow}:to:100`), false);
  await d.pass();
  assert.equal(w.completes.length, 1);
  assert.deepEqual([w.completes[0].c.asset, w.completes[0].c.amount, w.completes[0].c.owner], [3n, back, FROM_KEY]);
  assert.deepEqual([d.jobs.get(escrow).in.state, d.jobs.get(escrow).in.side], ['sending', 'back']);
});

await check('a swap let go takes its prepared spends with it', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  await hand(d, w, i, [100n]);
  assert.equal(w.rungs.size, 1);
  w.t += (7200 + 2 * 86400 + 60) * 1000;
  await d.pass();
  assert.equal(d.jobs.has(escrow), false);
  assert.equal(w.rungs.size, 0);
});

await check('a prepared spend is held to the deposit its call makes; hand-ins that come together lose nothing; old signatures are let go', async () => {
  const w = boxed(world()), d = w.desk(), i = intent(w), escrow = w.escrowOf(i);
  await d.submit({ intent: i }, 'page'); await settle();
  // twelve handed in at once, none overwriting another, and a thirteenth among them refused
  const all = await Promise.allSettled(Array.from({ length: 13 }, (_, k) => d.arrive({ escrow, data: completion(w, { amount: 100n - BigInt(k) }), payload: spendOf(100n - BigInt(k)) }, 'page')));
  assert.equal(all.filter((x) => x.status === 'fulfilled').length, 12);
  assert.equal(d.jobs.get(escrow).arrive.to.rungs.length, 12);
  assert.equal(w.rungs.size, 12);
  await ranOnce(d, w, i);
  w.eth.set(TO_BOX, 100n * UNIT + TIP);
  // the node lists what the spend uses up: one that does not use up this deposit is not sent for, and the next down is tried
  const keyOf = (amount) => '0x' + depositNullifier(word(amount * 7n + 1n));
  w.nodeSays = (p) => ({ status: 200, body: { id: 'x', status: 'queued', nullifiers: p === spendOf(100n) ? [keyOf(12345n)] : [keyOf(99n)] } });
  await d.pass();
  assert.equal(w.completes.length, 0);
  await d.pass();
  assert.equal(w.completes.length, 1); assert.equal(w.completes[0].c.amount, 99n);
  // every signature over: what was held is let go
  const w2 = boxed(world()), d2 = w2.desk(), i2 = intent(w2);
  await d2.submit({ intent: i2 }, 'page'); await settle();
  await hand(d2, w2, i2, [100n]);
  w2.t += (7200 + 2400 + 1) * 1000;
  await d2.pass();
  assert.equal(w2.rungs.size, 0);
});

await check('the key of a deposit is the block program\'s', async () => {
  const rs = readFileSync(new URL('../contracts/starfish/block/src/lib.rs', import.meta.url), 'utf8');
  assert.match(rs, /const DEPOSIT_NF_DOMAIN: &\[u8\] = b"tacit-v2-deposit-nf";/);
  assert.match(rs, /pub fn deposit_nullifier\(body: &\[u8; 32\]\) -> \[u8; 32\] \{\s*sha256\(&\[DEPOSIT_NF_DOMAIN, body\]\)/);
});

await check('the private route carries it, on the server and on the page, and the relay answers the rest as before', async () => {
  const paths = [['GET', '/starfish-move/swap-quote-3-1'], ['GET', '/starfish-move/swap-quote-1-4'], ['POST', '/starfish-move/swap'], ['POST', '/starfish-move/swap-arrive'], ['GET', `/starfish-move/swap/0x${'ab'.repeat(20)}`]];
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

// ── to another token, by a route chosen when it runs ──
const liveIntent = (w, over = {}) => intent(w, {
  calls: [{ target: HELPER, value: '0', token: DAI, amount: String(AMOUNT - BOUNTY), push: false, data: `0x${SEL.liveSwap}${word(RELAY)}` }],
  outTokens: [WBTC], minOuts: ['3000000'], to: DEST, refund: DEST, ...over,
});
const liveEnv = { STARFISH_LIVE_ROUTE: HELPER };
const fundLive = (w, i) => { const e = escrowAddress(encodeIntent(parseIntent(i, { helper: HELPER, relay: RELAY })), IMPL); w.held.set(`${DAI}:${e}`, BigInt(i.amount)); return e; };
// route k's target is 0x..0k, so a test says which simulate and which do not
const lane = (k, out) => ({ id: `lane${k}`, out, firm: async () => ({ target: '0x' + word(k).slice(24), spender: '0x' + word(k).slice(24), data: '0xabcd', out }) });
const asked = [];
const quoting = (list) => async (q) => { asked.push(q); return list; };

await check('a swap to another token is one shape, and only with a helper set', async () => {
  const w = world(), live = { helper: HELPER, relay: RELAY };
  const i = parseIntent(liveIntent(w), live);
  assert.deepEqual(i.live, { tokenIn: DAI, tokenOut: WBTC, amountIn: AMOUNT - BOUNTY, floor: 3_000_000n });
  const eth = { asset: '0x' + word(1), amount: String(10n ** 18n), bounty: String(10n ** 15n), calls: [{ target: HELPER, value: String(10n ** 18n - 10n ** 15n), token: ZERO, amount: '0', push: false, data: `0x${SEL.liveSwap}${word(RELAY)}` }] };
  assert.equal(parseIntent(liveIntent(w, eth), live).live.tokenIn, ZERO);
  assert.throws(() => parseIntent(liveIntent(w)), Refusal);
  const call = liveIntent(w).calls[0];
  for (const [name, bad] of [
    ['no floor', { minOuts: ['0'] }], ['no output', { outTokens: [], minOuts: [] }], ['two outputs', { outTokens: [WBTC, ZERO], minOuts: ['1', '1'] }], ['the coin that left, out again', { outTokens: [DAI] }],
    ['paid to the helper', { to: HELPER, refund: HELPER }], ['refunded elsewhere', { refund: FROM_BOX }], ['another runner', { calls: [{ ...call, data: `0x${SEL.liveSwap}${word(OTHER)}` }] }],
    ['any runner', { calls: [{ ...call, data: `0x${SEL.liveSwap}${word(0)}` }] }], ['more data', { calls: [{ ...call, data: call.data + word(1) }] }], ['pushed', { calls: [{ ...call, push: true }] }],
    ['less than the exit', { calls: [{ ...call, amount: '1' }] }], ['ETH with it', { calls: [{ ...call, value: '1' }] }], ['another token', { calls: [{ ...call, token: SWAP_TOKENS[4] }] }],
  ]) assert.throws(() => parseIntent(liveIntent(w, bad), live), (e) => e instanceof Refusal && e.status === 400, name);
});

await check('its quote names the helper, and switched off it is not ready and takes no new one', async () => {
  const w = world(), d = w.desk({ env: liveEnv, routes: quoting([]) });
  const q = await d.quote(3, 'any');
  assert.equal(q.helper, HELPER); assert.equal(q.ready, true); assert.ok(BigInt(q.bounty) > 0n);
  await refuses(w.desk().quote(3, 'any'), 400);
  const off = w.desk({ env: { ...liveEnv, STARFISH_LIVE_SWAPS: '0' }, routes: quoting([]) });
  assert.equal((await off.quote(3, 'any')).ready, false);
  await refuses(off.submit({ intent: liveIntent(w) }, 'a'), 503);
});

await check('TAC leaves along a live route, and in no other shape', async () => {
  const live = { helper: HELPER, relay: RELAY }, TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', two = '0x' + word(2);
  assert.equal(LIVE_TOKENS[2], TAC);
  assert.equal(SWAP_TOKENS[2], undefined);
  const call = { target: HELPER, value: '0', token: TAC, amount: String(AMOUNT - BOUNTY), push: false, data: `0x${SEL.liveSwap}${word(RELAY)}` };
  const i = parseIntent(liveIntent(world(), { asset: two, calls: [call] }), live);
  assert.equal(i.live.tokenIn, TAC);
  assert.throws(() => parseIntent(intent(world(), { asset: two }), live), (e) => e instanceof Refusal && e.status === 400, 'not as a swap between coins');
  assert.throws(() => parseIntent(liveIntent(world(), { asset: two }), live), (e) => e instanceof Refusal && e.status === 400, 'not carrying another coin');
  const d = world().desk({ env: liveEnv, routes: quoting([]) });
  await refuses(d.quote(2, 1), 400);
});

await check('the call it sends is execute(intent, target, spender, data)', async () => {
  const w = world(), i = parseIntent(liveIntent(w), { helper: HELPER, relay: RELAY });
  const data = liveExecuteData(i, { target: OTHER, spender: TO_BOX, data: '0x' + 'ab'.repeat(33) });
  const at = (k) => data.slice(10 + 64 * k, 74 + 64 * k), intentHex = encodeIntent(i);
  assert.equal(data.slice(2, 10), SEL.liveExecute);
  assert.equal(BigInt('0x' + at(0)), 128n); assert.equal(at(1).slice(24), OTHER.slice(2)); assert.equal(at(2).slice(24), TO_BOX.slice(2));
  assert.equal(data.slice(74 + 64 * 3, 74 + 64 * 3 + intentHex.length), intentHex);
  const tail = data.slice(10 + 2 * Number(BigInt('0x' + at(3))));
  assert.equal(BigInt('0x' + tail.slice(0, 64)), 33n); assert.equal(tail.length, 64 + 128); assert.equal(tail.slice(64, 130), 'ab'.repeat(33));
});

await check('it runs the best route that simulates, asked for the escrow’s own executor, and only on the sealed endpoints', async () => {
  const w = world(), d = w.desk({ env: liveEnv, routes: quoting([lane(1, 4_000_000n), lane(2, 3_500_000n)]) });
  w.liveReverts.add(word(1).slice(24));
  const i = liveIntent(w), job = await d.submit({ intent: i }, 'a');
  assert.equal(job.escrow, fundLive(w, i));
  asked.length = 0; await d.pass();
  assert.equal(asked[0].taker, cloneAddress(EXEC_IMPL, word(job.escrow), HELPER)); assert.equal(asked[0].decOut, 8); assert.equal(asked[0].amountIn, AMOUNT - BOUNTY);
  assert.equal(w.sends.length, 1);
  const s = w.sends[0];
  assert.equal(s.to, HELPER); assert.equal(s.sealed, true); assert.equal(s.data.slice(10 + 64 + 24, 10 + 128), word(2).slice(24));
  assert.deepEqual(w.plainSims, []);
  mine(w); await d.pass();
  assert.equal(d.jobs.get(job.escrow).state, 'ran');
});

await check('a route that takes more gas than the relay sends is passed over for the next, and the run is allowed its gas', async () => {
  const w = world(), d = w.desk({ env: liveEnv, routes: quoting([lane(1, 4_000_000n), lane(2, 3_500_000n)]) });
  w.liveGas.set(word(1).slice(24), 3_000_000n); w.liveGas.set(word(2).slice(24), 1_500_000n);
  const i = liveIntent(w), job = await d.submit({ intent: i }, 'a');
  fundLive(w, i);
  w.base = 10n ** 6n; w.prio = 10n ** 6n;
  await d.pass();
  assert.equal(w.sends.length, 1, d.jobs.get(job.escrow).why);
  assert.equal(w.sends[0].data.slice(10 + 64 + 24, 10 + 128), word(2).slice(24));
  assert.equal(w.sends[0].gasCap, 2_500_000n);
});

// what each route pays when it is run, and which one goes. `pays[k]`: lane k+1's payout, null when its run fails, undefined when no endpoint would say.
const runs = async (w, lanes, pays, gas = []) => {
  pays.forEach((v, k) => { if (v !== undefined) w.pays.set(word(k + 1).slice(24), v); if (v === null) w.liveReverts.add(word(k + 1).slice(24)); });
  gas.forEach((v, k) => w.liveGas.set(word(k + 1).slice(24), v));
  const d = w.desk({ env: liveEnv, routes: quoting(lanes), liveWait: { trial: 400, rest: 200 } }), i = liveIntent(w), job = await d.submit({ intent: i }, 'a');
  fundLive(w, i); await d.pass();
  assert.deepEqual(w.plainSims, [], 'an ordinary node is shown nothing of it');
  return { went: w.sends.length ? Number(BigInt('0x' + w.sends[0].data.slice(10 + 64 + 24, 10 + 128))) : null, why: d.jobs.get(job.escrow).why, trials: w.trials.length, sims: w.sealedSims.length - w.trials.length, d, job };
};
await check('the route that pays most goes, not the one that quotes most; one whose run fails is left for last', async () => {
  const lanes = [lane(1, 4_000_000n), lane(2, 3_990_000n), lane(3, 3_980_000n)];
  let r = await runs(world(), lanes, [3_950_000n, 3_985_000n, 3_970_000n]); assert.deepEqual([r.went, r.trials, r.sims], [2, 3, 1], 'seen once each, and only the one that goes is simulated');
  r = await runs(world(), lanes, [null, 3_960_000n, 3_970_000n]); assert.deepEqual([r.went, r.sims], [3, 1]);
  r = await runs(world(), lanes, [null, null, null]); assert.equal(r.went, null); assert.match(r.why, /no route would run/); assert.equal(r.sims, 3, 'a trial is not the last word: each is still simulated');
  r = await runs(world(), lanes, [4_000_000n, 4_000_000n, 4_000_000n]); assert.equal(r.went, 1, 'the best quote, of those that pay the same');
});
await check('a route no endpoint would run is taken to pay a quarter of a percent under its quote', async () => {
  const lanes = [lane(1, 4_000_000n), lane(2, 3_999_000n)];
  assert.equal((await runs(world(), lanes, [undefined, undefined])).went, 1, 'none seen: by the quotes, as ever');
  assert.equal((await runs(world(), lanes, [undefined, 3_995_000n])).went, 2); assert.equal((await runs(world(), lanes, [undefined, 3_950_000n])).went, 1, 'one that was seen to pay a good deal less does not take its place');
  const w = world(); delete w.own.rpcSealed; w.own.rpc = ((was) => async (m, p) => { if (m === 'eth_estimateGas') { assert.notEqual(p[0].to, RELAY, 'a trial is not shown to an ordinary node'); w.plainSims.length = 0; return '0x' + w.est.toString(16); } return was(m, p); })(w.own.rpc);
  const d = w.desk({ env: liveEnv, routes: quoting(lanes) }), i = liveIntent(w); await d.submit({ intent: i }, 'a'); fundLive(w, i); await d.pass(); assert.equal(w.sends.length, 1); assert.equal(w.trials.length, 0);
});
await check('a route that hangs is not waited for long once another is seen to pay', async () => {
  const w = world(), t0 = Date.now(), slow = { ...lane(1, 4_100_000n), firm: () => new Promise(() => {}) };
  w.pays.set(word(1).slice(24), 4_100_000n);
  let r = await runs(w, [slow, lane(2, 4_000_000n)], [undefined, 3_990_000n]); assert.equal(r.went, 2); assert.ok(Date.now() - t0 < 2000);
  r = await runs(world(), [lane(1, 4_000_000n), lane(2, 3_999_000n), lane(3, 3_998_000n)], [[350, 3_960_000n], [500, 3_997_000n], 'hangs']); assert.equal(r.went, 2, 'an answer that is in before the choice is made counts, however long it took');
  r = await runs(world(), [lane(1, 4_000_000n), lane(2, 3_990_000n)], ['hangs', 'hangs']); assert.deepEqual([r.went, r.trials, r.sims], [1, 2, 1], 'nor an endpoint that does not answer a trial: the quotes stand');
});
await check('when the run fee does not cover the best route’s gas, one that pays nearly as much goes, and one that pays a good deal less waits', async () => {
  const lanes = [lane(1, 4_000_000n), lane(2, 3_990_000n)], dear = 2_000_000n, light = 300_000n;   // (the fee here is worth 1,000,000 gas at 1 gwei)
  const at = () => { const w = world(); w.prio = 0n; return w; };
  assert.equal((await runs(at(), lanes, [4_000_000n, 3_985_000n], [dear, light])).went, 2);
  const r = await runs(at(), lanes, [4_000_000n, 3_900_000n], [dear, light]); assert.equal(r.went, null); assert.match(r.why, /waiting for cheaper gas/);
  assert.equal((await runs(at(), lanes, [4_000_000n, 3_900_000n], [light, light])).went, 1);
});
await check('a trial’s answer is what was gained, that the run fails, or nothing', () => {
  const says = (data, revert = true) => trialSays({ revert, ...(data === undefined ? {} : { data }) });
  assert.equal(says('0x' + word(5)), 5n); assert.equal(says('0x' + 'f'.repeat(64)), 0n);
  for (const x of [undefined, '0x', '0x08c379a0' + word(32), '0x' + 'f'.repeat(63) + '0']) assert.equal(says(x), null); assert.equal(says('0x' + word(5), false), null);
});

await check('a price under the floor sends nothing, is not asked again at once, and comes back after the deadline', async () => {
  const w = world(), d = w.desk({ env: liveEnv, routes: quoting([lane(1, 2_999_999n)]) });
  const i = liveIntent(w), job = await d.submit({ intent: i }, 'a');
  fundLive(w, i);
  asked.length = 0; await d.pass(); await d.pass();
  assert.equal(asked.length, 1); assert.equal(w.sends.length, 0); assert.match(d.jobs.get(job.escrow).why, /past the swap’s limit/);
  w.t += 7_300_000; await d.pass();
  assert.equal(w.sends.length, 1); assert.equal(w.sends[0].to, CALLS); assert.equal(w.sends[0].data.slice(2, 10), SEL.refund);
});

await check('the relay brings nothing in for one', async () => {
  const w = world(), d = w.desk({ env: liveEnv, routes: quoting([]) });
  const job = await d.submit({ intent: liveIntent(w) }, 'a');
  await refuses(d.arrive({ escrow: job.escrow, data: completion(w, { amount: 10n ** 18n }), payload: spendOf(10n ** 18n) }, 'a'), 409);
});

await check('the relay and the page name the same helper', async () => {
  const cfg = readFileSync(new URL('../dapp/starfish/wallet/starfish-v2.js', import.meta.url), 'utf8').toLowerCase();
  assert.match(LIVE_ROUTE, /^0x[0-9a-f]{40}$/);
  assert.ok(cfg.includes(`liveroute: '${LIVE_ROUTE}'`));
});

// a buy from an NFT vault: ETH or TAC out, one call to the vault helper, everything to one address
const NFT = [...BUY_NFTS][0], POOL = '0x' + '9a'.repeat(20), TAC = LIVE_TOKENS[2], BUYER = '0x' + 'b7'.repeat(20);
const buyIntent = (w, { asset = 1, ids = [7n], data = {}, call = {}, ...over } = {}) => {
  const amount = 10n ** 18n, bounty = 10n ** 15n, spend = amount - bounty, deadline = w.secs() + 7200n;
  const d = buyData({ nft: NFT, pool: POOL, via: asset === 1 ? TAC_ETH : ZERO, minQuote: asset === 1 ? 5n : 0n, amount: asset === 1 ? 0n : spend, ids, minShares: 10n ** 18n, to: BUYER, deadline, ...data });
  return { asset: '0x' + word(asset), amount: String(amount), bounty: String(bounty),
    calls: [{ target: SEEDER, value: asset === 1 ? String(spend) : '0', token: asset === 1 ? ZERO : TAC, amount: asset === 1 ? '0' : String(spend), push: false, data: d, ...call }],
    outTokens: [], minOuts: [], to: BUYER, refund: BUYER, deadline: String(deadline), nonce: '7', canceller: RELAY, ...over };
};

await check('it takes a vault buy in ETH or TAC, and nothing shaped otherwise', async () => {
  const w = world(), take = (x) => parseIntent(x, { buys: true });
  for (const asset of [1, 2]) assert.equal(take(buyIntent(w, { asset })).buy, true);
  assert.equal(take(buyIntent(w, { ids: [] })).buy, true, 'vault shares alone');
  assert.throws(() => parseIntent(buyIntent(w)), Refusal, 'switched off, it is not a swap');
  const good = buyIntent(w);
  for (const [name, bad] of [
    ['DAI', { asset: 3 }], ['another collection', { data: { nft: OTHER } }], ['shares of the runner', { data: { shares: 1n } }], ['no floor in shares', { data: { minShares: 0n } }],
    ['bought for another', { data: { to: OTHER } }], ['ends before the intent', { data: { deadline: w.secs() } }], ['too many', { ids: Array.from({ length: BUY_MOST + 1 }, (_, n) => BigInt(n)) }],
    ['paid through another pool', { data: { via: OTHER } }], ['no floor on the first leg', { data: { minQuote: 0n } }], ['TAC named beside ETH', { data: { amount: 1n } }],
    ['more than the exit', { call: { value: String(10n ** 18n) } }], ['a push', { call: { push: true } }], ['another target', { call: { target: OTHER } }],
    ['bytes after the list', { call: { data: good.calls[0].data + word(1) } }], ['another function', { call: { data: '0xdeadbeef' + good.calls[0].data.slice(10) } }],
    ['the rest to another', { refund: OTHER }], ['an output swept', { outTokens: [TAC], minOuts: ['1'] }],
  ]) assert.throws(() => take(buyIntent(w, bad)), Refusal, name);
  assert.throws(() => take(buyIntent(w, { asset: 2, data: { amount: 5n } })), Refusal, 'approves other than it spends');
  assert.throws(() => take(buyIntent(w, { asset: 2, call: { token: DAI } })), Refusal, 'another token');
});

await check('the buy list is the shop\'s vaults, and the helper and pool are the shop\'s', async () => {
  const core = readFileSync(new URL('../dapp/shop/vault-core.js', import.meta.url), 'utf8').toLowerCase();
  assert.ok(core.includes(SEEDER) && core.includes(TAC_ETH));
  const table = core.slice(core.indexOf('export const vaults'), core.indexOf('export const seeder'));
  assert.equal([...table.matchAll(/vault: '0x/g)].length, BUY_NFTS.size, 'a vault added to the shop needs its collection here');
});

await check('it quotes a buy, runs it once its exit has landed, and returns one that cannot run', async () => {
  const w = world(), d = w.desk();
  w.weiPer[2] = 6n * 10n ** 14n;
  const q = await d.quote(1, 'buy');
  assert.equal(BigInt(q.bounty), (BUY_GAS + ANNOUNCE_GAS) * (2n * w.base + w.prio));
  assert.equal(q.arrive, undefined);
  await refuses(d.quote(3, 'buy'), 400);
  await refuses(d.submit({ intent: buyIntent(w, { bounty: '1000' }) }, 'c'), 402);
  const i = buyIntent(w), job = await d.submit({ intent: i }, 'c');
  w.eth.set(job.escrow, BigInt(i.amount));
  await d.pass();
  assert.equal(w.sends.length, 1, d.jobs.get(job.escrow).why);
  assert.equal(w.sends[0].to, CALLS); assert.equal(w.sends[0].data.slice(2, 10), SEL.execute); assert.equal(w.sends[0].sealed, true);
  assert.equal(w.sends[0].gasCap, 1_300_000n);
  const w2 = world(), d2 = w2.desk();
  w2.reverts = 'execution reverted';
  const j = buyIntent(w2), job2 = await d2.submit({ intent: j }, 'c');
  w2.eth.set(job2.escrow, BigInt(j.amount));
  await d2.pass();
  assert.equal(w2.sends.length, 0);
  w2.t += 7_400_000; await d2.pass();
  assert.equal(w2.sends.length, 1); assert.equal(w2.sends[0].data.slice(2, 10), SEL.refund);
});

await check('STARFISH_MOVE_BUYS=0 takes no buy', async () => {
  const w = world(), d = w.desk({ env: { STARFISH_MOVE_BUYS: '0' } });
  await refuses(d.submit({ intent: buyIntent(w) }, 'c'), 400);
  await refuses(d.quote(1, 'buy'), 400);
});

console.log(`${n} checks passed`);
