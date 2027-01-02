// A long first read of the chain's notes is kept as it goes: a page left half way takes up where it was, finds what it had found, and tells no balance
// from the half-read record. Against a stubbed leader (no node, no proofs).
//   node tests/chain-scan-resume.test.mjs
import assert from 'node:assert';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeChainClient, chainSeed } from '../dapp/tacit-chain-client.js';
import { makeChainWallet } from '../dapp/tacit-chain-wallet.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';

const sel = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s)).slice(0, 4)).toString('hex');
const w32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const rpcCall = async (m, [{ data }]) => {
  if (data.startsWith('0x' + sel('CHAIN()'))) return w32(7);
  if (data.startsWith('0x' + sel('TAC_ASSET()'))) return w32(9);
  return w32(0);
};
const BLOCKS = '0x00000000000000000000000000000000000b10c5';
const priv = new Uint8Array(32).fill(0x11);
const poseidon = (xs) => ({ 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 })[xs.length](xs);
const maker = makeChainWallet({ poseidon, prover: null, chain: w32(7), asset: 9n, openMany: null });
const mine = maker.keys(chainSeed(priv)), other = maker.keys(new Uint8Array(32).fill(0x22));

const TOTAL = 1400;
const hex = (b) => (typeof b === 'string' ? b : '0x' + Buffer.from(b).toString('hex'));
const filler = maker.makeNote(maker.address(other), 1n);
const rows = Array.from({ length: TOTAL }, () => filler);
rows[100] = maker.makeNote(maker.address(mine), 300n);
rows[1100] = maker.makeNote(maker.address(mine), 45n);
const page = (from, size) => {
  const part = rows.slice(from, from + size);
  return { leaves: part.map((n) => w32(n.leaf)), memos: part.map((n) => hex(n.memo)), next: from + part.length, total: TOTAL };
};
const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
// `cap`: the most rows this leader gives a page, whatever it is asked for (a leader gives 500; one that gives fewer is read to its end all the same)
const leader = ({ cutAt = Infinity, cap = 200 } = {}) => {
  const asked = [], headers = [], sizes = new Set();
  const f = async (url, o) => {
    headers.push(o.headers);
    const m = /\/notes\?from=(\d+)&limit=(\d+)$/.exec(url);
    if (m) { const from = Number(m[1]); asked.push(from); sizes.add(Number(m[2])); if (from >= cutAt) throw new Error('left the page'); return res(page(from, Math.min(cap, Number(m[2])))); }
    if (url.includes('/nullifiers?')) return res({ total: 0, nullifiers: [] });
    if (url.includes('/spent/')) throw new Error('a note asked about on its own');
    return res({ error: 'x' }, 404);
  };
  return { f, asked, headers, sizes };
};
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const client = async (fetchImpl, storage) => {
  const c = makeChainClient({ cfg: { blocks: BLOCKS, leader: 'http://x' }, rpcCall, priv, system: () => null, storage, fetchImpl, memoWorkers: null });
  await c.ready();
  return c;
};
const keys = (st, end) => [...st.m.keys()].filter((k) => k.startsWith('tacit-chain-notes-v1') && k.endsWith(':part') === end);

const st = store();
// 1. the read is cut off after five pages: what it had is kept apart, and no balance comes of it
const first = leader({ cutAt: 1000 });
const a = await client(first.f, st);
await assert.rejects(a.scan(), /left the page/);
assert.equal(keys(st, true).length, 1, 'a half-read record is kept');
const part = JSON.parse(st.getItem(keys(st, true)[0]));
assert.equal(part.next, 800, 'saved at the fourth page');
assert.deepEqual(part.found.map((n) => n.index), [100]);
assert.equal(keys(st, false).length, 0, 'no notes record yet');
assert.equal(a.balance(), 0n, 'no balance is told from a half read');
assert.ok(first.headers.every((h) => h === undefined), 'a read sends no header, so the browser does not ask leave first');
console.log('  ok   a cut read keeps its place and what it found, and tells no balance');

// 2. the next visit takes up there, and ends with both notes
const second = leader();
const b = await client(second.f, st);
assert.equal(b.balance(), 0n, 'still none before the read');
await b.scan();
assert.deepEqual(second.asked, [800, 1000, 1200], 'only what was left is asked for');
assert.equal(b.balance(), 345n, 'the note found before the cut and the one after it');
assert.equal(keys(st, true).length, 0, 'the half-read record is gone');
const kept = JSON.parse(st.getItem(keys(st, false)[0]));
assert.equal(kept.next, TOTAL);
assert.ok(kept.hist, 'read from the first note, across the two visits');
console.log('  ok   the next visit reads only the rest, and the balance is whole');

// 3. an unbroken read gives the same, from a leader that gives the 500 it is asked for: three pages, each asked for once
const full = leader({ cap: 500 }), whole = await client(full.f, store());
await whole.scan();
assert.equal(whole.balance(), 345n);
assert.deepEqual([...full.sizes], [500]);
assert.deepEqual(full.asked, [0, 500, 1000]);
console.log('  ok   the same balance as one unbroken read, in pages of 500');

// 4. a leader whose spent list cannot be read: the scan fails to be tried again, and no note's own nullifier is asked about
{
  const spentAsked = [], base = leader();
  const f = async (url, o) => {
    if (url.includes('/spent/')) { spentAsked.push(url); return res({ spent: false }); }
    if (url.includes('/nullifiers?')) return res({ error: 'busy' }, 503);
    return base.f(url, o);
  };
  const c = await client(f, store());
  await assert.rejects(c.scan(), /spent list could not be read/);
  assert.deepEqual(spentAsked, [], 'no per-note spent read');
  assert.equal(c.balance(), 0n, 'no balance told from an unchecked read');
}
console.log('  ok   an unread spent list fails the scan and asks about no note on its own');

// 5. the spent list is read beside a long read of the notes, and once more at its end for what was spent meanwhile; a short visit, one page of notes, reads it once, after them
{
  const order = [], base = leader({ cap: 500 });
  let spent = [];
  const f = async (url, o) => {
    const m = /\/nullifiers\?from=(\d+)/.exec(url);
    if (m) { order.push(`spent ${m[1]}`); return res({ total: spent.length, nullifiers: spent.slice(Number(m[1])) }); }
    const at = /\/notes\?from=(\d+)/.exec(url), r = await base.f(url, o);
    if (at) { await new Promise((ok) => setTimeout(ok, 20)); order.push(`notes ${at[1]}`); if (at[1] === '1000') spent = [w32(5), w32(6)]; }      // two spends land while the last page is on its way
    return r;
  };
  const st5 = store(), c = await client(f, st5);
  await c.scan();
  assert.ok(order.indexOf('spent 0') > order.indexOf('notes 0') && order.indexOf('spent 0') < order.indexOf('notes 1000'), `the list is read beside the notes: ${order.join(', ')}`);
  assert.deepEqual(order.slice(-1), ['spent 0'], 'and at the end, for what was added');
  assert.equal(order.filter((x) => x.startsWith('spent')).length, 2);
  order.length = 0;
  const again = await client(f, st5);
  await again.scan();
  assert.deepEqual(order.filter((x) => x.startsWith('spent')), ['spent 2'], `a short visit reads what is new of it, once: ${order.join(', ')}`);
  assert.equal(again.balance(), 345n);
}
console.log('  ok   the spent list is read beside a long read, and once on a short visit');
console.log('chain-scan-resume passed');
