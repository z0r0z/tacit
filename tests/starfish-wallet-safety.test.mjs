// Money-path guards of the Starfish wallet: a leader answering 200 with no id does not erase the only copy of a proven send; a swap is marked done only once
// its run is mined, and a row marked done whose escrow still holds DAI shows again; a forced entry is waited for and not paid twice; one "reverted" is read again.
//   node --test tests/starfish-wallet-safety.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createHash } from 'node:crypto';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
let answer = { spend: null, forced: null };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  if (String(url).endsWith('/spend')) return answer.spend();
  if (String(url).endsWith('/forced')) return answer.forced ? answer.forced() : reply(200, { status: 'ok' });
  return reply(404, {});
};
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const rows = () => JSON.parse(store.get('tacit-v2-pending:cafe') || '[]');
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

test('a leader that answers 200 with no id leaves the proven send kept (unsent), not erased', async () => {
  store = new Map();
  answer = { spend: () => reply(200, { status: 'queued' }) };
  const spent = { payload: () => new Uint8Array(400).fill(0xab) };
  await assert.rejects(T.announce(spent, { short: 'cafe', pending: { kind: 'send' } }, false), /did not take the spend/);
  assert.equal(rows().length, 1);
  assert.ok(String(rows()[0].id).startsWith('local:'));
  assert.equal(rows()[0].status, 'unsent');
});

const intent = { asset: '0x' + word(3), amount: 5n * 10n ** 18n, bounty: 0n, calls: [], outTokens: [], minOuts: [], to: '0x' + 'ee'.repeat(20), refund: '0x' + 'ee'.repeat(20), deadline: 4_000_000_000n, nonce: 7n, canceller: '0x' + '00'.repeat(20) };
let balanceOf = [];
let receipts = [], sent = 0, escrowDai = 0n, ranV = 0n, owedV = 0n, readFails = null, sendFails = null;
T.configure({
  exitAndCall: true, pollMs: 1,
  sendTx: async () => { if (sendFails) throw sendFails; sent++; return '0x' + String(sent).padStart(64, '0'); },
  txStatus: async () => receipts.shift() ?? null,
  read: async (to, data) => { if (data.startsWith('0x70a08231')) balanceOf.push(String(to).toLowerCase()); if (readFails && data.startsWith(readFails.sel)) throw readFails.err; return '0x' + word(data.startsWith('0x70a08231') ? escrowDai : data.startsWith('0xabbdf9af') ? ranV : data.startsWith('0xa7bd6f1b') ? owedV : 0n); },
});

test('a swap run that Ethereum refuses throws (it is not marked done); a mined one says so', async () => {
  receipts = ['reverted', 'reverted'];
  await assert.rejects(T.executeIntent(intent), /refused the swap/);
  receipts = ['mined'];
  assert.equal((await T.executeIntent(intent)).outcome, 'mined');
  receipts = ['reverted', 'mined'];
  assert.equal((await T.refundIntent(intent)).outcome, 'mined', 'one endpoint\'s "reverted" is read again');
});

test('a kept swap of TAC is read in TAC, not in DAI', async () => {
  balanceOf = []; escrowDai = 5n * 10n ** 18n;
  await T.intentStatusOf({ escrow: '0x' + '48'.repeat(20), intent: { ...intent, asset: '0x' + word(2) } });
  assert.deepEqual([...new Set(balanceOf)], ['0xa1313eb9f3a445606d9583bcac3ebeb56a858279']);
});

test('a row marked done whose escrow still holds DAI is not shown as done', async () => {
  escrowDai = 5n * 10n ** 18n;
  const st = await T.intentStatusOf({ escrow: '0x' + '44'.repeat(20), status: 'done', intent });
  assert.equal(st.state, 'ready');
  escrowDai = 0n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '44'.repeat(20), status: 'done', intent })).state, 'done');
});

test('an empty escrow whose intent ran shows as done, even from another browser (no done mark); one that has not run waits', async () => {
  escrowDai = 0n; owedV = 0n;
  ranV = 1n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '45'.repeat(20), intent })).state, 'done');
  ranV = 0n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '45'.repeat(20), intent })).state, 'waiting');
});

test('what the core credited the escrow counts toward it: a swap the core paid by credit is ready', async () => {
  escrowDai = 0n; ranV = 0n; owedV = 5n * 10n ** 18n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '46'.repeat(20), intent })).state, 'ready');
  owedV = 0n;
});

test('an empty escrow past its deadline has nothing left to press and is done; one that holds funds then is to refund', async () => {
  const late = { ...intent, deadline: 1000n };
  escrowDai = 0n; ranV = 0n; owedV = 0n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '47'.repeat(20), intent: late })).state, 'done');
  escrowDai = 2n;
  assert.equal((await T.intentStatusOf({ escrow: '0x' + '47'.repeat(20), intent: late })).state, 'refundable');
  escrowDai = 0n;
});

test('a forced entry is waited for, recorded, and a second press does not pay again', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(64) + '00' + 'cd'.repeat(600);
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:x', kind: 'send', payload, acceptedAt: 0, status: 'unsent' }]));
  const wallet = { shortAddress: () => 'cafe' };
  receipts = ['mined'];
  const before = sent;
  const r = await T.force(wallet, payload);
  assert.equal(r.outcome, 'mined');
  assert.equal(sent, before + 1);
  assert.ok(rows()[0].forcedTx, 'the forced transaction is kept with the row');
  await assert.rejects(T.force(wallet, payload), /already forced/);
  assert.equal(sent, before + 1, 'no second transaction');
});

test('a posted transaction whose outcome was never seen is looked up again: a refused one takes its card row with it and can be posted again', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(64) + '00' + 'cd'.repeat(600);
  const saved = { id: 'local:y', kind: 'send', payload, acceptedAt: 0, status: 'unsent', forced: true, forcedTx: '0x' + '99'.repeat(32), forcedOutcome: null, activity: { kind: 'send', asset: 1, units: '5' } };
  const card = () => JSON.parse(store.get('tacit-v2-activity:cafe') || '[]');
  store.set('tacit-v2-pending:cafe', JSON.stringify([saved]));
  store.set('tacit-v2-activity:cafe', JSON.stringify([{ id: 'local:y', kind: 'send', asset: 1, units: '5', txHash: saved.forcedTx, state: 'open', marks: { body: null, out: [], nf: [] } }]));
  const wallet = { shortAddress: () => 'cafe' };
  receipts = [];
  await assert.rejects(T.force(wallet, payload), /already forced/, 'still unknown: no second escrow');
  receipts = ['reverted', 'reverted'];
  await T.reconcilePending(wallet);
  assert.equal(rows()[0].forcedOutcome, 'reverted');
  assert.deepEqual(card(), [], 'the row the post drew is gone');
  receipts = ['mined'];
  const before = sent;
  assert.equal((await T.force(wallet, payload)).outcome, 'mined');
  assert.equal(sent, before + 1, 'posted again');
  assert.equal(card()[0].txHash, rows()[0].forcedTx, 'the new row follows its transaction');
});

test('one endpoint is enough only where the page says so ("Trust only my own node"); nothing else lowers the two-endpoint rule', async () => {
  const w = (n) => '0x' + word(n), to = '0x' + '11'.repeat(20);
  try {
    // the page says nothing: one answer is too few, for a contract setting and for a price
    T.configure({ quorum: undefined, readEach: async () => [w(7)] });
    await assert.rejects(T.readWordQuorum(to, 'abcdef01'), /Too few Ethereum endpoints agreed/);
    await assert.rejects(T.readAgreedWord(to, 'abcdef01'), /Too few Ethereum endpoints answered for a price/);
    // the page says one is enough: the one answer is taken
    T.configure({ quorum: () => 1, readEach: async () => [w(7)] });
    assert.equal(await T.readWordQuorum(to, 'abcdef01'), word(7));
    assert.equal(await T.readAgreedWord(to, 'abcdef01'), 7n);
    // the tie rule stands even then: two endpoints that differ are never settled by taking one
    T.configure({ quorum: () => 1, readEach: async () => [w(7), w(9)] });
    await assert.rejects(T.readWordQuorum(to, 'abcdef01'), /Too few Ethereum endpoints agreed/);
    // only the number 1 lowers the rule: anything else, or a page whose answer throws, keeps two
    for (const q of [() => 0, () => 2, () => '1', () => true, () => null, () => { throw new Error('boom'); }]) {
      T.configure({ quorum: q, readEach: async () => [w(7)] });
      await assert.rejects(T.readWordQuorum(to, 'abcdef01'), /Too few Ethereum endpoints agreed/);
    }
  } finally { T.configure({ quorum: undefined }); }
});

test('one endpoint that gives another value for a contract setting does not stop the wallet; a tie does', async () => {
  const w = (n) => '0x' + word(n);
  T.configure({ readEach: async () => [w(7), w(7), w(9)] });
  assert.equal(await T.readWordQuorum('0x' + '11'.repeat(20), 'abcdef01'), word(7));
  T.configure({ readEach: async () => [w(7), w(9)] });
  await assert.rejects(T.readWordQuorum('0x' + '11'.repeat(20), 'abcdef01'), /Too few Ethereum endpoints agreed/);
  T.configure({ readEach: async () => [w(7), null, w(7)] });
  assert.equal(await T.readWordQuorum('0x' + '11'.repeat(20), 'abcdef01'), word(7));
});

test('a deposit is posted only from the address it names for its refund: from another account nothing is sent', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(64) + '01' + 'cd'.repeat(600);   // flag 1: the spend carries a deposit
  const other = '0x' + 'ab'.repeat(20);
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:d', kind: 'deposit', payload, acceptedAt: 0, status: 'refused', reclaim: { refund: other } }]));
  const wallet = { shortAddress: () => 'cafe' }, OWNER = '0x' + '5e'.repeat(20);
  T.configure({ owner: () => OWNER });
  const before = sent;
  await assert.rejects(T.force(wallet, payload), new RegExp(`Only ${T.checksumAddress(other)} can post this deposit.*No transaction was sent`));
  assert.equal(sent, before, 'nothing was sent');
  assert.ok(!rows()[0].forcedTx, 'and nothing is marked as posted');
  // from the account the deposit names, it goes
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:d', kind: 'deposit', payload, acceptedAt: 0, status: 'refused', reclaim: { refund: OWNER } }]));
  receipts = ['mined'];
  assert.equal((await T.force(wallet, payload)).outcome, 'mined');
  assert.equal(sent, before + 1);
});

test('a forced post asks the page for a review first, and a "no" posts nothing', async () => {
  store = new Map();
  const payload = '0x' + '00'.repeat(64) + '00' + 'cd'.repeat(600);
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:y', kind: 'send', payload, acceptedAt: 0, status: 'unsent' }]));
  const wallet = { shortAddress: () => 'cafe' };
  const before = sent; let shown = null;
  await assert.rejects(T.force(wallet, payload, { confirmPost: async (x) => { shown = x; return false; } }), /Nothing was posted/);
  assert.equal(sent, before, 'nothing was sent');
  assert.ok(shown && shown.bytes > 600, 'the sheet is told how much is posted');
  receipts = ['mined'];
  const r = await T.force(wallet, payload, { confirmPost: async () => true });
  assert.equal(r.outcome, 'mined');
  assert.equal(sent, before + 1);
});

test('a reclaim the contract would refuse (DepositQueued) is not sent', async () => {
  store = new Map();
  const row = { id: 'local:r', kind: 'deposit', payload: '0x' + 'ab'.repeat(40), reclaim: { asset: '0x' + word(3), shares: 5n, amount: 5n, body: '0x' + '11'.repeat(40), refund: '0x' + 'ee'.repeat(20) } };
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ ...row, reclaim: { ...row.reclaim, shares: '5', amount: '5' } }]));
  const wallet = { shortAddress: () => 'cafe' };
  const before = sent;
  readFails = { sel: '0x', err: Object.assign(new Error('execution reverted: 0x3c8046cf'), { revert: true }) };
  await assert.rejects(T.reclaim(wallet, 'local:r'), /forced entry for this deposit is queued/);
  assert.equal(sent, before);
  readFails = null;
  receipts = ['mined'];   // the page waits for Ethereum's answer; without one it would wait its full three minutes
  const r = await T.reclaim(wallet, 'local:r');
  assert.ok(r.txHash); assert.equal(r.outcome, 'mined'); assert.equal(sent, before + 1);
});

test('a recovery address written down binds only when Ethereum has its commitment: a record with none behind it does not lock the exit', async () => {
  T.configure({ keccak: (b) => createHash('sha256').update(b).digest() });
  const MINE = '0x' + 'ee'.repeat(20), OTHER = '0x' + 'bad0'.repeat(10);
  // the commitment a call carries is its last 32 bytes: here, the address it commits to, so the chain below can be asked about each
  const wallet = { shortAddress: () => 'beef', exodusCommitCalls: (to, elsewhere) => JSON.stringify(Array.from({ length: elsewhere.length + 1 }, () => ({ to: '0x' + '11'.repeat(20), data: '0x47885781' + Buffer.from(to).toString('hex').padStart(64, '0') }))) };
  let committed = new Set();
  T.configure({ readAt: async (to, data) => (data.startsWith('0x47885781') ? '0x' + word(committed.has('0x' + data.slice(-40)) ? 1_700_000_000n : 0n) : '0x' + word(0n)) });
  sendFails = Object.assign(new Error('User rejected the request.'), { code: 4001 });
  try {
    // Ethereum holds a commitment to the other address: the exit is refused, as before, and says where it was committed
    store = new Map([['tacit-v2-exodus-payout:beef', OTHER]]); committed = new Set([OTHER]);
    await assert.rejects(T.exodus(wallet, MINE, { pollMs: 1 }), /already committed its recovery to 0xbad0/);
    // nothing on Ethereum for it (its commit never reached a block, or the record came from a file): the exit goes on to the wallet prompt
    committed = new Set();
    await assert.rejects(T.exodus(wallet, MINE, { pollMs: 1 }), /rejected|cancel/i);
    assert.equal(store.get('tacit-v2-exodus-payout:beef'), OTHER, 'the record is replaced only once a commit goes out');
    // the same address as the record: no read is needed, and the exit goes on
    store = new Map([['tacit-v2-exodus-payout:beef', MINE]]);
    await assert.rejects(T.exodus(wallet, MINE, { pollMs: 1 }), /rejected|cancel/i);
    // the chain cannot be read: the exit does not start on a guess
    store = new Map([['tacit-v2-exodus-payout:beef', OTHER]]);
    T.configure({ readAt: async () => { throw new Error('no endpoint answered'); } });
    await assert.rejects(T.exodus(wallet, MINE, { pollMs: 1 }), /no endpoint answered/);
  } finally { sendFails = null; T.configure({ readAt: undefined }); }
});

test('a refused wallet prompt on the emergency exit does not lock the payout address', async () => {
  store = new Map();
  T.configure({ keccak: (b) => createHash('sha256').update(b).digest() });
  const TO = '0x' + 'ee'.repeat(20);
  const wallet = { shortAddress: () => 'beef', exodusCommitCalls: (to, elsewhere) => JSON.stringify(Array.from({ length: elsewhere.length + 1 }, () => ({ to: '0x' + '11'.repeat(20), data: '0x' + 'aa'.repeat(36) }))) };
  sendFails = Object.assign(new Error('User rejected the request.'), { code: 4001 });
  await assert.rejects(T.exodus(wallet, TO, { pollMs: 1 }), /rejected|cancel/i);
  assert.equal(store.get('tacit-v2-exodus-payout:beef'), undefined, 'a refused prompt locks nothing');
  sendFails = null;
});

// A chain whose blocks come every ten minutes and whose tip moves each time the page asks for the latest block; the commit was mined just before block 100.
const simChain = () => {
  const T0 = 1_800_000_000, committedAt = T0 - 300, at = (n) => T0 + (n - 100) * 600;
  let tip = 99;
  const block = (n) => ({ number: '0x' + n.toString(16), timestamp: '0x' + at(n).toString(16) });
  T.configure({
    exodusConfirmations: 2,
    getBlock: async (tag) => block(tag === 'latest' ? ++tip : parseInt(tag, 16)),
    readAt: async (to, data) => '0x' + word(data.length > 10 ? committedAt : 1),   // commits(c), then frozen()
    readEach: async (to, data) => Array(3).fill('0x' + word(data.length > 10 ? committedAt : 1)),   // the same, from each of three endpoints
  });
  return { committedAt: BigInt(committedAt) };
};
const onePair = [{ to: '0x' + '11'.repeat(20), data: '0x' + 'aa'.repeat(36), chainId: 1 }];

test('the wait for the hour ends only on readings from a settled block that is itself past it; cancelling stops it', async () => {
  try {
    const { committedAt } = simChain();
    const first = await T.exodusReads({}, onePair, new Map(), { pollMs: 1 });
    assert.ok(first[0].now < committedAt + 3600n, 'right after the commit the hour has not passed');
    const seen = [];
    const reads = await T.exodusReadsPast({}, onePair, new Map(), { pollMs: 1, onStage: (s) => seen.push(s) }, first[0].committed + 3600n, first);
    assert.ok(reads[0].now >= committedAt + 3600n, 'the readings handed to the bind are past the hour');
    assert.ok(seen.includes('waiting') && seen.includes('settling'), 'it waited for the hour, then for a settled block past it');
    const stop = new AbortController(); stop.abort();
    await assert.rejects(T.exodusReadsPast({}, onePair, new Map(), { pollMs: 1, signal: stop.signal }, committedAt + 3600n, first), /cancelled/);
  } finally { T.configure({ getBlock: undefined, readAt: undefined, readEach: undefined }); }
});

test('the emergency exit binds with readings taken after the hour, so a page left open does not fail at the last step', async () => {
  store = new Map();
  try {
    const { committedAt } = simChain();
    T.configure({ keccak: (b) => createHash('sha256').update(b).digest() });
    let bound = null;
    const wallet = {
      shortAddress: () => 'beef',
      exodusCommitCalls: () => JSON.stringify(onePair.map(({ to, data }) => ({ to, data }))),
      exodusBindCall: (to, elsewhere, readings) => { bound = readings; return new Uint8Array([0x12, 0x34]); },
    };
    const before = sent, stages = [];
    const r = await T.exodus(wallet, '0x' + 'ee'.repeat(20), { pollMs: 1, onStage: (s) => stages.push(s) });
    assert.equal(sent, before + 2, 'one commit and one bind');
    assert.ok(stages.includes('waiting'), 'the page waited for the hour');
    const view = new DataView(bound.buffer, bound.byteOffset, bound.byteLength);
    assert.equal(view.getBigUint64(28), committedAt, 'the reading holds the commit time');
    assert.ok(view.getBigUint64(36) >= committedAt + 3600n, 'the reading is of a block past the hour: the wallet refuses a bind built from an earlier one');
    assert.equal(r.revealAt, committedAt + 3600n);
  } finally { T.configure({ getBlock: undefined, readAt: undefined, readEach: undefined }); }
});
