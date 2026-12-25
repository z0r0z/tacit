// The check of a pool's stored events against the pool itself (verifyThrough in src/lib/holding-service.js) folded every stored event on every
// turn of the loop: for Base's pool (306,574 leaves and 603,816 spent notes on 2026-12-25) about 4.5 s in which the service answered nothing, some
// 45 times an hour. It now goes on from the leaf count and root the last check reached, folds whole only at the start, after a failed check and once
// an hour, and reads a whole fold a page at a time. This checks that going on gives the state a whole fold gives, that what it verifies and what it
// forgets are what a whole fold would, that a note spent twice across stretches is still found and healed, and that a turn reads only what is new.
//   node worker-relay/tests/holding-check.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/lib/points-store.js';
import { poolStateAt, poolFold, emptyRootOf, HoldingStateError } from '../src/lib/holding-state.js';
import { createHolding } from '../src/lib/holding-service.js';

const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', CHAIN = 8453, ZERO = `0x${'0'.repeat(64)}`;
const stubHash = (xs) => xs.reduce((a, x) => (a * 1_000_003n + BigInt(x) + 1n) % (1n << 61n), 7n);
const emptyRoot = emptyRootOf(stubHash);
const word = () => `0x${randomBytes(32).toString('hex')}`;
let n = 0;
const ok = (m) => { n += 1; console.log(`ok - ${m}`); };

// A pool's history: `count` events over blocks from 1000, up to three to a block, each spending up to two notes, most inserting a pair of leaves.
function history(count, seed = 1) {
  let size = 0, block = 1000, logIndex = 0, r = seed;
  const rnd = () => { r = (r * 1103515245 + 12345) % 2147483648; return r / 2147483648; };
  const out = [];
  for (let i = 0; i < count; i++) {
    if (rnd() < 0.45) { block += 1 + Math.floor(rnd() * 3); logIndex = 0; } else logIndex += 1;
    const leaves = rnd() < 0.8;
    out.push({ block, logIndex, firstIndex: String(leaves ? size : 0), outLeaf0: leaves ? word() : ZERO, outLeaf1: leaves ? word() : ZERO, nf0: rnd() < 0.9 ? word() : ZERO, nf1: rnd() < 0.5 ? word() : ZERO, newRoot: word() });
    if (leaves) size += 2;
  }
  return out;
}
const whole = (events, block) => poolStateAt({ events, ordered: true, block, hash: stubHash, emptyRoot, nfRoot: false });

// ── going on from an earlier state gives the state a whole fold gives ──
{
  for (let seed = 1; seed <= 40; seed++) {
    const events = history(60 + seed * 7, seed);
    const want = whole(events, Infinity);
    let from = null, at = 0;
    while (at < events.length) {
      const next = Math.min(events.length, at + 1 + ((seed * 31 + at * 17) % 50));
      const fold = poolFold({ emptyRoot, from, list: false });
      for (const e of events.slice(at, next)) fold.add(e);
      from = fold.state();
      const here = whole(events.slice(0, next), Infinity);
      assert.equal(from.root, here.root, `seed ${seed}: the root after ${next} events`);
      assert.equal(from.size, here.size, `seed ${seed}: the leaf count after ${next} events`);
      at = next;
    }
    assert.equal(from.root, want.root);
    assert.equal(from.size, want.size);
  }
  assert.equal(poolFold({ emptyRoot }).state().root, emptyRoot, 'no events: the empty tree');
  assert.equal(poolFold({ emptyRoot, from: { root: 77n, size: 6 } }).state().root, 77n, 'no events since: the state gone on from');
  assert.equal(poolFold({ emptyRoot, from: { root: 77n, size: 6 } }).state().size, 6);
  const events = history(40, 9), gap = events.findIndex((e, i) => i > 25 && e.outLeaf0 !== ZERO);
  const before = whole(events.slice(0, 20), Infinity), tail = events.slice(20).filter((_, i) => i + 20 !== gap);
  const fold = poolFold({ emptyRoot, from: before });
  assert.throws(() => { for (const e of tail) fold.add(e); }, (err) => err instanceof HoldingStateError && /an event is missing/.test(err.message), 'a missing event after the state gone on from is refused');
  const twice = poolFold({ emptyRoot, from: before });
  const spent = events.slice(20).find((e) => e.nf0 !== ZERO);
  twice.add(spent); twice.add({ ...events[events.length - 1], outLeaf0: ZERO, outLeaf1: ZERO, nf0: spent.nf0 });
  assert.throws(() => twice.state(), /appears twice/, 'a note spent twice among the events given is refused');
  assert.deepEqual(poolFold({ emptyRoot, list: false }).state().nullifiers, [], 'no list of spent notes is kept when none is asked for');
  ok('a fold that goes on from an earlier state reaches the root and leaf count of a whole fold, at every split of 40 histories, and refuses what a whole fold refuses');
}

// ── the service's check ──
const dir = mkdtempSync(join(tmpdir(), 'holding-check-'));
try {
  const chain = history(900, 5);                               // what the pool did
  const lastBlock = chain[chain.length - 1].block;
  // A service over `store`: the node answers for the pool from `truth`, the scan stores what `served` gives for the blocks after its cursor.
  const make = (file, { truth = chain, cfg = {} } = {}) => {
    const store = openStore(join(dir, file));
    const s = { store, clock: 1_800_000_000, logs: [], served: truth, target: 0, rows: 0, pages: 0, turns: 0 };
    const page = store.holdingEventsPage;
    store.holdingEventsPage = (...a) => { const r = page(...a); s.rows += r.length; s.pages += 1; return r; };
    const client = {
      getBlockNumber: async () => BigInt(s.target + 20),
      readContract: async ({ functionName, blockNumber }) => {
        const upTo = truth.filter((e) => e.block <= Number(blockNumber));
        if (functionName === 'root') return upTo.length ? upTo[upTo.length - 1].newRoot : `0x${emptyRoot.toString(16)}`;
        if (functionName === 'nextIndex') return BigInt(upTo.filter((e) => e.outLeaf0 !== ZERO).length * 2);
        if (functionName === 'ASSET_FIELD') return 1n;
        throw new Error(`unexpected read ${functionName}`);
      },
    };
    s.holding = createHolding({
      store, hash: stubHash, groth16: { verify: async () => false }, nowSec: () => s.clock, log: (m) => s.logs.push(m), clients: { [CHAIN]: client },
      scan: async ({ chainId }) => {
        const from = store.loadHoldingCursor(chainId) ?? 999;
        store.saveHoldingEvents(chainId, s.served.filter((e) => e.block > from && e.block <= s.target));
        store.saveHoldingCursor(chainId, s.target);
      },
      cfg: { enabled: true, rate: 500, buckets: [10n ** 18n], pool: POOL, vkey: { protocol: 'groth16', nPublic: 7 }, windowDays: 0, chains: [{ chainId: CHAIN, deployBlock: 1000 }], ...cfg },
    });
    s.turn = async (target, served = truth) => { s.target = target; s.served = served; s.rows = 0; s.pages = 0; await s.holding.cycle(); };
    s.stored = () => store.holdingEvents(CHAIN).length;
    return s;
  };
  const upTo = (events, block) => events.filter((e) => e.block <= block).length;
  const cut = (i) => chain[Math.floor(chain.length * i)].block;

  {
    const s = make('a.db');
    await s.turn(cut(0.5));
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.5));
    assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.5), 'the first check folds whole');
    assert.equal(s.rows, upTo(chain, cut(0.5)), 'and reads every stored event');
    for (const i of [0.55, 0.6, 0.61, 0.8]) {
      const had = s.stored();
      await s.turn(cut(i));
      assert.equal(s.store.loadHoldingVerified(CHAIN), cut(i), `verified through the cursor at ${i}`);
      assert.equal(s.rows, s.stored() - had, `a turn reads only the events stored since the last one (${s.rows} of ${s.stored()})`);
      assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.5), 'the block folded whole stays where a whole fold left it');
    }
    await s.turn(cut(0.8) + 1, chain.filter((e) => e.block !== cut(0.8) + 1));          // a block with nothing of the pool's in it
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.8) + 1, 'a stretch with no events is verified against the same root and leaf count');
    assert.deepEqual(s.logs, []);
    ok('the first check folds every event, each later one only the events read since, and each verifies through the cursor');

    // an hour on, the next check folds whole again
    s.clock += 3600;
    await s.turn(cut(0.9));
    assert.equal(s.rows, upTo(chain, cut(0.9)), 'every stored event again');
    assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.9));
    await s.turn(lastBlock);
    assert.equal(s.rows, upTo(chain, lastBlock) - upTo(chain, cut(0.9)), 'and the one after goes on from it');
    assert.equal(s.store.loadHoldingVerified(CHAIN), lastBlock);
    ok('once an hour the events are folded whole again');

    // a service started on the same database folds whole first
    const again = make('a.db');
    await again.turn(lastBlock + 5);
    assert.equal(again.rows, chain.length, 'a new process has no state to go on from');
    assert.equal(again.store.loadHoldingWhole(CHAIN), lastBlock + 5);
    ok('a restart folds whole before it goes on');
  }

  {
    // an event missing from the middle of a new stretch: forgotten back to the last verified block, read again, and then folded whole
    const s = make('b.db');
    await s.turn(cut(0.4));
    await s.turn(cut(0.5));
    const hole = chain.findIndex((e) => e.block > cut(0.5) + 2 && e.outLeaf0 !== ZERO);
    await s.turn(cut(0.7), chain.filter((_, i) => i !== hole));
    assert.match(s.logs.join('\n'), /do not agree with the pool \(Transact at index \d+ in block \d+, expected \d+: an event is missing\); reading again from block/);
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.5), 'nothing past the last verified block is verified');
    assert.equal(s.store.loadHoldingCursor(CHAIN), cut(0.5), 'the scan resumes there');
    assert.equal(s.stored(), upTo(chain, cut(0.5)), 'and what was read after it is forgotten');
    await s.turn(cut(0.7));
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.7));
    assert.equal(s.rows, upTo(chain, cut(0.7)), 'the check after a failed one folds whole');
    assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.7));
    ok('a hole in a new stretch is healed as before, and the next check folds whole');

    // the last event of a stretch missing: nothing in the events says so, the pool's own root does
    const end = chain.findLastIndex((e) => e.block <= cut(0.8));
    s.logs.length = 0;
    await s.turn(cut(0.8), chain.filter((_, i) => i !== end));
    assert.match(s.logs.join('\n'), /the pool reports root [0-9a-f]+ with \d+ leaves, the events give [0-9a-f]+ with \d+/);
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.7));
    await s.turn(cut(0.8));
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.8));
    ok('an event missing from the end is seen against the pool\'s root and leaf count, and healed');
  }

  {
    // A note spent twice across stretches: the stored events give the pool's root and leaf count, so a check that goes on from the last one passes it.
    // The whole fold an hour on finds it and forgets back to the last block a whole fold verified, which is before the event at fault, so reading
    // the stretch again heals it. Verified alone, which has moved past the event, would never remove it.
    const s = make('c.db');
    await s.turn(cut(0.3));
    const early = chain.find((e) => e.nf0 !== ZERO).nf0;
    const at = chain.findIndex((e) => e.block > cut(0.35) && e.outLeaf0 === ZERO);
    const bad = chain.map((e, i) => (i === at ? { ...e, nf0: early } : e));
    await s.turn(cut(0.5), bad);
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.5), 'verified on root and leaf count');
    assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.3), 'not folded whole past the first check');
    assert.throws(() => whole(s.store.holdingEventsIter(CHAIN, cut(0.5)), cut(0.5)), /appears twice/, 'the whole fold a snapshot is drawn from refuses these events');
    await s.turn(cut(0.6), bad);
    assert.deepEqual(s.logs, []);
    s.clock += 3600;
    await s.turn(cut(0.7), bad);
    assert.match(s.logs.join('\n'), /do not agree with the pool \(a nullifier appears twice\); reading again from block/);
    assert.equal(s.store.loadHoldingCursor(CHAIN), cut(0.3), 'forgotten back to the last block a whole fold verified');
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.3), 'and no longer verified past it');
    assert.equal(s.stored(), upTo(chain, cut(0.3)));
    await s.turn(cut(0.7));                                    // the node now gives the event as the pool emitted it
    assert.equal(s.store.loadHoldingVerified(CHAIN), cut(0.7));
    assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.7));
    assert.doesNotThrow(() => whole(s.store.holdingEventsIter(CHAIN, cut(0.7)), cut(0.7)));
    ok('a note spent twice across stretches is found by the hourly whole fold and healed from the last block folded whole');
  }

  {
    // a database from before the two blocks were told apart: verified, never marked as folded whole
    const s = make('d.db');
    s.store.saveHoldingEvents(CHAIN, chain.filter((e) => e.block <= cut(0.5)));
    s.store.saveHoldingCursor(CHAIN, cut(0.5));
    s.store.saveHoldingVerified(CHAIN, cut(0.5));
    assert.equal(s.store.loadHoldingWhole(CHAIN), null);
    const hole = chain.findIndex((e) => e.block > cut(0.5) && e.outLeaf0 !== ZERO);
    await s.turn(cut(0.6), chain.filter((_, i) => i !== hole));
    assert.equal(s.store.loadHoldingCursor(CHAIN), cut(0.5), 'a failed first check falls back to the verified block, as it did');
    await s.turn(cut(0.6));
    assert.equal(s.store.loadHoldingWhole(CHAIN), cut(0.6));
    ok('a database written by the earlier service is taken up where it was');
  }

  {
    // a whole fold is read a page at a time, and other work runs between pages
    const s = make('e.db', { cfg: { checkPage: 50 } });
    // whatever else is waiting for a turn of the event loop gets one between pages (counted in turns, not in time: a fast machine reads the pages in a few ms)
    let between = 0, waiting = true;
    const other = () => { if (waiting) { between += 1; setImmediate(other); } };
    setImmediate(other);
    await s.turn(lastBlock);
    waiting = false;
    assert.equal(s.store.loadHoldingVerified(CHAIN), lastBlock);
    assert.equal(s.rows, chain.length);
    assert.equal(s.pages, Math.floor(chain.length / 50) + 1);
    assert.ok(between >= s.pages - 1, `other work had a turn between the ${s.pages} pages (${between} turns)`);
    const same = make('f.db', { cfg: { checkPage: 7 } });
    await same.turn(cut(0.5)); await same.turn(lastBlock);
    assert.equal(same.store.loadHoldingVerified(CHAIN), lastBlock, 'whatever the page, the same events are folded');
    assert.deepEqual(same.logs, []);
    ok('a whole fold is read in pages with room between them for other work');
  }
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(`\n${n} holding-check checks passed`);
