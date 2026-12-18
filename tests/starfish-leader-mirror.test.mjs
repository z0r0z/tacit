// Handing spends on to other leaders' nodes (starfish-leader/mirror.mjs).
//   node tests/starfish-leader-mirror.test.mjs
import assert from 'node:assert';
import { peerOrigins, savedSpends, mirrorSpends, pullSpends } from '../starfish-leader/mirror.mjs';

assert.deepStrictEqual(peerOrigins('https://a.example.com, http://b.example.com, https://1.2.3.4, https://u:p@c.example.com, https://a.example.com/x, junk'), ['https://a.example.com']);
assert.deepStrictEqual(peerOrigins(undefined), []);

const ann = { scheme: 1, ephemeralPublicKey: '02aa', viewTag: '00' };
const file = JSON.stringify(['0xAA11', { payload: 'bb22', announce: ann }, { payload: 'not hex' }, 7, 'zz', { payload: 'cc33' }]);
assert.deepStrictEqual(savedSpends(file), [{ payload: '0xAA11' }, { payload: 'bb22', announce: ann }, { payload: 'cc33' }], 'the forms the node keeps, and nothing else');
assert.deepStrictEqual(savedSpends('not json'), []);
assert.deepStrictEqual(savedSpends('{}'), []);

{
  const sent = [], seen = new Set();
  const post = async (peer, spend) => { sent.push([peer, spend.payload]); if (peer === 'https://down.example.com') throw new Error('down'); };
  const peers = ['https://p1.example.com', 'https://down.example.com'];
  assert.strictEqual(await mirrorSpends({ text: file, peers, seen, post }), 3, 'three new spends');
  assert.strictEqual(sent.length, 6, 'each to each peer, a peer that is down changes nothing');
  assert.strictEqual(await mirrorSpends({ text: file, peers, seen, post }), 0, 'handed on once');
  assert.strictEqual(sent.length, 6);
  // a spend leaves the file (a block took it): forgotten, so it would go again only if it came back
  assert.strictEqual(await mirrorSpends({ text: JSON.stringify(['cc33']), peers, seen, post }), 0);
  assert.deepStrictEqual([...seen], ['cc33']);
  assert.strictEqual(await mirrorSpends({ text: JSON.stringify(['cc33', 'dd44']), peers, seen, post }), 1, 'only the new one');
  // the same bytes in another case or with 0x are the same spend
  assert.strictEqual(await mirrorSpends({ text: JSON.stringify(['0xCC33', 'DD44']), peers, seen, post }), 0);
}
{
  const sent = [];
  const rows = Array.from({ length: 120 }, (_, i) => i.toString(16).padStart(4, '0'));
  const seen = new Set();
  const post = async (_p, s) => { sent.push(s.payload); };
  assert.strictEqual(await mirrorSpends({ text: JSON.stringify(rows), peers: ['https://p.example.com'], seen, post, perPass: 50 }), 50, 'a pass sends at most perPass');
  assert.strictEqual(await mirrorSpends({ text: JSON.stringify(rows), peers: ['https://p.example.com'], seen, post, perPass: 50 }), 50);
  assert.strictEqual(await mirrorSpends({ text: JSON.stringify(rows), peers: ['https://p.example.com'], seen, post, perPass: 50 }), 20);
}
{
  const got = [], seen = new Set();
  const post = async (s) => { got.push(s.payload); if (s.payload === 'aa11') throw new Error('refused'); };
  const answer = { spends: [{ payload: 'aa11' }, { payload: 'bb22', announce: ann }, { payload: 'zz' }] };
  assert.strictEqual(await pullSpends({ spends: answer, seen, post }), 2, 'two valid spends, one refused by the own node: no news');
  assert.deepStrictEqual(got, ['aa11', 'bb22']);
  assert.strictEqual(await pullSpends({ spends: answer, seen, post }), 0, 'taken once');
  assert.strictEqual(await pullSpends({ spends: { spends: [{ payload: 'bb22' }] }, seen, post }), 0);
  assert.deepStrictEqual([...seen], ['bb22'], 'what the other node let go is forgotten');
  assert.strictEqual(await pullSpends({ spends: null, seen, post }), 0, 'an answer that is not a list');
  assert.strictEqual(await pullSpends({ spends: { error: 'x' }, seen, post }), 0);
}
console.log('starfish leader mirror: all passed');
