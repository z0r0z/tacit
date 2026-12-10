// The block the leader has proven and not landed (starfish-leader/held-store.mjs), kept on disk so that a restart does not lose its proving
// (A-7): what it writes, what it loads back, and what it refuses to load.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heldStore, heldToJson, heldFromJson } from '../starfish-leader/held-store.mjs';

const dirs = [];
const fresh = () => { const d = mkdtempSync(join(tmpdir(), 'held-store-')); dirs.push(d); return d; };
const PV = '0x' + 'ab'.repeat(40);
const calls = [{ data: '0xdeadbeef' }, { step: 0, chunk: '0x' + 'c0'.repeat(50) }, { step: 1, chunk: '0x' + 'c1'.repeat(50) }];
const outs = []; outs[0] = Uint8Array.of(1, 2, 3); outs[2] = Uint8Array.of(9);            // a call not run (1) stays a hole
const held = () => ({
  height: 7, pv: PV, built: { publicValues: PV, lists: { deposits: '0x' + '11'.repeat(8), exits: '0x' }, includes: [{ id: 'a' }, { id: 'b' }], input: 'not kept' },
  proofs: ['0x' + '22'.repeat(64), '0x' + '33'.repeat(32)], passedOver: ['0xaabb', '0xccdd'], now: 1_700_000_000, calls, progress: { outs, mined: 2 }, failed: 4,
});
const text = (h) => JSON.stringify(heldToJson(h));
const without = (mod) => { const j = JSON.parse(text(held())); mod(j); return JSON.stringify(j); };

try {
  // 1: what is kept comes back, with the call outputs as bytes and a call not run still absent; the input is not kept; the failures start again
  {
    const back = heldFromJson(text(held()));
    assert.equal(back.height, 7); assert.equal(back.pv, PV);
    assert.deepEqual(back.built, { publicValues: PV, lists: held().built.lists, includes: held().built.includes }, '1: the block\'s lists and includes');
    assert.deepEqual(back.proofs, held().proofs); assert.deepEqual(back.passedOver, ['0xaabb', '0xccdd']); assert.equal(back.now, 1_700_000_000);
    assert.deepEqual(back.calls, calls);
    assert.equal(back.progress.mined, 2);
    assert.deepEqual([...back.progress.outs[0]], [1, 2, 3]); assert.deepEqual([...back.progress.outs[2]], [9]);
    assert.ok(back.progress.outs[0] instanceof Uint8Array, '1: an output must be bytes (a streaming step is built from it)');
    assert.equal(back.progress.outs[1], undefined, '1: a call not run must stay absent');
    assert.equal(back.failed, 0, '1: a restart gives the block its tries again');
    assert.ok(!('input' in back.built), '1: the prover\'s input is kept');
  }

  // 2: no calls (a hash leg landed some other way): the block loads with none and nothing mined
  {
    const h = held(); h.calls = null; h.progress = { outs: [], mined: 0 };
    const back = heldFromJson(text(h));
    assert.equal(back.calls, null); assert.equal(back.progress.mined, 0);
  }

  // 3: the store: written, read, replaced as the settlement moves, cleared
  {
    const d = fresh(), s = heldStore(d);
    assert.equal(s.load(), null, '3: nothing kept must load as null');
    s.save(held());
    assert.equal(s.load().progress.mined, 2);
    const h = held(); h.progress.mined = 3; h.progress.outs[1] = Uint8Array.of(5); s.save(h);
    const back = s.load();
    assert.equal(back.progress.mined, 3, '3: the settlement\'s progress was not replaced'); assert.deepEqual([...back.progress.outs[1]], [5]);
    assert.ok(!existsSync(join(d, 'held.json.tmp')), '3: a temporary file was left');
    s.clear();
    assert.ok(!existsSync(join(d, 'held.json')) && s.load() === null, '3: clear left the block');
    s.clear();   // clearing nothing is no error
  }

  // 4: what is not a block this leader could land loads as nothing (it is rebuilt instead)
  {
    const bad = {
      'a torn file': text(held()).slice(0, 90),
      'another version': without((j) => { j.v = 2; }),
      'no height': without((j) => { delete j.height; }),
      'a height of zero': without((j) => { j.height = 0; }),
      'public values that are not hex': without((j) => { j.pv = 'not hex'; }),
      'one proof': without((j) => { j.proofs = [j.proofs[0]]; }),
      'a proof that is not hex': without((j) => { j.proofs[1] = 'zz'; }),
      'passed over entries that are not strings': without((j) => { j.passedOver = [1]; }),
      'no lists': without((j) => { delete j.lists; }),
      'includes that are not a list': without((j) => { j.includes = 'x'; }),
      'a call that is none of the three': without((j) => { j.calls = [{ nope: 1 }]; }),
      'more mined than there are calls': without((j) => { j.progress.mined = 9; }),
      'a negative mined count': without((j) => { j.progress.mined = -1; }),
      'an output that is not hex': without((j) => { j.progress.outs[0] = 'x'; }),
      'a time that is no number': without((j) => { j.now = 'soon'; }),
      'not an object': 'null',
      'an empty file': '',
    };
    for (const [why, t] of Object.entries(bad)) assert.equal(heldFromJson(t), null, `4: ${why} must load as null`);
    const d = fresh(); writeFileSync(join(d, 'held.json'), '{"v":1,');
    assert.equal(heldStore(d).load(), null, '4: a torn file on disk must load as null');
  }

  console.log('starfish leader held store: ok');
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
