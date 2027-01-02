// A worker asked two things at once (dapp/worker-start.js askWorker), and the bytes the memo scan works on (dapp/confidential-memo-probe.js).
//   node --test tests/scan-workers-two.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp, sha256, keccak_256 as keccak256 } from '../dapp/vendor/tacit-deps.min.js';
import { askWorker } from '../dapp/worker-start.js';
import { makeMemoWorkers } from '../dapp/confidential-memo-workers.js';
import { makeMemoProbe, bytesToHex, hexToBytes } from '../dapp/confidential-memo-probe.js';
import { makeConfidentialMemo } from '../dapp/confidential-memo.js';

const later = (ms) => new Promise((r) => setTimeout(r, ms));
const worker = (said) => { const w = { got: [], ended: 0, postMessage(m) { w.got.push(m); said?.(w, m); }, terminate() { w.ended++; } }; return w; };

test('two things asked of a worker are answered each with its own, in whatever order they come', async () => {
  const w = worker();
  const one = askWorker(w, { id: 1 }, 5000), two = askWorker(w, { id: 2 }, 5000);
  assert.deepEqual(w.got.map((m) => m.id), [1, 2], 'the second is with the worker while it is at the first');
  w.onmessage({ data: { id: 2, said: 'b' } });
  w.onmessage({ data: { id: 9, said: 'nobody asked' } });
  w.onmessage({ data: null });
  w.onmessage({ data: { id: 1, said: 'a' } });
  assert.deepEqual([(await one).said, (await two).said], ['a', 'b']);
  assert.equal(w.bad, undefined);
});

test('a worker that fails ends all it owes; one that says nothing in time, or takes no message, is bad', async () => {
  const w = worker(), both = [askWorker(w, { id: 1 }, 5000), askWorker(w, { id: 2 }, 5000)];
  w.onerror(new Error('boom'));
  assert.deepEqual(await Promise.all(both), [null, null]);
  assert.equal(w.bad, true);
  const mute = worker();
  assert.equal(await askWorker(mute, { id: 1 }, 20), null);
  assert.equal(mute.bad, true);
  mute.onmessage({ data: { id: 1, said: 'late' } });                 // an answer after that is nobody's
  const gone = worker(() => { throw new Error('ended'); });
  assert.equal(await askWorker(gone, { id: 1 }, 5000), null);
  assert.equal(gone.bad, true);
});

test('a pool keeps two chunks with each worker, answers in order, and loses only the chunks of a worker that fails', async () => {
  const most = new Map(), made = [];
  const pool = (failing) => makeMemoWorkers({
    available: () => true, count: () => 2, chunk: 10, minMemos: 8, chunkMs: 5000, idleMs: 20,
    make: () => {
      const n = made.length, w = worker((me, m) => {
        most.set(n, Math.max(most.get(n) || 0, me.got.length - (me.done || 0)));
        later(3).then(() => { if (me.ended) return; if (failing === n && me.got.length > 2) return me.onerror(new Error('boom')); me.done = (me.done || 0) + 1; me.onmessage({ data: { id: m.id, said: Int8Array.from(m.memos, (x) => x % 2) } }); });
      });
      made.push(w);
      return w;
    },
  });
  const memos = Array.from({ length: 95 }, (_, i) => i);
  assert.deepEqual([...await pool(-1)('k', memos)], memos.map((x) => x % 2));
  assert.deepEqual([...most.values()], [2, 2]);
  made.length = 0;
  const said = [...await pool(1)('k', memos)];
  assert.ok(said.every((x, i) => x === -1 || x === i % 2), 'what it says is right');
  assert.ok(said.filter((x) => x === -1).length <= 20, 'two chunks at most are left to the page');
});

// The helpers as they were: what is read of a string that is not hex throughout has to stay the same, since a malformed memo is refused by its length.
const was = {
  bytesToHex: (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''),
  hexToBytes: (h) => Uint8Array.from((String(h).replace(/^0x/, '').match(/../g) || []).map((x) => parseInt(x, 16))),
};
test('hex to bytes and back, as before for every string', () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const bits = '0123456789abcdefABCDEF', odd = bits + 'xXgz \n+-.\u00e9\u{1F4A7}';
  const cases = ['', '0x', '0X12', '0x0x12', 'abc', '0xabc', ' 12', '1 2', '+1-1', '0x1g', '\n12', '12\n', null, undefined, 12, 0xffn, {}, 'é1', '💧💧'];
  for (let i = 0; i < 4000; i++) { const from = i % 3 ? bits : odd; cases.push((i % 2 ? '0x' : '') + Array.from({ length: rand(40) }, () => [...from][rand([...from].length)]).join('')); }
  for (const c of cases) assert.deepEqual(hexToBytes(c), was.hexToBytes(c), JSON.stringify(String(c)));
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.equal(bytesToHex(all), was.bytesToHex(all));
  assert.deepEqual(hexToBytes(bytesToHex(all)), all);
  assert.deepEqual(hexToBytes(bytesToHex(all).toUpperCase()), all);
  assert.equal(bytesToHex([]), '');
});

test('many memos tried together say what each says on its own, whatever form they are given in', () => {
  const probe = makeMemoProbe({ secp, sha256, keccak256 }), memo = makeConfidentialMemo({ secp, sha256, keccak256 });
  const me = 0x1234567n, other = 0x7654321n, pub = (k) => '0x' + bytesToHex(secp.getPublicKey(k.toString(16).padStart(64, '0'), true));
  const nk = '0x' + '42'.repeat(32), owner = '0x' + bytesToHex(keccak256(Uint8Array.from([...hexToBytes(nk), ...new TextEncoder().encode('tacit-native-owner-v1')])));
  const seal = (to, over = {}) => memo.sealMemo(pub(to), { value: 5n, blinding: '0x' + '01'.repeat(32), secret: nk, asset: '0x' + '0a'.repeat(32), owner, ...over }, () => 0x1357n);
  const objects = [seal(me), seal(other), seal(me, { owner: '0x' + '13'.repeat(32) }), seal(me, { owner: '0x' + '00'.repeat(32) })];
  const wire = (m) => m.ephemeralPub + m.ciphertext.slice(2);
  const memos = [...objects, ...objects.map(wire), wire(objects[0]).toUpperCase().replace('0X', '0x'), wire(objects[0]).slice(2), wire(objects[0]).slice(0, -2), wire(objects[0]) + '00', wire(objects[0]).replace(/^0x0[23]/, '0x05'), '0x', '', null, undefined, 7, {}, { ephemeralPub: 'x' }];
  const each = memos.map((m) => probe.maybeMine(me, m));
  assert.deepEqual(each.slice(0, 10), [true, false, false, true, true, false, false, true, true, true]);
  assert.ok(each.slice(10).every((x) => x === false));
  assert.deepEqual(probe.maybeMany(me, memos), each);
  const shared = { shared: (scan, keys) => keys.map((k, i) => (i % 2 && k && k.length === 33 ? (() => { try { return secp.ProjectivePoint.fromHex(k).multiply(scan).toRawBytes(true); } catch { return null; } })() : null)) };
  assert.deepEqual(probe.maybeMany(me, memos, shared), each, 'with the points worked out elsewhere for some of them');
  const open = probe.unseal(me, memos[4]);
  assert.deepEqual([open.value, open.secret, open.owner, open.asset, open.blinding], [5n, nk, owner, '0x' + '0a'.repeat(32), '0x' + '01'.repeat(32)]);
});
