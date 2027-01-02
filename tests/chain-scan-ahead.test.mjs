// A first read of the Tacit chain is thirty pages of notes and nine of the spent list. They are asked for side by side, and the next as one lands, whatever the page is busy with; and what is
// found is what reading them one after another finds. Against a stubbed leader and a stubbed memo opener (no node, no proofs).
//   node --test tests/chain-scan-ahead.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeChainClient, chainSeed, KNOWN_CHAINS } from '../dapp/tacit-chain-client.js';
import { makeChainWallet, worthOf } from '../dapp/tacit-chain-wallet.js';
import { keepRoot, rootSeed } from '../dapp/tacit-chain-lane.js';
import { TACIT_CHAIN } from '../dapp/tacit-chain-config.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';

const poseidon = (xs) => ({ 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 })[xs.length](xs);
const w32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const sel = (s) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(s)).slice(0, 4)).toString('hex');
const pause = (ms = 0) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, f, ms = 4000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) assert.fail(`not in time: ${what}`); await pause(2); } };
const gate = () => { let open; const p = new Promise((ok) => { open = ok; }); return { p, open }; };

const priv = new Uint8Array(32).fill(0x11), root = new Uint8Array(32).fill(0x77);
const books = new Map();      // what each memo made here opens to, and for whom
const opener = async (memos, secret) => memos.map((m) => { const b = books.get(hex(m.slice(0, 24))); return b && b.scan === secret.scan ? { value: b.value, s: b.s } : null; });
const wallet = (openMany = opener) => makeChainWallet({ poseidon, prover: null, chain: w32(7), asset: 9n, openMany });
const maker = wallet();
const noteTo = (k, value) => { const n = maker.makeNote(maker.address(k), value); books.set(hex(n.memo.slice(0, 24)), { scan: k.memo.secret.scan, value, s: n.s }); return n; };
const before = maker.keys(chainSeed(priv)), after = maker.keys(rootSeed(root)), other = maker.keys(new Uint8Array(32).fill(0x22));
const fill = hex(noteTo(other, 1n).memo);

// A chain of `total` notes with `own` ([index, keys, value]) among them, served `size` a page.
const chainOf = ({ total, own = [], size = 500, spent = [] }) => {
  const notes = new Map(own.map(([i, k, v]) => [i, noteTo(k, v)]));
  const at = { notes: [], spent: [], flight: 0, most: 0, flightSpent: 0, mostSpent: 0 };
  const page = (from, limit) => {
    const n = Math.max(0, Math.min(size, limit, total - from)), idx = Array.from({ length: n }, (_, i) => from + i);
    return { ok: true, leaves: idx.map((i) => w32(notes.get(i)?.leaf ?? BigInt(i) + 1n)), memos: idx.map((i) => (notes.has(i) ? hex(notes.get(i).memo) : fill)), next: from + n, total };
  };
  const list = spent.slice(), listPage = (from, limit) => ({ ok: true, total: list.length, nullifiers: list.slice(from, from + limit) });
  return { at, page, list, listPage, state: async () => ({ leaves: total }) };
};
// … as a leader: `wait` holds a page of notes back, `fault` may answer in its place
const leaderOf = (c, { wait = null, fault = null, faultSpent = null, spentSize = 1000, waitSpent = null } = {}) => ({
  state: c.state,
  notes: async (from, limit) => {
    c.at.notes.push(from); c.at.most = Math.max(c.at.most, ++c.at.flight);
    try { if (wait) await wait(from); const f = fault?.(from, c.at.notes.filter((x) => x === from).length); if (f) return f; return c.page(from, limit); } finally { c.at.flight--; }
  },
  nullifiers: async (from, limit) => {
    c.at.spent.push(from); c.at.mostSpent = Math.max(c.at.mostSpent, ++c.at.flightSpent);
    try { await (waitSpent ? waitSpent(from) : pause(1)); const f = faultSpent?.(from, c.at.spent.filter((x) => x === from).length); if (f) return f; return c.listPage(from, Math.min(limit, spentSize)); } finally { c.at.flightSpent--; }
  },
});
const pagesOf = (total, size) => Array.from({ length: Math.ceil(total / size) }, (_, i) => i * size);

test('pages are asked for as others land, not as they are opened: six on their way, twelve in hand at the most, each once', async () => {
  const c = chainOf({ total: 15000, own: [[3, before, 40n], [7777, before, 5n], [14999, before, 2n]] });
  const held = new Map(), ready = gate();
  const wait = (from) => { if (held === null) return null; const g = gate(); held.set(from, g); return g.p; };
  const run = wallet(async (m, s) => { await ready.p; return opener(m, s); }).scan(before, leaderOf(c, { wait }));      // (the workers are still starting)
  await until('the first page', () => held.has(0));
  await pause(5);
  assert.deepEqual(c.at.notes, [0], 'nothing ahead until the first page says how long the list is');
  held.get(0).open();
  await until('six more', () => c.at.notes.length === 7);
  await pause(5);
  assert.deepEqual(c.at.notes, [0, 500, 1000, 1500, 2000, 2500, 3000]);
  for (let i = 1; i <= 5; i++) { held.get(i * 500).open(); await until(`one more as page ${i} lands`, () => c.at.notes.length === 7 + i); }
  for (let i = 6; i < 12; i++) held.get(i * 500).open();
  await pause(20);
  assert.equal(c.at.notes.length, 12, 'twelve pages in hand, none opened yet: no more are asked for');
  ready.open();
  for (let done = false; !done;) { for (const g of held.values()) g.open(); done = await Promise.race([run.then(() => true), pause(1).then(() => false)]); }
  const r = await run;
  assert.deepEqual(c.at.notes.slice().sort((a, b) => a - b), pagesOf(15000, 500), 'every page once');
  assert.equal(c.at.most, 6);
  assert.deepEqual(r.notes.map((n) => [n.index, n.value]), [[3, 40n], [7777, 5n], [14999, 2n]]);
  assert.equal(r.next, 15000);
});

test('a leader that gives smaller pages than it is asked for is read from where its own begin', async () => {
  const c = chainOf({ total: 2300, size: 200, own: [[150, before, 1n], [2299, before, 2n]] });
  const r = await wallet().scan(before, leaderOf(c, { wait: () => pause(1) }));
  assert.deepEqual(c.at.notes.slice().sort((a, b) => a - b), pagesOf(2300, 200));
  assert.deepEqual(r.notes.map((n) => n.index), [150, 2299]);
});

test('one page that fails is asked for once more, and the read goes on', async () => {
  const c = chainOf({ total: 4000, own: [[1200, before, 8n], [3600, before, 9n]] });
  const fault = (from, n) => { if (from === 1000 && n === 1) throw new Error('the line dropped'); return from === 3500 && n === 1 ? { ok: false, status: 503 } : null; };
  const r = await wallet().scan(before, leaderOf(c, { fault }));
  assert.deepEqual(r.notes.map((n) => n.value), [8n, 9n]);
  assert.equal(c.at.notes.length, 8 + 2);
});

test('a page that fails twice ends the read with an error, and nothing more is asked for', async () => {
  for (const bad of [() => { throw new Error('the line dropped'); }, () => ({ ok: false, status: 503 })]) {
    const c = chainOf({ total: 40000, own: [[1200, before, 8n]] });
    await assert.rejects(wallet().scan(before, leaderOf(c, { wait: () => pause(2), fault: (from) => (from === 1000 ? bad() : null) })), /the line dropped|could not be read just now \(503\)/);
    await pause(30);
    const asked = c.at.notes.length;
    await pause(60);
    assert.equal(c.at.notes.length, asked, 'the pages in flight were the last');
    assert.equal(c.at.notes.filter((x) => x === 1000).length, 2);
    assert.ok(asked <= 20, `${asked} asked for of eighty`);
  }
});

test('the spent list is read side by side and kept in its order', async () => {
  const list = Array.from({ length: 8624 }, (_, i) => w32(BigInt(i) * 7919n + 3n)), whole = list.map((x) => x.slice(2)).join('');
  // a page takes longer the earlier it is, so they land backwards
  const c = chainOf({ total: 1, spent: list }), w = wallet();
  const set = await w.syncNullifiers(leaderOf(c, { waitSpent: (from) => pause(from ? 12 - from / 1000 : 1) }));
  assert.equal(set.size, 8624);
  assert.equal(w.nullifiersKept(), whole);
  assert.deepEqual(c.at.spent, pagesOf(8624, 1000), 'nine pages, each once');
  assert.equal(c.at.mostSpent, 8);
  c.list.push(w32(5));
  await w.syncNullifiers(leaderOf(c));
  assert.deepEqual(c.at.spent.slice(9), [8624], 'the next read asks for what was added, in one');
  // a leader that gives three hundred at a time
  const few = chainOf({ total: 1, spent: list }), w2 = wallet();
  await w2.syncNullifiers(leaderOf(few, { spentSize: 300 }));
  assert.equal(w2.nullifiersKept(), whole);
  // one of them fails: what came after it is not taken out of its place, and it is read again
  const cut = chainOf({ total: 1, spent: list }), w3 = wallet();
  await w3.syncNullifiers(leaderOf(cut, { faultSpent: (from, n) => { if (from === 3000 && n === 1) throw new Error('dropped'); return from === 4000 && n === 2 ? { ok: false, status: 503 } : null; } }));
  assert.equal(w3.nullifiersKept(), whole);
  // one holds something that is not a nullifier
  const odd = chainOf({ total: 1, spent: list.with(4100, '0x12') });
  assert.equal(await wallet().syncNullifiers(leaderOf(odd)), null);
  // the leader's list is shorter than the one kept: it is read from the start
  const w4 = wallet();
  w4.nullifiersKeep(whole);
  const short = chainOf({ total: 1, spent: list.slice(40, 2500) });
  await w4.syncNullifiers(leaderOf(short));
  assert.equal(w4.nullifiersKept(), list.slice(40, 2500).map((x) => x.slice(2)).join(''));
});

test('the spent list is read to its end once the last page of notes is in, while that page is still being opened', async () => {
  const own = [[10, before, 40n], [2900, before, 5n]];
  const c = chainOf({ total: 3000, own });
  const nf = (await wallet().scan(before, leaderOf(c))).notes.map((n) => n.nullifier);
  c.at.notes.length = c.at.spent.length = 0;
  let pages = 0;
  const last = gate();
  const run = wallet(async (m, s) => { if (++pages === 6) await last.p; return opener(m, s); })
    .scan(before, leaderOf(c, { wait: async (from) => { await pause(from === 2500 ? 20 : 1); if (from === 2500) c.list.push(nf[1]); } }));      // (it is spent just before the last page is given)
  await until('the list read at its end', () => pages === 6 && c.at.spent.length === 2);
  last.open();
  const r = await run;
  assert.deepEqual(r.notes.map((n) => n.value), [40n]);
  assert.deepEqual(r.spent.map((n) => n.value), [5n], 'a note spent while the pages came in is told as spent');
  assert.equal(c.at.spent.length, 2, 'once beside the notes, once at the end');
});

const store = () => { const m = new Map(), wrote = []; return { m, wrote, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { wrote.push(k); m.set(k, String(v)); }, removeItem: (k) => m.delete(k) }; };
const BLOCKS = '0x00000000000000000000000000000000000b10c5';
const clientOf = (c, { storage = store(), blocks = BLOCKS, calls = [], lead = {}, key = priv, pool = () => 3000000 } = {}) => {
  const l = leaderOf(c, lead);
  const fetchImpl = async (url) => {
    const u = new URL(url), q = (k) => Number(u.searchParams.get(k));
    const body = u.pathname === '/notes' ? await l.notes(q('from'), q('limit')) : u.pathname === '/nullifiers' ? await l.nullifiers(q('from'), q('limit')) : u.pathname === '/state' ? { leaves: 1 } : null;
    return body ? { ok: body.ok !== false, status: body.status ?? 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
  };
  const rpcCall = async (m, [{ data }]) => { calls.push(data); return w32({ [sel('CHAIN()')]: 7, [sel('TAC_ASSET()')]: 9, [sel('pool()')]: pool(), [sel('shares()')]: 2000000 }[data] ?? 0); };
  return makeChainClient({ cfg: { blocks, leader: 'http://x' }, rpcCall, priv: key, system: () => null, storage, fetchImpl, memoWorkers: opener });
};

test('a wallet with two sets of keys reads the chain once for both', async () => {
  const c = chainOf({ total: 6000, own: [[20, before, 300n], [4000, after, 45n], [5999, after, 7n]] });
  const storage = store();
  keepRoot(priv, root, 'cred', storage);
  const one = clientOf(c, { storage, lead: { wait: () => pause(1), fault: (from, n) => (from === 2000 && n === 1 ? { ok: false, status: 502 } : null) } });
  await one.scan();
  assert.equal(one.balance(), 352n, 'the notes under both');
  assert.deepEqual(c.at.notes.filter((x) => x !== 2000).sort((a, b) => a - b), pagesOf(6000, 500).filter((x) => x !== 2000), 'each page was asked for once');
  assert.ok(c.at.notes.filter((x) => x === 2000).length <= 3, 'but the one that failed');
  // and the next look starts both at the end, in one request
  c.at.notes.length = 0;
  const two = clientOf(c, { storage });
  await two.scan();
  assert.deepEqual(c.at.notes, [6000]);
  assert.equal(two.balance(), 352n);
});

test('the two long lists are written when they changed, and not on every look', async () => {
  const own = [[20, before, 300n]], c = chainOf({ total: 900, own, spent: [w32(5)] }), storage = store();
  const a = clientOf(c, { storage });
  await a.scan();
  const long = () => storage.wrote.filter((k) => /tacit-chain-(leaves|nullifiers)-v1/.test(k));
  assert.equal(new Set(long()).size, 2, 'both kept');
  storage.wrote.length = 0;
  await a.scan(); await a.scan();
  assert.deepEqual(long(), [], 'nothing new, nothing written');
  c.list.push(w32(6));
  await a.scan();
  assert.deepEqual(long().map((k) => /leaves|nullifiers/.exec(k)[0]), ['nullifiers'], 'one spend more: that list alone');
  storage.wrote.length = 0;
  const b = clientOf(c, { storage });
  await b.scan();
  assert.deepEqual(long(), [], 'a page that loads them has them as they are kept');
  assert.equal(storage.m.get([...storage.m.keys()].find((k) => k.includes('nullifiers'))), [w32(5), w32(6)].map((x) => x.slice(2)).join(''));
  // the leader's list started over, and is as long as the one kept: it is written
  c.list.length = 0;
  await b.scan();
  c.list.push(w32(8), w32(9));
  await b.scan();
  assert.equal(storage.m.get([...storage.m.keys()].find((k) => k.includes('nullifiers'))), [w32(8), w32(9)].map((x) => x.slice(2)).join(''));
});

test('what a share is worth is asked for with the last page, and the balance does not ask again', async () => {
  const calls = [], c = chainOf({ total: 1200, own: [[20, before, 300n]] }), a = clientOf(c, { calls });
  await a.scan();
  const rates = () => calls.filter((d) => d === sel('pool()')).length;
  assert.equal(rates(), 1, 'asked for while the notes were read');
  assert.equal(await a.worth(), worthOf(300n, { pool: 3000000n, shares: 2000000n }));
  await a.noteList();
  assert.equal(rates(), 1);
});

test('a rate a payment read is the one shown next, so a balance is never older than a quote', async () => {
  let pool = 3000000;
  const calls = [], c = chainOf({ total: 1200, own: [[20, before, 300n]] }), a = clientOf(c, { calls, pool: () => pool });
  await a.scan();
  assert.equal(await a.worth(), worthOf(300n, { pool: 3000000n, shares: 2000000n }));
  pool = 3000600;      // (a block landed: a share is worth more)
  assert.equal(await a.worth(), worthOf(300n, { pool: 3000000n, shares: 2000000n }), 'what is only shown keeps the rate of the last few seconds');
  const r = await a.rate();
  assert.equal(r.pool, 3000600n, 'a payment or a quote reads its own');
  assert.equal(await a.worth(), worthOf(300n, r), 'and what is shown next is at that rate');
  assert.deepEqual((await a.noteList()).map((n) => n.units), [worthOf(300n, r)]);
  assert.equal(calls.filter((d) => d === sel('pool()')).length, 2, 'one read with the last page, one by the payment');
});

test('the chain that is live is not asked for its name and its asset, and any other is', async () => {
  const name = (calls) => calls.filter((d) => d === sel('CHAIN()') || d === sel('TAC_ASSET()')).length;
  assert.ok(KNOWN_CHAINS[TACIT_CHAIN.blocks.toLowerCase()], 'the address in tacit-chain-config.js is one it knows: a new contract needs its own line');
  for (const k of Object.values(KNOWN_CHAINS)) assert.match(`${k.chain} ${k.asset}`, /^[0-9a-f]{64} [0-9a-f]{64}$/);
  const c = chainOf({ total: 1 }), known = [], unknown = [];
  await clientOf(c, { blocks: TACIT_CHAIN.blocks, calls: known }).ready();
  assert.equal(name(known), 0);
  const u = clientOf(c, { calls: unknown });
  await Promise.all([u.ready(), u.ready()]);
  await u.ready();
  assert.ok(name(unknown) >= 2);
});
