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

// What crossRead gives for answers [{ host, word } | { host, failed }]: the most common answer, how many gave it, and who gave another (src/rpc.js).
import { crossRead } from '../build/tacit-v2-dapp/src/rpc.js';
const EVIL = '0x00000000000000000000000000000000000e7117';
// endpoints by name: `lies` answers every call with the attacker's contract, `down` does not answer, the rest answer as the chain is
const endpointsThat = ({ lies = [], down = [], home = G2 }) => async (url, init) => {
  const host = new URL(url).host, { params: [{ to }] } = JSON.parse(init.body);
  if (down.includes(host)) return { ok: false, status: 503, json: async () => ({}) };
  const honest = [WNS, GNS].includes(to.toLowerCase()) ? home : to.toLowerCase();
  return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: word(lies.includes(host) ? EVIL : honest) }) };
};
const three = ['https://first.example/', 'https://second.example/', 'https://third.example/'];
const servedAt = (fetchImpl, { quorum = () => 2, endpoints = () => three } = {}) => {
  const href = `https://${G2}.w4eth.io/`, u = new URL(href);
  return makeLineage({ crossRead: (urls, m, p) => crossRead(urls, m, p, { fetchImpl }), endpoints, quorum, keccak: keccak_256, location: { hostname: u.hostname, protocol: u.protocol, href } }).done;
};

test('one endpoint cannot make the page point to another one: a lone answer, or one another endpoint contradicts, shows no newer version', async () => {
  // honest: this version is the one tacit.wei names, no link
  const honest = await servedAt(endpointsThat({}));
  assert.deepEqual([honest.ok, honest.newer], [true, undefined]);
  // the first endpoint lies and the two others answer: the two are believed
  const outvoted = await servedAt(endpointsThat({ lies: ['first.example'] }));
  assert.deepEqual([outvoted.ok, outvoted.newer], [true, undefined], 'two that agree outweigh one');
  // two of four lie: no side has more, so nothing is taken
  const four = [...three, 'https://fourth.example/'];
  const split = await servedAt(endpointsThat({ lies: ['first.example', 'second.example'] }), { endpoints: () => four });
  assert.deepEqual([split.ok, split.newer], [null, undefined], 'a split is no answer: no link, and sign-in asks first');
  // the first endpoint lies and one of the others is down: 1 against 1
  const tie = await servedAt(endpointsThat({ lies: ['first.example'], down: ['second.example'] }));
  assert.deepEqual([tie.ok, tie.newer], [null, undefined]);
  // the first endpoint lies and both others are down: its word alone
  const alone = await servedAt(endpointsThat({ lies: ['first.example'], down: ['second.example', 'third.example'] }));
  assert.deepEqual([alone.ok, alone.newer], [null, undefined], 'one endpoint alone never names a newer version');
  // two honest endpoints and one down: enough
  const two = await servedAt(endpointsThat({ down: ['third.example'] }));
  assert.deepEqual([two.ok, two.newer], [true, undefined]);
  // the reader's one node, trusted alone by their own choice
  const own = await servedAt(endpointsThat({}), { quorum: () => 1, endpoints: () => ['https://mine.example/'] });
  assert.equal(own.ok, true);
});
