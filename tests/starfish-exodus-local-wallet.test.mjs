// The leader-free emergency exit as the wallet runs it (dapp/starfish/wallet/starfish-v2-wallet.js with exodus-local.js): with no leader answering,
// or with leaders skipped on purpose, the frozen state and every witness are rebuilt from the landing contract's own `Published` logs, held to
// the contract's `state`, and the exit calls the real wallet makes from them are the ones the Rust node's fixture paid. The chain is a mock
// (the exodus fixture's four blocks as logs, the contract's reads answered from them, the hasher's climb done with the page's own SHA-256).
//   node --test tests/starfish-exodus-local-wallet.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };

const { readFixture, unhex, hex, cat, publishedLog } = await import('./helpers/exodus-fixture-logs.mjs');
const X = await import('../dapp/starfish/wallet/exodus-local.js');
const { initSync, Wallet } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const fx = readFixture('tacit-blocks-v2-exodus.json');

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const asked = [], logCalls = [];
// ── the leader the page's route reaches ──
const truth = (() => { const rp = new X.Replay({ chainId: fx.chainId, landing: fx.lander }); fx.blocks.forEach((b, i) => rp.apply({ height: i + 1, pv: unhex(b.publicValues), leaves: unhex(b.leaves), nullifiers: unhex(b.nullifiers) })); return rp; })();
const honest = (u) => {
  if (/\/exodus\?nullifier=/.test(u)) { const w = truth.witness(unhex(u.slice(-64))); return reply(200, { nullifier: { witness: w ? hex(w) : null } }); }
  if (u.endsWith('/exodus')) return reply(200, { stateBytes: fx.stateBytes });
  return reply(404, {});
};
const gone = () => { throw Object.assign(new Error('No leader is on.'), { noLeader: true }); };
let leader = honest;
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => { asked.push(String(url)); return leader(String(url)); };
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

// ── the chain: the fixture's deployment ──
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const CORE = fx.lander, HASHER = '0x000000000000d60948f04bae9eef705346924947';
const COMMITMENT = 'c0'.repeat(32), BINDKEY = '1b'.repeat(32), NK = '2c'.repeat(32), OWNER = 'ab'.repeat(32);
const O = 0, TO = fx.owners[O].to, DAY = 86_400n;
const climb = (data) => {   // the hasher's nfRoot(low, next, index, path[32]): the page's own SHA-256 compression up the path
  const body = data.slice(10), low = unhex(body.slice(0, 64)), next = unhex(body.slice(64, 128)), index = BigInt('0x' + body.slice(128, 192));
  let cur = X.h64(low, next);
  for (let d = 0; d < 32; d++) { const s = unhex(body.slice(192 + 64 * d, 256 + 64 * d)); cur = (index >> BigInt(d)) & 1n ? X.h64(s, cur) : X.h64(cur, s); }
  return hex(cur);
};
let chain, served;
const fresh = () => new Map(fx.blocks.map((b, i) => [i + 1, publishedLog(fx, b, i + 1)]));
const reset = (over = {}) => {
  chain = { height: 4, state: fx.state, committed: 1_000_000n, now: 1_000_000n + 3_700n + DAY, boundTo: TO, boundAt: 1_000_000n + 3_700n, owed: { 1: 5n }, sent: [], reads: [], ...over };
  served = fresh(); store = new Map([['tacit-v2-exodus-payout:cafe', TO]]);
  asked.length = 0; logCalls.length = 0; leader = honest; T.rebuilds.clear();
  T.configure({ getLogs: getLogs, exodusSources: undefined });
};
const getLogs = async (f) => { logCalls.push(f.topics[1].map((h) => Number(BigInt(h)))); return f.topics[1].map((h) => served.get(Number(BigInt(h)))).filter(Boolean); };
const readChain = async (to, data) => {
    const sel = data.slice(2, 10), a = to.toLowerCase();
    chain.reads.push(sel);
    if (a === CORE.toLowerCase()) {
      if (sel === '054f7d9c') return '0x' + word(1);
      if (sel === '47885781') return '0x' + word(chain.committed);
      if (sel === '568781a1') return '0x' + word(BigInt(HASHER));
      if (sel === 'c19d93fb') return chain.state;
      if (sel === '0ef26743') return '0x' + word(typeof chain.height === 'function' ? chain.height() : chain.height);
      if (sel === '2680c7d8') return '0x' + word(BigInt(chain.boundTo)) + word(chain.committed) + word(chain.boundAt);
      if (sel === 'a7bd6f1b') return '0x' + word(chain.owed[Number(BigInt('0x' + data.slice(10, 74)))] || 0n);
    }
    if (a === HASHER && sel === 'a67e84b1') return '0x' + OWNER;
    if (a === HASHER && sel === 'd3b4feca') return climb(data);
    throw new Error(`unexpected read ${to} ${sel}`);
  };
T.configure({
  chainId: fx.chainId, contracts: { chain: CORE }, owner: () => TO,
  readEach: (to, data) => Promise.all([0, 1, 2].map(() => readChain(to, data).catch(() => null))),
  readAt: (to, data) => readChain(to, data),
  read: async (to, data) => { chain.reads.push('eth_call:' + data.slice(2, 10)); return '0x'; },
  getBlock: async (tag) => ({ number: tag === 'latest' ? '0x100' : tag, timestamp: '0x' + chain.now.toString(16) }),
  sendTx: async (tx) => { chain.sent.push(tx); return { hash: '0x' + word(chain.sent.length) }; },
});
// the wallet of the fixture's first owner, with its four blocks scanned; the status reads are the payout test's stubs
const z20 = new Uint8Array(20);
const real = new Wallet(new Uint8Array(32).fill(O + 1), BigInt(fx.chainId), unhex(fx.lander), z20, z20, z20, z20, z20, new Uint8Array(32));
for (const b of fx.blocks) real.scan(unhex(b.leaves), unhex(b.memos), unhex(b.nullifiers), unhex(b.deposits), unhex(b.publicValues).slice(96, 128));
const wallet = {
  height: () => real.height(),
  shortAddress: () => 'cafe',
  exodusCommitCalls: () => JSON.stringify([{ to: CORE, data: '0x47885781' + COMMITMENT }]),
  exodusBindCall: (to) => new Uint8Array(Buffer.from('aabbccdd' + BINDKEY + NK + word(BigInt(hex(to))), 'hex')),
  notes: () => real.notes(),
  exodusNullifiers: () => real.exodusNullifiers(),
  exodusExitCalls: (state, witnesses, bound, to) => real.exodusExitCalls(state, witnesses, bound, to),
};
const exitsSent = () => chain.sent.filter((t) => t.data !== undefined && fx.owners[O].exitCalls.includes(t.data)).map((t) => t.data);
const sentOk = () => {
  assert.deepEqual(chain.sent.map((t) => [t.to, t.data]), [...fx.owners[O].exitCalls.map((d) => [CORE, d]), [CORE, '0x1b258d50' + word(1) + word(BigInt(TO))]], 'the exits the Rust node paid, then the withdrawal');
};

test('no leader answers: the state and every witness come from Ethereum\'s block records, and the exit calls are the ones the contract paid', async () => {
  reset(); leader = gone;
  const stages = [];
  const r = await T.exodusPayout(wallet, { onStage: (s, p) => stages.push([s, p]) });
  assert.equal(r.exits.length, fx.owners[O].exitCalls.length);
  sentOk();
  assert.deepEqual(logCalls, [[1, 2, 3, 4]], 'each block read once');
  const reading = stages.filter(([s]) => s === 'rebuilding').map(([, p]) => p);
  assert.deepEqual([reading.at(0), reading.at(-1)], [{ done: 0, of: 4 }, { done: 4, of: 4 }], 'the read says where it is, from the first block to the last');
  assert.ok(stages.findIndex(([s]) => s === 'exiting') > stages.findIndex(([s]) => s === 'rebuilding'), 'the exits are sent after the read');
  assert.ok(asked.some((u) => u.endsWith('/exodus')), 'the leader was asked first');
});

test('a leader that answers with the state and the witnesses is used, and no block is read', async () => {
  reset();
  await T.exodusPayout(wallet);
  sentOk();
  assert.equal(logCalls.length, 0, 'no block record was read');
  assert.ok(asked.filter((u) => u.includes('nullifier=')).length > 0);
  assert.ok(JSON.parse(real.notes()).some((n) => n.spent != null && BigInt(n.value) > 0n), 'one of the notes asked about was spent: "no witness" is the right answer for it');
});

test('a leader that calls a note spent which the wallet\'s own scan shows unspent is not believed: the chain\'s records decide, and the note is paid', async () => {
  const mine = JSON.parse(real.notes()).filter((n) => BigInt(n.value) > 0n), nfs = real.exodusNullifiers();
  const at = mine.findIndex((n) => n.spent == null), nf = Buffer.from(nfs.slice(at * 32, at * 32 + 32)).toString('hex');
  reset(); leader = (u) => (u.endsWith(nf) ? reply(200, { nullifier: { witness: null } }) : honest(u));
  await T.exodusPayout(wallet);
  sentOk();
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
});

test('"read from Ethereum myself" asks no leader at all, though one would answer', async () => {
  reset();
  await T.exodusPayout(wallet, { fromEthereum: true });
  sentOk();
  assert.deepEqual(asked, [], 'no request went to a leader');
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
});

test('a leader that gives the state and then stops answering about notes: the witnesses are rebuilt, and held to the same state', async () => {
  reset(); leader = (u) => (/\/exodus\?nullifier=/.test(u) ? reply(503, {}) : honest(u));
  await T.exodusPayout(wallet);
  sentOk();
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
});

test('a leader whose witness is wrong is passed over for the rebuilt one (the exit is not stranded by one bad answer)', async () => {
  reset();
  leader = (u) => {
    if (!/\/exodus\?nullifier=/.test(u)) return honest(u);
    const w = truth.witness(unhex(u.slice(-64)));
    if (!w) return reply(200, { nullifier: { witness: null } });
    const bad = w.slice(); bad[32 + 5] ^= 1;   // the low record is no longer the one in the tree
    return reply(200, { nullifier: { witness: hex(bad) } });
  };
  await T.exodusPayout(wallet);
  sentOk();
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
});

test('a leader that gives a state the contract does not hold is passed over, and the rebuilt state is used', async () => {
  reset(); leader = (u) => (u.endsWith('/exodus') ? reply(200, { stateBytes: '0x' + 'cd'.repeat(2264) }) : honest(u));
  await T.exodusPayout(wallet);
  sentOk();
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
});

test('an endpoint that gives one wrong record: nothing is sent, the page says which block, and a retry reads everything again', async () => {
  reset({ sent: [] }); leader = gone;
  const wrongLeaf = publishedLog(fx, { ...fx.blocks[1], leaves: '0x' + '11'.repeat(32) + fx.blocks[1].leaves.slice(66) }, 2);
  served.set(2, wrongLeaf);
  await assert.rejects(T.exodusPayout(wallet), /No leader gave the frozen state[\s\S]*Block 2's record does not rebuild/);
  assert.equal(chain.sent.length, 0, 'nothing was sent');
  assert.equal(T.rebuilds.size, 0, 'a replay that was refused a block is not kept');
  // the same with leaders skipped on purpose: the replay's own error, the same way
  await assert.rejects(T.exodusPayout(wallet, { fromEthereum: true }), (e) => e.code === 'EXODUS_REPLAY_MISMATCH' && e.height === 2);
  assert.equal(chain.sent.length, 0);
  // the endpoint is right again: the retry reads from the first block (nothing refused was kept) and goes through
  served = fresh(); logCalls.length = 0;
  await T.exodusPayout(wallet);
  sentOk();
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
});

test('records that are consistent but are not the contract\'s chain: refused as "not the one the contract holds", and not kept', async () => {
  reset({ state: '0x' + 'ab'.repeat(32) }); leader = gone;
  await assert.rejects(T.exodusPayout(wallet, { fromEthereum: true }), /not the one the contract holds/);
  assert.equal(chain.sent.length, 0);
  assert.equal(T.rebuilds.size, 0);
});

test('the chain lands a block while its records are read: the read goes on from where it stopped, and the state is checked at the new head', async () => {
  let reads = 0;
  reset({ height: () => (reads++ === 0 ? 3 : 4) }); leader = gone;   // the node was a block behind when asked first
  const r = await T.exodusRebuild(CORE, fx.chainId);
  assert.equal(hex(r.state), fx.stateBytes);
  assert.deepEqual(logCalls, [[1, 2, 3], [4]], 'blocks 1 to 3 were not read again');
});

test('a read that stops half way (a record the endpoint has not got yet) is kept: the next ask goes on from the block it reached', async () => {
  reset(); leader = gone;
  served.delete(3); served.delete(4);
  await assert.rejects(T.exodusRebuild(CORE, fx.chainId), /no record of block 3/);
  assert.equal(T.rebuilds.get(`${fx.chainId}|${CORE.toLowerCase()}`).height, 2, 'blocks 1 and 2 are kept');
  served = fresh(); logCalls.length = 0;
  const r = await T.exodusRebuild(CORE, fx.chainId);
  assert.equal(hex(r.state), fx.stateBytes);
  assert.deepEqual(logCalls, [[3, 4]]);
  // and a third ask, the chain unchanged, reads nothing
  logCalls.length = 0;
  assert.equal(hex((await T.exodusRebuild(CORE, fx.chainId)).state), fx.stateBytes);
  assert.deepEqual(logCalls, []);
});

test('cancelling stops the read, sends nothing, and says it was cancelled (not "no leader gave")', async () => {
  reset(); leader = gone;
  const stop = new AbortController(); stop.abort();
  await assert.rejects(T.exodusPayout(wallet, { signal: stop.signal }), (e) => e.name === 'AbortError');
  assert.equal(chain.sent.length, 0);
});

test('a page that cannot read logs (or is on the alpha) keeps the old behaviour and the old words', async () => {
  reset(); leader = gone;
  T.configure({ getLogs: undefined });
  assert.equal(T.canRebuild(fx.chainId), false);
  await assert.rejects(T.exodusPayout(wallet), /No leader gave the frozen state\. Nothing was sent\. Turn a leader on in Settings and try again\./);
  await assert.rejects(T.exodusPayout(wallet, { fromEthereum: true }), /cannot rebuild the chain's state from Ethereum here/);
  assert.equal(chain.sent.length, 0);
  // a log reader, another chain's id: not this deployment's records
  T.configure({ getLogs });
  assert.equal(T.canRebuild(fx.chainId), true);
  assert.equal(T.canRebuild(1), false);
  // the alpha's chain (its records are not the beta's)
  T.configure({ chainId: 1, contracts: { chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83' } });
  try { assert.equal(T.canRebuild(1), false); } finally { T.configure({ chainId: fx.chainId, contracts: { chain: CORE } }); }
});

test('freezing with no leader: the state the page rebuilds is what `freeze` is sent with, after an eth_call that the chain would take', async () => {
  reset(); leader = gone;
  const r = await T.freezeChain({ entry: '0' });
  assert.equal(chain.sent.length, 1);
  const data = chain.sent[0].data;
  assert.equal(data.slice(0, 10), '0x' + T.FREEZE_SEL.beta);
  assert.ok(data.toLowerCase().includes(fx.stateBytes.slice(2)), 'the rebuilt state is in the call');
  assert.ok(chain.reads.includes('eth_call:' + T.FREEZE_SEL.beta), 'asked the chain first');
  assert.equal(r.entry, '0');
});

test('freezing when a leader is alive but stale: its bytes are passed over, the right ones are sent (the chain would have refused the stale ones)', async () => {
  reset();
  const stale = hex(new Uint8Array(2264).fill(0x5a));
  leader = (u) => (u.endsWith('/exodus') ? reply(200, { stateBytes: stale }) : honest(u));
  await T.freezeChain({ entry: '0' });
  assert.ok(chain.sent[0].data.toLowerCase().includes(fx.stateBytes.slice(2)) && !chain.sent[0].data.toLowerCase().includes('5a5a5a5a5a5a5a5a5a5a'));
  // and a leader that is right is used with no block read
  reset(); chain.sent.length = 0;
  await T.freezeChain({ entry: '0' });
  assert.ok(chain.sent[0].data.toLowerCase().includes(fx.stateBytes.slice(2)));
  assert.equal(logCalls.length, 0);
});

test('freezing with leaders skipped on purpose asks none', async () => {
  reset();
  await T.freezeChain({ entry: '0', fromEthereum: true });
  assert.deepEqual(asked, []);
  assert.deepEqual(logCalls, [[1, 2, 3, 4]]);
  assert.ok(chain.sent[0].data.toLowerCase().includes(fx.stateBytes.slice(2)));
});

test('freezing with nothing that can give the state says so and sends nothing', async () => {
  reset(); leader = gone; T.configure({ getLogs: undefined });
  await assert.rejects(T.freezeChain({ entry: '0' }), /No leader gave the frozen state\. Nothing was sent/);
  assert.equal(chain.sent.length, 0);
});

test('an exit with the leader gone also works for the other two fixture wallets (their notes, spent and unspent, from the rebuilt chain)', async () => {
  for (const o of [1, 2]) {
    reset(); leader = gone;
    const w = new Wallet(new Uint8Array(32).fill(o + 1), BigInt(fx.chainId), unhex(fx.lander), z20, z20, z20, z20, z20, new Uint8Array(32));
    for (const b of fx.blocks) w.scan(unhex(b.leaves), unhex(b.memos), unhex(b.nullifiers), unhex(b.deposits), unhex(b.publicValues).slice(96, 128));
    const to = fx.owners[o].to;
    store = new Map([['tacit-v2-exodus-payout:cafe', to]]); chain.boundTo = to;
    T.configure({ owner: () => to });
    try {
      await T.exodusPayout({ ...wallet, notes: () => w.notes(), exodusNullifiers: () => w.exodusNullifiers(), exodusExitCalls: (s, ws, b, t) => w.exodusExitCalls(s, ws, b, t) }, { fromEthereum: true });
      assert.deepEqual(chain.sent.slice(0, fx.owners[o].exitCalls.length).map((t) => t.data), fx.owners[o].exitCalls, `owner ${o}`);
    } finally { T.configure({ owner: () => TO }); }
  }
});

// ── the wallet's own notes, with no leader's feed ──
const newWallet = (o) => new Wallet(new Uint8Array(32).fill(o + 1), BigInt(fx.chainId), unhex(fx.lander), z20, z20, z20, z20, z20, new Uint8Array(32));
const scanTo = (w, n) => fx.blocks.slice(0, n).forEach((b) => w.scan(unhex(b.leaves), unhex(b.memos), unhex(b.nullifiers), unhex(b.deposits), unhex(b.publicValues).slice(96, 128)));
const around = (w) => ({ ...wallet, height: () => w.height(), scan: (...a) => w.scan(...a), notes: () => w.notes(), exodusNullifiers: () => w.exodusNullifiers(), exodusExitCalls: (s, ws, b, t) => w.exodusExitCalls(s, ws, b, t) });

test('a wallet that was never scanned (a new device, no leader to ask) finds its notes in Ethereum\'s block records, and the exit pays them', async () => {
  reset(); leader = gone;
  const cold = newWallet(O), stages = [];
  assert.equal(Number(cold.height()), 0);
  await T.exodusPayout(around(cold), { onStage: (s, p) => stages.push([s, p]) });
  sentOk();
  assert.equal(Number(cold.height()), 4, 'its four blocks were taken');
  assert.deepEqual(logCalls, [[1, 2, 3, 4], [1, 2, 3, 4]], 'once for the notes, once for the chain\'s state');
  const scanning = stages.filter(([s]) => s === 'scanning').map(([, p]) => p);
  assert.deepEqual([scanning.at(0), scanning.at(-1)], [{ done: 0, of: 4 }, { done: 4, of: 4 }]);
});

test('a wallet scanned to block 2 reads only blocks 3 and 4 for its notes, and one already at the head reads none', async () => {
  reset(); leader = gone;
  const part = newWallet(O); scanTo(part, 2);
  await T.exodusPayout(around(part), { fromEthereum: true });
  sentOk();
  assert.deepEqual(logCalls[0], [3, 4]);
  reset(); leader = gone;
  await T.exodusPayout(wallet, { fromEthereum: true });   // the fully scanned one
  assert.deepEqual(logCalls, [[1, 2, 3, 4]], 'the chain\'s state only');
});

test('a note list that does not hash to its public values is refused before anything is sent (an endpoint cannot hand the wallet notes of its own)', async () => {
  reset(); leader = gone;
  const b = fx.blocks[1], memos = b.memos.slice(0, 200) + (b.memos[200] === 'a' ? 'b' : 'a') + b.memos.slice(201);
  served.set(2, publishedLog(fx, { ...b, memos }, 2));
  await assert.rejects(T.exodusPayout(around(newWallet(O)), { fromEthereum: true }), /block 2 does not match the landing contract's record \(outputs\)/);
  assert.equal(chain.sent.length, 0);
});

test('with the other two wallets of the fixture, scanned from nothing, the exit calls are the contract\'s', async () => {
  for (const o of [1, 2]) {
    reset(); leader = gone;
    const to = fx.owners[o].to; store = new Map([['tacit-v2-exodus-payout:cafe', to]]); chain.boundTo = to;
    T.configure({ owner: () => to });
    try {
      await T.exodusPayout(around(newWallet(o)), { fromEthereum: true });
      assert.deepEqual(chain.sent.slice(0, fx.owners[o].exitCalls.length).map((t) => t.data), fx.owners[o].exitCalls, `owner ${o}`);
    } finally { T.configure({ owner: () => TO }); }
  }
});

// ── the page's own reader of the chain (build/tacit-v2-dapp/src/chain-blocks.js) under the leader-free payout ──
// In the one-file page `getLogs` is `chain.logsFor` over a reader that asks every endpoint in the list: windows of 9,500 blocks, the cap each endpoint
// names, a second endpoint after 2.5 s (here 20 ms) when the first has not answered, and the endpoints that never answer left out. These tests put a stalled
// endpoint first in the list and a healthy one after it, and run the whole payout through that reader (the same wrapper the page has in entry.js).
const { makeVerifiedChain, HEIGHT_SELECTOR, NOTE_ROOT_SELECTOR, STATE_SELECTOR } = await import('../build/tacit-v2-dapp/src/chain-blocks.js');
const BORN = 1000, HEAD = 1100;
const ethLogs = () => [...fresh().values()].map((l, i) => ({ ...l, blockNumber: '0x' + (BORN + 10 * (i + 1)).toString(16), transactionHash: '0x' + word(i + 1) }));
const tipRoot = '0x' + Buffer.from(unhex(fx.blocks.at(-1).publicValues).subarray(96, 128)).toString('hex');
const answerAs = (logs, body) => {
  const one = ({ id, method, params }) => {
    if (method === 'eth_chainId') return { id, result: '0x1' };
    if (method === 'eth_blockNumber') return { id, result: '0x' + HEAD.toString(16) };
    if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? '0x' + word(fx.blocks.length) : sel === NOTE_ROOT_SELECTOR ? tipRoot : fx.state }; }
    if (method === 'eth_getLogs') {
      const f = params[0], a = Number(BigInt(f.fromBlock)), b = Number(BigInt(f.toBlock)), only = f.topics[1] ? Number(BigInt(f.topics[1])) : null;
      return { id, result: logs.filter((l) => { const n = Number(BigInt(l.blockNumber)); return n >= a && n <= b && (only == null || Number(BigInt(l.topics[1])) === only); }) };
    }
    return { id, error: { message: `unexpected ${method}` } };
  };
  return Array.isArray(body) ? body.map(one) : one(body);
};
// AbortSignal.timeout's own timer does not keep Node's event loop alive, so a stub that only waits for it would be dropped as "never settles":
// this one holds the loop open until the reader gives up on it (a browser has no such problem)
const stalled = (init) => new Promise((_, no) => {
  const keep = setInterval(() => {}, 25);
  init.signal.addEventListener('abort', () => { clearInterval(keep); no(init.signal.reason); }, { once: true });
});
// an endpoint: 'dead' never answers anything, 'logs' answers everything but eth_getLogs, undefined answers all
const endpoint = (logs, mode, seen = []) => async (_u, init) => {
  const body = JSON.parse(init.body), calls = Array.isArray(body) ? body : [body];
  seen.push(...calls.map((c) => c.method));
  if (mode === 'dead' || (mode === 'logs' && calls.some((c) => c.method === 'eth_getLogs'))) return stalled(init);
  return { ok: true, status: 200, text: async () => JSON.stringify(answerAs(logs, body)) };
};
// what entry.js's getLogs does for a list of Published heights: from the checked chain, never from one endpoint alone
const readerLogs = (reader) => async (filter) => {
  const wanted = filter.topics[1].map((t) => Number(BigInt(t)));
  if (wanted.some((h) => !reader.has(h))) await reader.refresh();
  const missing = wanted.filter((h) => !reader.has(h));
  if (missing.length) throw new Error(`Block ${missing[0]} is not checked against two Ethereum endpoints yet (${reader.status().error || 'still syncing'}).`);
  return reader.logsFor(wanted);
};
const through = (map, over) => makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.lander, born: BORN, timeoutMs: 150, hedgeMs: 20, fetchImpl: (u, i) => map[u](u, i), ...over });

for (const [what, mode] of [['never answers', 'dead'], ['answers, then stalls on every eth_getLogs', 'logs']]) {
  test(`the leader-free payout goes on when the first endpoint ${what}: the page's reader asks the next, and no leader is asked`, async () => {
    reset(); leader = gone;
    const logs = ethLogs(), seenFirst = [], t0 = Date.now();
    const reader = through({ [`https://first-${mode}.test`]: endpoint(logs, mode, seenFirst), [`https://second-${mode}.test`]: endpoint(logs) }, { solo: () => true });
    T.configure({ getLogs: readerLogs(reader) });
    const r = await T.exodusPayout(wallet, { fromEthereum: true });
    assert.equal(r.exits.length, fx.owners[O].exitCalls.length);
    sentOk();
    assert.deepEqual(asked, [], 'no leader was asked');
    assert.equal(reader.height(), fx.blocks.length, 'every block was taken');
    assert.ok(seenFirst.length > 0, 'the stalled endpoint was asked first, and did not hold the read up');
    assert.ok(Date.now() - t0 < 5000, `done in ${Date.now() - t0} ms`);
  });
}

test('with two endpoints needed to agree on every block, one stalled endpoint among three is left out and the payout goes on', async () => {
  reset(); leader = gone;
  const logs = ethLogs();
  const reader = through({ 'https://first3.test': endpoint(logs, 'logs'), 'https://second3.test': endpoint(logs), 'https://third3.test': endpoint(logs) }, { solo: () => false });
  T.configure({ getLogs: readerLogs(reader) });
  await T.exodusPayout(wallet, { fromEthereum: true });
  sentOk();
  assert.deepEqual(asked, [], 'no leader was asked');
  assert.equal(reader.height(), fx.blocks.length);
  assert.deepEqual([...reader.status().logHosts].sort(), ['second3.test', 'third3.test'], 'every block was agreed by the two healthy endpoints; the stalled one is not among them');
});

test('with two endpoints needed and only one healthy, it stops with nothing sent and says why', async () => {
  reset(); leader = gone;
  const logs = ethLogs();
  const reader = through({ 'https://first4.test': endpoint(logs, 'logs'), 'https://second4.test': endpoint(logs) }, { solo: () => false });
  T.configure({ getLogs: readerLogs(reader) });
  await assert.rejects(T.exodusPayout(wallet, { fromEthereum: true }), /not checked against two Ethereum endpoints yet/);
  assert.deepEqual(chain.sent, [], 'nothing was sent');
});
