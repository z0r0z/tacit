// tools/fastbridge-lp-settle.mjs: finishing a provider's deposit whose settle did not go through. The pool module is a fake, so no chain or relay is touched.
//   node tests/fastbridge-lp-settle.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTx, wrapIn, findIndex, run, DEPOSIT_STATUS, STATUS_NAME } from '../tools/fastbridge-lp-settle.mjs';
import * as core from '../fastbridge-lp/lib/settle-core.mjs';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC', OTHER = '0x' + '77'.repeat(20);
const TOPIC = '0x' + 'f5'.repeat(32), ASSET = '0x' + 'f0bbe868'.repeat(8), ADDR = '0x' + 'ab'.repeat(20), TX = '0x' + '0d'.repeat(32);
const ID = '0x' + '56af7ef9'.repeat(8), AMOUNT = 482888973100000000000n;
const hex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const wrapLog = (o = {}) => ({ address: POOL, topics: [TOPIC, ID, ASSET], data: hex(AMOUNT), ...o });

// a pool module whose deposit is made by this key's wrap number 7, shown in the state `status`
function world({ status = 1, from = ADDR, receipt = 'ok', logs = [wrapLog()], builds = [] } = {}) {
  const calls = { rpc: [], builds, sent: 0 };
  const ux = {
    cfg: { pool: POOL }, assetByTicker: { TAC: { assetId: ASSET } },
    account: () => ({ address: ADDR }),
    rpc: async (m, p) => {
      calls.rpc.push(m);
      if (m === 'eth_getTransactionReceipt') return receipt === 'none' ? null : { status: receipt === 'reverted' ? '0x0' : '0x1', logs };
      if (m === 'eth_getTransactionByHash') return receipt === 'none' ? null : { from };
      if (m === 'eth_call') { assert.equal(p[0].to, POOL); assert.ok(p[0].data.startsWith(DEPOSIT_STATUS)); assert.equal(p[0].data.slice(10), ID.slice(2)); return hex(status); }
      throw new Error('unexpected ' + m);
    },
    buildWrap: ({ walletPriv, amountWei, ticker, index }) => { builds.push(index); assert.equal(ticker, 'TAC'); assert.equal(amountWei, AMOUNT); return { depositId: index === 7 ? ID : '0x' + String(index).padStart(64, '0'), index, wrapOp: { n: index }, leaf: '0x01' }; },
    // none of these may ever be called by the tool
    routerWrap: () => { calls.sent++; }, sendPreparedTx: () => { calls.sent++; },
  };
  const settled = [];
  const settle = async ({ sent }) => { settled.push(sent); return { status: 'settled', jobId: 'job1' }; };
  return { ux, calls, settled, settle };
}
const go = (w, over = {}) => run({ ux: w.ux, key: new Uint8Array(32), tx: TX, topic: TOPIC, settle: w.settle, ...over });

test('the transaction hash is read strictly, and in lower case', () => {
  assert.equal(parseTx('0x' + 'AB'.repeat(32)), '0x' + 'ab'.repeat(32));
  assert.equal(parseTx(` ${TX} `), TX);
  for (const bad of ['', null, undefined, 'abc', '0x12', '0x' + 'zz'.repeat(32), TX + '00', TX.slice(2)]) assert.throws(() => parseTx(bad), /64 hex/, String(bad));
});

test('the pool\'s own Wrap event is found in a receipt: its deposit id, asset and amount; another contract\'s event, another topic and a wrong shape are not', () => {
  const r = (logs) => wrapIn({ logs }, { pool: POOL.toLowerCase(), topic: TOPIC });
  assert.deepEqual(r([wrapLog()]), { depositId: ID, assetId: ASSET, amountWei: AMOUNT });
  assert.deepEqual(r([{ address: OTHER, topics: [TOPIC, ID, ASSET], data: hex(1) }, wrapLog()]).amountWei, AMOUNT, 'an event of another contract with the same topic is skipped');
  for (const bad of [[], [wrapLog({ address: OTHER })], [wrapLog({ topics: ['0x' + 'aa'.repeat(32), ID, ASSET] })], [wrapLog({ topics: [TOPIC, ID] })]]) assert.throws(() => r(bad), /no Wrap event of the pool/);
});

test('the index is the one whose deposit id is the one recorded: found from a start, and nothing when none makes it; a build that throws is skipped', () => {
  const build = (i) => ({ depositId: i === 7 ? ID : '0x' + String(i).padStart(64, '0') });
  assert.equal(findIndex({ build, depositId: ID, max: 50 }).index, 7);
  assert.equal(findIndex({ build, depositId: ID.toUpperCase().replace('0X', '0x') }).index, 7, 'case does not matter');
  assert.equal(findIndex({ build, depositId: ID, from: 8, max: 50 }), null, 'a start past it does not find it');
  assert.equal(findIndex({ build, depositId: ID, max: 7 }), null, 'a range that stops before it');
  assert.equal(findIndex({ build: (i) => { if (i < 3) throw new Error('x'); return build(i); }, depositId: ID, max: 20 }).index, 7);
});

test('a pending deposit of this key: without --send it is only checked (the index is found, nothing is asked of the relay); with --send it is settled once, with the built wrap and the deposit\'s transaction', async () => {
  const a = world();
  const checked = await go(a);
  assert.deepEqual([checked.did, checked.index, checked.ticker, checked.amountWei], ['checked', 7, 'TAC', AMOUNT]);
  assert.equal(a.settled.length, 0, 'nothing was asked of the relay');
  assert.deepEqual(a.calls.builds, [0, 1, 2, 3, 4, 5, 6, 7], 'the indexes were tried in order until one matched');
  const b = world();
  const done = await go(b, { send: true });
  assert.equal(done.did, 'settled'); assert.equal(done.result.status, 'settled');
  assert.equal(b.settled.length, 1);
  assert.equal(b.settled[0].txHash, TX, 'the settle names the deposit\'s transaction'); assert.equal(b.settled[0].index, 7); assert.deepEqual(b.settled[0].wrapOp, { n: 7 });
  assert.equal(b.calls.sent, 0, 'no deposit was sent');
});

test('--index names the wrap directly: it is used without a search, and a wrong one is refused', async () => {
  const a = world();
  assert.equal((await go(a, { index: 7 })).index, 7); assert.deepEqual(a.calls.builds, [7], 'one build');
  const b = world();
  await assert.rejects(() => go(b, { index: 3, send: true }), /index 3 of this key does not make that deposit/);
  assert.equal(b.settled.length, 0);
});

test('a deposit the pool shows as settled already is left alone; one it does not know is refused; neither asks the relay for anything', async () => {
  const a = world({ status: 2 });
  assert.equal((await go(a, { send: true })).did, 'settled-already'); assert.equal(a.settled.length, 0); assert.deepEqual(a.calls.builds, [], 'no wrap was even built');
  const b = world({ status: 0 });
  await assert.rejects(() => go(b, { send: true }), /no pending deposit with that id/);
  assert.equal(b.settled.length, 0);
  assert.equal(STATUS_NAME[1], 'pending');
});

test('only the key that made the deposit settles it: a deposit sent from another address is refused before anything is built or asked', async () => {
  const w = world({ from: OTHER });
  await assert.rejects(() => go(w, { send: true }), /was sent from 0x7777.*this key is 0xabab.*only made by the key that made the deposit/s);
  assert.deepEqual(w.calls.builds, []); assert.equal(w.settled.length, 0);
  // case of the address does not matter
  assert.equal((await go(world({ from: ADDR.toUpperCase().replace('0X', '0x') }))).did, 'checked');
});

test('what is not a deposit is refused in words: no such transaction, one that reverted, one with no Wrap event, an asset the module does not know', async () => {
  await assert.rejects(() => go(world({ receipt: 'none' })), /not on the chain/);
  await assert.rejects(() => go(world({ receipt: 'reverted' })), /reverted: it deposited nothing/);
  await assert.rejects(() => go(world({ logs: [] })), /no Wrap event of the pool/);
  await assert.rejects(() => go(world({ logs: [wrapLog({ topics: [TOPIC, ID, '0x' + 'ee'.repeat(32)] })] })), /does not know the asset/);
  const none = world({ builds: [] });
  await assert.rejects(() => run({ ux: none.ux, key: new Uint8Array(32), tx: TX, topic: TOPIC, settle: none.settle, max: 5 }), /none of the first 5 indexes of this key makes that deposit/);
});

test('the tool cannot send a deposit or a transaction of its own: its source, and the shared code the daemon\'s refill settles with, have no send call', () => {
  for (const file of ['../tools/fastbridge-lp-settle.mjs', '../fastbridge-lp/lib/settle-core.mjs']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const word of ['routerWrap', 'sendDeposit', 'sendPreparedTx', 'sendRawTransaction', 'eth_sendRawTransaction', 'settleFromAccount']) assert.ok(!src.includes(word), `${file} does not use ${word}`);
  }
});

test('the tool and the daemon use one piece of code, and the Wrap topic is the one the chain has: the real deposit of 2026-11-30 carries it', () => {
  assert.equal(run, core.run); assert.equal(wrapIn, core.wrapIn); assert.equal(findIndex, core.findIndex); assert.equal(DEPOSIT_STATUS, core.DEPOSIT_STATUS);
  assert.equal(core.wrapTopic(keccak_256), '0xf5d1711d21af6f42622ab6237626933cefc42cc9f0663d81b7c4c7bc5ce99e44', 'the topic of a Wrap event of the pool, as read from a mined deposit');
  assert.equal(core.wrapTopic((b) => new Uint8Array([1, 2, 255])), '0x0102ff');
});

test('the key is never printed: nothing the tool says contains its hex, and the one variable that holds the hex is never on a line that prints', async () => {
  const key = Uint8Array.from(Array(32).fill(0x42)), keyHex = '42'.repeat(32), said = [];
  const w = world();
  w.ux.account = () => ({ address: ADDR });
  const out = await run({ ux: w.ux, key, tx: TX, topic: TOPIC, settle: w.settle, send: true, say: (...a) => said.push(a.join(' ')) });
  assert.ok(!JSON.stringify(out, (k, v) => (typeof v === 'bigint' ? String(v) : v)).includes(keyHex), 'not in what it returns');
  assert.ok(said.length >= 2 && !said.join('\n').includes(keyHex), 'not in what it says');
  const lines = readFileSync(new URL('../tools/fastbridge-lp-settle.mjs', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('keyHex'));
  assert.ok(lines.length >= 2);
  for (const l of lines) assert.ok(!/console\.|say\(|`[^`]*\$\{[^}]*keyHex/.test(l), `keyHex is not printed: ${l.trim().slice(0, 80)}`);
  assert.ok(/delete process\.env\.FB_LP_KEY/.test(readFileSync(new URL('../tools/fastbridge-lp-settle.mjs', import.meta.url), 'utf8')), 'the key is not left in the environment');
});

test('--self: the relay only proves and this address sends the settle, even with the relay ok; without it an ok relay settles it', async () => {
  const { settleDeposit } = await import('../fastbridge-lp/lib/shield-core.mjs');
  const mk = () => {
    const seen = { selfSettle: [], relay: 0, rpc: [], sentFromAccount: 0 };
    const ux = {
      cfg: { pool: POOL }, relay: { state: async () => ({ state: 'ok' }) },
      rpc: async (m) => { seen.rpc.push(m); return '0x'; }, settleCalldata: () => '0xabcdef',
      settleFromAccount: async () => { seen.sentFromAccount++; return { txHash: '0x' + '9a'.repeat(32) }; },
      submitWrapSettle: async (a) => { if (a.selfSettle) { seen.selfSettle.push(await a.selfSettle({ publicValues: '0x01', proof: '0x02', memos: [] })); } else seen.relay++; return { status: 'settled' }; },
    };
    return { ux, seen };
  };
  const a = mk();
  await settleDeposit({ ux: a.ux, key: new Uint8Array(32).fill(1), address: ADDR, sent: { txHash: TX } });
  assert.equal(a.seen.relay, 1); assert.equal(a.seen.sentFromAccount, 0, 'an ok relay settles it: nothing is sent from the address');
  const b = mk();
  await settleDeposit({ ux: b.ux, key: new Uint8Array(32).fill(1), address: ADDR, sent: { txHash: TX }, forceSelf: true });
  assert.equal(b.seen.relay, 0); assert.equal(b.seen.sentFromAccount, 1, 'the settle is sent from the address once');
  assert.ok(b.seen.rpc.includes('eth_call'), 'checked with a call first');
  const src = readFileSync(new URL('../tools/fastbridge-lp-settle.mjs', import.meta.url), 'utf8');
  assert.match(src, /forceSelf: args\.includes\('--self'\)/, 'the flag is what turns it on');
});

let passed = 0;
for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
console.log(`\n${passed}/${tests.length} settle tool checks passed`);
process.exit(process.exitCode || 0);
