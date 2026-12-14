import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { __test as T } from '../dapp/starfish-v2-wallet.js';

const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const sha = (b) => createHash('sha256').update(b).digest();
const u64 = (n) => { const o = Buffer.alloc(8); o.writeBigUInt64BE(BigInt(n)); return o; };
const lh = (tag, n, items) => sha(Buffer.concat([Buffer.from('tacit-v2-list'), Buffer.from([tag]), u64(n), items]));
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

// a block with one output, two nullifiers, no deposits, and the Published log the contract would hold for it
const leaf = Buffer.alloc(32, 7), memo = Buffer.alloc(1152, 9), nfs = [Buffer.alloc(32, 1), Buffer.alloc(32, 2)], root = Buffer.alloc(32, 5);
const block = { height: 3, noteRoot: hex(root), leaves: [hex(leaf)], memos: [hex(memo)], nullifiers: nfs.map(hex), deposits: [] };
function log(b = block) {
  const pv = Buffer.alloc(32 * 17);
  root.copy(pv, 96);
  lh(1, 1, Buffer.concat([leaf, sha(Buffer.concat([Buffer.from('tacit-v2-memo'), memo]))])).copy(pv, 128);
  lh(2, 2, Buffer.concat(nfs)).copy(pv, 160);
  lh(4, b.deposits.length, Buffer.concat(b.deposits.map(d => Buffer.from(d.slice(2), 'hex')))).copy(pv, 224);
  const data = Buffer.concat([Buffer.from(word(64), 'hex'), Buffer.alloc(32), Buffer.from(word(pv.length), 'hex'), pv]);
  return { topics: [T.PUBLISHED_TOPIC, '0x' + word(b.height)], data: hex(data) };
}
const chain = '0x' + '11'.repeat(20);
const cfgWith = (logs) => T.configure({ getLogs: async () => logs, contracts: { chain } });

cfgWith([log()]);
await T.verifyBlocks([block]);
await assert.rejects(T.verifyBlocks([{ ...block, nullifiers: [hex(nfs[0])] }]), /nullifiers/, 'a node that hides a spend (or marks one) is caught');
await assert.rejects(T.verifyBlocks([{ ...block, nullifiers: [hex(nfs[0]), hex(Buffer.alloc(32, 3))] }]), /nullifiers/);
await assert.rejects(T.verifyBlocks([{ ...block, noteRoot: hex(Buffer.alloc(32, 6)) }]), /note root/);
await assert.rejects(T.verifyBlocks([{ ...block, memos: [hex(Buffer.alloc(1152, 1))] }]), /outputs/);
await assert.rejects(T.verifyBlocks([{ ...block, leaves: [], memos: [] }]), /outputs/);
cfgWith([]);
await assert.rejects(T.verifyBlocks([block]), /no record of block 3/, 'a height the chain has no log for is not accepted');
T.configure({ getLogs: null });
await assert.rejects(T.verifyBlocks([block]), /cannot read/, 'no log reader: fail closed');

// the first payout address a seed commits to is the only one it may commit to again
T.checkExodusPayout(null, '0x' + 'aa'.repeat(20));
T.checkExodusPayout('0x' + 'AA'.repeat(20), '0x' + 'aa'.repeat(20));
assert.throws(() => T.checkExodusPayout('0x' + 'aa'.repeat(20), '0x' + 'bb'.repeat(20)), /already committed.*earliest commitment/);

// forced-entry size boundary
T.checkForcedFits(new Uint8Array(T.MAX_FORCED_LEN));
assert.throws(() => T.checkForcedFits(new Uint8Array(T.MAX_FORCED_LEN + 1)), /Nothing was sent/);
assert.equal(T.MAX_FORCED_LEN, 126_976);

// force: a node that is down never stops the Ethereum transaction; an oversize payload never gets that far
{
  const sent = [];
  T.configure({ sendTx: async (tx) => { sent.push(tx); return '0x' + '00'.repeat(32); }, contracts: { chain } });
  globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
  const r = await T.force(null, new Uint8Array(40));
  assert.equal(sent.length, 1);
  assert.equal(r.nodeCheck, 'failed');
  await assert.rejects(T.force(null, new Uint8Array(T.MAX_FORCED_LEN + 1)), /over the/);
  assert.equal(sent.length, 1);
}

// an eviction is posted again, a refusal for good is not
assert.equal(T.needsRepost({ status: 'refused', error: 'the mempool is full, and a spend worth more to the leader took its place' }), true);
assert.equal(T.needsRepost({ status: 'missing' }), true);
assert.equal(T.needsRepost({ status: 'refused', error: 'the proof does not verify' }), false);
assert.equal(T.needsRepost({ status: 'queued' }), false);

// coverage: the primary deployment is always counted, a host's addition is a visible warning and never replaces one
T.configure({ chainId: 1, contracts: { chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83' }, exodusDeployments: () => [] });
assert.deepEqual([T.exodusCoverage().count, T.exodusCoverage().warnings], [1, []]);
const extra = { chainId: 8453, lander: '0x' + '22'.repeat(20), tac: '0x' + '01'.repeat(20), switchedTac: '0x' + '02'.repeat(20), dai: '0x' + '03'.repeat(20), wsteth: '0x' + '04'.repeat(20) };
T.configure({ exodusDeployments: () => [extra] });
const c = T.exodusCoverage();
assert.equal(c.count, 2);
assert.match(c.warnings[0], /added by the host/);
T.configure({ contracts: { chain: '0x' + '33'.repeat(20) }, exodusDeployments: () => [] });
assert.match(T.exodusCoverage().warnings.join(' '), /Pinned deployment/, 'a changed primary is a warning');
// a typed exit address: all-lower or all-upper is taken, mixed case must be its checksum; a declined confirm sends nothing
{
  const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
  T.configure({ keccak: keccak_256 });
  const a = '0x' + 'ab'.repeat(20), good = T.checksumAddress(a);
  T.checkTypedAddress(a); T.checkTypedAddress(good);
  const bad = good.replace(/[a-f]/, (ch) => ch.toUpperCase()) === good ? good.replace(/[A-F]/, (ch) => ch.toLowerCase()) : good.replace(/[a-f]/, (ch) => ch.toUpperCase());
  assert.throws(() => T.checkTypedAddress(bad), /bad checksum/);
  await assert.rejects(T.confirmSpend({ confirm: async () => false }, {}), /Nothing was sent/);
  await T.confirmSpend({ confirm: async () => true }, {});
}


// A second restart or another node has no receipt. Reposting the signed bytes can
// immediately resolve the payment. Do not mark it queued again or post it twice.
{
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const oldFetch = globalThis.fetch, oldCfg = globalThis.__tacitV2;
  const short = 'test-replay', key = 'tacit-v2-pending:' + short;
  const record = { id: 'ab', short, kind: 'send', payload: '0x1234' };
  const saved = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v),
  } });
  globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
  try {
    for (const poll of [true, false]) {
      saved.set(key, JSON.stringify([record]));
      const calls = [], stages = [];
      const receipt = { id: 'ab', status: 'landed', matched: 'effects', height: 6 };
      globalThis.fetch = async (url, init) => {
        const path = new URL(url).pathname;
        calls.push(path);
        if (path === '/receipt/ab') return { ok: false, status: 404 };
        assert.deepEqual(JSON.parse(init.body), { payload: record.payload });
        return { ok: true, json: async () => receipt };
      };
      const options = { timeoutMs: 0, onStage: (stage) => stages.push(stage) };
      if (poll) assert.deepEqual(await T.waitReceipt({ ...record }, options), receipt);
      else assert.deepEqual(await T.reconcilePending({ shortAddress: () => short }, options), []);
      assert.deepEqual(calls, ['/receipt/ab', '/spend']);
      assert.deepEqual(stages, ['retrying', 'landed']);
      assert.deepEqual(T.pendingRead(short), []);
    }
  } finally {
    globalThis.fetch = oldFetch;
    globalThis.__tacitV2 = oldCfg;
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  }
}

// A refusal without explicit confirmation must never open the transaction prompt.
// An unavailable node must not prevent a direct queue submission.
{
  const old = globalThis.fetch, oldCfg = globalThis.__tacitV2;
  const sent = [];
  T.configure({ sendTx: async tx => { sent.push(tx); return '0x' + 'ab'.repeat(32); }, contracts: { chain } });
  globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
  try {
    const force = () => T.force(null, new Uint8Array(40));
    for (const [status, body] of [
      [400, { error: 'a note it spends, or its deposit, is spent' }],
      [400, { error: 'the proof does not verify' }],
      [200, { status: 'refused' }],
    ]) {
      globalThis.fetch = async () => Response.json(body, { status });
      await assert.rejects(force, /refused/i);
      assert.equal(sent.length, 0);
    }
    for (const status of [502, 503, 429]) {
      globalThis.fetch = async () => Response.json({ error: 'unavailable' }, { status });
      assert.equal((await force()).nodeCheck, 'failed');
    }
    assert.equal(sent.length, 3);
    globalThis.fetch = async () => Response.json({ hash: '0x01' });
    assert.equal((await force()).hash, '0x01');
    assert.equal(sent.length, 4);

    const wallet = { height: () => 2, scan() {} };
    const record = Buffer.alloc(128);
    record.fill(7, 64, 96);
    const published = { ...block, deposits: [hex(record)] };
    cfgWith([log(published)]);
    const unknown = 'the spend names a note root no block ended at';
    let reason = unknown;
    globalThis.fetch = async url => {
      const path = new URL(url).pathname;
      if (path === '/state') return Response.json({ height: 3 });
      if (path === '/blocks') return Response.json({ blocks: [published] });
      if (path === '/forced') return Response.json({ error: reason }, { status: 400 });
      return Response.json({});
    };
    // Two readers share a scan, a different wallet does not. A rejected
    // scan must release all waiters and let the next refresh try again.
    let height = 2, reads = 0, applies = 0, bad = true;
    const shared = {
      height: () => height,
      scan() { applies++; if (bad) throw new Error('wrong root'); height++; },
      shortAddress: () => 'test',
    };
    const fetchPage = globalThis.fetch;
    globalThis.fetch = async url => {
      if (new URL(url).pathname === '/state') reads++;
      return fetchPage(url);
    };
    const failed = await Promise.allSettled([T.scanWallet(shared), T.scanWallet(shared), T.scanWallet(wallet)]);
    assert.deepEqual(failed.map(x => x.status), ['rejected', 'rejected', 'fulfilled']);
    assert.match(failed[0].reason.message, /wrong root/);
    assert.deepEqual([reads, applies, height], [2, 1, 2]);
    bad = false;
    reads = 0;
    // Stop at the first send stage, before resolving a recipient or proving.
    const sending = { onStage(stage) { if (stage === 'sending') throw new Error('ready to send'); } };
    await Promise.all([T.scanWallet(shared), T.scanWallet(shared),
      assert.rejects(T.send(shared, 1, 1n, '', sending), /ready to send/)]);
    assert.deepEqual([reads, applies, height], [2, 2, 3], 'send rechecks height after joining the refresh');
    // Send must still verify its own scan if the refresh failed.
    height = 2;
    bad = true;
    await Promise.all([assert.rejects(T.scanWallet(shared), /wrong root/),
      assert.rejects(T.send(shared, 1, 1n, '', sending), /wrong root/)]);
    assert.deepEqual([applies, height], [4, 2], 'persistent failure stops Send');
    bad = false;
    let attempts = 0;
    globalThis.fetch = async url => {
      if (new URL(url).pathname === '/state' && ++attempts === 1) throw new Error('timeout');
      return fetchPage(url);
    };
    await Promise.all([assert.rejects(T.scanWallet(shared)),
      assert.rejects(T.send(shared, 1, 1n, '', sending), /ready to send/)]);
    assert.deepEqual([attempts, applies, height], [2, 5, 3], 'a transient refresh failure can recover');
    globalThis.fetch = fetchPage;

    await T.scanWallet(wallet);
    const payload = new Uint8Array(65 + 10 * 32);
    payload.fill(3, 65 + 96, 65 + 128);
    const prompts = [];
    const confirmAnyway = why => { prompts.push(why); return true; };
    await assert.rejects(T.force(wallet, payload, { confirmAnyway: () => false }), /No transaction/);
    assert.equal(sent.length, 4);
    await T.force(wallet, payload, { confirmAnyway });
    assert.deepEqual(prompts, [unknown]);
    assert.equal(sent.length, 5);
    reason = 'a note it spends, or its deposit, is spent';
    await T.force(wallet, payload, { confirmAnyway });
    assert.deepEqual(prompts, [unknown, reason]);
    assert.equal(sent.length, 6);

    payload.set(nfs[0], 65 + 128);
    await assert.rejects(T.force(wallet, payload, { confirmAnyway }), /wallet verified/);
    const late = { height: () => 2, scan() {} };
    await assert.rejects(T.force(late, payload, { confirmAnyway: async () => {
      await T.scanWallet(late);
      return true;
    } }), /wallet verified/);
    const deposit = new Uint8Array(113 + 10 * 32);
    deposit[64] = 1;
    deposit.fill(7, 81, 113);
    await assert.rejects(T.force(wallet, deposit, { confirmAnyway }), /wallet verified/);
    assert.equal(prompts.length, 2);
    assert.equal(sent.length, 6);
    globalThis.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(T.force(wallet, payload, { confirmAnyway }), /wallet verified/);
    await assert.rejects(T.force(null, payload, { refusal: reason, confirmAnyway: () => false }), /No transaction/);
    assert.equal(sent.length, 6);
    assert.equal((await force()).nodeCheck, 'failed');
    assert.equal(sent.length, 7);
  } finally {
    globalThis.fetch = old;
    globalThis.__tacitV2 = oldCfg;
  }
}
console.log('starfish v2 wallet guards: ok');
