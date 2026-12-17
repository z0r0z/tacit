// Offline integration of the leader's fee refresh, refill sends and settlement journal.
// node --require ./tools/noweb.cjs --test tests/starfish-refill-recovery.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { bytesOf, hexOf } from '../starfish-leader/abi.mjs';
import { refillPass, DAI, WSTETH, ZQUOTER, ZROUTER } from '../starfish-leader/refill.mjs';
import { transactionStore } from '../starfish-leader/transaction-store.mjs';
import { recoverTransaction } from '../starfish-leader/durable-send.mjs';

// Exercise the actual wiring without starting the long-running leader or opening a socket.
const src = readFileSync(new URL('../starfish-leader/leader.mjs', import.meta.url), 'utf8');
function section(start, end) {
  const i = src.indexOf(start), j = src.indexOf(end, i);
  assert.ok(i >= 0 && j > i, 'missing leader section ' + start);
  return src.slice(i, j);
}
const wiring = section('let txLock =', 'const sendJournaled =') +
  section('const REFILL_BELOW =', '// when each waiting entry') + '\n({ refreshFee, withTxLock })';

const me = '0x' + 'ab'.repeat(20), E = 10n ** 18n;
const word = x => BigInt(x).toString(16).padStart(64, '0');
const attempts = ['0x0201', '0x0202'].map(raw => ({ raw, hash: hexOf(keccak_256(bytesOf(raw))) }));
const journal = { v: 1, chainId: '1', nonce: '7', from: me, to: '0x' + '11'.repeat(20),
  data: '0x01', intent: 'settlement:proof:0', attempts };
const receipt = { transactionHash: attempts[0].hash, status: '0x1' };
const approve = token => [token, '0x095ea7b3' + word(ZROUTER) + word(E)];
const route = '0xabcdef01' + word(me);

function setup(t, { dai = false, afterApproval } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'refill-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'transaction.json'), store = transactionStore(file);
  const state = { nonce: '0x7', receipt: null, now: 1800000000000, fees: 0 };
  const sends = [], logs = [], broadcasts = [], checks = [];
  const rpc = { async call(method, [arg]) {
    switch (method) {
      case 'eth_getTransactionReceipt':
        checks.push(arg);
        if (state.unread) throw Error('offline');
        return arg === receipt.transactionHash ? state.receipt : null;
      case 'eth_getTransactionCount': return state.nonce;
      case 'eth_sendRawTransaction': broadcasts.push(arg); return attempts[1].hash;
      case 'eth_getBlockByNumber': return { baseFeePerGas: '0x1' };
      case 'eth_getBalance': return '0x0';
      case 'eth_call':
        if (arg.to === ZQUOTER) {
          const amount = BigInt('0x' + arg.data.slice(10 + 4 * 64, 10 + 5 * 64));
          return '0x' + [1, 30, amount, E, 224, E, 0, 36].map(word).join('') + route.slice(2).padEnd(128, '0');
        }
        if (arg.data.startsWith('0x70a08231')) return '0x' + word(arg.to === WSTETH ? E : dai ? 2000n * E : 0);
        if (arg.to === WSTETH) return '0x' + word(E);
        if (arg.data === '0x50d25bcd') return '0x' + word(2000n * 10n ** 8n);
    }
    throw Error('unexpected RPC ' + method);
  } };
  function restart() {
    return runInNewContext(wiring, {
      env: { REFILL_BELOW_WEI: String(E) }, Date: { now: () => state.now },
      rpc, me, KEY: null, chainId: 1, transactions: transactionStore(file), recoverTransaction, refillPass,
      sendTx: async (_, key, to, data) => {
        sends.push([to, hexOf(data)]);
        if (to === WSTETH) afterApproval?.(store);
        return { transactionHash: '0x' + 'ee'.repeat(32) };
      },
      log: entry => logs.push(entry), said: String, FEE_REFRESH: 1000, suggestedTip: async () => 1n,
      terms: {}, FEE_TO: me, quote: () => ({}), node: async (method, path) => {
        assert.deepEqual([method, path], ['POST', '/fee']);
        state.fees++;
      },
    });
  }
  return { restart, state, sends, logs, broadcasts, checks, store, file };
}

test('restart rebroadcasts only the latest saved attempt and recognises an older receipt', async t => {
  const f = setup(t);
  f.store.save(journal);
  await f.restart().refreshFee(true);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.broadcasts, [attempts[1].raw]);
  assert.deepEqual(f.store.load(), journal);
  assert.equal(f.state.fees, 1);
  f.state.receipt = receipt;
  await f.restart().refreshFee(true);
  assert.deepEqual(f.sends, [approve(WSTETH), [ZROUTER, route]]);
  assert.deepEqual(f.store.load(), { ...journal, receipt });
  assert.deepEqual(f.broadcasts, [attempts[1].raw]);
});

for (const [reason, change, message] of [
  ['consumed nonce', f => { f.state.nonce = '0x8'; }, /nonce consumed/],
  ['unavailable receipt', f => { f.state.unread = true; }, /receipt unavailable/],
  ['mismatched sender', f => f.store.save({ ...journal, from: journal.to }), /sender mismatch/],
  ['damaged journal', f => writeFileSync(f.file, '{'), /transaction journal/],
]) {
  test(reason + ' blocks both assets and preserves the journal while fee updates continue', async t => {
    const f = setup(t, { dai: true });
    f.store.save(journal);
    change(f);
    const before = readFileSync(f.file);
    await f.restart().refreshFee(true);
    assert.deepEqual(f.sends, []);
    assert.deepEqual(f.broadcasts, []);
    assert.deepEqual(f.logs.map(l => l.refillFailed), [WSTETH, DAI]);
    for (const l of f.logs) assert.match(l.error, message);
    assert.deepEqual(readFileSync(f.file), before);
    assert.equal(f.state.fees, 1);
  });
}

test('receipt disappears after restart: remove stale confirmation and block until the next eligible pass', async t => {
  const f = setup(t);
  f.store.save({ ...journal, receipt });
  f.state.nonce = '0x8';
  const leader = f.restart();
  await leader.refreshFee(true);
  assert.deepEqual(f.store.load(), journal);
  f.state.receipt = receipt;
  f.state.now += 299999;
  await leader.refreshFee(true);
  assert.deepEqual(f.sends, []);
  f.state.now++;
  await leader.refreshFee(true);
  assert.deepEqual(f.sends, [approve(WSTETH), [ZROUTER, route]]);
  assert.equal(f.state.fees, 3);
});

test('a settlement appearing after approval gates the swap and allowance cleanup too', async t => {
  const f = setup(t, { afterApproval: store => store.save(journal) });
  f.state.nonce = '0x8';
  await f.restart().refreshFee(true);
  assert.deepEqual(f.sends, [approve(WSTETH)]);
  assert.deepEqual(f.broadcasts, []);
  assert.deepEqual(f.store.load(), journal);
  assert.deepEqual(f.checks, [...attempts, ...attempts].map(a => a.hash));
  assert.match(f.logs[0].error, /nonce consumed/);
  assert.equal(f.state.fees, 1);
});

test('a refill queued behind settlement checks the journal after acquiring the lock', async t => {
  const f = setup(t);
  const leader = f.restart();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const settlement = leader.withTxLock(async () => {
    await gate;
    f.store.save(journal);
  });
  const refresh = leader.refreshFee(true);
  // Let all immediate RPC promises drain while settlement still holds the lock.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.sends, []);
  f.state.nonce = '0x8';
  release();
  await Promise.all([settlement, refresh]);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.broadcasts, []);
  assert.match(f.logs[0].error, /nonce consumed/);
  assert.deepEqual(f.store.load(), journal);
});
