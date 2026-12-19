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
import { addressOf, send } from '../tacit-leader/rpc.mjs';
import { landCover } from '../starfish-leader/fees.mjs';
import { sendDurable, recoverTransaction } from '../starfish-leader/durable-send.mjs';

// Exercise the actual wiring without starting the long-running leader or opening a socket.
const src = readFileSync(new URL('../starfish-leader/leader.mjs', import.meta.url), 'utf8');
function section(start, end) {
  const i = src.indexOf(start), j = src.indexOf(end, i);
  assert.ok(i >= 0 && j > i, 'missing leader section ' + start);
  return src.slice(i, j);
}
const wiring = section('let txLock =', 'const sendJournaled =') +
  section('const REFILL_BELOW =', '// when each waiting entry') + '\n({ refreshFee, withTxLock })';

const testKey = '01'.repeat(32); // Synthetic signer, only used with in-memory RPC.
const me = addressOf(testKey).toLowerCase(), E = 10n ** 18n;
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
  return { restart, state, sends, logs, broadcasts, checks, store, file, rpc };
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

// The settlement uses the real sender and durable checkpoint. Model one pending
// approval and one settlement. Only the simulated RPC can "mine" either one.
function stalledLeader(t) {
  const f = setup(t);
  const options = { chainId: 1, gas: 100000, baseFee: 1n, tip: 1n };
  const cost = 300000n; // gas limit * (2 * base fee + tip)
  const chain = { next: 7, pendingApproval: false, balance: E / 2n, mined: null };
  const rawSends = [], outcomes = [];
  let approvalRaw;
  const original = f.rpc.call;
  f.rpc.call = async (method, args) => {
    if (method === 'eth_getBalance') return '0x' + chain.balance.toString(16);
    if (method === 'eth_getTransactionCount') {
      const pending = args[1] === 'pending' && chain.pendingApproval;
      return '0x' + (chain.next + Number(pending)).toString(16);
    }
    if (method === 'eth_getTransactionReceipt') return args[0] === chain.mined?.transactionHash ? chain.mined : null;
    if (method !== 'eth_sendRawTransaction') return original(method, args);
    const raw = args[0], hash = hexOf(keccak_256(bytesOf(raw)));
    const saved = f.store.load();
    if (raw === approvalRaw) {
      chain.pendingApproval = true;
      return hash;
    }
    rawSends.push(raw);
    if (raw !== saved.attempts[0].raw) throw Error('unexpected replacement');
    if (chain.balance < cost) {
      outcomes.push('underfunded');
      throw Error('insufficient funds');
    }
    if (Number(saved.nonce) > chain.next) {
      outcomes.push('gap');
      // Lose the first broadcast reply so sendDurable immediately enters recovery.
      if (rawSends.length === 1) throw Error('lost reply');
      return hash;
    }
    if (Number(saved.nonce) < chain.next) throw Error('nonce too low');
    outcomes.push('mined');
    chain.mined = { status: '0x1', transactionHash: hash };
    chain.next++;
    return hash;
  };
  const settle = () => sendDurable(f.rpc, testKey, journal.to, bytesOf(journal.data),
    { ...options, store: f.store, intent: journal.intent });
  const approveAndStop = () => send(f.rpc, testKey, WSTETH, bytesOf(approve(WSTETH)[1]),
    { ...options, wait: false, beforeBroadcast(tx) {
      assert.equal(tx.nonce, '7');
      approvalRaw = tx.raw;
    } });
  return { ...f, chain, rawSends, outcomes, settle, approveAndStop, cost };
}

for (const gap of [true, false]) {
  test(gap ? 'dropped approval below settlement nonce stalls recovery until the predecessor lands'
    : 'insufficient ETH blocks both settlement and self-refill until outside funding arrives', async t => {
    const f = stalledLeader(t);
    if (gap) {
      // Model stopping immediately after approval broadcast, before its receipt.
      await f.approveAndStop();
      assert.equal(f.chain.pendingApproval, true);
      assert.equal(f.store.load(), null);
    } else {
      // An earlier cover check passed. Inject a shortfall before broadcast.
      assert.equal(landCover({ have: f.chain.balance, base: 1n, tip: 1n, gas: 100000 }), null);
      f.chain.balance = f.cost - 1n;
    }
    await assert.rejects(f.settle(), e => e.transactionPending === true);
    const saved = f.store.load();
    assert.equal(saved.nonce, gap ? '8' : '7');
    assert.equal(saved.attempts.length, 1);
    assert.equal(saved.receipt, undefined);
    f.chain.pendingApproval = false; // the simulated pool has dropped the approval
    const leader = f.restart();
    for (let pass = 0; pass < 3; pass++) {
      await leader.refreshFee(true);
      f.state.now += 300000;
    }
    assert.equal(f.state.fees, 3);
    assert.deepEqual(f.logs.map(l => l.refillFailed), Array(3).fill(WSTETH));
    assert.deepEqual(f.sends, []);
    assert.equal(f.chain.next, 7);
    assert.deepEqual(f.store.load(), saved);
    // Initial broadcast, immediate recovery, then three eligible passes.
    assert.deepEqual(f.rawSends, Array(5).fill(saved.attempts[0].raw));
    assert.deepEqual(f.outcomes, Array(5).fill(gap ? 'gap' : 'underfunded'));

    if (gap) f.chain.next++; // earlier transaction now confirmed outside this leader
    else f.chain.balance = E / 2n; // external funding, still below the refill trigger
    await leader.refreshFee(true);
    assert.deepEqual(f.sends, []); // rebroadcast alone does not unlock the sender
    assert.equal(f.chain.next, gap ? 9 : 8);
    assert.equal(f.chain.mined.transactionHash, saved.attempts[0].hash);
    f.state.now += 300000;
    await leader.refreshFee(true);
    assert.deepEqual(f.sends, [approve(WSTETH), [ZROUTER, route]]);
    assert.deepEqual(f.store.load(), { ...saved, receipt: f.chain.mined });
    assert.deepEqual(await f.settle(), f.chain.mined);
    assert.deepEqual(f.rawSends, Array(6).fill(saved.attempts[0].raw));
  });
}
