import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

// Offline publication, recovery and interleaved writes. No chain or signer.
const account = '0x' + '12'.repeat(20), escrow = '0x' + '34'.repeat(20), other = '0x' + '56'.repeat(20);
const hash = '0x' + 'ab'.repeat(32), wallet = { shortAddress: () => 'synthetic' };
const intent = { asset: '0x' + '03'.padStart(64, '0'), amount: '1000', bounty: '0', nonce: '7', deadline: '9999999999',
  calls: [], outTokens: [], minOuts: [], to: account, refund: account, canceller: account };
const saved = { escrow, intent, status: 'saved' };
const pending = { ...saved, status: 'pending', attempt: 'newer', txHash: hash };
const word = a => '0x' + a.slice(2).padStart(64, '0');
const rows = () => T.intentsRead(wallet.shortAddress());
const receipt = { transactionHash: hash, blockHash: hash, status: '0x1' };
function fixture() {
  let data = JSON.stringify([saved]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => data, setItem: (_, text) => { data = text; },
  } });
  T.configure({ owner: account, exitAndCall: true, pollMs: 0, sendTx: async () => hash,
    intentReceipt: async () => receipt, intentReads: async (to, data) => Array(3).fill(word(data.startsWith('0x70a08231') ? '0x3e8' : '0x0')) });
  return list => { data = JSON.stringify(list); };
}
const publish = (current) => T.publishSwap(wallet.shortAddress(), rows()[0], other, current);

for (const source of ['backup', 'chain']) {
  test(source + ' merges after validation and never overwrites another attempt', async () => {
    const write = fixture();
    const items = [saved, { escrow: other, intent: { ...intent, nonce: '8' } }];
    const logs = items.map(r => ({ topics: ['', word(r.escrow)], data: word('0x20') + T.encodeIntent(r.intent) }));
    let index = 0;
    T.configure({ getLogs: async () => logs, readEach: async () => {
      if (index === 1) write([pending]);
      return Array(3).fill(word(items[index++].escrow));
    } });
    if (source === 'backup') assert.equal(await T.importIntents(wallet, JSON.stringify(items)), 1);
    else assert.equal((await T.recoverIntents(wallet)).length, 2);
    assert.equal(index, 2);
    assert.deepEqual(rows().map(r => [r.escrow, r.status, r.attempt, r.txHash]),
      [[escrow, 'pending', 'newer', hash], [other, 'saved', undefined, undefined]]);
  });
}
test('announcement waits for a matching receipt and is not a previous swap attempt', async () => {
  fixture();
  let reads = 0;
  T.configure({ intentReceipt: async () => ++reads === 1 ? null : receipt });
  await publish();
  assert.equal(reads, 2);
  assert.equal(rows()[0].status, 'announced');
  assert.deepEqual(await T.intentStatus(rows()[0]), { state: 'ready', have: 1000n, asked: 1000n, review: false });
  T.configure({ intentReads: async () => Array(3).fill(word('0x0')) });
  assert.equal((await T.intentStatus(rows()[0])).state, 'waiting');
});
test('unknown publication retains the intent without retrying the transaction', async () => {
  fixture();
  for (const reply of [undefined, {}, { ...receipt, status: '0x2' }, { ...receipt, transactionHash: '0x00' }]) {
    let sends = 0;
    T.configure({ sendTx: async () => { sends++; return hash; }, intentReceipt: async () => reply });
    await assert.rejects(publish(), /unconfirmed/);
    assert.equal(sends, 1);
    assert.equal(rows()[0].status, 'saved');
  }
  T.configure({ sendTx: async () => { throw new Error('disconnected'); } });
  await assert.rejects(publish(), /unconfirmed/);
  assert.equal(rows()[0].status, 'saved');
});
test('a publication revert removes only the untouched draft', async () => {
  fixture();
  T.configure({ intentReceipt: async () => ({ ...receipt, status: '0x0' }) });
  await assert.rejects(publish(), /refused/);
  assert.equal(rows().length, 0);
});
for (const status of ['0x0', '0x1']) {
  test('late announcement ' + status + ' cannot overwrite or delete a newer attempt', async () => {
    const write = fixture();
    T.configure({ intentReceipt: async () => { write([pending]); return { ...receipt, status }; } });
    await assert.rejects(publish(), status === '0x0' ? /refused/ : /swap changed/);
    assert.equal(rows()[0].attempt, 'newer');
  });
}

test('a session change during wallet preparation stops publication before submission', async () => {
  fixture();
  let active = true, submitted = false;
  T.configure({ sendTx: async ({ onWalletPhase }) => {
    onWalletPhase('prepare');
    active = false;
    onWalletPhase('submit');
    submitted = true;
    return hash;
  } });
  await assert.rejects(publish(() => active), /prepare the wallet/);
  assert.equal(submitted, false);
  assert.deepEqual(rows(), []);
});

for (const code of [4001, 5000]) test('rejection ' + code + ' clears the draft without polling Ethereum', async () => {
  fixture();
  let reads = 0;
  T.configure({ sendTx: async () => { throw Object.assign(new Error('Rejected'), { code }); },
    intentReceipt: async () => { reads++; return receipt; } });
  await assert.rejects(publish(), /cancelled/);
  assert.equal(reads, 0);
  assert.deepEqual(rows(), []);
});

test('publication stops at the deadline even when the private route keeps failing', async () => {
  fixture();
  let sends = 0, reads = 0;
  const now = Date.now;
  T.configure({ sendTx: async () => { sends++; return hash; }, intentReceipt: async () => {
    reads++;
    Date.now = () => now() + 600001;
    throw Error('offline');
  } });
  try { await assert.rejects(publish(), /unconfirmed/); } finally { Date.now = now; }
  assert.equal(reads, 1);
  assert.equal(sends, 1);
  assert.equal(rows()[0].status, 'saved');
});

test('a rejection message without a code keeps the draft for review', async () => {
  fixture();
  T.configure({ sendTx: async () => { throw Error('User rejected the request.'); } });
  await assert.rejects(publish(), /appears cancelled/);
  assert.equal(rows()[0].status, 'saved');
});

// Run the real exit path with shipped WASM pricing, stopping just before proof creation.
test('exitAndCall respects consent, retries only receipt reads and backs up before a local exit', async () => {
  const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
  const { readFileSync } = await import('node:fs');
  glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
  for (const mode of ['self', 'publish', 'local', 'stale', 'empty', 'three', 'short', 'expired', 'retry', 'interrupted', 'failedProof', 'locked', 'busy', 'changed', 'completed', 'replaced', 'removed', 'added', 'edited']) {
    const events = [], store = new Map();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k),
    } });
    const adapter = { ...wallet,
      balance(id) { return JSON.parse(this.notes()).filter(n => n.asset === id && n.spent == null).reduce((sum, n) => sum + BigInt(n.value), 0n); },
      height: () => 0n, notes: () => JSON.stringify([
        ...(mode === 'empty' ? [] : mode === 'three' ? [400000000,400000000,400000000]
          : [500000000,mode === 'short' ? 501999999 : 502000000]).map(value => ({asset:3,value})),
        {asset:3,value:2000000000,spent:0}, {asset:2,value:2000000000},
      ]),
      exit() {
        events.push('prove');
        if (mode === 'failedProof') throw Error('proof failed');
        if (mode === 'interrupted') active = false;
        if (mode === 'changed') store.set('tacit-v2-intents:synthetic', '[]');
        if (mode === 'retry' || mode === 'busy') return { payload: () => new Uint8Array(events.includes('post') ? 399 : 400) };
        let sized = false;
        return { payload() {
          if (sized) { events.push('exit'); throw Error('stop before posting'); }
          sized = true;
          return new Uint8Array(400);
        } };
      } };
    globalThis.__tacitV2 = { routeFetch: async url => {
      const path = new URL(url, 'https://offline.invalid').pathname.split('/').pop();
      if (mode === 'retry' && path === 'spend') {
        const retry = events.includes('post');
        events.push('post');
        return retry ? { ok: true, json: async () => ({}) }
          : { ok: false, status: 400, json: async () => ({ error: 'more bytes than the landing contract queues' }) };
      }
      const data = { state: { height: 0 }, fee: { assets: [{ asset: 3, fee: '2000000' }] },
        deposits: { deposits: [] }, 'pending-notes': { leaves: [], memos: [] } };
      assert.ok(path in data, path);
      return { ok: true, json: async () => data[path] };
    } };
    let active = true, reads = 0;
    T.configure({ owner: account, exitAndCall: true, readEach: undefined, pollMs: 0,
      keccak: () => word('0x01'),
      read: async (_, data) => {
        if (data === '0xa7c7a872') return word('0x1f000');
        if (data.startsWith('0xf4c04d8f')) return word(escrow);
        if (data.startsWith('0xb5217bb4')) return word('0x5f5e100') + word('0x5f5e100').slice(2);
        return word('0x01');
      },
      sendTx: async tx => { assert.ok(tx.data.startsWith('0xaff907e9')); events.push('publish'); return hash; },
      intentReceipt: async h => {
        events.push('read');
        if (h !== hash) return {};
        if (mode === 'expired') { const now = Date.now(); Date.now = () => now + 600001; return receipt; }
        if (++reads === 1) throw Error('503');
        if (mode === 'locked') T.pendingPut('synthetic', { id: 'abcd', payload: '01', kind: 'send', status: 'queued' });
        return receipt;
      },
    });
    const fields = { nonce: 1n, deadline: Math.floor(Date.now()/1000) + 3600, to: mode === 'self' ? account : other, refund: account };
    const exit = () => T.exitAndCall(adapter, 3, 1000000000n, fields, {
      current: () => active,
      publishIntent() { events.push('consent'); active = mode !== 'stale'; return mode !== 'local'; },
      backupIntent(text) { assert.equal(JSON.parse(text).intents[0].escrow, escrow); events.push('backup'); },
    });
    if (mode === 'busy') {
      const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      const locks = { request(name, options, run) {
        assert.equal(name, 'tacit-v2-pending:synthetic');
        assert.equal(options.ifAvailable, true);
        return run(null);
      } };
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
      try {
        await assert.rejects(exit(), /another tab/i);
        assert.deepEqual(events, ['consent','prove'], 'check for another post before paying to publish');
        assert.deepEqual(rows(), []);
      } finally {
        if (before) Object.defineProperty(globalThis, 'navigator', before);
        else delete globalThis.navigator;
      }
      continue;
    }
    if (['completed', 'replaced', 'removed', 'added', 'edited'].includes(mode)) {
      const key = 'tacit-v2-intents:synthetic';
      const old = { ...pending, escrow: other, txHash: '0x' + 'cc'.repeat(32) };
      store.set(key, JSON.stringify([old]));
      let afterRefresh;
      T.configure({ intentReads: async () => Array(3).fill(word('0x0')),
        intentReceipt: async h => ({ ...receipt, transactionHash: h }) });
      T.setSpender((w, asset, value, dest, options) => T.send(w, asset, value, dest, {
        ...options, async beforePost() {
          assert.equal(events.at(-1), 'prove');
          assert.equal((await T.refreshIntent('synthetic', rows()[0], () => true)).state, 'done');
          const latest = JSON.parse(store.get(key));
          if (mode === 'replaced') latest[0].attempt = 'another attempt';
          if (mode === 'removed') latest.pop();
          if (mode === 'added') latest.push(saved);
          if (mode === 'edited') latest[0].intent.to = other;
          afterRefresh = JSON.stringify(latest);
          store.set(key, afterRefresh);
          await options.beforePost();
        },
      }));
      try {
        if (mode === 'completed') {
          await assert.rejects(exit(), /stop before posting/);
          assert.deepEqual(events, ['consent','prove','publish','exit']);
          const kept = JSON.parse(store.get(key));
          assert.deepEqual(kept[0], { ...old, status: 'done' });
          assert.equal(kept.length, 2);
          assert.equal(kept[1].escrow, escrow);
          assert.equal(kept[1].status, 'announced');
        } else {
          await assert.rejects(exit(), /Saved swaps changed/);
          assert.deepEqual(events, ['consent','prove']);
          assert.equal(store.get(key), afterRefresh);
        }
      } finally { T.setSpender(T.send); }
      continue;
    }
    if (['empty','three','short'].includes(mode)) {
      await assert.rejects(exit(), mode === 'empty' || mode === 'short' ? /more than your private DAI/ : /Not enough in two notes/);
      assert.deepEqual(events, mode === 'empty' ? [] : ['consent'], mode);
      assert.deepEqual(rows(), []);
      continue;
    }
    if (['interrupted', 'failedProof', 'changed'].includes(mode)) {
      await assert.rejects(exit(), mode === 'failedProof' ? /proof failed/ : mode === 'changed' ? /Saved swaps changed/ : /Wallet changed/);
      assert.deepEqual(events, ['consent','prove']);
      assert.deepEqual(rows(), []);
      continue;
    }
    if (mode === 'retry' || mode === 'locked') {
      await assert.rejects(exit(), mode === 'retry' ? /did not take the spend/ : /earlier spend/);
      assert.deepEqual(events, ['consent','prove','publish','read','read', ...(mode === 'retry' ? ['post','prove','post'] : [])]);
      assert.deepEqual(rows().map(r => r.status), ['announced']);
      continue;
    }
    if (mode === 'expired') {
      const now = Date.now;
      try { await assert.rejects(exit(), /unconfirmed/); } finally { Date.now = now; }
      assert.deepEqual(events, ['consent','prove','publish','read']);
      assert.equal(rows()[0].status, 'saved');
      continue;
    }
    await assert.rejects(exit(), mode === 'stale' ? /Wallet changed/ : /stop before posting/);
    if (mode === 'stale') {
      assert.deepEqual(events, ['consent']);
      assert.deepEqual(rows(), []);
      continue;
    }
    assert.deepEqual(events, mode === 'local' ? ['consent','prove','backup','exit']
      : [...(mode === 'self' ? [] : ['consent']), 'prove','publish','read','read','exit']);
    assert.equal(rows()[0].status, mode === 'local' ? 'saved' : 'announced');
    await assert.rejects(exit(), /already saved/);
    assert.equal(events.filter(e => e === 'exit').length, 1);
  }
});

test('publication removes only a known unsent draft and preserves an ambiguous submission', async () => {
  for (const phase of ['prepare', 'submit', 'unknown']) {
    fixture();
    const error = Object.assign(new Error('request already pending'), { code: -32002 });
    T.configure({ sendTx: async ({ onWalletPhase }) => {
      if (phase !== 'unknown') onWalletPhase('prepare');
      if (phase === 'submit') onWalletPhase('submit');
      throw error;
    } });
    await assert.rejects(publish(), e => phase === 'prepare'
      ? e.cause === error && /request open/.test(e.message)
      : /unconfirmed/.test(e.message));
    assert.deepEqual(rows().map(r => r.status), phase === 'prepare' ? [] : ['saved']);
  }
});
