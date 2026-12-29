// The page's runner for private swaps (dapp/starfish/wallet/swap.js): what it does at each step of a swap, from what the wallet keeps, Ethereum and the relay say.
// The wallet, the relay and the completion are stood in for here; the real ones are driven end to end in tests/starfish-swap-fork.browser.mjs, which cannot reach the
// last step (a block landing), the change that comes back after it, or a relay that has given up. Those are held here.
//   node tests/starfish-swap-runner.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.__swapStubs = { relayFetch: async () => { throw new Error('unused'); }, relayQuote: async () => { throw new Error('unused'); }, relaySubmit: async () => { throw new Error('unused'); }, completeEthBox: async () => { throw new Error('unused'); } };
const src = readFileSync(new URL('../dapp/starfish/wallet/swap.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const M = await import('data:text/javascript;base64,' + Buffer.from('const { relayFetch, relayQuote, relaySubmit, completeEthBox } = globalThis.__swapStubs;\n' + src).toString('base64'));
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const E18 = 10n ** 18n, UNIT = 10n ** 10n, RELAY = '0x' + '66'.repeat(20);
const BASE = 0x53570000;

// A world: one wallet's kept swaps, what Ethereum holds, the wallet's own rows, the relay, and a clock.
function world({ from = 3, to = 1, amount = 1500n * E18, floor = 9n * E18 / 10n, relayed = true } = {}) {
  const t = { now: 1_800_000_000_000 };
  const escrow = '0x' + 'e5'.repeat(20), toBox = '0x' + 'b1'.repeat(20), fromBox = '0x' + 'b2'.repeat(20);
  const intent = { asset: '0x' + from.toString(16).padStart(64, '0'), amount, bounty: E18, calls: [], outTokens: [], minOuts: [], to: toBox, refund: fromBox, deadline: BigInt(Math.floor(t.now / 1000) + 7200), nonce: 7n, canceller: RELAY };
  const kept = [{ escrow, intent, createdAt: Math.floor(t.now / 1000), status: 'saved', swap: { v: 1, n: 0, from, to, toBox, fromBox, bounty: String(E18), relay: relayed ? RELAY : null, units: '150000000000', est: '89000000', quoted: String(91n * E18 / 100n), floor: String(floor), exitId: 'exit-1' } }];
  const chain = { stage: 'leaving', got: 0n, back: 0n };
  const rows = new Map([['exit-1', { id: 'exit-1', state: 'waiting' }]]);
  const calls = { status: 0, complete: [], hand: 0, ask: 0, changes: 0, marks: [], execute: [], refund: [], slot: 0 };
  const relay = { answer: { state: 'waiting', why: 'waiting for its block' }, tip: 10n ** 15n, quoteFails: false };
  const boxes = () => [{ n: 0, index: BASE, asset: 1, box: toBox, held: 0n, moved: true }, { n: 0, index: BASE, asset: 3, box: fromBox, held: 0n, moved: false }, { n: 0, index: BASE, asset: 4, box: '0x' + 'b4'.repeat(20), held: 0n, moved: false }];
  const slot = boxes();
  const w = {
    swapBase: BASE,
    intents: async () => JSON.parse(JSON.stringify(kept, (_, v) => (typeof v === 'bigint' ? `n:${v}` : v)), (_, v) => (typeof v === 'string' && /^n:\d+$/.test(v) ? BigInt(v.slice(2)) : v)),
    swapMark: async (e, patch) => { const r = kept.find((x) => x.escrow === e); if (!r) return false; Object.assign(r.swap, patch); calls.marks.push(patch); return true; },
    swapStatus: async () => { calls.status++; return { ...chain }; },
    swapSlot: async () => { calls.slot++; return slot; },
    swapScan: async () => slot.filter((b) => b.held > 0n),
    executeIntent: async (i, onSent) => { calls.execute.push(i); onSent?.(); return { outcome: 'mined' }; },
    refundIntent: async (i, token, onSent) => { calls.refund.push([i, token]); onSent?.(); return { outcome: 'mined' }; },
  };
  let idle = true, depositSeq = 0, completeFails = null;
  const env = {
    now: () => t.now,
    wallet: () => w,
    activityRows: () => [...rows.values()],
    rowOf: (id) => rows.get(String(id)) || null,
    depositNear: () => null,
    feeWei: () => 4n * 10n ** 14n,
    idle: () => idle,
    onChange: () => { calls.changes++; },
    quote: async () => { if (relay.quoteFails) throw new Error('down'); return { relay: RELAY, tip: relay.tip }; },
    submit: async () => '0x' + 'aa'.repeat(32),
    ask: async () => { calls.ask++; return relay.answer; },
    hand: async () => { calls.hand++; return { state: 'waiting' }; },
    complete: async (o) => {
      calls.complete.push(o);
      if (completeFails) throw completeFails;
      assert.equal((await o.quote()).tip, relay.tip, 'the completion is made on the relay\'s terms');
      assert.equal(await o.confirm('anything'), true, 'the runner answers for the person, who agreed to the swap');
      const id = `dep-${++depositSeq}`;
      rows.set(id, { id, state: 'waiting' });
      o.onStage('accepted', { id, lands: '88800000' });
      return {};
    },
    lock: async (name, run) => run(),
  };
  const runner = M.makeSwapRunner(env);
  const row = () => runner.rows()[0];
  const tick = async (ms = 0) => { t.now += ms; await runner.tick(); return row(); };
  return { t, kept, chain, rows, calls, relay, slot, w, env, runner, row, tick, escrow, toBox, fromBox, setIdle: (v) => { idle = v; }, failComplete: (e) => { completeFails = e; } };
}

await check('the card groups only the matching swap exit after a missing or changed receipt', async () => {
  const card = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const shown = new Function('S', 'psRows', 'psOn', card.slice(card.indexOf('const flightRow ='), card.indexOf('function settleFlights(')) + '\nreturn shownRows();');
  for (const exitId of [null, 'old', 'exit-1']) {
    const x = world();
    x.kept[0].swap.exitId = exitId;
    const exit = x.rows.get('exit-1');
    Object.assign(exit, { kind: 'swap', swapEscrow: x.escrow.toUpperCase() });
    x.rows.set('other', { ...exit, id: 'other', swapEscrow: x.toBox });
    x.rows.set('legacy', { ...exit, id: 'legacy', swapEscrow: undefined });
    const ids = () => shown({ root: true, view: { rows: [...x.rows.values()] } }, () => x.runner.rows(), () => x.runner).map(r => r.id);
    const expected = ['other', 'legacy', 'ps:' + x.escrow];
    assert.equal((await x.tick()).phase, 'leaving');
    assert.deepEqual(ids(), expected);
    x.chain.stage = 'ready';
    assert.equal((await x.tick(46000)).phase, 'swapping');
    assert.deepEqual(ids(), expected);
    exit.state = 'stalled';
    assert.deepEqual(ids(), ['exit-1', ...expected]);
    exit.state = 'waiting';
    delete exit.swapEscrow;
    assert.deepEqual(ids(), exitId === 'exit-1' ? expected : ['exit-1', ...expected]);
  }
});

await check('a swap goes leaving, swapping, arriving, landing, done, and is brought in once, on the relay\'s terms', async () => {
  const x = world();
  let r = await x.tick();
  assert.equal(r.phase, 'leaving'); assert.equal(r.from, 3); assert.equal(r.to, 1); assert.equal(r.units, 150000000000n); assert.equal(r.est, 89000000n);
  assert.ok(x.runner.active());
  assert.deepEqual([...x.runner.covered()], ['exit-1'], 'its exit is the swap\'s own row');
  // Ethereum is asked seldom while it waits for its block
  const asked = x.calls.status;
  await x.tick(10_000); await x.tick(10_000);
  assert.equal(x.calls.status, asked, 'not read again within 45 s while leaving');
  // the block lands: the escrow holds the exit
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'ready';
  r = await x.tick(13_000);
  assert.equal(r.phase, 'swapping'); assert.equal(r.ask, null);
  // the relay ran it: the bought coin is at its one-time address, and it is brought in
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  r = await x.tick(13_000);
  assert.equal(r.phase, 'landing');
  assert.equal(x.calls.complete.length, 1);
  const c = x.calls.complete[0];
  assert.equal(c.index, BASE); assert.equal(c.address, x.toBox); assert.equal(c.held, 92n * E18 / 100n); assert.equal(c.asset, 1); assert.equal(c.sym, 'ETH');
  assert.equal(x.kept[0].swap.inId, 'dep-1'); assert.equal(x.kept[0].swap.inUnits, '88800000');
  assert.deepEqual([...x.runner.covered()].sort(), ['dep-1', 'exit-1']);
  // while its deposit waits for a block nothing more is asked of Ethereum or sent
  const before = x.calls.status;
  await x.tick(60_000); await x.tick(60_000);
  assert.equal(x.calls.status, before); assert.equal(x.calls.complete.length, 1);
  // the block takes it in
  x.rows.get('dep-1').state = 'landed';
  r = await x.tick(15_000);
  assert.equal(r.phase, 'done'); assert.equal(r.landed, 88800000n);
  assert.equal(x.kept[0].swap.end, 'swapped');
  assert.equal(x.runner.active(), false);
});

await check('the card is told only when a row changed', async () => {
  const x = world();
  await x.tick();
  const told = x.calls.changes;
  await x.tick(5_000); await x.tick(5_000);
  assert.equal(x.calls.changes, told);
  x.chain.stage = 'ready';
  await x.tick(60_000);
  assert.ok(x.calls.changes > told);
});

await check('the relay is handed a swap it holds none of, once a minute at most', async () => {
  const x = world();
  x.relay.answer = null;
  await x.tick();
  assert.equal(x.calls.hand, 1);
  await x.tick(50_000);   // (read again, asked again, not handed again yet)
  assert.equal(x.calls.hand, 1);
  await x.tick(50_000);
  assert.equal(x.calls.hand, 2);
});

await check('a renamed or unrecorded exit reports failure only when Ethereum agrees', async () => {
  for (const exitId of [null, 'old']) for (const state of ['refused', 'failed', 'superseded']) {
    const x = world();
    x.kept[0].swap.exitId = exitId;
    const exit = x.rows.get('exit-1');
    Object.assign(exit, { kind: 'swap', swapEscrow: x.escrow.toUpperCase(), state });
    x.rows.set('other', { ...exit, id: 'other', swapEscrow: x.toBox });
    assert.equal((await x.tick()).phase, 'failed');
    assert.equal(x.kept[0].swap.exitId, exitId);
    const y = world();
    y.kept[0].swap.exitId = exitId;
    y.rows.set('exit-1', exit);
    y.chain.stage = 'ready';
    assert.equal((await y.tick()).phase, 'swapping');
  }
});

await check('ambiguous escrow activity cannot fail a swap or hide either row', async () => {
  const x = world();
  x.kept[0].swap.exitId = null;
  const exit = x.rows.get('exit-1');
  Object.assign(exit, { kind: 'swap', swapEscrow: x.escrow, state: 'refused' });
  x.rows.set('second', { ...exit, id: 'second', state: 'waiting' });
  assert.equal((await x.tick()).phase, 'leaving');
  assert.equal(x.runner.covered().size, 0);
  x.kept[0].swap.exitId = 'second';
  assert.equal((await x.tick(46000)).phase, 'leaving');
  assert.deepEqual([...x.runner.covered()], ['second']);
});

await check('a spend the node refused ends the swap as not started, once Ethereum says it holds nothing of it', async () => {
  const x = world();
  x.rows.get('exit-1').state = 'refused';
  const r = await x.tick();
  assert.equal(r.phase, 'failed');
  assert.equal(x.kept[0].swap.end, 'failed');
  assert.equal(x.calls.status, 1, 'Ethereum is read first: it has the last word');
  assert.equal(x.runner.active(), false);
  assert.equal(x.calls.complete.length, 0);
});

await check('a refused spend whose coin is on Ethereum all the same is a swap under way, not a failed one', async () => {
  const x = world();
  x.rows.get('exit-1').state = 'refused'; x.chain.stage = 'ready';
  const r = await x.tick();
  assert.equal(r.phase, 'swapping');
  assert.equal(x.kept[0].swap.end, undefined);
});

await check('a swap that did not start is watched for a day: if its spend is taken later, it goes on and is shown again', async () => {
  const x = world();
  x.rows.get('exit-1').state = 'refused';
  await x.tick();
  await x.runner.dismiss(x.escrow);
  assert.equal(x.runner.rows().length, 0);
  // Ethereum is asked every five minutes, not more
  const asked = x.calls.status;
  await x.tick(60_000); await x.tick(60_000);
  assert.equal(x.calls.status, asked);
  await x.tick(4 * 60e3);
  assert.equal(x.calls.status, asked + 1);
  assert.equal(x.kept[0].swap.end, 'failed');
  // the wallet sent the spend again and a block took it: the escrow holds the exit
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'ready';
  let r = await x.tick(6 * 60e3);
  assert.equal(x.kept[0].swap.end, ''); assert.equal(x.kept[0].swap.shown, true);
  assert.ok(r, 'its row is back');
  r = await x.tick(1000);
  assert.equal(r.phase, 'swapping');
  assert.ok(x.runner.active());
  // and it runs to its end like any other
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  assert.equal((await x.tick(13_000)).phase, 'landing');
  // after a day it is looked at hourly (a spend posted to Ethereum by hand can land late), and after a month not at all
  const y = world();
  y.rows.get('exit-1').state = 'refused';
  await y.tick();
  await y.tick(25 * 3600e3);
  const n0 = y.calls.status;
  await y.tick(10 * 60e3);
  assert.equal(y.calls.status, n0, 'not every five minutes any more');
  y.chain.stage = 'refundable';
  await y.tick(55 * 60e3);
  assert.equal(y.kept[0].swap.end, '', 'seen within the hour: it goes on');
  assert.equal((await y.tick(1000)).phase, 'returning');
  const z = world();
  z.rows.get('exit-1').state = 'refused';
  await z.tick();
  await z.tick(31 * 86_400e3);
  const n1 = z.calls.status;
  z.chain.stage = 'ready';
  await z.tick(2 * 3600e3);
  assert.equal(z.calls.status, n1);
});

await check('a spend no leader took when it was made (no row of its own) is not started either; its time running out never reads as done', async () => {
  const x = world();
  delete x.kept[0].swap.exitId; x.kept[0].swap.unsent = true;
  assert.equal((await x.tick()).phase, 'failed');
  // no word at all of the spend (the page closed as it was sent): it waits as leaving, and at its deadline nothing was used, so it did not start
  const y = world();
  delete y.kept[0].swap.exitId;
  y.slot[0].moved = false;
  assert.equal((await y.tick()).phase, 'leaving');
  y.rows.get('exit-1').state = 'landed'; y.chain.stage = 'done';
  const r = await y.tick(2 * 3600e3 + 60_000);
  assert.equal(r.phase, 'failed'); assert.equal(y.kept[0].swap.end, 'failed');
});

await check('how a swap ended is read from which one-time address was used, and an ordinary deposit is never taken for the swap\'s own', async () => {
  // the bought coin's address was completed (from another browser): done
  const a = world();
  a.rows.get('exit-1').state = 'landed'; a.chain.stage = 'done';
  assert.equal((await a.tick()).phase, 'done'); assert.equal(a.kept[0].swap.end, 'swapped');
  // the address of the coin that left was completed: it came back
  const b = world();
  b.rows.get('exit-1').state = 'landed'; b.chain.stage = 'done'; b.slot[0].moved = false; b.slot[1].moved = true;
  assert.equal((await b.tick()).phase, 'back'); assert.equal(b.kept[0].swap.end, 'returned');
  // neither was used and the person has since made a deposit of the coin the swap buys: that deposit is theirs, not the swap's
  const c = world();
  c.rows.delete('exit-1'); c.chain.stage = 'done'; c.slot[0].moved = false;
  c.rows.set('dep-own', { id: 'dep-own', state: 'waiting' });
  c.env.depositNear = () => 'dep-own';
  const r = await c.tick();
  assert.equal(r.phase, 'failed'); assert.equal(c.kept[0].swap.inId, undefined);
  assert.deepEqual([...c.runner.covered()], ['exit-1'], 'the deposit keeps its own row');
});

await check('a price past the floor is said, and the person\'s wallet is offered only when the relay cannot', async () => {
  const x = world();
  x.chain.stage = 'ready';
  x.relay.answer = { state: 'waiting', why: 'the price is past the swap\u2019s limit: it runs if the price comes back, and is returned after its deadline' };
  let r = await x.tick();
  assert.equal(r.phase, 'swapping'); assert.match(r.why, /price is past/); assert.equal(r.ask, null);
  // an hour later, the relay still answering: still not offered
  r = await x.tick(3600e3);
  assert.equal(r.ask, null);
  // the relay says it is for its owner
  x.relay.answer = { state: 'waiting', why: 'the relay could not run this one: its owner can, from the page' };
  r = await x.tick(20_000);
  assert.equal(r.ask, 'run');
  await x.runner.finish(x.escrow, 'run');
  assert.equal(x.calls.execute.length, 1); assert.equal(x.calls.execute[0].nonce, 7n);
});

await check('a relay that cannot be reached for ten minutes: the wallet is offered; before that it is not', async () => {
  const x = world();
  x.chain.stage = 'ready';
  x.relay.answer = undefined;
  let r = await x.tick();
  assert.equal(r.ask, null);
  r = await x.tick(5 * 60e3);
  assert.equal(r.ask, null);
  r = await x.tick(6 * 60e3);
  assert.equal(r.ask, 'run');
});

await check('a relay that keeps answering but does not act: the wallet is offered after ten minutes; one that is sending it, never', async () => {
  // it goes on saying "waiting for its block" while Ethereum holds the exit
  const x = world();
  x.chain.stage = 'ready';
  let r = await x.tick();
  assert.equal(r.phase, 'swapping'); assert.equal(r.ask, null);
  r = await x.tick(9 * 60e3);
  assert.equal(r.ask, null);
  r = await x.tick(2 * 60e3);
  assert.equal(r.ask, 'run');
  // gas dearer than the bounty for ten minutes: offered too (the person may pay it)
  const g = world();
  g.chain.stage = 'ready'; g.relay.answer = { state: 'waiting', why: 'waiting for cheaper gas' };
  await g.tick();
  assert.equal((await g.tick(11 * 60e3)).ask, 'run');
  // the relay holds none of it and will not take it again (its desk is off, or the swap is past what it takes): each "no such swap" is not the relay being there
  const y = world();
  y.chain.stage = 'refundable'; y.relay.answer = null;
  y.env.hand = async () => { y.calls.hand++; throw new Error('refused'); };
  const run = M.makeSwapRunner(y.env);
  await run.tick();
  assert.equal(run.rows()[0].ask, null);
  for (let k = 0; k < 11; k++) { y.t.now += 60e3; await run.tick(); }
  assert.equal(run.rows()[0].ask, 'refund');
  assert.ok(y.calls.hand >= 5, 'it went on handing it over meanwhile');
  // its run is out: not offered, however long
  const z = world();
  z.chain.stage = 'ready'; z.relay.answer = { state: 'sending', txHash: '0x1' };
  await z.tick();
  assert.equal((await z.tick(30 * 60e3)).ask, null);
});

await check('a relay that says a swap is over while Ethereum holds its coin is handed it again', async () => {
  const x = world();
  x.chain.stage = 'ready'; x.relay.answer = { state: 'returned' };
  await x.tick();
  assert.equal(x.calls.hand, 1);
  // not while the escrow is empty: there it is simply over
  const y = world();
  y.relay.answer = { state: 'ran' };
  await y.tick();
  assert.equal(y.calls.hand, 0);
});

await check('a swap with no relay named is the person\'s own to run, at once', async () => {
  const x = world({ relayed: false });
  x.chain.stage = 'ready';
  const r = await x.tick();
  assert.equal(r.ask, 'run'); assert.equal(x.calls.ask, 0, 'no relay is asked');
});

await check('a swap that did not run comes back: returned by the relay, brought in as the coin that left', async () => {
  const x = world();
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'refundable';
  x.relay.answer = { state: 'waiting', why: '' };
  let r = await x.tick();
  assert.equal(r.phase, 'returning'); assert.equal(r.ask, null);
  x.chain.stage = 'returned'; x.chain.back = 1498n * E18;
  r = await x.tick(13_000);
  assert.equal(r.phase, 'back-landing');
  const c = x.calls.complete[0];
  assert.equal(c.address, x.fromBox); assert.equal(c.asset, 3); assert.equal(c.sym, 'DAI'); assert.equal(c.held, 1498n * E18);
  assert.equal(x.kept[0].swap.backId, 'dep-1'); assert.equal(x.kept[0].swap.inId, undefined);
  x.rows.get('dep-1').state = 'landed';
  r = await x.tick(15_000);
  assert.equal(r.phase, 'back'); assert.equal(r.backLanded, 88800000n);
  assert.equal(x.kept[0].swap.end, 'returned');
});

await check('time ran out and the relay cannot return it: the wallet\'s refund is offered, with the coin that left', async () => {
  const x = world();
  x.chain.stage = 'refundable';
  x.relay.answer = { state: 'waiting', why: 'the relay could not return this one: its owner can, from the page' };
  const r = await x.tick();
  assert.equal(r.phase, 'returning'); assert.equal(r.ask, 'refund');
  await x.runner.finish(x.escrow, 'refund');
  assert.equal(x.calls.refund.length, 1);
  assert.equal(x.calls.refund[0][1].toLowerCase(), '0x6b175474e89094c44da98b954eedeac495271d0f', 'the refund names DAI, the coin that left');
  // an escrow that came up short is never the person's to refund early
  const y = world();
  y.chain.stage = 'short'; y.relay.answer = { state: 'waiting', why: 'the relay could not return this one: its owner can, from the page' };
  assert.equal((await y.tick()).ask, null);
});

await check('gas so high the relay would take a fifth: the coin waits where it is, and nothing is proven', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n; x.relay.tip = 2n * E18 / 10n;
  const r = await x.tick();
  assert.equal(r.phase, 'arriving'); assert.match(r.note, /Gas is high right now/); assert.match(r.note, /Nothing is lost/);
  assert.equal(x.calls.complete.length, 0);
  // gas comes down: brought in at the next try
  x.relay.tip = 10n ** 15n;
  assert.equal((await x.tick(95_000)).phase, 'landing');
});

await check('the relay\'s tip is held to three times what was shown when the swap was made', async () => {
  const x = world();
  x.kept[0].swap.tip = String(10n ** 15n);
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n; x.relay.tip = 31n * 10n ** 14n;   // 3.1 times, and far under a fifth of the coin
  const r = await x.tick();
  assert.equal(r.phase, 'arriving'); assert.match(r.note, /Gas is high right now/);
  assert.equal(x.calls.complete.length, 0);
  x.relay.tip = 3n * 10n ** 15n;
  assert.equal((await x.tick(95_000)).phase, 'landing');
  // coming back, it is the tip shown for the coin that left
  const y = world();
  y.kept[0].swap.tip = String(10n ** 15n); y.kept[0].swap.tipBack = String(2n * E18);
  y.chain.stage = 'returned'; y.chain.back = 1498n * E18; y.relay.tip = 7n * E18;
  assert.equal((await y.tick()).phase, 'back-arriving');
  assert.equal(y.calls.complete.length, 0);
  y.relay.tip = 6n * E18;
  assert.equal((await y.tick(95_000)).phase, 'back-landing');
});

await check('a completion that keeps failing is tried less and less often', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.failComplete(new Error('busy'));
  await x.tick();
  const tries = () => x.calls.complete.length;
  assert.equal(tries(), 1);
  await x.tick(95_000); assert.equal(tries(), 2);          // a minute and a half
  await x.tick(95_000); assert.equal(tries(), 2);          // then three minutes
  await x.tick(90_000); assert.equal(tries(), 3);
  await x.tick(5 * 60e3); assert.equal(tries(), 3);        // then six
  await x.tick(70_000); assert.equal(tries(), 4);
  // an hour of failing is a handful of proofs, not forty
  for (let k = 0; k < 60; k++) await x.tick(60_000);
  assert.ok(tries() <= 8, `tries: ${tries()}`);
  // and the person pressing "try now" (`nudge`) goes at once
  const before = tries();
  x.failComplete(null); x.runner.nudge(x.escrow);
  assert.equal((await x.tick(1000)).phase, 'landing'); assert.equal(tries(), before + 1);
});

await check('a deposit that is held up keeps its own row, where its buttons are, and the swap\'s row says so', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  await x.tick();
  assert.deepEqual([...x.runner.covered()].sort(), ['dep-1', 'exit-1']);
  for (const state of ['held', 'reclaimable', 'stalled']) {
    x.rows.get('dep-1').state = state;
    const r = await x.tick(15_000);
    assert.equal(r.phase, 'landing'); assert.match(r.note, /held up/);
    assert.deepEqual([...x.runner.covered()], ['exit-1'], `${state}: its row is shown`);
  }
  // taken back to its one-time address: the swap brings it in again by itself
  x.rows.get('dep-1').state = 'returned';
  const r = await x.tick(15_000);
  assert.equal(x.calls.complete.length, 2); assert.equal(r.phase, 'landing'); assert.equal(r.note, '');
});

await check('a completion that fails is said calmly and tried again after a minute and a half, not before', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.failComplete(new Error('The relay answered: busy. Your funds are in your box; press again in a minute.'));
  let r = await x.tick();
  assert.equal(r.phase, 'arriving');
  assert.match(r.note, /^Bringing your ETH in did not go through just now\. It is tried again by itself/);
  assert.doesNotMatch(r.note, /box|press/, 'the row does not speak of boxes or of pressing anything');
  assert.equal(x.calls.complete.length, 1);
  await x.tick(30_000);
  assert.equal(x.calls.complete.length, 1, 'not tried again within 90 s');
  x.failComplete(null);
  r = await x.tick(65_000);
  assert.equal(x.calls.complete.length, 2); assert.equal(r.phase, 'landing'); assert.equal(r.note, '');
});

await check('a completion that may have been sent says nothing: Ethereum is read again', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.failComplete(Object.assign(new Error('no answer'), { ambiguous: true }));
  const r = await x.tick();
  assert.equal(r.note, '');
  // it had been sent: the address is empty and the wallet has a deposit on its way
  x.failComplete(null);
  x.chain.stage = 'done'; x.chain.got = 0n;
  x.rows.set('dep-9', { id: 'dep-9', state: 'waiting' });
  x.env.depositNear = () => 'dep-9';
  assert.equal((await x.tick(13_000)).phase, 'landing');
  assert.equal(x.kept[0].swap.inId, 'dep-9');
  assert.equal(x.calls.complete.length, 1, 'not proven twice');
});

await check('nothing is proven while the person is in the middle of something', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.setIdle(false);
  assert.equal((await x.tick()).phase, 'arriving');
  assert.equal(x.calls.complete.length, 0);
  x.setIdle(true);
  assert.equal((await x.tick(13_000)).phase, 'landing');
});

await check('a deposit that did not land is made again from what Ethereum holds', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  await x.tick();
  assert.equal(x.kept[0].swap.inId, 'dep-1');
  x.rows.get('dep-1').state = 'returned';   // no block took it: it went back to its one-time address
  const r = await x.tick(13_000);
  assert.equal(x.calls.complete.length, 2);
  assert.equal(x.kept[0].swap.inId, 'dep-2');
  assert.equal(r.phase, 'landing');
});

await check('the change that comes back after a swap is brought in when it is worth twice its cost, and left otherwise', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  await x.tick();
  x.rows.get('dep-1').state = 'landed';
  await x.tick(15_000);
  assert.equal(x.kept[0].swap.end, 'swapped');
  // (cost: the relay's tip 0.001 and the leader's fee 0.0004 = 0.0014 ETH; twice that is 0.0028)
  x.slot[0].held = 27n * 10n ** 14n;
  await x.tick(3 * 60e3);
  assert.equal(x.calls.complete.length, 1, 'under twice its cost: left');
  assert.notEqual(x.kept[0].swap.tidy, true);
  x.slot[0].held = 29n * 10n ** 14n;
  await x.tick(6 * 60e3);
  assert.equal(x.calls.complete.length, 2, 'worth it: brought in');
  assert.equal(x.calls.complete[1].held, 29n * 10n ** 14n); assert.equal(x.calls.complete[1].address, x.toBox);
  assert.equal(x.kept[0].swap.tidy, true);
  assert.equal(x.kept[0].swap.inId, 'dep-1', 'the swap\'s own deposit is still the one it names');
  assert.equal(x.row().phase, 'done');
  // and it is not looked for again
  const slots = x.calls.slot;
  await x.tick(10 * 60e3);
  assert.equal(x.calls.slot, slots);
});

await check('change too small to bring in is looked for through a day, then left for good', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  await x.tick();
  x.rows.get('dep-1').state = 'landed';
  await x.tick(15_000);
  x.slot[0].held = 10n ** 14n;
  await x.tick(3 * 60e3);
  assert.notEqual(x.kept[0].swap.tidy, true);
  await x.tick(25 * 3600e3);
  assert.equal(x.kept[0].swap.tidy, true);
  assert.equal(x.calls.complete.length, 1);
});

await check('a row is dismissed only once its swap is over, and its record stays', async () => {
  const x = world();
  await x.tick();
  await x.runner.dismiss(x.escrow);
  assert.equal(x.runner.rows().length, 1, 'a swap on its way cannot be dismissed');
  x.rows.get('exit-1').state = 'refused';
  await x.tick(13_000);
  await x.runner.dismiss(x.escrow);
  assert.equal(x.runner.rows().length, 0);
  assert.equal(x.kept.length, 1, 'the record a refund needs is kept');
  assert.equal(x.kept[0].swap.shown, false);
});

await check('a coin found at a swap address with nothing kept here is brought in; a small one is reported and left', async () => {
  const x = world();
  x.kept.length = 0;
  await x.tick();
  x.slot[0].held = 5n * E18 / 10n; x.slot[2].held = 10n ** 14n;
  const { found, again } = await x.runner.scan();
  assert.equal(again, 0);
  assert.equal(found.length, 2);
  assert.equal(found[0].brought, true); assert.equal(found[0].asset, 1);
  assert.equal(found[1].brought, false); assert.equal(found[1].small, true);
  assert.equal(x.calls.complete.length, 1); assert.equal(x.calls.complete[0].held, 5n * E18 / 10n);
  assert.equal(x.calls.marks.length, 0, 'nothing is written into a record that is not there');
});

await check('a browser that kept nothing finds a swap still on its way from Ethereum, and it goes on from where it stands', async () => {
  const x = world();
  const lost = x.kept.splice(0, 1);
  await x.tick();
  assert.equal(x.runner.rows().length, 0);
  x.chain.stage = 'ready';
  x.w.swapRecover = async () => { x.kept.push(...lost); return 1; };
  const got = await x.runner.scan();
  assert.equal(got.again, 1); assert.deepEqual(got.found, []);
  assert.equal(x.runner.rows().length, 1); assert.equal(x.row().phase, 'swapping');
  // Ethereum's records unreadable: the addresses are still looked at
  const y = world();
  y.kept.length = 0; await y.tick();
  y.slot[0].held = 5n * E18 / 10n;
  y.w.swapRecover = async () => { throw new Error('logs down'); };
  const r = await y.runner.scan();
  assert.equal(r.again, 0); assert.equal(r.found.length, 1); assert.equal(r.found[0].brought, true);
});

await check('change whose cost has grown past half of it since it was priced is left for later', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  await x.tick();
  x.rows.get('dep-1').state = 'landed';
  await x.tick(15_000);
  x.slot[0].held = 29n * 10n ** 14n;
  // (the relay names 0.001 when asked what it costs, then 0.002 when the completion is made)
  let asks = 0;
  const quote = x.env.quote;
  const run = M.makeSwapRunner({ ...x.env, quote: async (p) => (++asks === 1 ? quote(p) : { relay: RELAY, tip: 2n * 10n ** 15n }) });
  await run.tick(); x.t.now += 3 * 60e3; await run.tick();
  assert.equal(asks, 2); assert.equal(x.calls.complete.length, 1, 'not brought in at that price');
});

await check('a scan leaves a swap on its way to its runner', async () => {
  const x = world();
  await x.tick();
  x.slot[0].held = 5n * E18 / 10n;
  assert.deepEqual(await x.runner.scan(), { found: [], again: 0 });
  assert.equal(x.calls.complete.length, 0);
});

await check('busy says when a proof is being made', async () => {
  const x = world();
  x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  let seen = null;
  const real = x.env.complete;
  x.env.complete = null;
  const y = world();
  y.chain.stage = 'arrived'; y.chain.got = 92n * E18 / 100n;
  const inner = y.env.complete;
  const r2 = M.makeSwapRunner({ ...y.env, complete: async (o) => { seen = r2.busy(); return inner(o); } });
  assert.equal(r2.busy(), false);
  await r2.tick();
  assert.equal(seen, true);
  assert.equal(r2.busy(), false);
  void real;
});

await check('a swap is handed to the relay with its sealed copy, and handed again with a copy made again from the keys', async () => {
  // the hand-over itself: what is posted is the intent and the copy, to the relay's swap call
  const posted = [];
  globalThis.__swapStubs.relayFetch = async (path, o) => { posted.push({ path, o, body: JSON.parse(o.body) }); return { ok: true, status: 200, json: async () => ({ state: 'waiting' }) }; };
  const src2 = src.replace('const { relayFetch, relayQuote, relaySubmit, completeEthBox } = globalThis.__swapStubs;', '');
  const M2 = await import('data:text/javascript;base64,' + Buffer.from('const relayFetch = (...a) => globalThis.__swapStubs.relayFetch(...a); const { relayQuote, relaySubmit, completeEthBox } = globalThis.__swapStubs;\n// 2\n' + src2).toString('base64'));
  const x = world(), i = (await x.w.intents())[0].intent, seal = { tag: '0x' + 'a7'.repeat(20), data: '0x' + '5c'.repeat(360) };
  assert.equal((await M2.swapHand(i, seal)).state, 'waiting');
  assert.equal(posted.length, 1); assert.equal(posted[0].path, '/starfish-move/swap'); assert.equal(posted[0].o.method, 'POST');
  assert.deepEqual(posted[0].body.seal, seal);
  assert.equal(posted[0].body.intent.to, i.to); assert.equal(posted[0].body.intent.nonce, String(i.nonce));
  assert.deepEqual(Object.keys(posted[0].body).sort(), ['intent', 'seal']);
  await M2.swapHand(i);
  assert.deepEqual(Object.keys(posted[1].body), ['intent'], 'with no copy, none is named');
  // the runner: a relay that holds none of the swap is handed it again, with a copy the wallet makes again
  const y = world(), hands = [], made = [];
  y.chain.stage = 'ready'; y.relay.answer = null;
  y.w.swapSeal = async (row) => { made.push(row.escrow); return { tag: '0x' + 'b8'.repeat(20), data: '0x' + '6d'.repeat(300) }; };
  y.env.hand = async (intent, sealed) => { hands.push({ intent, sealed }); return { state: 'waiting' }; };
  const run = M.makeSwapRunner(y.env);
  await run.tick();
  assert.equal(hands.length, 1); assert.equal(made.length, 1);
  assert.deepEqual(hands[0].sealed, { tag: '0x' + 'b8'.repeat(20), data: '0x' + '6d'.repeat(300) });
  assert.equal(hands[0].intent.to, i.to);
  // a wallet that cannot make one (an older build, or the copy failed): the swap is still handed over, to be run
  const z = world(), plain = [];
  z.chain.stage = 'ready'; z.relay.answer = null;
  z.w.swapSeal = async () => { throw new Error('no crypto'); };
  z.env.hand = async (intent, sealed) => { plain.push(sealed); return { state: 'waiting' }; };
  await M.makeSwapRunner(z.env).tick();
  assert.deepEqual(plain, [null]);
});

// ── deposits prepared ahead: the page need not stay open ──
// a world whose relay brings swaps in: what was prepared, what was handed over, and the node's receipts
function aheadWorld(o) {
  const x = world(o);
  Object.assign(x.kept[0].swap, { arrive: 1, tip: String(x.relay.tip), tipBack: String(x.relay.tip) });
  x.prepared = []; x.handed = []; x.arriveFails = null; x.pool = { held: true, pastTaking: false }; x.asked = [];
  x.w.prepareBox = async (index, asset, amount, opt) => { x.prepared.push({ index, asset, amount, ...opt }); const k = (v) => BigInt(v).toString(16).padStart(64, '0'), body = x.prepared.length.toString(16).padStart(64, '0');
    return { data: `0x6cb392d2${k(asset)}${k(1)}${k(BigInt(amount) + 5n)}${k(amount)}${body}${'00'.repeat(32 * 9)}`, payload: `0xp${x.prepared.length}`, amount: String(amount), lands: String(BigInt(amount) - 1000n) }; };
  x.w.swapDeposit = async (q) => { x.asked.push(q); return x.pool; };
  x.env.arrive = async (escrow, data, payload) => {
    if (x.arriveFails) throw x.arriveFails;
    x.handed.push({ escrow, data, payload });
    const held = x.relay.answer.holds || { to: 0, back: 0 }, side = x.prepared[x.prepared.length - 1].refund === x.toBox ? 'to' : 'back';
    x.relay.answer = { ...x.relay.answer, holds: { ...held, [side]: held[side] + 1 } };
    return { ...x.relay.answer };
  };
  x.env.pause = async () => {};
  x.runner = M.makeSwapRunner(x.env);
  x.row = () => x.runner.rows()[0];
  x.tick = async (ms = 0) => { x.t.now += ms; await x.runner.tick(); return x.row(); };
  return x;
}

await check('right after the swap starts the deposits are prepared, the likeliest amount first, one for the coin that left, and handed to the relay', async () => {
  const x = aheadWorld();
  const r = await x.tick();
  const tip = x.relay.tip * 6n / 5n, quoted = 91n * E18 / 100n, floor = 9n * E18 / 10n, amountOf = (t) => String((t - tip) / UNIT);
  const [first, ...rest] = [0, -25, 25, -60, 60, -130].map((b) => quoted * BigInt(10_000 + b) / 10_000n).filter((t) => t > floor);
  const want = [first, floor, ...rest].map(amountOf);
  const to = x.prepared.filter((p) => p.asset === 1), back = x.prepared.filter((p) => p.asset === 3);
  assert.deepEqual(to.map((p) => p.amount), want);
  assert.equal(back.length, 1);
  assert.equal(back[0].amount, String((1500n * E18 - tip) / UNIT));
  for (const p of x.prepared) {
    assert.equal(p.index, BASE); assert.equal(p.tip, tip); assert.equal(p.tipTo, RELAY);
    assert.equal(p.validUntil, x.kept[0].intent.deadline + 6000n);
    assert.equal(p.refund, p.asset === 1 ? x.toBox : x.fromBox);
  }
  assert.equal(x.handed.length, x.prepared.length);
  assert.equal(x.kept[0].swap.ahead.done, 1);
  assert.equal(x.kept[0].swap.ahead.to[want[0]], String(BigInt(want[0]) - 1000n));
  assert.equal(r.away, 'ready');
  // done once: nothing is prepared again
  await x.tick(60_000); await x.tick(60_000);
  assert.equal(x.prepared.length, want.length + 1);
});

// what the relay tells of a deposit it made: enough to ask the pool for it
const BODY = '0x' + 'bd'.repeat(32);
const madeIn = (x, amount) => ({ state: 'ran', holds: { to: 0, back: 0 }, in: { state: 'in', side: 'to', amount, shares: '777', body: BODY, at: x.t.now, txHash: '0x' + '9'.repeat(64) } });

await check('the coin arrives: the relay is left to bring it in, and the row is done only once the pool no longer holds the deposit', async () => {
  const x = aheadWorld();
  await x.tick();
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.relay.answer = { ...x.relay.answer, state: 'ran', in: { state: 'sending', side: 'to' } };
  let r = await x.tick(20_000);
  assert.equal(r.phase, 'arriving'); assert.equal(x.calls.complete.length, 0, 'the relay says it is sending one');
  const amount = x.prepared[1].amount;
  x.relay.answer = madeIn(x, amount);
  x.chain.stage = 'done'; x.chain.got = 0n;
  r = await x.tick(20_000);
  assert.equal(r.phase, 'landing'); assert.equal(x.kept[0].swap.byRelay, 1);
  assert.equal(r.landed, BigInt(amount) - 1000n, 'what it lands is what was prepared for that amount');
  r = await x.tick(21_000);
  assert.deepEqual(x.asked.at(-1), { asset: 1, shares: '777', amount, body: BODY, refund: x.toBox });
  for (let k = 0; k < 4; k++) r = await x.tick(30 * 60_000);
  assert.equal(r.phase, 'landing', 'however long: the pool still holds it');
  r = await x.tick(2 * 3600e3);
  assert.match(r.note, /held up/);
  x.pool = { held: false };
  r = await x.tick(21_000);
  assert.equal(r.phase, 'landing', 'one read is not taken for it');
  r = await x.tick(61_000);
  assert.equal(r.phase, 'done'); assert.equal(x.kept[0].swap.end, 'swapped');
  assert.equal(x.calls.complete.length, 0);
});

await check('a page that was closed takes up what the relay did; a deposit not seen yet is not read as landed', async () => {
  const x = aheadWorld();
  await x.tick();
  const amount = x.prepared[0].amount;
  x.relay.answer = madeIn(x, amount);
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'done'; x.pool = { held: false };
  x.runner = M.makeSwapRunner(x.env); x.row = () => x.runner.rows()[0];
  let r = await x.tick(6_000);
  assert.equal(r.phase, 'landing');
  r = await x.tick(30_000); r = await x.tick(60_000);
  assert.equal(r.phase, 'landing', 'not in its first two minutes');
  r = await x.tick(60_000); r = await x.tick(61_000);
  assert.equal(r.phase, 'done');
});

await check('a deposit the pool gave back to the one-time address is brought in by the page', async () => {
  const x = aheadWorld();
  await x.tick();
  const amount = x.prepared[0].amount;
  x.relay.answer = madeIn(x, amount);
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'done'; x.pool = { held: false };
  const box = (await x.w.swapSlot(0))[0];
  let r = await x.tick(20_000);
  assert.equal(r.phase, 'landing');
  box.held = BigInt(amount) * UNIT + x.relay.tip;
  x.chain.stage = 'arrived'; x.chain.got = box.held;
  r = await x.tick(3 * 60_000); r = await x.tick(61_000);
  assert.equal(x.kept[0].swap.inId, ''); assert.equal(x.kept[0].swap.relayGone, 1);
  r = await x.tick(20_000);
  assert.equal(x.calls.complete.length, 1, 'at once: the relay is not waited for again');
});

await check('a reopened page that hears nothing from the relay asks the pool for the deposits it prepared, and is not done while one is held', async () => {
  const x = aheadWorld();
  await x.tick();
  const n = x.prepared.length;
  assert.equal(x.kept[0].swap.deps.length, n, 'every one is kept before it is handed over');
  const mine = x.kept[0].swap.deps[1];
  x.relay.answer = null;
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'done';
  x.w.swapDeposit = async (q) => { x.asked.push(q); return { held: q.body === mine.body }; };
  x.runner = M.makeSwapRunner(x.env); x.row = () => x.runner.rows()[0];
  let r = await x.tick(6_000);
  assert.equal(r.phase, 'landing'); assert.equal(x.kept[0].swap.end, undefined);
  for (let k = 0; k < 4; k++) r = await x.tick(30 * 60_000);
  assert.equal(r.phase, 'landing');
  assert.equal(x.kept[0].swap.inUnits, mine.lands, 'what it lands is the held one’s');
  x.w.swapDeposit = async () => ({ held: false });
  r = await x.tick(21_000); r = await x.tick(61_000);
  assert.equal(r.phase, 'done');
});

await check('a deposit no block can take offers the take-back from the connected wallet', async () => {
  const x = aheadWorld();
  await x.tick();
  const amount = x.prepared[0].amount, took = [];
  x.relay.answer = madeIn(x, amount);
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'done';
  x.pool = { held: true, pastTaking: true };
  x.w.swapTakeBack = async (q) => { took.push(q); return { outcome: 'mined' }; };
  await x.tick(20_000);
  let r = await x.tick(21_000);
  assert.equal(r.ask, 'takeback'); assert.match(r.note, /held up/);
  r = await x.tick(1000);
  assert.equal(r.ask, 'takeback', 'between reads too');
  await x.runner.finish(r.escrow, 'takeback', () => {});
  assert.deepEqual(took[0], { asset: 1, shares: '777', amount, body: BODY, refund: x.toBox });
});

await check('a report that does not name the deposit is not taken up, and no close-the-page claim is made without what it needs', async () => {
  const x = aheadWorld();
  await x.tick();
  x.relay.answer = { ...x.relay.answer, holds: { to: 3, back: 0 } };
  let r = await x.tick(46_000);
  assert.equal(r.away, '', 'a swap that came back could not be brought in');
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.relay.answer = { state: 'ran', holds: { to: 3, back: 0 }, in: { state: 'none' } };
  r = await x.tick(16_000);
  assert.equal(r.away, '', 'the relay gave it up');
  const y = aheadWorld();
  await y.tick();
  y.relay.answer = { state: 'ran', in: { state: 'in', side: 'to', amount: y.prepared[0].amount } };
  y.rows.get('exit-1').state = 'landed'; y.chain.stage = 'done';
  await y.tick(20_000);
  assert.equal(y.kept[0].swap.dep, undefined);
  assert.equal(y.row().phase, 'landing', 'the pool still holds a deposit this page prepared');
});

await check('an open page brings the coin in itself, at once; only one the relay says it is sending is left to it', async () => {
  for (const state of [undefined, 'wait', 'unfit', 'none']) {
    const x = aheadWorld();
    await x.tick();
    x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
    if (state) x.relay.answer = { ...x.relay.answer, state: 'ran', in: { state } };
    await x.tick(20_000);
    assert.equal(x.calls.complete.length, 1, String(state));
    assert.equal(x.row().phase, 'landing');
  }
  const x = aheadWorld();
  await x.tick();
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.relay.answer = { ...x.relay.answer, state: 'ran', in: { state: 'sending', side: 'to' } };
  await x.tick(20_000); await x.tick(5 * 60_000);
  assert.equal(x.calls.complete.length, 0);
  await x.tick(6 * 60_000);
  assert.equal(x.calls.complete.length, 1);
});

await check('nothing is prepared where the relay takes none, has already run the swap, or gas is past what was seen; a refusal leaves the page to do it', async () => {
  const plain = world();
  plain.w.prepareBox = async () => { throw new Error('should not be asked'); };
  await plain.tick();
  assert.equal(plain.row().away, '');
  const ran = aheadWorld();
  ran.relay.answer = { state: 'ran' };
  await ran.tick();
  assert.equal(ran.prepared.length, 0);
  const dear = aheadWorld();
  dear.relay.tip *= 4n;
  await dear.tick(); await dear.tick(6_000);
  assert.equal(dear.prepared.length, 0); assert.equal(dear.row().away, '', 'none can be made just now: the row asks for the page to stay open');
  dear.relay.tip /= 4n;
  await dear.tick(31_000);
  assert.ok(dear.prepared.length > 1, 'once gas is back they are made');
  const off = aheadWorld();
  off.arriveFails = Object.assign(new Error('this relay does not bring swaps in'), { status: 503 });
  await off.tick();
  assert.equal(off.prepared.length, 1); assert.equal(off.row().away, '');
  await off.tick(60_000);
  assert.equal(off.prepared.length, 1);
  const flaky = aheadWorld();
  flaky.arriveFails = new Error('down');
  for (let k = 0; k < 8; k++) await flaky.tick(31_000);
  assert.equal(flaky.prepared.length, 4); assert.equal(flaky.row().away, '');
});

await check('a relay that let the prepared deposits go is handed them again; a person busy with something else is not interrupted', async () => {
  const x = aheadWorld();
  await x.tick();
  const n = x.prepared.length;
  x.relay.answer = { state: 'waiting', why: 'waiting for its block' };
  await x.tick(70_000); await x.tick(16_000);
  assert.equal(x.prepared.length, 2 * n);
  const busy = aheadWorld();
  busy.setIdle(false);
  await busy.tick();
  assert.equal(busy.prepared.length, 0);
  busy.setIdle(true);
  await busy.tick(6_000);
  assert.ok(busy.prepared.length > 1);
});

await check('with only some amounts handed over when the swap runs, the row does not say the page can go', async () => {
  const x = aheadWorld();
  const hand = x.env.arrive;
  x.env.arrive = async (...a) => { if (x.handed.length >= 1) throw new Error('down'); return hand(...a); };
  x.runner = M.makeSwapRunner(x.env); x.row = () => x.runner.rows()[0];
  await x.tick();
  assert.equal(x.handed.length, 1);
  x.rows.get('exit-1').state = 'landed'; x.chain.stage = 'arrived'; x.chain.got = 92n * E18 / 100n;
  x.setIdle(false);
  x.relay.answer = { ...x.relay.answer, state: 'ran' };
  const r = await x.tick(46_000);
  assert.equal(r.away, '');
});

console.log(`${n} checks passed`);
