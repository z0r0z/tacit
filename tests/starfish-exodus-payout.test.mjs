// The emergency exit's payout step against the contract's ABI: where an exit stands is read from Ethereum (frozen, commits, the hasher's
// ownerOf, bindings, owed), `exit` is sent only once the binding is a day old, a note already paid is passed over, and `withdraw` pays out
// each asset owed to the bound address. The chain is a mock: no fork, no real proof or witness (the wasm's `exodusExitCalls` is stubbed).
//   node --test tests/starfish-exodus-payout.test.mjs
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
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const asked = [];
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  const u = String(url); asked.push(u);
  if (/\/exodus\?nullifier=0x(11|22)/.test(u)) return reply(200, { nullifier: { witness: '0x' + u.slice(-64) + 'ab'.repeat(8) } });
  if (/\/exodus\?nullifier=/.test(u)) return reply(200, { nullifier: { witness: null } });
  if (u.endsWith('/exodus')) return reply(200, { stateBytes: '0x' + 'cd'.repeat(40), noteRoot: '0x' + '00'.repeat(32) });
  return reply(404, {});
};
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const CORE = '0x000000000000001a8f86d612db457d7c0252a282', HASHER = '0x000000000000d60948f04bae9eef705346924947';
const TO = '0x' + 'ee'.repeat(20), OWNER = 'ab'.repeat(32), COMMITMENT = 'c0'.repeat(32), BINDKEY = '1b'.repeat(32), NK = '2c'.repeat(32);
const DAY = 86_400n;

let chain;
const reset = (over = {}) => {
  chain = { frozen: true, committed: 1_000_000n, now: 1_000_000n + 3_601n, boundTo: TO, boundAt: 1_000_000n + 3_700n, owed: { 1: 5n, 3: 0n }, exitReverts: new Set(), sent: [], ...over };
  store = new Map([['tacit-v2-exodus-payout:cafe', TO]]);
  asked.length = 0;
};
T.configure({
  owner: () => TO,
  readAt: async (to, data) => {
    const sel = data.slice(2, 10), a = to.toLowerCase();
    if (a === CORE && sel === '054f7d9c') return '0x' + word(chain.frozen ? 1 : 0);
    if (a === CORE && sel === '47885781') { assert.equal(data.slice(10), COMMITMENT); return '0x' + word(chain.committed); }
    if (a === CORE && sel === '568781a1') return '0x' + word(BigInt(HASHER));
    if (a === HASHER && sel === 'a67e84b1') { assert.equal(data.slice(10), BINDKEY + NK); return '0x' + OWNER; }
    if (a === CORE && sel === '2680c7d8') { assert.equal(data.slice(10), OWNER); return '0x' + word(BigInt(chain.boundTo)) + word(chain.committed) + word(chain.boundAt); }
    if (a === CORE && sel === 'a7bd6f1b') { assert.equal(data.slice(74), word(BigInt(TO))); return '0x' + word(chain.owed[Number(BigInt('0x' + data.slice(10, 74)))] || 0n); }
    throw new Error(`unexpected read ${to} ${data.slice(0, 10)}`);
  },
  getBlock: async (tag) => ({ number: tag === 'latest' ? '0x100' : tag, timestamp: '0x' + chain.now.toString(16) }),
  sendTx: async (tx) => {
    const sel = strip(tx.data).slice(0, 8);
    if (sel === 'eeeeeeee' && chain.exitReverts.has(tx.data)) throw Object.assign(new Error('execution reverted: AlreadyExited()'), { data: '0xf6596278' });
    chain.sent.push(tx); return { hash: '0x' + word(chain.sent.length) };
  },
});
function strip(x) { return String(x).replace(/^0x/, ''); }
const wallet = {
  shortAddress: () => 'cafe',
  exodusCommitCalls: (to) => JSON.stringify([{ to: CORE, data: '0x47885781' + COMMITMENT }]),
  exodusBindCall: (to) => new Uint8Array(Buffer.from('aabbccdd' + BINDKEY + NK + word(BigInt('0x' + Buffer.from(to).toString('hex'))), 'hex')),
  exodusNullifiers: () => new Uint8Array(Buffer.from('11'.repeat(32) + '22'.repeat(32) + '33'.repeat(32), 'hex')),
  exodusExitCalls: (state, witnesses, bound, to) => {
    assert.equal(Buffer.from(state).toString('hex'), 'cd'.repeat(40));
    assert.equal(witnesses.length, 2 * 40, 'one witness per unspent nullifier, the spent one left out');
    assert.equal('0x' + Buffer.from(bound).toString('hex'), TO);
    return JSON.stringify(['0xeeeeeeee01', '0xeeeeeeee02']);
  },
};

test('an open chain, a frozen one with no commit, and a commit an hour has not passed on', async () => {
  reset({ frozen: false }); assert.equal((await T.exodusStatus(wallet)).stage, 'open');
  reset({ committed: 0n }); assert.equal((await T.exodusStatus(wallet)).stage, 'frozen');
  reset({ now: 1_000_000n + 100n });
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'committed'); assert.equal(st.bindAt, 1_000_000n + 3_600n);
});

test('bound less than a day ago: the payout is refused with its opening time, and nothing is sent', async () => {
  reset();
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'bound'); assert.equal(st.payoutAt, chain.boundAt + DAY);
  await assert.rejects(T.exodusPayout(wallet), /payout opens .* UTC, one day after binding\. Nothing was sent/);
  assert.equal(chain.sent.length, 0);
});

test('bound to another address: shown as such, no payout', async () => {
  reset({ boundTo: '0x' + '99'.repeat(20) });
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'elsewhere'); assert.equal(st.boundTo, '0x' + '99'.repeat(20));
  await assert.rejects(T.exodusPayout(wallet), /not bound/);
});

test('a day after binding: every exit call goes to the core, an already-paid one is passed over, then each owed asset is withdrawn', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY, owed: { 1: 5n, 3: 7n } });
  chain.exitReverts.add('0xeeeeeeee01');
  const st = await T.exodusStatus(wallet);
  assert.equal(st.stage, 'payable');
  const r = await T.exodusPayout(wallet);
  assert.equal(r.exits.length, 1, 'the already-exited call is skipped, the other sent');
  assert.deepEqual(chain.sent.map((t) => [t.to, t.data]), [
    [CORE, '0xeeeeeeee02'],
    [CORE, '0x1b258d50' + word(1) + word(BigInt(TO))],
    [CORE, '0x1b258d50' + word(3) + word(BigInt(TO))],
  ]);
  assert.ok(chain.sent.every((t) => t.value === 0n));
  assert.ok(asked.some((u) => u.endsWith('/exodus')) && asked.filter((u) => u.includes('nullifier=')).length === 3);
});

test('an exit that fails for any other reason stops the payout', async () => {
  reset({ now: 1_000_000n + 3_700n + DAY });
  T.configure({ sendTx: async () => { throw new Error('execution reverted: BadNote()'); } });
  await assert.rejects(T.exodusPayout(wallet), /BadNote/);
});
