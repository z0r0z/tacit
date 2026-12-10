// What the leader keeps of the chain it follows (starfish-leader/follow-store.mjs): each forced payload is written once, to a file of its own,
// and a pass writes only what is new. Before, every pass rewrote every payload into one file: seconds at 500 maximum-size entries, and a
// failure ("Invalid string length") past about 2,000.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followStore } from '../starfish-leader/follow-store.mjs';

const MAX_PAYLOAD_HEX = 126_976 * 2;               // a maximum-size forced entry, as the leader holds it (hex)
const dirs = [];
const fresh = () => { const d = mkdtempSync(join(tmpdir(), 'follow-store-')); dirs.push(d); return d; };
const big = (n) => String(n % 10).repeat(MAX_PAYLOAD_HEX);
const state = (forced, extra = {}) => ({ syncedTo: 100, height: 3, forced: new Map(forced), deposits: new Map([['d1', 1]]), young: new Map([['r:0xabc', 99]]), ...extra });
const OLD = 1_000_000;                               // an mtime far in the past: a file written since reads newer
const aged = (dir) => { for (const n of readdirSync(join(dir, 'forced'))) utimesSync(join(dir, 'forced', n), 1000, 1000); };
const untouched = (dir, n) => statSync(join(dir, 'forced', String(n))).mtimeMs === OLD;

try {
  // 1: payloads go to their own files, and the index holds none of them
  {
    const d = fresh(), s = followStore(d);
    const forced = [[4, { payload: big(4), by: '0xaa' }], [5, { payload: big(5), by: '0xbb' }], [6, { payload: big(6), by: '0xcc' }]];
    s.save(state(forced));
    assert.deepEqual(readdirSync(join(d, 'forced')).sort(), ['4', '5', '6'], '1: a payload file per queue index');
    assert.equal(readFileSync(join(d, 'forced', '5'), 'utf8'), big(5), '1: the file holds the payload');
    assert.ok(statSync(join(d, 'follow.json')).size < 2000, '1: the index file holds no payloads');
    const back = s.load();
    assert.deepEqual(back.forced, forced, '1: load puts every payload back, with who posted it');
    assert.equal(back.syncedTo, 100); assert.equal(back.height, 3);
    assert.deepEqual(back.deposits, [['d1', 1]]); assert.deepEqual(back.young, [['r:0xabc', 99]]);
  }

  // 2: the next pass writes only the new entry (the core of the fix), and an entry the chain has passed loses its file
  {
    const d = fresh(), s = followStore(d);
    const a = { payload: big(1), by: '0xaa' }, b = { payload: big(2), by: '0xbb' };
    s.save(state([[0, a], [1, b]])); aged(d);
    utimesSync(join(d, 'follow.json'), 1000, 1000);
    const c = { payload: big(3), by: '0xcc' };
    s.save(state([[0, a], [1, b], [2, c]]));
    assert.ok(untouched(d, 0) && untouched(d, 1), '2: a payload already on disk was written again');
    assert.equal(readFileSync(join(d, 'forced', '2'), 'utf8'), big(3), '2: the new payload was not written');
    s.save(state([[1, b], [2, c]]));
    assert.ok(!existsSync(join(d, 'forced', '0')), '2: a passed entry kept its file');
    assert.ok(existsSync(join(d, 'forced', '1')) && existsSync(join(d, 'forced', '2')), '2: a waiting entry lost its file');
    assert.ok(untouched(d, 1), '2: removing one entry rewrote another');
  }

  // 3: a leader that restarts (a new store over the same directory) reads what it kept and does not write it again
  {
    const d = fresh();
    const a = { payload: big(1), by: '0xaa' }, b = { payload: big(2), by: '0xbb' };
    followStore(d).save(state([[7, a], [8, b]])); aged(d);
    const s2 = followStore(d), f = s2.load();
    assert.deepEqual(f.forced.map(([i]) => i), [7, 8], '3: the restarted leader lost entries');
    // the leader builds its own strings from the chain, equal in value to the ones on disk
    s2.save(state(f.forced.map(([i, e]) => [i, { payload: e.payload.slice(), by: e.by }])));
    assert.ok(untouched(d, 7) && untouched(d, 8), '3: a restart wrote every payload again');
  }

  // 4: an index written before payloads had their own files (payloads inline) still loads, and the next save writes it the new way
  {
    const d = fresh();
    writeFileSync(join(d, 'follow.json'), JSON.stringify({ syncedTo: 50, height: 1, forced: [[2, { payload: 'abcd', by: '0x01' }]], deposits: [], young: [] }));
    const s = followStore(d), f = s.load();
    assert.deepEqual(f.forced, [[2, { payload: 'abcd', by: '0x01' }]], '4: the first format does not load');
    s.save(state([[2, { payload: 'abcd', by: '0x01' }]]));
    assert.equal(readFileSync(join(d, 'forced', '2'), 'utf8'), 'abcd', '4: the payload was not moved to its own file');
    assert.deepEqual(followStore(d).load().forced, [[2, { payload: 'abcd', by: '0x01' }]], '4: the new format does not load back');
    assert.ok(!('payload' in JSON.parse(readFileSync(join(d, 'follow.json'), 'utf8')).forced[0][1]), '4: the index still holds the payload');
  }

  // 5: a payload file that is missing, or an index that is not there or is torn, loads as nothing (the leader reads the logs instead)
  {
    const d = fresh(), s = followStore(d);
    assert.equal(s.load(), null, '5: no index must load as null');
    s.save(state([[0, { payload: 'aa', by: '0x01' }], [1, { payload: 'bb', by: '0x02' }]]));
    rmSync(join(d, 'forced', '1'));
    assert.equal(followStore(d).load(), null, '5: an index whose payload file is gone must load as null');
    writeFileSync(join(d, 'follow.json'), '{"syncedTo":1,"forced":[[0,{"by":');
    assert.equal(followStore(d).load(), null, '5: a torn index must load as null');
  }

  // 6: a different payload at an index that was written (the chain reorganised) replaces the file
  {
    const d = fresh(), s = followStore(d);
    s.save(state([[3, { payload: 'first', by: '0x01' }]]));
    s.save(state([[3, { payload: 'second', by: '0x02' }]]));
    assert.equal(readFileSync(join(d, 'forced', '3'), 'utf8'), 'second', '6: a changed payload kept its old file');
    assert.equal(followStore(d).load().forced[0][1].by, '0x02');
  }

  // 7: files a crash left (a half-written payload, a payload the index never listed) are cleared by the first save
  {
    const d = fresh();
    mkdirSync(join(d, 'forced'), { recursive: true });
    writeFileSync(join(d, 'forced', '9'), 'orphan'); writeFileSync(join(d, 'forced', '0.tmp'), 'half');
    followStore(d).save(state([[0, { payload: 'aa', by: '0x01' }]]));
    assert.deepEqual(readdirSync(join(d, 'forced')), ['0'], '7: leftover files stayed');
  }

  // 8: the size that failed before: thousands of waiting entries cost an index of a few bytes each, and a pass that adds one writes one payload
  {
    const d = fresh(), s = followStore(d);
    const forced = []; for (let i = 0; i < 2500; i++) forced.push([i, { payload: i < 6 ? big(i) : 'ab'.repeat(32), by: '0x' + 'ee'.repeat(20) }]);
    s.save(state(forced)); aged(d);
    const indexBytes = statSync(join(d, 'follow.json')).size;
    assert.ok(indexBytes < 300_000, `8: the index of 2,500 entries is ${indexBytes} bytes: it still carries payloads`);
    forced.push([2500, { payload: big(9), by: '0x' + 'ee'.repeat(20) }]);
    s.save(state(forced));
    assert.ok(untouched(d, 0) && untouched(d, 5) && untouched(d, 1000), '8: a pass with one new entry wrote old payloads');
    assert.equal(statSync(join(d, 'forced', '2500')).size, MAX_PAYLOAD_HEX, '8: the new entry was not written whole');
  }

  console.log('starfish leader follow store: ok');
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
