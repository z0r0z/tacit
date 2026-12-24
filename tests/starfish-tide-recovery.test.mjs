// Offline integration of the Tide host and the Starfish wallet. Two module
// instances share storage. The proof, provider, leader and block are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const dapp = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, ctx, next) {
  if (s.startsWith('/') && (s.includes('?cb=') || s.startsWith('/vendor/') || s.split('/').length === 2)) {
    return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(dapp)}).href, format: 'module', shortCircuit: true };
  }
  const r = await next(s, ctx);
  return r.url.startsWith(${JSON.stringify(dapp)}) && r.url.split('?')[0].endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = {
  getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
};
const glue = await import(dapp + 'starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('starfish/wallet/tacit_wallet_v2_bg.wasm', dapp)) });
const walletURL = dapp + 'starfish/wallet/starfish-v2-wallet.js';
const { __test: W } = await import(walletURL);
const { __test: other } = await import(walletURL + '?second-tab');
const { leave, readExits, exitTerms } = await import(dapp + 'spx/tide-lp.js');
const { loadWallet } = await import(dapp + 'spx/tide.js');
const short = 'tacit2:offline', me = '0x' + '11'.repeat(20), box = '0x' + '22'.repeat(20);
const terms = { kind: 1, recipient: me, minOut: 1n, deadline: 2n, salt: '0x' + '33'.repeat(32), tip: 0n, settler: me };
const plan = { terms, box, units: 5n, paid: 5n, quote: 5n };
const slot = { id: 1 }, pub = 'offline';
const hex = n => BigInt(n).toString(16).padStart(64, '0');
const read = async (_, data) => '0x' + (data.startsWith('0xb5217bb4') ? hex(10n ** 12n).repeat(2) : hex(0));
const reply = (status, value) => Response.json(value, { status });
let provider;
await loadWallet({ address: () => me, provider: () => provider });
const stub = () => {
  let height = 0n;
  return { shortAddress: () => short, height: () => height, scan() { height++; },
    notes: () => '[]', balance: () => 0n, counters: () => [0n, 0n] };
};

test('a second tab can retire the landed proof without losing Tide payout terms', async () => {
  store.clear();
  const sha = (...xs) => createHash('sha256').update(Buffer.concat(xs.map(x => Buffer.from(x)))).digest();
  const block = { height: 1, noteRoot: hex(11), leaves: [hex(4)], memos: ['00'.repeat(1152)], nullifiers: [hex(6)], deposits: [] };
  const pv = Buffer.alloc(18 * 32);
  Buffer.from(block.noteRoot, 'hex').copy(pv, 96);
  const memo = sha('tacit-v2-memo', Buffer.from(block.memos[0], 'hex'));
  const leaf = Buffer.concat([Buffer.from(block.leaves[0], 'hex'), memo]);
  for (const [tag, index, items] of [[1, 4, [leaf]], [2, 5, [Buffer.from(hex(6), 'hex')]], [4, 7, []]]) {
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(items.length));
    sha('tacit-v2-list', [tag], size, ...items).copy(pv, index * 32);
  }
  const getLogs = async () => [{ topics: ['', '0x' + hex(1)], data: '0x' + hex(32) + hex(pv.length) + pv.toString('hex') }];
  W.configure({ read, getLogs });
  other.configure({ storeTag: 'tide', assets: [slot], contracts: { noCaps: true }, read, getLogs });
  const first = stub(), second = stub();
  let height = 0, posts = 0, retired = false;
  const receipt = { id: 'ab'.repeat(32), status: 'landed', height: 1 };
  globalThis.__tacitV2.routeFetch = async (url, o) => {
    if (o?.method === 'POST' && url.endsWith('/spend')) {
      if (++posts === 1) return reply(504, {});
      height = 1;
      assert.equal(other.pendingRead(short).length, 1);
      await other.scanWallet(second);
      await other.reconcilePending(second);
      retired = other.pendingRead(short).length === 0;
      return reply(200, receipt);
    }
    if (url.endsWith('/state')) return reply(200, { height });
    if (url.includes('/blocks')) return reply(200, { blocks: height ? [block] : [] });
    if (url.includes('/pending-notes')) return reply(200, { leaves: [], memos: [] });
    if (url.includes('/receipt/')) return reply(200, receipt);
    throw Error('Unexpected route ' + url);
  };
  const payload = Buffer.from('00'.repeat(65 + 3 * 32) + hex(6) + hex(0) + hex(4) + hex(9) + '00'.repeat(96), 'hex');
  const wallet = { send: (asset, units, recipient, opts) => W.announce({ payload: () => payload }, {
    ...opts, postDelayMs: 1, postTries: 1, short, pending: { kind: 'send', asset, amount: String(units), recipient },
  }, true, first) };
  await assert.rejects(leave({ wallet, slot, plan, pub, timeoutMs: 1 }), /leader accepted.*saved proof changed/);
  assert.equal(posts, 2);
  assert.equal(retired, true);
  assert.deepEqual(W.pendingRead(short), []);
  assert.equal(readExits(pub).length, 1);
  assert.deepEqual(exitTerms(readExits(pub)[0]), terms);
});

test('Tide keeps exits across a late cancellation message and refuses to reuse the same box', async () => {
  store.clear();
  const plan = { terms, box, units: 7n, shares: 6n, paid: 5n, quote: 5n };
  let sends = 0;
  const wallet = { send: async (_, __, ___, opts) => {
    sends++;
    assert.equal(opts.exitShares, plan.shares);
    assert.equal(opts.exitPaid, plan.paid);
    await opts.beforePost();
    throw Object.assign(Error('Cancelled. Nothing was sent.'), { said: true, code: 4001 });
  } };
  await assert.rejects(leave({ wallet, slot, plan, pub }), /Cancelled/);
  await assert.rejects(leave({ wallet, slot, plan, pub }), /already/);
  assert.equal(sends, 1);
  assert.deepEqual(exitTerms(readExits(pub)[0]), terms);
});

test('Tide preserves the box after proof or acceptance even if a later callback reports cancellation', async () => {
  for (const stage of ['proof', 'accepted']) {
    store.clear();
    const info = { attempt: 1 };
    const wallet = { send: async (_, __, ___, opts) => opts.onStage(stage, info) };
    const onStage = (name, detail) => {
      assert.equal(name, stage);
      assert.equal(detail, info);
      throw Object.assign(Error('Cancelled. Nothing was sent.'), { code: 4001 });
    };
    await assert.rejects(leave({ wallet, slot, plan, pub, onStage }), /Cancelled/);
    assert.deepEqual(exitTerms(readExits(pub)[0]), terms);
  }
});

test('a payout requires durable terms both before sending and before posting', async () => {
  store.clear();
  let sends = 0, posts = 0;
  const wallet = { send: async (_, __, ___, opts) => { sends++; store.clear(); await opts.beforePost(); posts++; } };
  const storage = { getItem: () => null, setItem() {} };
  await assert.rejects(leave({ wallet, slot, plan, pub, storage }), /save|storage/);
  assert.equal(sends, 0);
  await assert.rejects(leave({ wallet, slot, plan, pub }), /save|storage/);
  assert.equal(sends, 1);
  assert.equal(posts, 0);
});

test('a damaged exit list cannot be replaced, and a changed record cannot be cancelled by an old tab', async () => {
  store.clear();
  const key = 'tacit-tide-exits-v1:' + pub;
  store.set(key, '{unreadable');
  const wallet = { send: async () => {
    const [row] = readExits(pub);
    store.set(key, JSON.stringify([{ ...row, state: 'sent' }]));
    throw Object.assign(Error('Cancelled.'), { code: 4001 });
  } };
  await assert.rejects(leave({ wallet, slot, plan, pub }), /storage/);
  assert.equal(store.get(key), '{unreadable');
  store.clear();
  await assert.rejects(leave({ wallet, slot, plan, pub }), /Cancelled/);
  assert.equal(readExits(pub)[0]?.state, 'sent');
});

test('an unreadable list after submission keeps the saved terms', async () => {
  let text = null, readable = true;
  const storage = {
    getItem() { if (!readable) throw Error('unavailable'); return text; },
    setItem(_, value) { text = value; }, removeItem() { text = null; },
  };
  const wallet = { send: async (_, __, ___, opts) => { await opts.beforePost(); readable = false; } };
  await leave({ wallet, slot, plan, pub, storage });
  readable = true;
  assert.deepEqual(exitTerms(readExits(pub, storage)[0]), terms);
});

test('Tide distinguishes wallet preparation, explicit refusal and uncertain submission', async t => {
  const onMain = error => ({ request: async ({ method }) => {
    if (method === 'eth_chainId') return '0x1';
    assert.equal(method, 'eth_sendTransaction');
    throw error;
  } });
  const elsewhere = { request: async ({ method }) => {
    if (method === 'eth_chainId') return '0x2105';
    assert.equal(method, 'wallet_switchEthereumChain');
    throw Error('unsupported network');
  } };
  const spent = { payload: () => new Uint8Array(800).fill(9), body: () => new Uint8Array(32).fill(3),
    depositShares: () => 5n, depositAmount: () => 5n };
  const owner = () => new Uint8Array(20).fill(4);
  const w = { ...stub(), boxOwner: owner, completeBox: () => ({ spent: () => spent, owner, signature: () => new Uint8Array(65) }) };
  W.configure({ read, readEach: async (to, data) => [await read(to, data), await read(to, data)] });
  globalThis.__tacitV2.routeFetch = async (url, o) => url.endsWith('/fee')
    ? reply(200, { assets: [{ asset: 1, depositFee: '10', fee: '10' }] })
    : o?.method === 'POST' ? reply(200, { id: 'cd'.repeat(32), status: 'queued' }) : reply(404, {});
  await t.test('box completion quotes the fee in wrapped LP units', async () => {
    W.configure({ assets: [{ id: 1, symbol: 'SPX/ETH LP', decimals: 22 }] });
    try {
      await assert.rejects(W.completeBox(w, 7, 1, 1n, { refund: box, tipTo: me }), /the 0\.000000000009 SPX\/ETH LP node fee/);
    } finally { W.configure({ assets: undefined }); }
  });
  for (const [name, p, expected, keep] of [
    ['no wallet', null, /Connect an Ethereum wallet/, false],
    ['switch failed', elsewhere, /Switch your wallet to Ethereum Mainnet/, false],
    ['cancelled', onMain(Object.assign(Error('Rejected'), { code: 4001 })), /cancelled/i, false],
    ['lost reply', onMain(Error('disconnected')), /may have been sent/, true],
    ['misleading text', onMain(Object.assign(Error('Cancelled. Nothing was sent.'), { said: true })), /may have been sent/, true],
  ]) await t.test(name, async () => {
    store.clear();
    provider = p;
    await assert.rejects(W.completeBox(w, 7, 1, 100000n, { refund: box, tipTo: me, timeoutMs: 1 }), expected);
    assert.deepEqual(W.pendingRead(short).map(r => r.uncertain), keep ? [true] : []);
  });
});
