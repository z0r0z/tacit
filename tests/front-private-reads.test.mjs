// What the landing page reads that names the person's own things, and what it checks again at the press (dapp/front/main.js and sheets.js, run as the page has them).
//
//   - a one-time address, a Bitcoin lock, a proof not sent yet and a typed name are read on the private road alone, never by a node in the open or the connected wallet's own
//   - a lock whose state could not be read is not "post its bond"
//   - a bond is sized from fresh figures: one that landed meanwhile is not paid a second time, and no more goes than was shown
//   - a loan is opened at the price of the moment: a fall since the card said how safe it is asks the person again
//
//   node --test tests/front-private-reads.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { lift } from './lib/front-lift.mjs';

const strip = (h) => String(h).replace(/^0x/, ''), word = (v) => BigInt(v).toString(16).padStart(64, '0');
const wordAt = (h, i) => BigInt('0x' + (strip(h).slice(i * 64, i * 64 + 64) || '0'));
const show = (v, d = 18, max = 4) => { const s = (Number(v) / 10 ** d).toFixed(max); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
function page(names, over = {}) {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, Promise, BigInt, Number, String, Object, Array, Error, RegExp, Set, Map, Math, JSON, Date, strip, word, wordAt, fmt: show, addrWord: (a) => strip(a).padStart(64, '0'),
    html: (s, ...v) => s.reduce((a, x, i) => a + x + (v[i] ?? ''), ''), lazy: (f) => { let p; return () => (p ||= f()); }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...over });
  ctx.globalThis = ctx;
  vm.runInContext(lift(...names), ctx);
  return { ctx, go: (code) => vm.runInContext(code, ctx) };
}

// ── whom a read is asked of ──
test('a read on the person’s own road reaches the private reader only; every other goes where it went, and a transaction never down that road', async () => {
  const own = [], nodes = [], RPCS = ['https://a', 'https://b'];
  const p = page(['OWN_ROAD', 'rpc'], { RPCS, ETH_LOG_NODES: ['https://logs'], WALLET_NODE: 'wallet', RPC_HEALTH: {}, ownReader: async () => async (m, q) => { own.push(m); return '0x1'; }, hedgedRpc: async (urls, m) => { nodes.push([m, urls.join()]); return '0x2'; } });
  assert.equal(await p.go(`rpc('eth_getBalance', ['0x1', 'latest'], OWN_ROAD)`), '0x1');
  assert.deepEqual([own, nodes], [['eth_getBalance'], []]);
  assert.equal(await p.go(`rpc('eth_call', [{}, 'latest'])`), '0x2');
  assert.deepEqual(nodes, [['eth_call', 'https://a,https://b,wallet']]);
});
test('Private receive: what a one-time address holds is asked on the private road, and what it signed goes to a node, not through the connected wallet', async () => {
  const asked = [], RPCS = ['https://a'], OWN = [], LOGS = ['https://logs'], waited = []; let open = true;
  const p = page(['stealthCtx'], { RPCS, OWN_ROAD: OWN, ETH_LOG_NODES: LOGS, S: { key: { pubHex: 'aa' } }, chainMods: async () => [{ tacitChain: () => ({ seatsFrom: 7 }) }], rpc: async (m, q, u) => { asked.push([m, u]); return '0x'; }, sendTx: async () => '0xh', waitTx: async (h) => waited.push(h),
    walletPriv() {}, recipientOf() {}, chainClient() {}, SCAN: '', toast() {}, chainPqExits() {}, payDepositsOpen: () => open });
  p.ctx.stealthCtx = vm.runInContext(lift('stealthCtx').replace(/import\('\/stealth-inbox\.js\?cb=\w+'\)/, 'Promise.resolve({})').replace('async function stealthCtx', '(async function') + ')', p.ctx);
  const [, c] = await p.go('stealthCtx()');
  for (const m of ['eth_getBalance', 'eth_call', 'eth_estimateGas', 'eth_getTransactionCount', 'eth_getTransactionReceipt']) { asked.length = 0; await c.rpc(m, []); assert.equal(asked[0][1], OWN, m); }
  asked.length = 0; await c.rpc('eth_sendRawTransaction', ['0x02']); await c.sendRaw('0x02'); await c.logRpc('eth_getLogs', [{}]);
  for (const i of [0, 1]) { assert.deepEqual([...asked[i][1]], RPCS); assert.notEqual(asked[i][1], RPCS, 'its own list: the page’s own adds the connected wallet’s node'); }
  assert.equal(asked[2][1], LOGS);
  await c.waitTx('0xh'); assert.deepEqual(waited, ['0xh']);
  assert.equal(typeof c.privateDeposit, 'function', 'ETH at a one-time address can go into the pool while it takes deposits');
  open = false; assert.equal((await p.go('stealthCtx()'))[1].privateDeposit, null, 'and is not offered a pool that takes none');
});
test('a name typed is looked up by three private readers, and never in the open', async () => {
  const src = lift('getNames'), voices = [], asked = [];
  const p = page([], { secp: 1, keccak_256: 2, walletRpcFetch: (id, o) => { voices.push([id, o.voice, o.sensitive('{}')]); return async (u) => { asked.push([u, o.voice]); return 'r'; }; },
    mods: async () => ({ MAINNET_RPCS: ['n1', 'n2', 'n3', 'n4'], makeMainnetCall: (o) => o, makeConfidentialNames: (o) => o.call }) });
  assert.match(src, /import\('\/confidential-names\.js/);
  const call = await p.go(`(${src.replace(/^const getNames = lazy\(/, '(').replace(/await import\('\/confidential-names\.js\?cb=\w+'\)/, 'await mods()').replace(/;\s*$/, '')})()`);
  assert.deepEqual([...call.rpcs], ['n1', 'n2', 'n3']);
  for (const u of call.rpcs) assert.equal(await call.fetchImpl(u, {}), 'r');
  assert.deepEqual(asked, [['n1', 1], ['n2', 2], ['n3', 3]], 'each answered by a voice of its own'); assert.ok(voices.every(([id, , held]) => id === 1 && held === true), 'and held back while the road is down');
});

// ── what a Bitcoin lock still needs ──
const locks = (read) => {
  const asked = [];
  const p = page(['lockStatuses', 'lockKept', 'lockNext'], { OWN_ROAD: ['own'], LOCK: { list: [] }, ADDR: { pool: 'p', engine: 'e' }, SEL: { cbtcLockVBtc: 'a', escrowSufficient: 'b', cbtcMinted: 'c' }, outpointOf: (t, l) => '0x' + l.id, lockId: (l) => l.id, multicall: async (calls, block, urls) => { asked.push(urls); return read(calls); } });
  return { ...p, asked };
};
test('a lock’s state is read on the private road', async () => {
  const p = locks(() => ['0x' + word(5), '0x' + word(1), '0x' + word(0)]);
  assert.deepEqual(JSON.parse(JSON.stringify(await p.go(`lockStatuses({}, [{ id: '11', vBtc: '5' }])`))), [{ recorded: true, bonded: true, minted: false }]);
  assert.deepEqual(p.asked, [['own']]);
});
test('a lock that could not be read keeps what was last read of it, and one never read says so instead of "post its bond"', () => {
  const p = locks();
  assert.equal(p.go(`lockNext(lockKept({ id: 'x' }))`), 'could not be read right now');
  p.ctx.LOCK.list = [{ id: 'x', recorded: false, bonded: true, minted: false }];
  assert.equal(p.go(`lockNext(lockKept({ id: 'x' }))`), 'waiting for its proof');
  assert.equal(p.go(`lockNext(lockKept({ id: 'x', minted: true }))`), 'minted');
  assert.equal(p.go(`lockNext({ bonded: false })`), 'post its bond');
});

// ── the bond, at the press ──
const E18 = 10n ** 18n, W = '0x1111111111111111111111111111111111111111', REC = { vBtc: '100000', lockTxid: 'aa', lockVout: 0 };
// `need`, `held`: what the engine asks for and what the lock's bond holds now, in wstETH; one wstETH is 1.25 ETH. `blocks`: the block each answer is from.
function bond({ need, held, shown, floor = 0, blocks = [100], wst = null, st = {} }) {
  const said = [], sent = [], signed = [], roads = [];
  let n = 0;
  const now = () => (Array.isArray(held) ? held[Math.min(n, held.length - 1)] : held);
  const p = page(['readFrom', 'bondNow', 'btcUsd', 'loanFell', 'bondDone', 'BWX'], {
    E18, ADDR: { engine: 'e', multicall: 'm', wsteth: 'w', escrow: 'esc' }, SEL: { requiredEscrow: '', escrowTotal: '', blockNumber: '', stEthPerWst: '', postEscrowWithETH: 'ETH:', postEscrowWithPermit: 'PERMIT:' }, OWN_ROAD: ['own'], S: { wallet: W, address: W, acct: { address: W } }, BF: { gas: 0n, at: 1 },
    LOCK: { state: { rec: REC, have: 0n, gapWst: shown, payEth: shown * 5n / 4n, wst, ...st } }, seenFloor: () => floor, outpointOf: () => '0x' + '0b'.repeat(32), getUx: async () => ({}),
    multicall: async (c, block, urls) => { roads.push(urls); const h = now(), at = blocks[Math.min(n, blocks.length - 1)]; n++; return [need == null ? null : '0x' + word(need), '0x' + word(h), '0x' + word(at)]; },
    bondGap: (want, have) => ({ want, gap: want > have ? want - have : 0n }), ethCall: async (to, d) => '0x' + word(BigInt('0x' + strip(d)) * 5n / 4n), rpc: async () => '0x' + (1000n * E18).toString(16), bondNoWallet: () => false, connect: async () => assert.fail('a wallet is connected'), your: () => 'your wallet', payer: () => 'wallet',
    chainNow: () => 1000, permitSig: async (o) => { signed.push(o.value); return { v: 27, r: '0x1', s: '0x2' }; }, sendTx: async (o) => { sent.push(o); return '0xhash'; }, waitTx: async () => ({}), settleBorrow: async () => {}, say: (e, t) => { if (t) said.push(String(t)); }, sayErr: (e, x) => said.push('ERR ' + x.message), txFail: (r, e, x) => said.push('ERR ' + x.message), txLink: (h) => h, toast() {} });
  p.ctx.run = { check() {} };
  return { ...p, said, sent, signed, roads, press: (how, use = 'eth') => p.go(`BWX.${how}(run, () => 1${how === 'bond' ? `, '${use}'` : ''})`) };
}
for (const how of ['bond', 'topup']) {
  test(`${how}: a bond that landed since the sheet was drawn is not paid again`, async () => {
    const p = bond({ need: 2n * E18, held: 2n * E18, shown: 2n * E18 });
    await p.press(how);
    assert.deepEqual(p.sent, []); assert.match(p.said.at(-1), /posted already\. ?<\/span>|posted already/); assert.deepEqual(p.roads, [['own']], 'read on the private road');
  });
  test(`${how}: one partly there is topped up by what is missing now, and never by more than was shown`, async () => {
    const part = bond({ need: 2n * E18, held: E18, shown: 2n * E18 }); await part.press(how);
    assert.equal(part.sent[0].value, E18 * 5n / 4n);
    const up = bond({ need: 4n * E18, held: 0n, shown: 2n * E18 }); await up.press(how);
    assert.equal(up.sent[0].value, 2n * E18 * 5n / 4n, 'the price went up: the amount on the button still holds');
  });
  test(`${how}: a node behind the last thing that landed is not believed`, async () => {
    const p = bond({ need: 2n * E18, held: [0n, 2n * E18], shown: 2n * E18, floor: 100, blocks: [98, 100] }); await p.press(how);
    assert.deepEqual(p.sent, [], 'the older node said "no bond"; the page asked again'); assert.equal(p.roads.length, 2);
  });
  test(`${how}: with the size unread nothing is sent`, async () => {
    const p = bond({ need: null, held: 0n, shown: 2n * E18 }); await p.press(how);
    assert.deepEqual(p.sent, []); assert.match(p.said.at(-1), /^ERR The bond size could not be read/);
  });
}
test('bond in wstETH: what is signed and what is sent are the same fresh figure, and a wallet short of the shown figure but not of this one may post it', async () => {
  const p = bond({ need: 2n * E18, held: E18, shown: 2n * E18, wst: E18 }); await p.press('bond', 'wst');
  assert.deepEqual(p.signed, [E18]); assert.match(p.sent[0].data, new RegExp(word(E18)));
  const q = bond({ need: 2n * E18, held: 0n, shown: 2n * E18, wst: E18 }); await q.press('bond', 'wst');
  assert.deepEqual([q.signed, q.sent], [[], []]); assert.match(q.said.at(-1), /holds 1 wstETH; the bond needs 2/);
});

// ── a loan, at the press ──
// `was`: what the collateral was worth when the card was drawn, in dollars; `now`: what the engine says at the press (null: unread)
function loan(how, { was, now, debt = 1000, shown = null }) {
  const said = [], opened = [], U = (x) => BigInt(x) * 10n ** 8n;
  const p = page(['btcUsd', 'loanFell', 'BWX'], { ADDR: { engine: 'e' }, SEL: { btcToUsd: '' }, LOCK: { state: { rec: REC, usd: U(was), px: U(100000), ratio: 15000n, cbtc: { value: '100000' } } }, P: { scan: { cbtc: { notes: [{ value: '100000' }] } } }, CSEND: {}, E18,
    getUx: async () => ({ ethCall: async () => { if (now == null) throw new Error('no node'); return '0x' + word(U(now)); }, cfg: { collateralEngine: 'e', router: 'r' } }), walletPriv() {}, taken: () => false, kNote: () => 'k', freeNotes: (n) => n, byValue: () => 0, readPublicTac: async () => { opened.push('public'); return { cbtc: 0n }; }, your: () => 'your wallet',
    loadBorrow: async () => {}, rerender() {}, hxBwUpdate() {}, sayErr: (e, x) => said.push(x.message), txFail: (r, e, x) => said.push(x.message), settleBorrow: async () => {} });
  p.ctx.run = { take() {}, check() {} }; p.go(`BWX.open = async () => { opened.push('open'); }`.replace('opened', 'globalThis.opened')); p.ctx.opened = opened;
  const d = `${debt}n * 100000000n`;
  return { said, opened, press: () => p.go(how === 'borrow' ? `BWX.borrow(run, () => 1, ${d}, false)` : `BWX.${how}(run, () => 1, { sats: 100000n, debtValue: ${d}, self: false, ratio: ${shown} })`) };
}
for (const how of ['borrow', 'borrowHeld', 'borrowPublic']) {
  test(`${how}: BTC down more than 3% since the card said how safe the loan is: nothing is sent and the new figure is named`, async () => {
    const p = loan(how, { was: 2000, now: 1900, shown: 200 }); await p.press();
    assert.deepEqual(p.opened, []); assert.match(p.said.at(-1), /BTC fell since this was shown: the loan would open at 190%, not 200%\. Nothing was sent/);
  });
  test(`${how}: a small move, or a rise, opens it; under the floor and an unread price stop it`, async () => {
    for (const now of [1950, 2000, 2400]) { const p = loan(how, { was: 2000, now, shown: 200 }); await p.press(); assert.equal(p.opened.length, 1, String(now)); }
    const low = loan(how, { was: 1550, now: 1490, shown: 155 }); await low.press(); assert.deepEqual(low.opened, []); assert.match(low.said.at(-1), /below the 150% floor/);
    const dark = loan(how, { was: 2000, now: null, shown: 200 }); await dark.press(); assert.deepEqual(dark.opened, []); assert.match(dark.said.at(-1), /^The BTC price could not be read/);
  });
}
