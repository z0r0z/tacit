import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { transactionStore } from '../starfish-leader/transaction-store.mjs';
import { sendDurable, recoverTransaction } from '../starfish-leader/durable-send.mjs';
import { send, addressOf } from '../tacit-leader/rpc.mjs';
import { heldStore } from '../starfish-leader/held-store.mjs';
import { settle } from '../starfish-leader/ziren.mjs';
import { encode, hexOf } from '../starfish-leader/abi.mjs';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
const key = '01'.repeat(32), from = addressOf(key), to = '0x' + '22'.repeat(20), data = Uint8Array.of(1, 2);
const options = { chainId: 1, gas: 100000, tip: 1n, baseFee: 1n, keepPolling: true, bumpEvery: 1, maxBumps: 1 };
const receipt = hash => ({ status: '0x1', transactionHash: hash, gasUsed: '0x5208', blockNumber: '0x1' });
const hashOf = raw => hexOf(keccak_256(Buffer.from(raw.slice(2), 'hex')));
function nonceOf(raw) {
  const b = Buffer.from(raw.slice(4), 'hex'); let at = b[0] > 247 ? 1 + b[0] - 247 : 1;
  const read = () => { const n = b[at++]; if (n <= 127) return n; if (n === 128) return 0; const v = Number(BigInt('0x' + b.subarray(at, at + n - 128).toString('hex'))); at += n - 128; return v; };
  read(); return read();
}
async function worker(dir, phase, crashAt) {
  const store = transactionStore(join(dir, 'transaction.json')), stateFile = join(dir, 'rpc.json');
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile)) : { raws: [], nonces: [] };
  const persist = () => writeFileSync(stateFile, JSON.stringify(state));
  const held = heldStore(dir);
  const h = phase === 'crash' ? { height: 1, pv: '0xabab', built: { lists: {}, includes: [] }, proofs: ['0x', '0x'], passedOver: [], now: 1700000000, calls: [{ data: hexOf(data), gas: 100000 }], progress: { outs: [], mined: 0 } } : held.load();
  if (phase === 'crash') held.save(h);
  if (phase === 'crash') globalThis.setTimeout = cb => { queueMicrotask(cb); return 0; };
  const rpc = { call: async (m, p) => {
    if (m === 'eth_call') return hexOf(encode(['bytes'], ['0x01']));
    if (m === 'eth_getTransactionCount') return p[1] === 'latest' ? '0x0' : '0x' + (state.nonces.length ? Math.max(...state.nonces) + 1 : 0).toString(16);
    if (m === 'eth_sendRawTransaction') {
      const saved = store.load(); assert.ok(saved.attempts.some(a => a.raw === p[0]), 'broadcast before durable save');
      if (phase === 'crash' && crashAt === 'before') { persist(); process.exit(73); }
      state.raws.push(p[0]); state.nonces.push(nonceOf(p[0])); persist();
      if (phase === 'crash' && crashAt === 'uncertain') throw new Error('connection lost after acceptance');
      return hashOf(p[0]);
    }
    if (m === 'eth_getTransactionReceipt') {
      if (phase === 'crash' && (crashAt !== 'replacement' || state.raws.length >= 2)) process.exit(73);
      if (phase === 'mined') return receipt(p[0]);
      return null;
    }
    throw new Error('unexpected ' + m);
  } };
  const go = () => settle({ rpc, from, verifier: to, calls: h.calls, progress: h.progress, onProgress: () => held.save(h), verified: async () => false,
    send: (recipient, payload, { callIndex }) => { held.save(h, { durable: true }); return sendDurable(rpc, key, recipient, payload, { ...options, store, intent: `settlement:proof:${callIndex}` }); },
  });
  if (phase === 'pending') await assert.rejects(go(), e => e.transactionPending);
  else await go();
  persist();
}
if (process.argv[2] === 'worker') {
  await worker(...process.argv.slice(3));
} else {
  for (const point of ['before', 'after', 'replacement', 'uncertain']) test(`restart ${point}: preserve nonce and recover original receipt`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-restart-'));
    try {
      const run = phase => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'worker', dir, phase, point], { encoding: 'utf8', timeout: 10000 });
      const crash = run('crash'); assert.equal(crash.status, 73, crash.stderr);
      const j = transactionStore(join(dir, 'transaction.json')).load(); assert.equal(j.attempts.length, point === 'replacement' ? 2 : 1);
      // A fresh process sees no receipt and may only rebroadcast the exact saved bytes.
      let r = run('pending'); assert.equal(r.status, 0, r.stderr);
      let state = JSON.parse(readFileSync(join(dir, 'rpc.json'))); assert.ok(state.nonces.every(n => n === 0));
      assert.equal(state.raws.at(-1), j.attempts.at(-1).raw);
      const before = state.raws.length;
      r = run('mined'); assert.equal(r.status, 0, r.stderr);
      state = JSON.parse(readFileSync(join(dir, 'rpc.json'))); assert.equal(state.raws.length, before);
      assert.equal(transactionStore(join(dir, 'transaction.json')).load().receipt.status, '0x1');
      assert.equal(heldStore(dir).load().progress.mined, 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const fixture = async fn => {
    const dir = mkdtempSync(join(tmpdir(), 'durable-unit-')), store = transactionStore(join(dir, 'transaction.json'));
    let sends = 0, result = 'success', used = '0x0';
    const rpc = { call: async (m, p) => {
      if (m === 'eth_getTransactionCount') return p[1] === 'latest' ? used : '0x' + sends.toString(16);
      if (m === 'eth_sendRawTransaction') { sends++; return hashOf(p[0]); }
      if (m === 'eth_getTransactionReceipt') { if (result === 'outage') throw new Error('offline'); if (result === 'pending') return null; return { ...receipt(p[0]), status: result === 'revert' ? '0x0' : '0x1' }; }
      throw new Error('unexpected ' + m);
    } };
    const go = (intent = 'settlement:proof:0', other = {}) => sendDurable(rpc, key, to, data, { ...options, store, intent, ...other });
    try { await fn({ dir, store, rpc, go, sends: () => sends, result: v => { result = v; }, used: v => { used = v; } }); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  };
  test('failed initial journal save prevents any broadcast', async () => fixture(async f => {
    await assert.rejects(f.go('a', { store: { load: () => null, save: () => { throw new Error('disk full'); } } }), e => e.transactionJournal);
    assert.equal(f.sends(), 0);
  }));
  test('replacement checkpoint failure prevents replacement broadcast', async () => {
    let saves = 0, broadcasts = 0; const timer = globalThis.setTimeout;
    globalThis.setTimeout = cb => { queueMicrotask(cb); return 0; };
    const rpc = { call: async m => {
      if (m === 'eth_getTransactionCount') return '0x0';
      if (m === 'eth_sendRawTransaction') { broadcasts++; return '0x' + 'aa'.repeat(32); }
      if (m === 'eth_getTransactionReceipt') return null;
      throw new Error(m);
    } };
    try { await assert.rejects(send(rpc, key, to, data, { ...options, beforeBroadcast: () => { if (++saves === 2) throw new Error('disk full'); } }), /disk full/); assert.equal(broadcasts, 1); }
    finally { globalThis.setTimeout = timer; }
  });
  test('same completed intent returns receipt, distinct call index sends anew', async () => fixture(async f => {
    await f.go(); await f.go(); assert.equal(f.sends(), 1);
    await f.go('settlement:proof:1'); assert.equal(f.sends(), 2);
  }));
  test('confirmed revert permits retry at a fresh nonce', async () => fixture(async f => {
    f.result('revert'); await assert.rejects(f.go(), /reverted/); assert.equal(f.store.load().receipt.status, '0x0');
    const old = f.store.load().receipt, call = f.rpc.call;
    f.rpc.call = (m, p) => m === 'eth_getTransactionReceipt' && p[0] === old.transactionHash ? Promise.resolve(old) : call(m, p);
    f.result('success'); await f.go(); assert.equal(f.sends(), 2);
  }));
  test('receipt outage blocks different intents without forgetting saved transaction', async () => fixture(async f => {
    await f.go(); f.result('outage'); await assert.rejects(f.go('land:new'), e => e.transactionPending);
    assert.equal(f.sends(), 1); assert.equal(f.store.load().receipt, undefined);
  }));
  test('consumed nonce without known receipt fails closed', async () => fixture(async f => {
    await f.go(); f.result('pending'); f.used('0x1'); await assert.rejects(f.go('land:new'), /nonce consumed/); assert.equal(f.sends(), 1);
  }));
  test('nonceTaken with a delayed settlement receipt resumes without another broadcast', async () => fixture(async f => {
    // The chain count can advance before the RPC serves our own receipt.
    f.result('pending'); f.used('0x1');
    const intent = 'settlement:proof:0';
    await assert.rejects(f.go(intent, { giveUpWhenNonceTaken: true, bumpEvery: 60 }),
      e => e.transactionPending === true && /nonce consumed/.test(e.message));
    const saved = f.store.load();
    assert.equal(saved.receipt, undefined);
    assert.equal(saved.attempts.length, 1);
    await assert.rejects(f.go('land:new'), e => e.transactionPending === true);
    f.result('success');
    assert.equal((await f.go(intent)).transactionHash, saved.attempts[0].hash);
    assert.equal(f.sends(), 1);
  }));
  test('lost receipt after reorg reopens journal and only rebroadcasts original', async () => fixture(async f => {
    await f.go(); const raw = f.store.load().attempts[0].raw; f.result('pending');
    await assert.rejects(f.go(), e => e.transactionPending); assert.equal(f.store.load().receipt, undefined);
    assert.equal(f.store.load().attempts[0].raw, raw);
  }));
  test('corrupt journal and wrong sender/chain prevent broadcasts', async () => fixture(async f => {
    await f.go(); await assert.rejects(f.go('b', { chainId: 2 }), /chain or sender mismatch/);
    await assert.rejects(recoverTransaction({ rpc: f.rpc, store: f.store, chainId: 1, from: to }), /chain or sender mismatch/);
    writeFileSync(join(f.dir, 'transaction.json'), '{'); await assert.rejects(f.go(), e => e.transactionJournal); assert.equal(f.sends(), 1);
  }));
  test('held-file deletion cannot erase independent transaction recovery', async () => fixture(async f => {
    await f.go(); const raw = f.store.load().attempts[0].raw; f.result('pending');
    writeFileSync(join(f.dir, 'held.json'), '{}'); heldStore(f.dir).clear();
    await assert.rejects(f.go('land:another-block'), e => e.transactionPending);
    assert.equal(f.store.load().attempts[0].raw, raw);
    assert.equal(f.store.load().intent, 'settlement:proof:0');
    assert.equal(f.store.load().nonce, '0');
    assert.equal(f.store.load().receipt, undefined);
    assert.equal(f.sends(), 2, 'only rebroadcast the saved transaction');
  }));
  test('recovery save failure prevents rebroadcast', async () => fixture(async f => {
    await f.go(); const j = f.store.load(); delete j.receipt; f.store.save(j); f.result('pending');
    await assert.rejects(recoverTransaction({ rpc: f.rpc, from, chainId: 1, store: { load: () => j, save: () => { throw new Error('disk full'); } } }), e => e.transactionJournal);
    assert.equal(f.sends(), 1);
  }));

  test('leader mandatory held checkpoint blocks signing on failure', () => {
    const source = readFileSync(new URL('../starfish-leader/leader.mjs', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('function sendHeld('), source.indexOf('function dropHeld('));
    let signed = 0;
    const invoke = runInNewContext(body + '; sendHeld', { heldFile: { save: () => { throw new Error('disk full'); } }, said: e => e.message, sendJournaled: () => { signed++; } });
    assert.throws(() => invoke({}, to, data, {}), e => e.transactionJournal);
    assert.equal(signed, 0);
  });
  test('leader transaction lock stops other sends while journal is unresolved', async () => {
    const source = readFileSync(new URL('../starfish-leader/leader.mjs', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('let txLock ='), source.indexOf('// (a call not mined is no longer silent'));
    let sends = 0;
    const lock = runInNewContext(body + '; withTxLock', { recoverTransaction: async () => { throw Object.assign(new Error('pending'), { transactionPending: true }); }, rpc: {}, transactions: {}, chainId: 1, me: from });
    await assert.rejects(lock(() => { sends++; }), e => e.transactionPending);
    assert.equal(sends, 0);
  });

  for (const rejectReplacement of [false, true]) test(`background tending checkpoints replacements: reject=${rejectReplacement}`, { timeout: 3000 }, async () => {
    const saved = [], broadcast = [];
    let finish;
    const replacement = new Promise(resolve => { finish = resolve; });
    const rpc = { call: async (method, params) => {
      if (method === 'eth_getTransactionCount') return '0x0';
      if (method === 'eth_sendRawTransaction') {
        assert.ok(saved.includes(params[0]), 'broadcast preceded its checkpoint');
        broadcast.push(params[0]);
        return hashOf(params[0]);
      }
      throw new Error(method);
    } };
    await send(rpc, key, to, data, {
      ...options, wait: false, tend: true, pollMs: 1, bumpEvery: 0, maxBumps: 1,
      beforeBroadcast: tx => {
        assert.equal(tx.nonce, '0');
        if (saved.length === 1) {
          finish();
          if (rejectReplacement) throw new Error('disk full');
        }
        saved.push(tx.raw);
      },
    });
    // Keep the event loop alive while the production tending timer is unref'd.
    const alive = setInterval(() => {}, 100);
    try { await replacement; await new Promise(resolve => setImmediate(resolve)); }
    finally { clearInterval(alive); }
    assert.equal(broadcast.length, rejectReplacement ? 1 : 2);
    assert.ok(broadcast.every(raw => nonceOf(raw) === 0));
  });

  // The V1 leader shares this key: a node holding its call at our nonce answers "replacement transaction underpriced" and rpc.send moves to the next nonce.
  const takenFirst = (saved) => {
    let pending = 0, rejected = false; const broadcast = [];
    const rpc = { call: async (m, p) => {
      if (m === 'eth_getTransactionCount') return '0x' + pending.toString(16);
      if (m === 'eth_sendRawTransaction') {
        assert.ok(saved.includes(p[0]), 'broadcast before checkpoint');
        if (!rejected) { rejected = true; pending = 1; throw new Error('replacement transaction underpriced'); }
        broadcast.push(p[0]); return hashOf(p[0]);
      }
      if (m === 'eth_getTransactionReceipt') return receipt(p[0]);
      throw new Error('unexpected ' + m);
    } };
    return { rpc, broadcast };
  };
  test('a call moved to the next nonce after underpriced is checkpointed before it is sent', async () => {
    const saved = [], nonces = [], { rpc, broadcast } = takenFirst(saved);
    const r = await send(rpc, key, to, data, { ...options, giveUpWhenNonceTaken: true, beforeBroadcast: tx => { saved.push(tx.raw); nonces.push(tx.nonce); } });
    assert.deepEqual(nonces, ['0', '1']);
    assert.equal(broadcast.length, 1); assert.equal(nonceOf(broadcast[0]), 1); assert.equal(r.transactionHash, hashOf(broadcast[0]));
  });
  test('journaled send never broadcasts at a new nonce after underpriced', async () => fixture(async f => {
    const saved = [], { rpc, broadcast } = takenFirst(saved), store = { load: () => f.store.load(), save: j => { f.store.save(j); saved.push(...j.attempts.map(a => a.raw)); } };
    await assert.rejects(sendDurable(rpc, key, to, data, { ...options, store, intent: 'land:1', giveUpWhenNonceTaken: true }), e => e.transactionJournal && /replacement changed nonce/.test(e.message));
    assert.equal(broadcast.length, 0);
    const j = f.store.load(); assert.equal(j.nonce, '0'); assert.equal(j.attempts.length, 1);
  }));
  test('a revert found only during recovery is a revert, not a taken nonce', async () => fixture(async f => {
    // The sender sees the count pass our nonce with no receipt and gives up as nonceTaken; recovery then reads our own reverted receipt.
    let sawLatest = false, revealed = false; const timer = globalThis.setTimeout;
    globalThis.setTimeout = cb => { queueMicrotask(cb); return 0; };
    const rpc = { call: async (m, p) => {
      if (m === 'eth_getTransactionCount') { if (p[1] !== 'latest') return '0x0'; sawLatest = true; return '0x1'; }
      if (m === 'eth_sendRawTransaction') return hashOf(p[0]);
      if (m === 'eth_getTransactionReceipt') { if (revealed) return { ...receipt(p[0]), status: '0x0' }; if (sawLatest) revealed = true; return null; }
      throw new Error('unexpected ' + m);
    } };
    try {
      await assert.rejects(sendDurable(rpc, key, to, data, { ...options, store: f.store, intent: 'land:1', giveUpWhenNonceTaken: true, bumpEvery: 60 }), e => {
        const hash = f.store.load().attempts[0].hash;
        assert.ok(!e.nonceTaken && !e.transactionPending && !e.transactionJournal, 'classified as a plain revert');
        assert.ok(e.message.includes(hash) && /reverted/.test(e.message));
        return true;
      });
      assert.equal(f.store.load().receipt.status, '0x0');
    } finally { globalThis.setTimeout = timer; }
  }));
}
