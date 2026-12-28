// node --require ./tools/noweb.cjs --test tests/starfish-move-recovery.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';

const root = new URL('../dapp/', import.meta.url);
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(s, c, next) {
    return next(s.startsWith('/') ? new URL(s.slice(1), ${JSON.stringify(root.href)}).href : s, c);
  }
`));
const { initSync } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
initSync({ module: readFileSync(new URL('starfish/wallet/tacit_wallet_v2_bg.wasm', root)) });
const { MOVE_BASE, TAC, relaySubmit } = await import('../dapp/starfish/wallet/move.js');
async function page(name) {
  const { __test: w } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js?' + name);
  w.configure({ read: async () => '0x' + '0'.repeat(128) });
  return w;
}

const short = 'move-test', refund = '0x' + '12'.repeat(20);
const owner = new Uint8Array(20).fill(3);
const wallet = {
  shortAddress: () => short, boxOwner: () => owner,
  // Synthetic proof and signature. Use the real pending store and submission path.
  completeBox: (_index, _terms, shares, amount) => ({
    owner: () => owner, signature: () => new Uint8Array(65),
    spent: () => ({
      payload: () => Uint8Array.of(1, 2), body: () => new Uint8Array(32).fill(4),
      depositShares: () => shares, depositAmount: () => amount,
    }),
  }),
};

test('reload during the relay POST preserves the deposit proof even after a landed receipt', async (t) => {
  const store = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
  } });
  const old = globalThis.__tacitV2;
  t.after(() => {
    globalThis.__tacitV2 = old;
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });
  const calls = [];
  let status = 'queued', started;
  const posting = new Promise(resolve => { started = resolve; });
  globalThis.__tacitV2 = {
    routeFetch: async url => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path.endsWith('/fee')) return Response.json({ assets: [] });
      if (path.endsWith('/spend')) return Response.json({ id: 'abcd', status });
      if (path.endsWith('/receipt/abcd')) return Response.json({ status });
      throw Error(path);
    },
    moveFetch: async (url, init) => {
      calls.push(new URL(url).pathname);
      started(init.method);
      return new Promise(() => {}); // old page never gets a response
    },
  };
  const first = await page('first');
  const pending = first.completeBox(wallet, MOVE_BASE, TAC, 1000000n, {
    refund, read: async () => '0x' + '0'.repeat(64), submit: relaySubmit,
  });
  assert.equal(await Promise.race([posting, pending]), 'POST');
  // Discard the first module. Only serialized localStorage crosses the reload.
  const fresh = await page('fresh');
  const rows = await fresh.reconcilePending(wallet);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'abcd');
  assert.equal(rows[0].payload, '0x0102');
  // The empty pool starts at par. The default 25 bps margin leaves 997500 shares.
  assert.deepEqual(rows[0].reclaim, {
    asset: '2'.padStart(64, '0'), shares: '997500', amount: '1000000',
    body: '0x' + '04'.repeat(32), refund,
  });
  status = 'landed';
  // A leader receipt alone cannot replace the wallet's own scan.
  // Frozen is read from the chain each time, never stored with the proof.
  const { frozen, ...saved } = rows[0];
  assert.equal(frozen, false);
  const retained = { ...saved, status: 'landed', receipt: { status: 'landed' } };
  fresh.configure({ read: async (_, data) => '0x' + (data === '0x054f7d9c' ? '1' : '0').padStart(64, '0') });
  assert.deepEqual(await fresh.reconcilePending(wallet), [{ ...retained, frozen: true }]);
  assert.deepEqual(fresh.pendingRead(short), [retained]);
  assert.deepEqual(calls, ['/v2-beta/fee', '/v2-beta/spend', '/starfish-move/complete',
    '/v2-beta/receipt/abcd', '/v2-beta/receipt/abcd']);
});
