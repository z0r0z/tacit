// Offline wallet adapter with a stored intent. No signing, network, or real wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const { __test: w } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const owner = 'synthetic', addr = '0x' + '12'.repeat(20), hash = '0x' + 'ab'.repeat(32);
const current = () => true;
function fixture(act) {
  const row = { escrow: addr, status: 'saved', intent: {
    asset: '03', amount: '1000', nonce: '5', bounty: '0', calls: [], minOuts: [], outTokens: [],
    to: addr, refund: addr, deadline: act === 'run' ? '9999999999' : '1',
  } };
  const f = { have: 1000, calls: 0, receipt: null, result: () => hash, saved: JSON.stringify([row]),
    read: () => w.intentsRead(owner)[0], submit: (r = f.read(), review = false, live = current) => w.settleIntent(owner, r, act, review, live) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => f.saved,
    setItem: (_, data) => { if (f.full) throw new Error('full'); f.saved = data; },
  } });
  w.configure({ exitAndCall: true,
    intentReads: async () => Array(3).fill('0x' + f.have.toString(16).padStart(64, '0')),
    intentReceipt: async h => { assert.equal(h, hash); return f.receipt; },
    sendTx: async () => {
      f.calls++;
      assert.equal(f.read().status, 'pending');
      assert.equal(f.read().txHash, null);
      return f.result();
    },
  });
  return f;
}
for (const act of ['run', 'refund']) {
  const ready = act === 'run' ? 'ready' : 'refundable';
  test(act + ' needs a matching receipt and an empty escrow before completion', async () => {
    const f = fixture(act), original = f.read();
    assert.equal(await f.submit(), hash);
    const row = f.read();
    assert.equal(row.txHash, hash);
    assert.equal((await w.intentStatus(row)).review, true);
    await assert.rejects(f.submit(), /status changed/);
    await assert.rejects(f.submit(original), /swap changed/);
    for (const receipt of [{ status: '0x0' }, { transactionHash: hash, status: 'other' }, { transactionHash: '0x' + '00'.repeat(32), status: '0x1' }]) {
      f.receipt = receipt;
      await assert.rejects(w.intentStatus(row), /verify/);
    }
    f.receipt = { transactionHash: hash.toUpperCase(), status: '0x0' };
    assert.equal((await w.intentStatus(row)).state, ready);
    assert.equal((await w.intentStatus(row)).review, false);
    f.receipt.status = '0x1';
    assert.equal((await w.intentStatus(row)).review, true);
    f.have = 0;
    assert.equal((await w.intentStatus(row)).state, 'done');
    assert.equal(f.calls, 1);
  });
  test(act + ' preserves recovery after lost replies and failed storage', async () => {
    const f = fixture(act);
    f.full = true;
    await assert.rejects(f.submit(), /save/);
    f.full = false;
    await assert.rejects(f.submit(f.read(), false, () => false), /status changed/);
    assert.equal(f.calls, 0);
    f.result = () => { throw Object.assign(new Error('declined'), { code: 4001 }); };
    await assert.rejects(f.submit(), /declined/);
    assert.equal(f.read().status, 'saved');
    f.result = () => { throw new Error('lost'); };
    await assert.rejects(f.submit(), /may have sent/);
    assert.equal(f.read().status, 'pending');
    await assert.rejects(f.submit(), /status changed/);
    assert.equal(f.calls, 2);
    f.result = () => { f.full = true; return hash; };
    await assert.rejects(f.submit(f.read(), true), /save/);
    assert.equal(f.read().status, 'pending');
    assert.equal(f.read().txHash, null);
    assert.equal(f.calls, 3);
  });
  test(act + ' rechecks funded legacy rows', async () => {
    const f = fixture(act);
    const legacy = { ...f.read(), status: 'done' };
    assert.equal((await w.intentStatus(legacy)).state, ready);
    assert.equal((await w.intentStatus(legacy)).review, true);
    f.have = 0;
    assert.equal((await w.intentStatus(legacy)).state, 'done');
  });
}
