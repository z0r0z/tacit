// The settlement asked for the whole reward tree on every turn of the loop, to compare its root with the published one: 5 s for the first season's
// 5,976 accounts in which the service answered nothing, though the amounts change once a day. The tree is now built only when the ledger's amounts
// differ from the ones it was last built from (src/lib/points-tree-memo.js). This checks that the tree handed to the settlement is the one the
// builder gives for those amounts, every time, and that it is built once for amounts that do not change.
//   node worker-relay/tests/points-tree-memo.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build, rewardEntries, verifyFile } from '../src/lib/points-merkle.js';
import { makeTreeMemo, rewardsDigest } from '../src/lib/points-tree-memo.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`ok - ${m}`); };
const addr = (i) => `0x${(BigInt(i) * 0x9e3779b97f4a7c15n + 0xabcdefn).toString(16).padStart(40, '0').slice(-40)}`;
const ledger = (count, bump = () => 0n) => Array.from({ length: count }, (_, i) => ({ address: addr(i + 1), cumulativeWei: String(10n ** 18n * BigInt(i + 1) + bump(i)) }));
const buildTree = (rewards) => build(rewardEntries(rewards));           // what buildRewardTree in points-indexer.js is

{
  let builds = 0;
  const memo = makeTreeMemo({ build: (r) => { builds += 1; return buildTree(r); } });
  const day1 = ledger(300);
  const a = memo.of(day1);
  assert.equal(builds, 1);
  assert.equal(a.root, buildTree(day1).root, 'the root is the builder\'s');
  assert.deepEqual(a.tree(), buildTree(day1), 'and so is the whole tree, proofs and all');
  assert.equal(builds, 1, 'the tree asked for is the one already built');

  for (let turn = 0; turn < 50; turn++) {
    const again = memo.of(ledger(300));                                   // the same amounts, read again from the store: new rows, new array
    assert.equal(again.root, a.root);
    assert.equal(again.tree(), a.tree(), 'the very same tree');
  }
  assert.equal(builds, 1, 'fifty turns of the loop on the same amounts build nothing');
  ok('amounts that have not changed give the same root and the same tree without building it again');

  const day2 = ledger(300, (i) => (i === 17 ? 5n : 0n));               // one account earned 5 wei more
  const b = memo.of(day2);
  assert.equal(builds, 2);
  assert.notEqual(b.root, a.root);
  assert.equal(b.root, buildTree(day2).root);
  assert.deepEqual(b.tree(), buildTree(day2));
  const day3 = [...day2, { address: addr(1000), cumulativeWei: '1' }];  // a new account
  assert.equal(memo.of(day3).root, buildTree(day3).root);
  assert.equal(builds, 3);
  assert.equal(memo.of(day2).root, buildTree(day2).root, 'amounts seen before the last ones are built again, not remembered');
  assert.equal(builds, 4);
  ok('any change to an amount or to the accounts builds the tree again, and it is the builder\'s tree for the new amounts');

  // every single-row change among a small ledger gives a different digest
  const small = ledger(12);
  const seen = new Set([rewardsDigest(small)]);
  for (let i = 0; i < small.length; i++) {
    for (const change of [{ cumulativeWei: String(BigInt(small[i].cumulativeWei) + 1n) }, { address: addr(500 + i) }]) {
      const d = rewardsDigest(small.map((r, j) => (j === i ? { ...r, ...change } : r)));
      assert.ok(!seen.has(d), `row ${i} changed gives its own digest`);
      seen.add(d);
    }
    seen.add(rewardsDigest(small.filter((_, j) => j !== i)));
  }
  assert.equal(seen.size, 1 + small.length * 3);
  assert.notEqual(rewardsDigest([{ address: 'ab', cumulativeWei: '1' }, { address: 'c', cumulativeWei: '2' }]), rewardsDigest([{ address: 'ab', cumulativeWei: '12' }, { address: 'c', cumulativeWei: '' }]), 'rows cannot run into one another');
  assert.equal(rewardsDigest(ledger(12)), rewardsDigest(small), 'the same rows, the same digest');
  ok('the digest is of every address and amount: no change to a row keeps it');
}

{
  // let go once its root is the published one, the tree is built again only if it is asked for
  let builds = 0;
  const memo = makeTreeMemo({ build: (r) => { builds += 1; return buildTree(r); } });
  const rows = ledger(200);
  const first = memo.of(rows).tree();
  memo.release();
  for (let turn = 0; turn < 20; turn++) { assert.equal(memo.of(ledger(200)).root, first.root); memo.release(); }
  assert.equal(builds, 1, 'the root alone is kept and compared: nothing is built');
  const back = memo.of(ledger(200)).tree();
  assert.equal(builds, 2);
  assert.deepEqual(back, first, 'asked for after it was let go, the tree is built again and is the same');
  assert.equal(verifyFile(back).ok, true, 'and every proof in it checks against its root');
  assert.throws(() => verifyFile({ ...back, root: first.root.replace(/.$/, (c) => (c === '0' ? '1' : '0')) }), /proof does not verify/, 'which a tree with another root does not');
  assert.equal(memo.of(ledger(200)).tree(), back);
  assert.equal(builds, 2);
  ok('a tree let go is kept as its root, and built again the same when it is needed');
}

{
  // a build that throws keeps nothing
  let builds = 0;
  const memo = makeTreeMemo({ build: (r) => { builds += 1; return buildTree(r); } });
  const good = ledger(20), bad = [...good, { address: '0x1234', cumulativeWei: '5' }];
  const root = memo.of(good).root;
  assert.throws(() => memo.of(bad), /not an address/);
  assert.throws(() => memo.of(bad), /not an address/, 'and throws again the next turn, as it did');
  assert.equal(builds, 3);
  assert.equal(memo.of(good).root, root);
  assert.equal(builds, 3, 'the tree built before it is still the one for its amounts');
  // a tree asked for after the amounts moved on is this caller's own
  const held = memo.of(good);
  const moved = ledger(20, () => 7n);
  memo.of(moved);
  assert.equal(held.tree().root, root, 'a caller holding the earlier amounts is given their tree, not the newer one');
  assert.equal(memo.of(moved).tree().root, buildTree(moved).root);
  // a builder that gives another root for the same amounts is refused
  let flip = 0;
  const odd = makeTreeMemo({ build: (r) => ({ ...buildTree(r), root: `0x${String(flip++).padStart(64, '0')}` }) });
  const o = odd.of(good); odd.release();
  assert.throws(() => o.tree(), /built again has root/);
  ok('a build that throws keeps nothing, and a tree is never handed out for amounts it was not built from');
}

{
  const src = readFileSync(new URL('../src/points-indexer.js', import.meta.url), 'utf8');
  assert.match(src, /const rewardTree = makeTreeMemo\(\{ build: \(rewards\) => buildRewardTree\(rewards\) \}\);/);
  const settle = src.slice(src.indexOf('const rewards = store.allRewards();\n  if (!rewards.length) return;'), src.indexOf("functionName: 'updateRoot'"));
  assert.match(settle, /const pending = rewardTree\.of\(rewards\);\n  if \(pending\.root === state\.publishedRoot\) \{ rewardTree\.release\(\); return; \}/, 'the settlement compares the remembered root');
  assert.match(settle, /if \(!mayPublishRoot\([^\n]+\)\) return;\n  const tree = pending\.tree\(\);/, 'and takes the tree only when a root may be published');
  assert.doesNotMatch(settle, /buildRewardTree\(/, 'it does not build the tree itself');
  assert.equal(src.match(/buildRewardTree\(/g).length, 2, 'the builder is called from the memo alone');
  ok('the settlement takes its tree from the memo');
}

// what a turn of the loop cost, and costs
{
  const rows = ledger(2000);
  let t = performance.now();
  buildTree(rows);
  const before = performance.now() - t;
  const memo = makeTreeMemo({ build: buildTree });
  memo.of(rows);
  t = performance.now();
  for (let i = 0; i < 10; i++) memo.of(rows);
  const after = (performance.now() - t) / 10;
  assert.ok(after < before / 20, `a turn on unchanged amounts (${after.toFixed(2)} ms) is a small part of a build (${before.toFixed(0)} ms)`);
  ok(`2,000 accounts: a build is ${before.toFixed(0)} ms, a turn on unchanged amounts ${after.toFixed(2)} ms`);
}

console.log(`\n${n} points-tree-memo checks passed`);
