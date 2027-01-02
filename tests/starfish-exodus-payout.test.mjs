// The emergency exit's payout step against the contract's ABI: where an exit stands is read from Ethereum (frozen, commits, the hasher's
// ownerOf, bindings, owed), `exit` is sent only once the binding is a day old, a note already paid is passed over, and `withdraw` pays out
// each asset owed to the bound address. The chain is a mock: no fork, no real proof or witness (the wasm's `exodusExitCalls` is stubbed).
//   node --test tests/starfish-exodus-payout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { keccak_256 } from '@noble/hashes/sha3';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const asked = [];
// a frozen state (2,264 bytes) whose nullifier root sits at 1064 and its size at 1096, and witnesses for it: nullifier ‖ low ‖ next ‖ index ‖ 32 path words
const NFROOT = '5e'.repeat(32);
const STATE = new Uint8Array(2264).fill(0xcd); STATE.set(Buffer.from(NFROOT, 'hex'), 1064); STATE.set(Buffer.from('0000000000000010', 'hex'), 1096);
const witness = (nf, { low = '00'.repeat(32), next = '00'.repeat(32), index = 3 } = {}) => '0x' + nf + low + next + index.toString(16).padStart(16, '0') + '77'.repeat(32 * 32);
let leaderWitness = (nf) => witness(nf);
let leaderState = () => '0x' + Buffer.from(STATE).toString('hex');
let nullifierDown = false;
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  const u = String(url); asked.push(u);
  if (nullifierDown && /\/exodus\?nullifier=/.test(u)) return reply(503, {});   // a leader that gave the state and then stopped answering
  if (/\/exodus\?nullifier=0x(11|22)/.test(u)) return reply(200, { nullifier: { witness: leaderWitness(u.slice(-64)) } });
  if (/\/exodus\?nullifier=/.test(u)) return reply(200, { nullifier: { witness: null } });
  if (u.endsWith('/exodus')) return reply(200, { stateBytes: leaderState() });
  return reply(404, {});
};
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const CORE = '0x000000000000001a8f86d612db457d7c0252a282', HASHER = '0x000000000000d60948f04bae9eef705346924947';
const POSTER = '0x' + 'dd'.repeat(20), TO = '0x' + 'ee'.repeat(20), OWNER = 'ab'.repeat(32), COMMITMENT = 'c0'.repeat(32), BINDKEY = '1b'.repeat(32), NK = '2c'.repeat(32);
const DAY = 86_400n;
const { createHash } = await import('node:crypto');
const STATE_HASH = createHash('sha256').update(Buffer.concat([Buffer.from('tacit-v2-state'), Buffer.from(STATE)])).digest('hex');

let chain;
const reset = (over = {}) => {
  chain = { frozen: true, committed: 1_000_000n, now: 1_000_000n + 3_601n, boundTo: TO, boundAt: 1_000_000n + 3_700n, owed: { 1: 5n, 3: 0n }, exitReverts: new Set(), sent: [], ...over };
  store = new Map([['tacit-v2-exodus-payout:cafe', TO]]);
  asked.length = 0;
};
const TOKENS = new Set(['TAC()', 'tacToken()', 'SWITCHED_TAC()', 'DAI()', 'WSTETH()', 'BOX_IMPL()'].map((sig) => Buffer.from(keccak_256(new TextEncoder().encode(sig))).subarray(0, 4).toString('hex')));
const readChain = async (to, data) => {
  if (TOKENS.has(data.slice(2, 10))) return '0x' + word(BigInt('0x' + '70'.repeat(20)));
    const sel = data.slice(2, 10), a = to.toLowerCase();
    if (a === CORE && sel === '054f7d9c') return '0x' + word(chain.frozen ? 1 : 0);
    if (a === CORE && sel === '47885781') { assert.equal(data.slice(10), COMMITMENT); return '0x' + word(chain.committed); }
    if (a === CORE && sel === '568781a1') return '0x' + word(BigInt(HASHER));
    if (a === CORE && sel === 'c19d93fb') return '0x' + STATE_HASH;
    if (a === HASHER && sel === 'd3b4feca') return '0x' + (data.slice(202, 202 + 64 * 32) === '77'.repeat(32 * 32) ? NFROOT : 'ff'.repeat(32));
    if (a === HASHER && sel === 'a67e84b1') { assert.equal(data.slice(10), BINDKEY + NK); return '0x' + OWNER; }
    if (a === CORE && sel === '2680c7d8') { assert.equal(data.slice(10), OWNER); return '0x' + word(BigInt(chain.boundTo)) + word(chain.committed) + word(chain.boundAt); }
    if (a === CORE && sel === 'a7bd6f1b') {
      const asset = Number(BigInt('0x' + data.slice(10, 74)));
      // what refunded spends credited the account that posted them (refundForced credits the poster, in ETH)
      if ('0x' + data.slice(98, 138) === POSTER) return '0x' + word(chain.credit?.[asset] || 0n);
      assert.equal(data.slice(74), word(BigInt(TO)));
      return '0x' + word(chain.owed[asset] || 0n);
    }
    // `exit` asked of Ethereum before it is sent: a call whose notes have all exited is refused with AlreadyExited() (0xf6596278), as the nodes report it
    if (a === CORE && sel === 'eeeeeeee') {
      chain.asked?.push(data);
      if (chain.exited?.has(data)) throw Object.assign(new Error(chain.exitedText || 'execution reverted'), chain.exitedText ? { data: '0xf6596278' } : { rpc: { code: 3, message: 'execution reverted', data: '0xf6596278' } });
      return '0x';
    }
    throw new Error(`unexpected read ${to} ${data.slice(0, 10)}`);
};
T.configure({
  owner: () => TO,
  keccak: keccak_256,
  readAt: readChain,
  readEach: (to, data) => Promise.all((chain.endpoints || [readChain, readChain, readChain]).map((r) => r(to, data).catch(() => null))),
  getBlock: async (tag) => ({ number: tag === 'latest' ? '0x100' : tag, timestamp: '0x' + chain.now.toString(16) }),
  sendTx: async (tx) => {
    const sel = strip(tx.data).slice(0, 8);
    if (sel === 'eeeeeeee' && chain.exitReverts.has(tx.data)) throw Object.assign(new Error('execution reverted: AlreadyExited()'), { data: '0xf6596278' });
    chain.sent.push(tx); return { hash: '0x' + word(chain.sent.length) };
  },
});
function strip(x) { return String(x).replace(/^0x/, ''); }
const wallet = {
  shortAddress: () => 'cafe',
  exodusCommitCalls: (to) => JSON.stringify([{ to: CORE, data: '0x47885781' + COMMITMENT }]),
  exodusBindCall: (to) => new Uint8Array(Buffer.from('aabbccdd' + BINDKEY + NK + word(BigInt('0x' + Buffer.from(to).toString('hex'))), 'hex')),
  notes: () => JSON.stringify([11, 22, 33].map((x) => ({ asset: 1, value: '5', spent: x === 33 ? 3 : null }))),
  exodusNullifiers: () => new Uint8Array(Buffer.from('11'.repeat(32) + '22'.repeat(32) + '33'.repeat(32), 'hex')),
  exodusExitCalls: (state, witnesses, bound, to) => {
    assert.equal(Buffer.from(state).toString('hex'), Buffer.from(STATE).toString('hex'));
    assert.equal(witnesses.length, 2 * 1128, 'one witness per unspent nullifier, the spent one left out');
    assert.equal('0x' + Buffer.from(bound).toString('hex'), TO);
    return JSON.stringify(['0xeeeeeeee01', '0xeeeeeeee02']);
  },
};

test('an open chain, a frozen one with no commit, and a commit an hour has not passed on', async () => {
  reset({ frozen: false }); assert.equal((await T.exodusStatus(wallet)).stage, 'open');
  reset({ committed: 0n }); assert.equal((await T.exodusStatus(wallet)).stage, 'frozen');
  reset({ now: 1_000_000n + 100n });
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'committed'); assert.equal(st.bindAt, 1_000_000n + 3_600n);
});

test('with no payout known yet (a phrase account before a wallet is connected) the status reads only whether the chain is frozen', async () => {
  try {
    T.configure({ owner: () => null });
    reset({ frozen: false }); store.clear();
    let st = await T.exodusStatus(wallet);
    assert.equal(st.stage, 'open'); assert.equal(st.payout, null);
    reset({ frozen: true }); store.clear();
    st = await T.exodusStatus(wallet);
    assert.equal(st.stage, 'frozen'); assert.equal(st.payout, null);
    // a payout the account already committed to (kept on this device) is read as before, with no wallet
    reset({ committed: 1_000_000n, now: 1_000_000n + 100n });
    st = await T.exodusStatus(wallet);
    assert.equal(st.stage, 'committed'); assert.equal(st.payout, TO);
  } finally { T.configure({ owner: () => TO }); }
});

test('a leader that stops answering about a note is not taken for "spent": nothing is sent and the page says so', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n } });
  nullifierDown = true;
  try {
    await assert.rejects(T.exodusPayout(wallet), /No leader answered about one of your notes, so nothing was sent/);
    assert.equal(chain.sent.length, 0, 'an exit that leaves a note out is not sent');
  } finally { nullifierDown = false; }
  const r = await T.exodusPayout(wallet);   // answering again, the same call goes through
  assert.equal(r.exits.length, 2);
});

test('bound less than a day ago: the payout is refused with its opening time, and nothing is sent', async () => {
  reset();
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'bound'); assert.equal(st.payoutAt, chain.boundAt + DAY);
  await assert.rejects(T.exodusPayout(wallet), /payout opens .* UTC, one day after binding\. Nothing was sent/);
  assert.equal(chain.sent.length, 0);
});

test('bound to another address: shown as such, no payout', async () => {
  reset({ boundTo: '0x' + '99'.repeat(20) });
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'elsewhere'); assert.equal(st.boundTo, '0x' + '99'.repeat(20));
  await assert.rejects(T.exodusPayout(wallet), /not bound/);
});

test('a day after binding: every exit call goes to the core, an already-paid one is passed over, then each owed asset is withdrawn', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n, 3: 7n } });
  chain.exitReverts.add('0xeeeeeeee01');
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'payable');
  const r = await T.exodusPayout(wallet);
  assert.equal(r.exits.length, 1, 'the already-exited call is skipped, the other sent');
  assert.deepEqual(chain.sent.map((t) => [t.to, t.data]), [
    [CORE, '0xeeeeeeee02'],
    [CORE, '0x1b258d50' + word(1) + word(BigInt(TO))],
    [CORE, '0x1b258d50' + word(3) + word(BigInt(TO))],
  ]);
  assert.ok(chain.sent.every((t) => t.value === 0n));
  assert.ok(asked.some((u) => u.endsWith('/exodus')) && asked.filter((u) => u.includes('nullifier=')).length === 3);
});

test('the refund of a spend the connected account posted is withdrawn with the payout: to that account when it is not the payout address', async () => {
  const refund = 40n * 10n ** 10n;
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n }, credit: { 1: refund } });
  T.configure({ owner: () => POSTER });
  try {
    assert.equal((await T.exodusStatus(wallet)).stage, 'payable');
    const r = await T.exodusPayout(wallet);
    assert.deepEqual(chain.sent.map((t) => [t.to, t.data]), [
      [CORE, '0xeeeeeeee01'], [CORE, '0xeeeeeeee02'],
      [CORE, '0x1b258d50' + word(1) + word(BigInt(TO))],
      [CORE, '0x1b258d50' + word(1) + word(BigInt(POSTER))],
    ], 'each withdrawal names the address it pays: the payout address, then the poster');
    assert.deepEqual(r.withdrawals.map((w) => [w.asset, w.to, w.amount]), [[1, TO, 5n], [1, POSTER, refund]]);
    assert.ok(chain.sent.every((t) => t.value === 0n));
    // nothing credited to the poster: no withdrawal for it
    reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n } });
    const none = await T.exodusPayout(wallet);
    assert.deepEqual(none.withdrawals.map((w) => w.to), [TO]);
    // no wallet connected at the payout: the payout address's own are withdrawn, and no poster is named
    reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n }, credit: { 1: refund } });
    T.configure({ owner: () => null });
    assert.deepEqual((await T.exodusPayout(wallet)).withdrawals.map((w) => w.to), [TO]);
  } finally { T.configure({ owner: () => TO }); }
});

// A wallet that sends a call Ethereum will refuse reports only that it was refused (the one-file page's `waitTx`: "Ethereum refused the transaction."),
// with no word of why. The exits a payout sent before it was interrupted are such calls when it is pressed again.
const refusedOnChain = (get) => async (tx) => {
  if (strip(tx.data).slice(0, 8) === 'eeeeeeee' && get().has(tx.data)) { chain.refused.push(tx.data); throw new Error('Ethereum refused the transaction.'); }
  chain.sent.push(tx); return { hash: '0x' + word(chain.sent.length) };
};
test('a payout pressed again after its exits landed sends no exit a second time and goes on to the withdrawal', async () => {
  for (const exitedText of [null, 'Every Ethereum endpoint failed (a.example: execution reverted; b.example: execution reverted).']) {
    reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n, 3: 7n }, exited: new Set(['0xeeeeeeee01', '0xeeeeeeee02']), asked: [], refused: [], exitedText });
    T.configure({ sendTx: refusedOnChain(() => chain.exited) });
    const stages = [];
    const r = await T.exodusPayout(wallet, { onStage: (s) => stages.push(s) });
    assert.deepEqual(chain.refused, [], 'no exit that Ethereum would refuse is sent: the wallet is not asked to pay gas for it');
    assert.deepEqual(chain.sent.map((t) => t.data), ['0x1b258d50' + word(1) + word(BigInt(TO)), '0x1b258d50' + word(3) + word(BigInt(TO))], 'what the earlier exits credited is withdrawn');
    assert.equal(r.exits.length, 0);
    assert.deepEqual(r.withdrawals.map((w) => [w.asset, w.amount]), [[1, 5n], [3, 7n]]);
    assert.deepEqual(stages, ['withdrawing', 'withdrawing'], 'the reader is not told an exit is being paid out');
  }
});
test('one exit landed before the page was closed: only the other is sent, then the withdrawal', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n }, exited: new Set(['0xeeeeeeee01']), asked: [], refused: [] });
  T.configure({ sendTx: refusedOnChain(() => chain.exited) });
  const r = await T.exodusPayout(wallet);
  assert.deepEqual(chain.sent.map((t) => t.data), ['0xeeeeeeee02', '0x1b258d50' + word(1) + word(BigInt(TO))]);
  assert.equal(r.exits.length, 1);
});
test('an exit that another one beat to the block (refused on Ethereum after it was sent) is passed over, and the withdrawal still runs', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n }, exited: new Set(), asked: [], refused: [] });
  // nothing has exited when the page asks; the first call is then refused in its block, because someone else's exit of the same notes landed first
  const landsFirst = new Set(['0xeeeeeeee01']);
  T.configure({ sendTx: async (tx) => { if (landsFirst.has(tx.data)) chain.exited.add(tx.data); return refusedOnChain(() => landsFirst)(tx); } });
  const r = await T.exodusPayout(wallet);
  assert.deepEqual(chain.refused, ['0xeeeeeeee01']);
  assert.deepEqual(chain.sent.map((t) => t.data), ['0xeeeeeeee02', '0x1b258d50' + word(1) + word(BigInt(TO))]);
  assert.equal(r.exits.length, 1);
});
test('an exit refused on Ethereum for another reason stops the payout, as before', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n }, exited: new Set(), asked: [], refused: [] });
  T.configure({ sendTx: refusedOnChain(() => new Set(['0xeeeeeeee01'])) });
  await assert.rejects(T.exodusPayout(wallet), /Ethereum refused the transaction/);
  assert.deepEqual(chain.sent, [], 'nothing after the refused exit is sent');
});

test('a payout the contract could not deliver: what it holds for an address is read, and sent on with withdraw(asset, address)', async () => {
  reset({ owed: { 1: 5n * 10n ** 17n, 3: 7n }, exited: new Set(), asked: [], refused: [] });
  T.configure({ sendTx: refusedOnChain(() => new Set()) });
  assert.deepEqual(await T.owedTo(TO), [{ asset: 1, amount: 5n * 10n ** 17n }, { asset: 3, amount: 7n }], 'only the assets with something held');
  await assert.rejects(T.owedTo('pay.wei'), /Enter an Ethereum \(0x\) address/);
  const sentOn = await T.collectOwed(1, TO);
  assert.deepEqual(chain.sent.map((t) => [t.to, t.data, t.value]), [[CORE, '0x1b258d50' + word(1) + word(BigInt(TO)), 0n]], 'one call, to the core, naming the address that is paid');
  assert.deepEqual([sentOn.asset, sentOn.to, sentOn.amount], [1, TO, 5n * 10n ** 17n]);
  // nothing held (someone sent it on already): nothing is sent
  chain.sent.length = 0;
  const none = await T.collectOwed(2, TO);
  assert.deepEqual([none.tx, chain.sent.length], [null, 0]);
});

test('an exit that fails for any other reason stops the payout', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY });
  T.configure({ sendTx: async () => { throw new Error('execution reverted: BadNote()'); } });
  await assert.rejects(T.exodusPayout(wallet), /BadNote/);
});

test('a leader whose frozen state does not hash to the contract\'s, or whose witness is off the frozen root, is refused before anything is sent', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY });
  T.configure({ sendTx: async (tx) => { chain.sent.push(tx); return { hash: '0x01' }; } });
  leaderState = () => '0x' + 'cd'.repeat(2264);
  await assert.rejects(T.exodusPayout(wallet), /frozen state that does not match Ethereum/);
  leaderState = () => '0x' + Buffer.from(STATE).toString('hex');
  leaderWitness = (nf) => witness(nf, { low: 'ff'.repeat(32) });   // the low record is above the nullifier
  await assert.rejects(T.exodusPayout(wallet), /witness that does not match the frozen chain/);
  leaderWitness = (nf) => witness(nf, { index: 16 });   // past the frozen tree's size
  await assert.rejects(T.exodusPayout(wallet), /witness that does not match/);
  leaderWitness = (nf) => witness(nf);
  assert.equal(chain.sent.length, 0);
});

test('with the page\'s other leaders as sources: a wrong state or witness from one is passed over and a good one taken, and with no leader on any source serves', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n } });
  T.configure({ sendTx: async (tx) => { chain.sent.push(tx); return { hash: '0x01' }; } });
  // the route's leader is wrong on both counts; a seat leader asked directly is right
  leaderState = () => '0x' + 'cd'.repeat(2264);
  leaderWitness = (nf) => witness(nf, { low: 'ff'.repeat(32) });
  const direct = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url); direct.push(u);
    if (!u.startsWith('https://seat.example')) return reply(503, {});
    if (/\/exodus\?nullifier=0x(11|22)/.test(u)) return reply(200, { nullifier: { witness: witness(u.slice(-64)) } });
    if (/\/exodus\?nullifier=/.test(u)) return reply(200, { nullifier: { witness: null } });
    if (u.endsWith('/exodus')) return reply(200, { stateBytes: '0x' + Buffer.from(STATE).toString('hex') });
    return reply(404, {});
  };
  try {
    T.configure({ exodusSources: async () => ['https://down.example/', 'https://seat.example', 'https://seat.example'] });
    const r = await T.exodusPayout(wallet);
    assert.equal(r.exits.length, 2);
    assert.ok(direct.includes('https://seat.example/exodus') && direct.includes('https://down.example/exodus'));
    assert.equal(direct.filter((u) => u === 'https://seat.example/exodus').length, 1, 'a source listed twice is asked once');
    // no leader on: the route refuses, a source still serves
    reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n } });
    const route = globalThis.__tacitV2.routeFetch;
    globalThis.__tacitV2.routeFetch = async () => { throw Object.assign(new Error('No leader is on.'), { noLeader: true }); };
    try { assert.equal((await T.exodusPayout(wallet)).exits.length, 2); } finally { globalThis.__tacitV2.routeFetch = route; }
    // every source wrong: refused, nothing sent
    reset({ now: 1_000_000n + 3_700n + DAY });
    T.configure({ exodusSources: async () => ['https://down.example'] });
    await assert.rejects(T.exodusPayout(wallet), /frozen state that does not match Ethereum/);
    assert.equal(chain.sent.length, 0);
  } finally {
    globalThis.fetch = realFetch; T.configure({ exodusSources: undefined });
    leaderState = () => '0x' + Buffer.from(STATE).toString('hex'); leaderWitness = (nf) => witness(nf);
  }
});

// ── recovery reads, from several endpoints ──
const nobodyAsked = (keysSeen) => assert.deepEqual(keysSeen, [], 'nothing was asked yet');
const watchKeys = () => { const seen = []; const spy = async (to, data) => { if (data.includes(BINDKEY) || data.includes(NK)) seen.push(data); return readChain(to, data); }; T.configure({ readAt: spy }); return seen; };
const honest = (over) => async (to, data) => {
  const sel = data.slice(2, 10);
  if (sel === '054f7d9c') return '0x' + word(over.frozen ?? 1);
  if (sel === '47885781') return '0x' + word(over.committed ?? chain.committed);
  return readChain(to, data);
};

test('the status follows what most endpoints say about the freeze', async () => {
  reset(); const seen = watchKeys();
  try {
    chain.endpoints = [readChain, honest({ frozen: 0 }), honest({ frozen: 0 })];
    assert.equal((await T.exodusStatus(wallet)).stage, 'committed');
    nobodyAsked(seen);
  } finally { T.configure({ readAt: readChain }); }
});

test('a bind is built once most endpoints show the commitment', async () => {
  reset(); const seen = watchKeys(); let built = 0;
  const w = { ...wallet, exodusBindCall: (...a) => { built++; return wallet.exodusBindCall(...a); } };
  try {
    chain.endpoints = [readChain, honest({ committed: 0 }), honest({ committed: 0 })];
    assert.equal((await T.exodusStatus(w)).stage, 'committed');
    store = new Map();
    await assert.rejects(T.exodus(w, TO, { pollMs: 1 }), /do not agree that your recovery commitment is on chain\. Nothing was sent/);
    assert.equal(built, 0); nobodyAsked(seen);
    assert.deepEqual(chain.sent.map((t) => strip(t.data).slice(0, 8)), ['47885781'], 'the commitment alone was sent');
  } finally { T.configure({ readAt: readChain }); }
});

test('too few endpoints answering is not agreement, and one that lags behind does not stop an exit', async () => {
  reset(); const seen = watchKeys(), down = async () => { throw new Error('down'); };
  try {
    chain.endpoints = [readChain, down, down];
    assert.equal((await T.exodusStatus(wallet)).stage, 'committed'); nobodyAsked(seen);
    chain.endpoints = [readChain, readChain, honest({ committed: 0, frozen: 0 })];
    assert.equal((await T.exodusStatus(wallet)).stage, 'bound');
    store = new Map(); chain.sent = [];
    await T.exodus(wallet, TO, { pollMs: 1 });
    assert.deepEqual(chain.sent.map((t) => strip(t.data).slice(0, 8)), ['47885781', 'aabbccdd'], 'committed, then bound');
  } finally { T.configure({ readAt: readChain }); }
});
