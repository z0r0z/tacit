// A link that names a token by its address (dapp/swap/card.js `lookUp`): one the page's own list holds opens as soon as the list is in, whatever the nodes do; one it does not hold is read from the chain,
// and "no token there" is said only when Ethereum says so. The function is taken out of the card's source, over a stand-in list and node.
//   node --test tests/swap-link-lookup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const card = readFileSync(process.env.CARD_JS || new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
const fn = (name) => { const i = card.search(new RegExp(`^(async )?function ${name}\\(`, 'm')); assert.ok(i >= 0, `${name} is in card.js`); return card.slice(i, card.indexOf('\n}\n', i) + 3); };
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20);

// `list`: what the long list holds; `node(address, n)`: what the chain answers the n-th time
function link(query, { list = [], node }) {
  const did = { opened: [], reads: 0 }, TL = { at: 0, rows: [] }, S = { pay: 'eth', get: 'tac', inP: false, outP: false, amt: '', custom: [], note: '' }; let clock = 0;
  const held = (a) => TL.rows.includes(a) || S.custom.some((t) => t.addr === a);
  const names = { S, TL, W: {}, lc: (x) => String(x).toLowerCase(), knows: (v) => v === 'ETH' || held(v), listedAt: (a) => (held(a) ? { addr: a } : null), loadList: async () => { await null; TL.rows = list; TL.at = 1; }, keccak_256: null, ethCall: null,
    load: (p) => { did.opened.push([p.get('from'), p.get('to')].map((v) => held(v) || v === 'ETH')); S.note = ''; }, changed: () => {}, paintQuote: () => {}, readBalances: async () => {}, paintSides: () => {}, setTimeout: (f) => { clock += 4000; setImmediate(f); }, Date: { now: () => clock },
    R: { readToken: ({ address }) => node(address, ++did.reads) } };
  const run = new Function(...Object.keys(names), `let ASKED; ${fn('tokenAt')}${fn('lookUp')}; return lookUp;`)(...Object.values(names));
  return { S, did, done: run(new URLSearchParams(query)) };
}
const soon = (p) => Promise.race([p.then(() => true), new Promise((ok) => setTimeout(() => ok(false), 500))]);
const token = (address) => ({ sym: 'X', name: 'X', dec: 18, permit: null, address });

test('a token the list holds opens with no word from a node', async () => {
  const t = link({ from: 'ETH', to: A }, { list: [A], node: () => new Promise(() => {}) });
  assert.equal(await soon(t.done), true, 'not held by a read that hangs'); assert.deepEqual(t.did.opened, [[true, true]]); assert.equal(t.S.note, ''); assert.equal(t.S.custom.length, 0);
  const down = link({ from: 'ETH', to: A }, { list: [A], node: async () => { throw new Error('Failed to fetch'); } });
  assert.equal(await soon(down.done), true); await new Promise((ok) => setTimeout(ok, 30)); assert.ok(down.did.reads <= 2, `and it is not asked for over and over (${down.did.reads})`);
});
test('one it does not hold is waited for, and both sides open at once', async () => {
  const t = link({ from: A, to: B }, { list: [A], node: async (a, n) => { if (n < 4) throw new Error('Failed to fetch'); return token(a); } });
  await t.done; assert.deepEqual(t.did.opened, [[true, true]]); assert.deepEqual(t.S.custom.map((c) => c.addr), [B]); assert.equal(t.S.note, '');
});
test('a token that is not there, and a read no node answered, are told apart', async () => {
  const none = link({ from: 'ETH', to: A }, { node: async () => null }); await none.done; assert.match(none.S.note.h, /^There is no token at the address in this link/);
  const lost = link({ from: 'ETH', to: A }, { node: async () => { throw new Error('Failed to fetch'); } }); await lost.done; assert.match(lost.S.note.h, /^The network gave no answer for the token in this link/);
});
