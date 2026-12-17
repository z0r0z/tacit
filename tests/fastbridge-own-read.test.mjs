// The swap's own lock is watched through the private route: its spent flag, read on every look until the swap ends, goes to `ownRead` (a page passes the pool
// module's ux.ownRpc, the wallet-read gateway) at a block a little under the shared reader's head, and only an error or a non-answer reads it from the shared
// reader as before. A provider passes no `ownRead` and reads as it did.
//   node tests/fastbridge-own-read.test.mjs
import { readFileSync } from 'node:fs';
const S = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { makeFastBridgeEvm } = await import(`${S}/dapp/fastbridge-evm.js`);
const { makeConfidentialLockScan } = await import(`${S}/dapp/confidential-lock-scan.js`);
const { makeConfidentialPool } = await import(`${S}/dapp/confidential-pool.js`);
const { secp, keccak_256, sha256, hmac } = await import(`${S}/dapp/vendor/tacit-deps.min.js`);

let pass = 0, fail = 0;
async function test(name, fn) { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n      ') : e); } }
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || 'not equal'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'not ok'); };

const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const lockScan = makeConfidentialLockScan({ pool });
const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const lockNu = '0x' + 'ab'.repeat(32);
const ONE = '0x' + '00'.repeat(31) + '01', ZERO = '0x' + '00'.repeat(32);

// `shared`: the flag the shared reader shows; `own`: what the route answers (a function of the block tag), or throws
function world({ shared = false, own = undefined, head = 0x100 } = {}) {
  const asked = { shared: [], own: [] };
  const ux = {
    pool, lockScan,
    rpc: async (m, p) => {
      asked.shared.push([m, p]);
      if (m === 'eth_getStorageAt') return shared ? ONE : ZERO;
      if (m === 'eth_blockNumber') return '0x' + head.toString(16);
      if (m === 'eth_getBlockByNumber') return { timestamp: '0x' + (1_700_000_000).toString(16) };
      throw new Error('stub: ' + m);
    },
    fetchEvents: async () => [],
    identity: () => ({ pubHex: '0x00' }), chainBindingHex: () => '0x' + '00'.repeat(32),
    relay: { status: async () => ({ status: null }) },
  };
  const ownRead = own === undefined ? null : async (m, p) => { asked.own.push([m, p]); return own(m, p); };
  const evm = makeFastBridgeEvm({ ux, secp, keccak256: keccak_256, hmacSha256: (k, m) => hmac(sha256, k, m), walletPriv: new Uint8Array(32).fill(7), seed: new Uint8Array(32).fill(9), asset: '0x' + 'f0'.repeat(32), poolAddress: POOL, ownRead });
  const sharedFlagReads = () => asked.shared.filter(([m]) => m === 'eth_getStorageAt');
  return { evm, asked, sharedFlagReads };
}

await test('without ownRead the flag is read from the shared reader at the newest block, as before', async () => {
  const w = world({ shared: true });
  eq(await w.evm.spentAgreed(lockNu), true);
  eq(w.sharedFlagReads().length, 1);
  eq(w.sharedFlagReads()[0][1][2], 'latest');
});

await test('with ownRead the flag goes to the route at a block two under the shared head, and the shared reader is asked only for the head', async () => {
  const w = world({ shared: false, own: () => ONE });
  eq(await w.evm.spentAgreed(lockNu), true, 'the route\'s answer stands');
  eq(w.asked.own.length, 1);
  const [m, p] = w.asked.own[0];
  eq(m, 'eth_getStorageAt');
  eq(p[0], POOL); eq(p[2], '0xfe', 'read at head - 2, never "latest"');
  eq(w.sharedFlagReads().length, 0, 'the lock\'s slot is not asked of the shared nodes');
  ok(w.asked.shared.every(([mm]) => mm === 'eth_blockNumber'), 'only the head, which names nothing');
});

await test('the route\'s "not spent" stands too: findClaim reads nothing more and the shared nodes never see the slot', async () => {
  const w = world({ shared: true, own: () => ZERO });
  eq(await w.evm.findClaim(lockNu), null);
  eq(w.sharedFlagReads().length, 0);
});

await test('a route that does not answer (resting, down, a node without that block) reads the flag from the shared reader: the deadlines never wait on the route', async () => {
  const down = Object.assign(new Error('The private route is not answering'), { routeDown: true });
  for (const own of [() => { throw down; }, () => { throw Object.assign(new Error('header not found'), { rpc: true }); }, () => null, () => '0x', () => 'nope', () => ({ result: ONE })]) {
    const w = world({ shared: true, own });
    eq(await w.evm.spentAgreed(lockNu), true, 'the shared reader\'s word');
    eq(w.asked.own.length, 1);
    eq(w.sharedFlagReads().length, 1);
    eq(w.sharedFlagReads()[0][1][2], 'latest');
  }
});

await test('a head with no block two under it leaves the read to the shared reader', async () => {
  const w = world({ shared: true, own: () => ZERO, head: 1 });
  eq(await w.evm.spentAgreed(lockNu), true);
  eq(w.asked.own.length, 0);
  eq(w.sharedFlagReads().length, 1);
});

await test('a read at a given depth (findClaim with `final`) asks the route at that very block', async () => {
  const w = world({ shared: false, own: (m, p) => (p[2] === 'latest' ? ZERO : ONE) });
  // spent at head - 2 and at head - final: findClaim goes on to the events (none) and finds no claim yet
  let err = null;
  try { await w.evm.findClaim(lockNu, { final: 12 }); } catch (e) { err = e; }
  const tags = w.asked.own.map(([, p]) => p[2]);
  ok(tags.includes('0xfe'), 'the look at the head');
  ok(tags.includes('0x' + (0x100 - 12).toString(16)), `the look at the depth: ${tags}`);
  ok(!tags.includes('latest'));
  eq(w.sharedFlagReads().length, 0);
  ok(err === null || !/deep enough/.test(String(err.message)), String(err && err.message));
});

await test('the pages pass the pool module\'s own reader on mainnet; the provider passes none', () => {
  for (const f of ['dapp/fast/pair-wire.js', 'dapp/fast/wire.js']) {
    const src = readFileSync(`${S}/${f}`, 'utf8');
    ok(/makeFastBridgeEvm\(\{[^\n]*ownRead: hrp === 'bc' && typeof ux\.ownRpc === 'function' \? ux\.ownRpc : null/.test(src), f);
  }
  ok(!/ownRead/.test(readFileSync(`${S}/fastbridge-lp/server.mjs`, 'utf8')), 'the provider reads as it did');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
