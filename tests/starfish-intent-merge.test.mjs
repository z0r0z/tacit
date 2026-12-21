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
const receipt = { transactionHash: hash, status: '0x1' };
function fixture() {
  let data = JSON.stringify([saved]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => data, setItem: (_, text) => { data = text; },
  } });
  T.configure({ owner: account, exitAndCall: true, pollMs: 0, sendTx: async () => hash,
    intentReceipt: async () => receipt, intentReads: async () => Array(3).fill(word('0x3e8')) });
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
  await assert.rejects(publish(() => active), /unconfirmed/);
  assert.equal(submitted, false);
  assert.equal(rows()[0].status, 'saved');
});

test('an explicit rejection clears the draft without polling Ethereum', async () => {
  fixture();
  let reads = 0;
  T.configure({ sendTx: async () => { throw Object.assign(new Error('Rejected'), { code: 4001 }); },
    intentReceipt: async () => { reads++; return receipt; } });
  await assert.rejects(publish(), /cancelled/);
  assert.equal(reads, 0);
  assert.deepEqual(rows(), []);
});
