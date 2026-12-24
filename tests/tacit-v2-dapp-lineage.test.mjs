// The one-file dapp served from the tacit.wei lineage: which hosts it signs in on without asking, and when it points to a newer version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { makeLineage } from '../build/tacit-v2-dapp/src/lineage.js';

const G2 = '0x0000000066caa35d1719e251d36b550508b51427', G3 = '0x000000000000000000000000000000000000c0de', OTHER = '0x00000000000000000000000000000000000beef1';
const WNS = '0x0000000000696760e15f265e828db644a0c242eb', GNS = '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6';
const word = (a) => '0x' + a.slice(2).padStart(64, '0');
// a chain where tacit.wei and tacit.gwei name `home`, G2's successor is `g2tip`, and every other contract is its own tip
const chainWith = ({ home, g2tip = G2 }) => async (_urls, method, [{ to, data }]) => {
  assert.equal(method, 'eth_call');
  to = to.toLowerCase();
  if (to === WNS || to === GNS) { assert.ok(data.startsWith('0x4f896d4f')); return { result: word(home), agree: 2 }; }
  assert.equal(data, '0x52bfe789');
  return { result: word(to === G2 ? g2tip : to), agree: 2 };
};
const at = (href, chain) => { const u = new URL(href); return makeLineage({ crossRead: chain, endpoints: () => ['a', 'b'], keccak: keccak_256, location: { hostname: u.hostname, protocol: u.protocol, href } }).done; };

test('a file, localhost and the project hosts sign in without asking', async () => {
  const never = async () => { throw new Error('no read expected'); };
  for (const h of ['file:///Users/x/tacit-v2.html', 'http://127.0.0.1:8765/tacit-v2.html', 'http://localhost:3000/', 'https://tacit.finance/x']) assert.equal((await at(h, never)).ok, true, h);
  assert.equal((await at('https://tacit.wei.limo/', chainWith({ home: G3 }))).ok, true);
});

test('the version tacit.wei names: no newer link; an earlier one points to it only when tacit.wei names the tip', async () => {
  const st = await at('https://tacit.wei.limo/', chainWith({ home: G3 }));
  assert.equal(st.here, G3); assert.equal(st.newer, undefined);
  const old = await at(`https://${G2}.w4eth.io/#send`, chainWith({ home: G3, g2tip: G3 }));
  assert.equal(old.ok, true); assert.equal(old.newer, `https://${G3}.w4eth.io/#send`);
  // the lineage moved on but tacit.wei still names G2: no link
  const held = await at(`https://${G2}.w4eth.io/`, chainWith({ home: G2, g2tip: G3 }));
  assert.equal(held.newer, undefined);
});

test('another contract, or another gateway, is not signed on without asking', async () => {
  assert.equal((await at(`https://${OTHER}.w4eth.io/`, chainWith({ home: G3 }))).ok, false);
  assert.equal((await at(`https://${G3}.w3eth.io/`, chainWith({ home: G3 }))).ok, null);
  assert.equal((await at('https://evil.example/', chainWith({ home: G3 }))).ok, null);
  // endpoints that disagree leave it unknown (asked), never trusted
  const split = async () => ({ result: word(G3), agree: 1 });
  assert.equal((await at(`https://${G3}.w4eth.io/`, split)).ok, null);
});

test('a name under .wei is looked up by its namehash', async () => {
  const seen = [];
  const chain = async (u, m, [{ to, data }]) => { seen.push(data); return to.toLowerCase() === WNS ? { result: word(G3), agree: 2 } : { result: word(G3), agree: 2 }; };
  await at('https://pay.wei.limo/', chain);
  const id = (n) => { let h = new Uint8Array(32); for (const l of n.split('.').reverse()) h = keccak_256(new Uint8Array([...h, ...keccak_256(new TextEncoder().encode(l))])); return Buffer.from(h).toString('hex'); };
  assert.ok(seen.includes('0x4f896d4f' + id('pay.wei')));
  assert.ok(seen.includes('0x4f896d4f' + id('tacit.wei')));
});
