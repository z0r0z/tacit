// The pool UX's reads that name the key's own (the receipt of a settle it sent, the state of its own Bitcoin outpoints, its holder-tier balance): they go to the reader of the
// private route (`ownFetch`), never to the public nodes or the connected wallet, and when that road cannot carry one the read fails; it is not answered as "zero" or "not found".
//   node tests/pool-ux-own-reads.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { makeConfidentialPoolUx, setExternalTacHolders } from '../dapp/confidential-pool-ux.js';
import { getConfidentialDeployment } from '../dapp/confidential-deployments.js';

const cat = (a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (k, ...m) => hmac(nobleSha256, k, cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const deps = { secp, keccak256: keccak_256, sha256, network: 'mainnet', logStore: null };
const w = (v) => BigInt(v).toString(16).padStart(64, '0');
const DOWN = 'The private route is not answering, so this was not checked. Try again in a minute.';

// a reader's fetch that records what it was asked and answers from `serve(method, params)`; `down` makes it fail the way the route's own does
const recorder = (serve, state = { down: false }) => {
  const asked = [];
  const fetchImpl = async (_url, opts) => {
    const { method, params, id } = JSON.parse(opts.body);
    asked.push({ method, params });
    if (state.down) throw Object.assign(new Error(DOWN), { routeDown: true });
    const r = serve(method, params);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: r }) };
  };
  return { fetchImpl, asked, state };
};
const own = (serve, state) => recorder(serve, state);

test('an own outpoint\'s state is read through the route and nothing of it reaches a public node', async () => {
  const pub = recorder(() => { throw new Error('a public node was asked'); }), mine = own((method, params) => {
    if (method === 'eth_call' && /^0x(?!82ad56cb)/.test(params[0].data)) return '0x' + w(5000);
    return '0x';
  });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: pub.fetchImpl, ownFetch: mine.fetchImpl });
  const st = await ux.cbtcLockState('ab'.repeat(32), 1);
  assert.equal(st.vBtc, 5000n);
  assert.ok(mine.asked.length > 0 && mine.asked.every((a) => a.method === 'eth_call'));
  assert.equal(pub.asked.length, 0, 'the public nodes saw nothing');
});

test('when the route cannot carry it the read fails: no zero, no "not spent", and no public node is asked', async () => {
  const pub = recorder(() => '0x' + w(0)), mine = own(() => '0x', { down: true });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: pub.fetchImpl, ownFetch: mine.fetchImpl });
  await assert.rejects(ux.cbtcLockState('cd'.repeat(32), 0), (e) => e.routeDown === true && e.message === DOWN);
  assert.equal(pub.asked.length, 0, 'not asked in the open');
  await assert.rejects(ux.ethCall && ux.ownEthCall('0x' + '11'.repeat(20), '0x1234'), (e) => e.routeDown === true);
  assert.equal(pub.asked.length, 0);
});

test('a settle\'s receipt is read through the route; a road that is down is said as not checked, and no node is asked for it', async () => {
  const hash = '0x' + '9a'.repeat(32);
  const pub = recorder(() => null), mine = own((method) => (method === 'eth_getTransactionReceipt' ? { blockNumber: '0x10', status: '0x1', logs: [] } : null));
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: pub.fetchImpl, ownFetch: mine.fetchImpl });
  const r = await ux.waitReceipt(hash, 1);
  assert.equal(r.blockNumber, '0x10');
  assert.deepEqual(mine.asked.map((a) => [a.method, a.params[0]]), [['eth_getTransactionReceipt', hash]]);
  assert.equal(pub.asked.length, 0);
  const down = own(() => null, { down: true });
  const ux2 = makeConfidentialPoolUx({ ...deps, fetchImpl: pub.fetchImpl, ownFetch: down.fetchImpl });
  await assert.rejects(ux2.waitReceipt(hash, 1), (e) => e.routeDown === true && /not checked/.test(e.message));
  assert.equal(pub.asked.length, 0);
});

test('the key\'s account and the connected wallet are never in one read: the holder-tier balance is asked for each alone, the account through the route', async () => {
  const TAC = getConfidentialDeployment('mainnet').assets.find((a) => a.ticker === 'cTAC').underlying.toLowerCase();
  const EXT = '0x' + 'e1'.repeat(20), held = new Map([[EXT.slice(2), 1500n * 10n ** 18n]]);
  const serve = (method, params) => {
    if (method === 'eth_blockNumber') return '0x1';
    if (method === 'eth_call' && params[0].to === TAC) return '0x' + (held.get(params[0].data.slice(-40)) ?? 0n).toString(16).padStart(64, '0');
    return [];
  };
  const pub = recorder(serve), mine = own(serve);
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: pub.fetchImpl, ownFetch: mine.fetchImpl });
  const key = '0x' + '44'.repeat(32), account = ux.account(key).address.toLowerCase().slice(2);
  try {
    setExternalTacHolders(() => [EXT]);
    await ux.balance(key, { cbtc: false });
    const reads = (r) => r.asked.filter((a) => a.method === 'eth_call' && a.params[0].to === TAC);
    assert.ok(reads(mine).length === 1 && reads(mine)[0].params[0].data.endsWith(account), 'the account\'s balance went through the route');
    assert.ok(reads(pub).length === 1 && reads(pub)[0].params[0].data.endsWith(EXT.slice(2)), 'the wallet\'s own balance went where wallet reads go');
    assert.ok(![...reads(mine), ...reads(pub)].some((a) => a.params[0].data.includes(account) && a.params[0].data.includes(EXT.slice(2))), 'no one read names both');
    assert.ok(![...mine.asked, ...pub.asked].some((a) => a.params[0]?.to?.toLowerCase() === '0xca11bde05977b3631167028862be2a173976ca11'), 'no multicall carried them together');
    assert.equal(ux.holderFeeBps(), 20n, 'and both count');
  } finally { setExternalTacHolders(() => []); }
});

test('the reads of a key\'s own nullifiers and receipts in the pool UX do not go through the shared reader, which includes the connected wallet', () => {
  const src = readFileSync(new URL('../dapp/confidential-pool-ux.js', import.meta.url), 'utf8');
  const fn = (name) => { const i = src.indexOf(`async function ${name}(`); return src.slice(i, src.indexOf('\n  }\n', i)); };
  assert.ok(/ownRpc\('eth_getStorageAt'/.test(fn('_mappingFlag')) && !/[^n]rpc\('eth_getStorageAt'/.test(fn('_mappingFlag')));
  assert.ok(/ownRpc\('eth_getTransactionReceipt'/.test(fn('checkEmittedMemos')) && !/[^n]rpc\('eth_getTransactionReceipt'/.test(fn('checkEmittedMemos')));
  assert.ok(/ownRpc\('eth_getTransactionReceipt'/.test(fn('_waitReceipt')));
  assert.ok(/ownRpc\('eth_getTransactionByHash'/.test(fn('checkEmittedLockMemos')) && !/[^n]rpc\('eth_getTransactionByHash'/.test(fn('checkEmittedLockMemos')), 'the key\'s own relayed settle is read through the route');
  assert.ok(/ownCall/.test(fn('_cbtcLockVBtcMany')) && !/[^n]ethCall\(/.test(fn('_cbtcLockVBtcMany')));
  assert.ok(/ownCall/.test(fn('_cbtcLockStateMany')) && !/[^n]ethCall\(/.test(fn('_cbtcLockStateMany')));
  assert.ok(!/_multicall\(calls\)/.test(src.slice(src.indexOf('const bal = (a)'), src.indexOf('_accountTacWei = sum;'))), 'no multicall of the holder-tier balances');
});

// a stand-in for the wallet-read gateway: it carries a body of at most 32 KB (worker-relay/src/lib/evm-pool-keeper-rpc.js MAX_BODY) and refuses a larger one, which the route's own reader reports as routeDown
const gateway = (value = 5000n) => {
  const rec = { requests: 0, calls: [], biggest: 0 };
  const fetchImpl = async (_url, opts) => {
    const { method, params, id } = JSON.parse(opts.body);
    rec.requests++; rec.biggest = Math.max(rec.biggest, opts.body.length);
    if (opts.body.length > 32 * 1024) throw Object.assign(new Error(DOWN), { routeDown: true });
    let r = '0x';
    if (method === 'eth_call' && /^0x82ad56cb/.test(params[0].data)) {
      const data = params[0].data.slice(10), n = Number(BigInt('0x' + data.slice(64, 128)));
      rec.calls.push(n);
      const el = '0'.repeat(63) + '1' + '0'.repeat(62) + '40' + w(32) + w(value);   // (success, offset of the bytes, their length, the word)
      r = '0x' + w(32) + w(n) + Array.from({ length: n }, (_, i) => w(n * 32 + i * 128)).join('') + el.repeat(n);
    } else if (method === 'eth_call') r = '0x' + w(value);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: r }) };
  };
  return { fetchImpl, rec };
};

test('a key\'s many own outposts are read through the gateway in groups that fit its body limit, and the results come back in order', async () => {
  const gw = gateway(), pub = recorder(() => { throw new Error('a public node was asked'); });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: pub.fetchImpl, ownFetch: gw.fetchImpl });
  const lockOutputs = Array.from({ length: 130 }, (_, i) => ({ txid: i.toString(16).padStart(64, '0'), vout: i % 3, sats: 1000 }));
  await ux.syncCbtcLockReservations('0x' + '55'.repeat(32), { btcHistory: { lockOutputs } }).catch((e) => { assert.ok(!e.routeDown, `refused as too large: ${e.message}`); });
  assert.ok(gw.rec.calls.length >= 3 && gw.rec.calls.every((n) => n <= 40), `groups of at most 40: ${gw.rec.calls}`);
  assert.equal(gw.rec.calls.reduce((a, b) => a + b, 0), 130 + 3 * 130, 'every lock was read: its recorded value, and its three flags');
  assert.ok(gw.rec.biggest <= 32 * 1024, `the biggest body was ${gw.rec.biggest} characters`);
  assert.equal(pub.asked.length, 0);
});

test('a bond view over 100 own locks fits the gateway, and a group the road refuses fails the whole read (never a zero)', async () => {
  const gw = gateway(7n), ux = makeConfidentialPoolUx({ ...deps, fetchImpl: recorder(() => '0x').fetchImpl, ownFetch: gw.fetchImpl });
  const lockOutputs = Array.from({ length: 110 }, (_, i) => ({ txid: (i + 1).toString(16).padStart(64, '0'), vout: 0, sats: 1000 }));
  const r = await ux.cbtcBonds('0x' + '66'.repeat(32), { btcHistory: { lockOutputs } }).catch((e) => ({ error: e }));
  assert.ok(!r.error || !r.error.routeDown, `refused as too large: ${r.error && r.error.message}`);
  assert.ok(gw.rec.biggest <= 32 * 1024 && gw.rec.calls.every((n) => n <= 40), `body ${gw.rec.biggest}, groups ${gw.rec.calls}`);
  assert.ok(gw.rec.calls.reduce((a, b) => a + b, 0) >= 110, 'all of them were read');
  // a gateway that refuses a group: the read fails as not checked
  let k = 0; const flaky = { fetchImpl: async (u, o) => { if (JSON.parse(o.body).params[0].data?.startsWith('0x82ad56cb') && ++k >= 2) throw Object.assign(new Error(DOWN), { routeDown: true }); return gw.fetchImpl(u, o); } };
  const ux2 = makeConfidentialPoolUx({ ...deps, fetchImpl: recorder(() => '0x').fetchImpl, ownFetch: flaky.fetchImpl });
  const r2 = await ux2.cbtcBonds('0x' + '66'.repeat(32), { btcHistory: { lockOutputs } }).catch((e) => ({ error: e }));
  assert.ok(r2.error && r2.error.routeDown === true, 'a refused group is a failed read: ' + (r2.error ? r2.error.message : JSON.stringify(r2, (_, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 200)));
});
