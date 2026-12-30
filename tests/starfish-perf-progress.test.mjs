// Speed and progress of the Starfish wallet: what a spend that waits for its block can say (only from what the node told the page), the steps of each flow, how
// often the card and a receipt are looked at, and that the reads of one refresh are shared rather than repeated.
//   node --test tests/starfish-perf-progress.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
let asked = [], answers = {};
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  const path = String(url).replace(/^https?:\/\/[^/]+(\/v2-beta)?/, '').split('?')[0];
  asked.push(path);
  const a = answers[path];
  return typeof a === 'function' ? a() : reply(200, a ?? {});
};
const W = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const U = await import('../dapp/starfish/wallet/starfish-v2.js');
const { initSync } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const T = W.__test, P = W.__perfTest;
const count = (path) => asked.filter((x) => x === path).length;
const now = () => Math.floor(Date.now() / 1000);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// ---- how often a receipt is looked at ------------------------------------------------------------------------------------------------------
test('a receipt is looked at every second at first, then every 2 s, then every 4 s; a hidden tab no more than every 5 s', () => {
  assert.deepEqual([0, 5_000, 9_999].map((w) => P.receiptPollMs(w)), [1000, 1000, 1000]);
  assert.deepEqual([10_000, 30_000, 59_999].map((w) => P.receiptPollMs(w)), [2000, 2000, 2000]);
  assert.deepEqual([60_000, 170_000].map((w) => P.receiptPollMs(w)), [4000, 4000]);
  assert.deepEqual([0, 20_000, 90_000].map((w) => P.receiptPollMs(w, true)), [5000, 5000, 5000]);
});

test('waitReceipt asks fewer than half as often over its three minutes as it did every second', async () => {
  const realSet = globalThis.setTimeout, realNow = Date.now;
  let clock = realNow.call(Date), delays = [];
  asked = []; answers = { '/receipt/aa11': { status: 'queued', id: 'aa11' } };
  globalThis.setTimeout = (fn, ms) => { delays.push(ms); clock += ms; queueMicrotask(fn); return 0; };
  Date.now = () => clock;
  try {
    const r = await T.waitReceipt({ id: 'aa11', kind: 'send' }, { timeoutMs: 180_000 });
    assert.equal(r.status, 'waiting');
  } finally { globalThis.setTimeout = realSet; Date.now = realNow; }
  assert.ok(count('/receipt/aa11') < 90, `${count('/receipt/aa11')} looks in 3 minutes`);
  assert.deepEqual(delays.slice(0, 10), Array(10).fill(1000), 'the first ten seconds are every second');
  assert.ok(delays.every((d, i) => i === 0 || d >= delays[i - 1]), 'never faster again');
  assert.equal(Math.max(...delays), 4000);
});

test('a hidden tab looks at a receipt no faster than every 5 s', async () => {
  const realSet = globalThis.setTimeout, realNow = Date.now;
  let clock = realNow.call(Date), delays = [];
  asked = []; answers = { '/receipt/bb22': { status: 'queued', id: 'bb22' } };
  globalThis.setTimeout = (fn, ms) => { delays.push(ms); clock += ms; queueMicrotask(fn); return 0; };
  Date.now = () => clock;
  globalThis.document = { hidden: true };
  try { await T.waitReceipt({ id: 'bb22', kind: 'send' }, { timeoutMs: 60_000 }); } finally { globalThis.setTimeout = realSet; Date.now = realNow; delete globalThis.document; }
  assert.ok(delays.every((d) => d >= 5000), delays.join(','));
});

test('a landed receipt ends the wait at once, whatever the back-off', async () => {
  asked = []; answers = { '/receipt/cc33': { status: 'landed', id: 'cc33', height: 360 } };
  const r = await T.waitReceipt({ id: 'cc33', kind: 'send' }, { timeoutMs: 60_000 });
  assert.equal(r.status, 'landed');
  assert.equal(count('/receipt/cc33'), 1);
});

// ---- one scan serves the callers of one refresh ---------------------------------------------------------------------------------------------
const fakeWallet = () => ({ height: () => 0, shortAddress: () => 'cafe', pending() {}, pendingNotes: () => '[]' });
test('callers that ask for a scan while one runs share it; one that asks after it ended starts another', async () => {
  asked = []; answers = { '/state': async () => { await new Promise((r) => setTimeout(r, 30)); return reply(200, { height: 0 }); }, '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  const w = fakeWallet();
  const [a, b, c] = await Promise.all([T.scanWallet(w), T.scanWallet(w), T.scanWallet(w)]);
  assert.equal(count('/state'), 1, 'one /state for three callers');
  assert.equal(count('/deposits'), 1);
  assert.equal(count('/pending-notes'), 1);
  assert.ok(a === b && b === c, 'the same result');
  await T.scanWallet(w);
  assert.equal(count('/state'), 2, 'a scan that has ended is not reused');
});

test('a caller that asks after a scan has its height gets the next scan (a chain read after it asked); the callers meanwhile share that one', async () => {
  asked = [];
  answers = { '/state': { height: 0 }, '/deposits': async () => { await new Promise((r) => setTimeout(r, 120)); return reply(200, { deposits: [] }); }, '/pending-notes': { leaves: [], memos: [] } };
  const w = fakeWallet();
  const first = T.scanWallet(w);
  await new Promise((r) => setTimeout(r, 40));   // the first scan has read its height and waits for the node's deposits
  assert.equal(count('/state'), 1);
  const late1 = T.scanWallet(w), late2 = T.scanWallet(w);
  assert.ok(late1 === late2, 'two late callers share one follow-up');
  assert.ok(late1 !== first, 'and it is not the scan that began before they asked');
  await Promise.all([first, late1, late2]);
  assert.equal(count('/state'), 2, 'one scan for the first caller, one for the two that came later');
  assert.equal(count('/deposits'), 2);
});

test('a scan that failed is not kept: the next one starts afresh', async () => {
  asked = []; let fail = true;
  answers = { '/state': () => (fail ? reply(503, { error: 'starting' }) : reply(200, { height: 0 })), '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  const w = fakeWallet();
  await assert.rejects(Promise.all([T.scanWallet(w), T.scanWallet(w)]));
  assert.equal(count('/state'), 1);
  fail = false;
  await T.scanWallet(w);
  assert.equal(count('/state'), 2);
});

// ---- a page that is still reading the chain does not get a balance of 0 -----------------------------------------------------------------------
test('a /state marked syncing makes the scan wait until the host has the chain, then scan to the height it settles on', async () => {
  asked = []; let n = 0;
  answers = { '/state': () => reply(200, ++n < 3 ? { height: 0, syncing: true, retryMs: 100 } : { height: 0 }), '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  const r = await T.scanWallet(fakeWallet());
  assert.equal(count('/state'), 3, 'it asked again while the host said it was reading');
  assert.equal(r.state.syncing, undefined);
});

test('a chain that is not read within the wait stops the scan with a plain message, marked syncing, and the page is told without an error', async () => {
  asked = []; const events = [];
  globalThis.dispatchEvent = (e) => { events.push(e.detail); return true; };
  W.configureV2Wallet({ syncWaitMs: 250 });
  answers = { '/state': { height: 0, syncing: true, retryMs: 100 } };
  try {
    await assert.rejects(T.scanWallet(fakeWallet()), (e) => e.syncing === true && /Still reading the chain/.test(e.message));
  } finally { W.configureV2Wallet({ syncWaitMs: 0 }); delete globalThis.dispatchEvent; }
  assert.equal(events.at(-1).error, '', 'the badge is not told of a fault');
  assert.equal(events.at(-1).syncing, true);
  assert.ok(count('/state') >= 2);
});

test('a host that has read and failed is asked again after a longer wait each time, not at a fixed few seconds', async () => {
  asked = []; globalThis.dispatchEvent = () => true;
  W.configureV2Wallet({ syncWaitMs: 1200 });
  answers = { '/state': { height: 0, syncing: true, retryMs: 40 } };
  const at = [];
  const kept = globalThis.__tacitV2.routeFetch;
  globalThis.__tacitV2.routeFetch = async (url) => { const path = String(url).replace(/^https?:\/\/[^/]+(\/v2-beta)?/, '').split('?')[0]; asked.push(path); if (path === '/state') at.push(Date.now()); return reply(200, answers[path] ?? {}); };
  try { await assert.rejects(T.scanWallet(fakeWallet()), (e) => e.syncing === true); } finally { W.configureV2Wallet({ syncWaitMs: 0 }); delete globalThis.dispatchEvent; globalThis.__tacitV2.routeFetch = kept; }
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(gaps.length >= 4, `asked ${at.length} times`);
  assert.ok(gaps[gaps.length - 1] > gaps[0] * 2, `the wait grew: ${gaps.join(', ')} ms`);
  assert.ok(at.length < 12, `a fixed 40 ms wait would have asked about 30 times; asked ${at.length}`);
});

test('a node that never says syncing (the main site) is read exactly as before', async () => {
  asked = []; answers = { '/state': { height: 0, pools: [] }, '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  const r = await T.scanWallet(fakeWallet());
  assert.equal(count('/state'), 1);
  assert.deepEqual(r.incoming, []);
});

// ---- the four pool reads of a refresh are made once -----------------------------------------------------------------------------------------
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
test('pool reads asked for at the same moment share one read per asset; a read that has ended is never reused', async () => {
  let reads = 0, pool = 345678901234n;
  W.configureV2Wallet({ readEach: async () => { reads++; await new Promise((r) => setTimeout(r, 20)); const a = `0x${word(pool)}${word(300000000000n)}`; return [a, a]; } });
  const [x, y] = await Promise.all([T.chainPool(1, 'spend', false), T.chainPool(1, 'spend', false)]);
  assert.equal(reads, 1, 'two callers, one read');
  assert.deepEqual(x, y);
  assert.notEqual(x, y, 'each caller has its own copy');
  const other = await T.chainPool(2, 'spend', false);
  assert.equal(reads, 2, 'another asset is another read');
  pool = 345678901999n;
  const later = await T.chainPool(1, 'spend', false);
  assert.equal(reads, 3, 'a later call asks the endpoints again');
  assert.equal(later.pool, 345678901999n, 'and sees the new rate');
  assert.equal(other.cap, null, 'a display read asks for no cap');
});

test('balances and what is arriving, asked for together, read the chain once for the four pools and no cap', async () => {
  let reads = 0, caps = 0;
  W.configureV2Wallet({ readEach: async () => { reads++; await new Promise((r) => setTimeout(r, 10)); const a = `0x${word(345678901234n)}${word(300000000000n)}`; return [a, a]; }, read: async () => { caps++; return `0x${word(1n)}`; } });
  asked = []; answers = { '/state': { height: 0 }, '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  const wallet = { ...fakeWallet(), balance: () => 0n };
  const [b, i] = await Promise.all([P.balances(wallet), P.pendingIncoming(wallet)]);
  assert.equal(caps, 0, 'no cap is read for a balance');
  assert.equal(reads, 4, 'one read for each of the four assets, not one for each caller');
  assert.equal(count('/state'), 1, 'and one scan');
  assert.deepEqual(Object.keys(b), ['1', '2', '3', '4']);
  assert.deepEqual(i, []);
});

test('what is arriving is an error when the leader did not say, and the balances still read', async () => {
  W.configureV2Wallet({ readEach: async () => { const a = `0x${word(345678901234n)}${word(300000000000n)}`; return [a, a]; }, read: async () => `0x${word(1n)}` });
  answers = { '/state': { height: 0 }, '/deposits': { deposits: [] }, '/pending-notes': () => reply(503, {}) };
  const wallet = { ...fakeWallet(), balance: () => 0n };
  const [b, i] = await Promise.allSettled([P.balances(wallet), P.pendingIncoming(wallet)]);
  assert.equal(b.status, 'fulfilled');
  assert.equal(i.status, 'rejected');
  assert.match(i.reason.message, /did not answer/);
});

// ---- the card's polling ----------------------------------------------------------------------------------------------------------------------
test('the card reads by itself every 30 s while a spend waits for its block, and not while the tab is hidden or when nothing waits', () => {
  assert.equal(U.pollDelayMs({ waiting: true }), 30_000);
  assert.equal(U.pollDelayMs({}), null, 'nothing waits: the card reads when the visitor acts, as before');
  assert.equal(U.pollDelayMs({ hidden: true }), null);
  assert.equal(U.pollDelayMs({ hidden: true, waiting: true }), null);
});

// ---- what a waiting spend can say, from what the node told the page ---------------------------------------------------------------------------
test('wait facts: the block, the spends waiting, the last block, and nothing the node did not give', () => {
  const t = now();
  assert.deepEqual(U.waitFacts({ status: 'queued', expectedHeight: 358 }, { height: 357, pending: 4, time: t - 240 }, t * 1000), ['It is for block 358.', '4 spends are waiting at this leader.', 'The last block landed 4 min ago.']);
  assert.deepEqual(U.waitFacts({ status: 'queued' }, { height: 357, pending: 1 }, t * 1000), ['It is for block 358.', 'It is the only spend waiting at this leader.']);
  assert.deepEqual(U.waitFacts({ status: 'building', expectedHeight: 358 }, { height: 357, pending: 4 }, t * 1000), ['The leader has it in block 358 and is preparing it for Ethereum.']);
  assert.deepEqual(U.waitFacts({ status: 'queued' }, null, t * 1000), [], 'no state, no facts');
  assert.deepEqual(U.waitFacts({ status: 'queued' }, { height: 'x', pending: null, time: 'soon' }, t * 1000), [], 'garbage is not shown');
  assert.deepEqual(U.waitFacts({ status: 'queued' }, { height: 357, pending: 0, time: t - 30 }, t * 1000), ['It is for block 358.'], 'a block that landed under a minute ago is not remarked on');
});

test('an estimate is shown only when the node gave one', () => {
  assert.equal(U.estimateGiven({ estimateSeconds: 300 }, null, null), true);
  assert.equal(U.estimateGiven(null, null, null), false);
  assert.equal(U.estimateGiven({ assets: [] }, { height: 3 }, { status: 'queued' }), false);
});

test('steps: a deposit goes proof, wallet, Ethereum, block, done; a spend of notes goes proof, leader, block, done', () => {
  const step = (p) => { const s = U.progressSteps(p); return [s.labels.join('>'), s.at, s.stopped]; };
  assert.deepEqual(step({ kind: 'deposit', stage: 'sending' }), ['Proof>Wallet>Ethereum>Block>Done', 0, false]);
  assert.deepEqual(step({ kind: 'deposit', stage: 'sending', wallet: true }), ['Proof>Wallet>Ethereum>Block>Done', 1, false]);
  assert.deepEqual(step({ kind: 'deposit', stage: 'sending', sent: true }), ['Proof>Wallet>Ethereum>Block>Done', 2, false]);
  assert.deepEqual(step({ kind: 'deposit', stage: 'accepted' }), ['Proof>Wallet>Ethereum>Block>Done', 3, false]);
  assert.deepEqual(step({ kind: 'deposit', stage: 'landed' }), ['Proof>Wallet>Ethereum>Block>Done', 4, false]);
  assert.deepEqual(step({ kind: 'deposit', stage: 'landed', seen: true }), ['Proof>Wallet>Ethereum>Block>Done', 5, false]);
  assert.deepEqual(step({ kind: 'send', stage: 'sending' }), ['Proof>Leader>Block>Done', 0, false]);
  assert.deepEqual(step({ kind: 'send', stage: 'accepted' }), ['Proof>Leader>Block>Done', 2, false]);
  assert.deepEqual(step({ kind: 'send', stage: 'forced' }), ['Proof>Leader>Block>Done', 2, false]);
  assert.deepEqual(step({ kind: 'send', stage: 'refused' }), ['Proof>Leader>Block>Done', 2, true]);
  assert.deepEqual(step({ kind: 'withdraw', stage: 'landed', seen: true }), ['Proof>Leader>Block>Done', 4, false]);
});

const ETHTX = '0x' + 'ab'.repeat(32);
const ctx = (extra = {}) => ({ state: { height: 357, pending: 4, time: now() - 240 }, fee: { estimateSeconds: 300 }, ...extra });
const dep = (o) => ({ kind: 'deposit', asset: 1, amount: '100000000', ...o });
test('deposit: each stage says what is happening and what is waited for', () => {
  const at = Date.now(), card = (p, c = ctx()) => text(U.__uiTest.progressPanel('Deposit', p, c));
  assert.match(card(dep({ stage: 'sending' })), /Sending .*Making the proof on this device/);
  assert.match(card(dep({ stage: 'sending', wallet: true })), /Waiting for your wallet .*Confirm the deposit in your wallet. Nothing moves until you do/);
  const sent = U.__uiTest.progressPanel('Deposit', dep({ stage: 'sending', sent: true, txHash: ETHTX }), ctx());
  assert.match(text(sent), /Sent .*on its way to Ethereum/);
  assert.match(sent, new RegExp(`etherscan.io/tx/${ETHTX}`), 'the Ethereum transaction is linked');
  const waiting = U.__uiTest.progressPanel('Deposit', dep({ stage: 'accepted', acceptedAt: at - 60_000, txHash: ETHTX, receipt: { status: 'queued', expectedHeight: 358 }, estimateSeconds: 300 }), ctx());
  assert.match(text(waiting), /Accepted\. Landing in about 5 min/);
  assert.match(text(waiting), /It is for block 358\. 4 spends are waiting at this leader\. The last block landed 4 min ago\./);
  assert.match(waiting, /aria-current="step">Block</, 'the block step is the current one');
  assert.match(waiting, new RegExp(`etherscan.io/tx/${ETHTX}`), 'the deposit transaction stays linked while it waits');
  assert.match(card(dep({ stage: 'accepted', acceptedAt: at - 60_000, receipt: { status: 'building', expectedHeight: 358 }, estimateSeconds: 300 })), /The leader has it in block 358 and is preparing it for Ethereum\./);
  const unseen = card(dep({ stage: 'landed', height: 358, receipt: { status: 'landed', height: 358 } }));
  assert.match(unseen, /Landing .*block 358 took it\. Your wallet is checking that block against Ethereum before it counts\./);
  const done = U.__uiTest.progressPanel('Deposit', dep({ stage: 'landed', seen: true, height: 358, txHash: ETHTX }), ctx());
  assert.match(text(done), /Landed .*Final on Ethereum in block 358\./);
  assert.equal((done.match(/<li data-done>/g) || []).length, 5, 'every step is done');
});

test('a wait longer than the estimate says how long it has been, that it is safe and in line, and does not alarm', () => {
  const at = Date.now();
  const html = U.__uiTest.progressPanel('Deposit', dep({ stage: 'accepted', acceptedAt: at - 42 * 60_000, payload: '0x01', receipt: { status: 'queued', expectedHeight: 358 }, estimateSeconds: 300 }), ctx());
  assert.match(text(html), /Accepted\. Waiting for a block \(42 min so far\)/);
  assert.match(text(html), /Yours is in line and safe: you do not need to send it again/);
  assert.match(html, /data-v2-force/, 'and the way to post it yourself is there');
  assert.doesNotMatch(text(html), /error|failed|wrong|!/i);
});

test('with no estimate from the node the card promises no number', () => {
  const html = text(U.__uiTest.progressPanel('Deposit', dep({ stage: 'accepted', acceptedAt: Date.now() - 20_000, receipt: { status: 'queued' }, estimateSeconds: 1800 }), { state: { height: 357 }, fee: null }));
  assert.match(html, /Accepted\. Waiting for a block/);
  assert.doesNotMatch(html, /about 30 min|Landing in about/);
});

test('send: the leaders that took it are counted, and the wait is the block step', () => {
  const send = { kind: 'send', asset: 1, stage: 'accepted', acceptedAt: Date.now() - 30_000, receipt: { status: 'queued', expectedHeight: 358 }, estimateSeconds: 300 };
  const html = U.__uiTest.progressPanel('Send privately', send, ctx({ leaders: { taken: 2, of: 3 } }));
  assert.match(text(html), /Taken by 2 of 3 leaders\./);
  assert.match(html, /aria-current="step">Block</);
  assert.doesNotMatch(text(U.__uiTest.progressPanel('Send privately', send, ctx({ leaders: { taken: 1, of: 1 } }))), /Taken by/, 'one leader is not counted');
  assert.doesNotMatch(text(U.__uiTest.progressPanel('Send privately', send, ctx({ leaders: { taken: 0, of: 3 } }))), /Taken by/, 'none is not counted');
});

test('failure and restart: a refusal names its reason and what to do next, a restarting leader is a wait and not an error', () => {
  const refused = U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'refused', receipt: { status: 'refused', error: 'a note is already spent' }, payload: '0x01' }, ctx());
  assert.match(text(refused), /Not accepted .*a note is already spent\./);
  assert.match(refused, /data-stopped/, 'the step that stopped is marked');
  assert.match(refused, /data-v2-force|data-v2-review-force/, 'and the next action is offered');
  const restarting = text(U.__uiTest.progressPanel('Deposit', dep({ stage: 'restarting', payload: '0x01' }), ctx()));
  assert.match(restarting, /Waiting for the leader .*will be resent automatically/);
});

test('without the node facts the card says what it always said', () => {
  const plain = U.__uiTest.progressPanel('Deposit', dep({ stage: 'accepted', acceptedAt: Date.now() - 60_000, estimateSeconds: 300 }));
  assert.match(text(plain), /Accepted\. Landing in about 5 min/);
  assert.doesNotMatch(plain, /v2-steps/, 'no step list, no facts');
});

test('a waiting deposit says when the contract gives it back, from what the wallet read, and offers the way once that time has come', () => {
  const at = Date.now(), later = Math.floor(at / 1000) + 5 * 86400, base = dep({ stage: 'accepted', acceptedAt: at - 60_000, reclaim: true, onChain: true, reclaimAt: later, receipt: { status: 'queued', expectedHeight: 358 }, estimateSeconds: 300 });
  const expectDate = new Date(later * 1000).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  assert.equal(U.reclaimFact(base), `If no block takes it, you can take it back from ${expectDate} UTC.`);
  assert.match(text(U.__uiTest.progressPanel('Deposit', base, ctx())), new RegExp(`If no block takes it, you can take it back from ${expectDate} UTC\\.`));
  assert.doesNotMatch(U.__uiTest.progressPanel('Deposit', base, ctx()), /v2-reclaim/, 'no button before the time');
  const due = { ...base, payload: '0x01', acceptedAt: at - 8 * 86400_000, reclaimAt: Math.floor(at / 1000) - 10 };
  assert.equal(U.reclaimFact(due), 'You can take it back now.');
  assert.match(U.__uiTest.progressPanel('Deposit', due, ctx()), /data-v2-reclaim/, 'the button is there once it is due');
  assert.equal(U.reclaimFact({ ...base, onChain: false }), '', 'a deposit the contract does not hold has nothing to take back');
  assert.equal(U.reclaimFact({ ...base, onChain: undefined }), '', 'nor one the wallet could not read');
  assert.equal(U.reclaimFact({ ...base, kind: 'send' }), '', 'a spend of notes is not a deposit');
  assert.equal(U.reclaimFact({ ...base, reclaimAt: 0 }), '', 'no date, no promise');
});

test('forced, frozen and stuck: each says what is happening and what the person can do', () => {
  const at = Date.now();
  const forced = U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'forced', acceptedAt: at - 3700_000, txHash: ETHTX }, ctx());
  assert.match(text(forced), /Sent it yourself .*Posted to Ethereum\. A block must now take it\./);
  assert.match(forced, new RegExp(`etherscan.io/tx/${ETHTX}`), 'the transaction is linked');
  const frozen = text(U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'accepted', acceptedAt: at - 60_000, frozen: true }, ctx()));
  assert.match(frozen, /The chain is frozen .*emergency exit/);
  const stuck = text(U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'accepted', acceptedAt: at - 90 * 60_000, payload: '0x01', receipt: { status: 'queued', expectedHeight: 358 }, estimateSeconds: 300 }, { state: { height: 357, pending: 0, time: Math.floor(at / 1000) - 5400 }, fee: { estimateSeconds: 300 } }));
  assert.match(stuck, /Accepted\. Waiting for a block \(90 min so far\)/);
  assert.match(stuck, /The last block landed 1 h 30 min ago\./, 'the leader\'s own last block time is said plainly');
  assert.match(stuck, /Send it yourself/, 'and the way out is shown');
  assert.doesNotMatch(stuck, /error|failed|wrong|!|stuck/i);
});

test('the step list has its styles in one delimited block at the end of the wallet stylesheet', () => {
  const css = readFileSync(new URL('../dapp/starfish/wallet/v2.css', import.meta.url), 'utf8');
  const at = css.indexOf('/* ---- progress steps');
  assert.ok(at > 0, 'the block is marked');
  const block = css.slice(at);
  for (const sel of ['.v2-steps ', '.v2-steps li[data-done]', '.v2-steps li[aria-current="step"]', '.v2-steps li[data-stopped]']) assert.ok(block.includes(sel), `${sel} is styled in the block`);
  assert.equal(css.slice(0, at).includes('.v2-steps'), false, 'and nowhere else in the file');
});

test('the page is given a frame to paint before the proof holds its thread', async () => {
  // no frames in this host: the next turn of the loop
  let order = [];
  setTimeout(() => order.push('tick'), 0);
  await P.painted(); order.push('painted');
  assert.deepEqual(order, ['tick', 'painted']);
  // with frames: after the frame
  const had = globalThis.requestAnimationFrame;
  try {
    globalThis.requestAnimationFrame = (f) => { setTimeout(() => { order.push('frame'); f(); }, 5); };
    order = []; await P.painted(); order.push('after');
    assert.deepEqual(order, ['frame', 'after']);
    // a tab that is hidden gives no frames: it waits a moment, not for ever
    globalThis.requestAnimationFrame = () => {};
    const t0 = Date.now(); await P.painted();
    assert.ok(Date.now() - t0 < 1500, 'a hidden tab is not waited on');
  } finally { if (had) globalThis.requestAnimationFrame = had; else delete globalThis.requestAnimationFrame; }
});

test('each proof attempt waits for the paint, then proves, and reports as before', async () => {
  // (the limit on a forced entry is whatever this test host reads: a proof of 5 bytes is over it, one of 0 bytes is under it)
  const order = [], sizes = [5, 0];
  let n = 0;
  setTimeout(() => order.push('tick'), 0);
  const build = () => { order.push('build'); const size = sizes[Math.min(n++, sizes.length - 1)]; return { payload: () => new Uint8Array(size) }; };
  const stages = [];
  const r = await T.proveFitting(build, { proofAttempts: 3, onStage: (s, i) => stages.push([s, i.attempt, i.fits]) });
  assert.equal(order[0], 'tick', 'the page had its turn before the first proof');
  assert.equal(order.filter((x) => x === 'build').length, 2, 'the proof over the limit was made again');
  assert.deepEqual(stages, [['proof', 1, false], ['proof', 2, true]]);
  assert.deepEqual(r.attempts, [5, 0]);
});

test('the bar slides (a compositor animation) only while the proof is made, and only with the node facts', () => {
  const sending = U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'sending' }, ctx());
  assert.match(sending, /<span data-working style="width:14%">/);
  assert.doesNotMatch(U.__uiTest.progressPanel('Deposit', dep({ stage: 'sending', wallet: true }), ctx()), /data-working/, 'not while the wallet is asked');
  assert.doesNotMatch(U.__uiTest.progressPanel('Deposit', dep({ stage: 'sending', sent: true }), ctx()), /data-working/, 'nor once it is sent');
  assert.doesNotMatch(U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'sending' }), /data-working/, 'nor without the facts (the card as it was)');
  const css = readFileSync(new URL('../dapp/starfish/wallet/v2.css', import.meta.url), 'utf8');
  assert.match(css, /\.v2-progress-track span\[data-working\][^}]*animation: v2-working/);
  assert.match(css, /@keyframes v2-working \{ from \{ transform: translateX\(0\); \} to \{ transform: translateX\(600%\); \} \}/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.v2-progress-track span\[data-working\] \{ animation: none; \} \}/);
});

test('a spend the leader has put in a block says so, and a long wait is told in hours or days, not in minutes', () => {
  const at = Date.now();
  const building = U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'accepted', acceptedAt: at - 4 * 60_000, receipt: { status: 'building', expectedHeight: 358 }, estimateSeconds: 300 }, ctx());
  assert.match(text(building), /The leader is building block 358 .*The leader has it in block 358 and is preparing it for Ethereum\..*It is final once Ethereum has taken the block\./);
  assert.doesNotMatch(text(building), /Landing in about|Blocks usually land/, 'no estimate is repeated once the block is being made');
  assert.match(building, /aria-current="step">Block</, 'and it is still the block step');
  const wait = (ms) => text(U.__uiTest.progressPanel('Send privately', { kind: 'send', asset: 1, stage: 'accepted', acceptedAt: at - ms, receipt: { status: 'queued', expectedHeight: 358 }, estimateSeconds: 300 }, ctx()));
  assert.match(wait(95 * 60_000), /Waiting for a block \(95 min so far\)/);
  assert.match(wait(3 * 3600_000), /Waiting for a block \(3 h so far\)/);
  assert.match(wait(5 * 3600_000 + 20 * 60_000), /Waiting for a block \(5 h 20 min so far\)/);
  assert.match(wait(8 * 86400_000), /Waiting for a block \(over a day so far\)/);
  assert.equal(U.blockFor({ expectedHeight: 360 }, { height: 357 }), 360, 'the receipt names the block');
  assert.equal(U.blockFor({}, { height: 357 }), 358, 'else the one after the leader\'s newest');
  assert.equal(U.blockFor({}, {}), null, 'else none');
});

// ---- nothing waits in a row behind the scan ----------------------------------------------------------------------------------------------------
test('a balance\'s four pool reads are made while the wallet scans, not after it', async () => {
  const order = [], rate = `0x${word(345678901234n)}${word(300000000000n)}`;
  W.configureV2Wallet({ readEach: async () => { order.push('pool'); return [rate, rate]; } });
  asked = []; answers = { '/state': async () => { await new Promise((r) => setTimeout(r, 30)); order.push('state'); return reply(200, { height: 0 }); }, '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  const b = await P.balances({ ...fakeWallet(), balance: () => 0n });
  assert.deepEqual(order, ['pool', 'pool', 'pool', 'pool', 'state'], 'the rates are asked for before the scan has its height');
  assert.deepEqual(Object.keys(b), ['1', '2', '3', '4']);
  // a scan that fails is the error that shows, and the reads it left behind raise nothing of their own
  const stray = []; const onStray = (e) => stray.push(e); process.on('unhandledRejection', onStray);
  try {
    answers['/state'] = () => reply(503, { error: 'starting' });
    W.configureV2Wallet({ readEach: async () => { throw new Error('no endpoint'); } });
    await assert.rejects(P.balances({ ...fakeWallet(), balance: () => 0n }), (e) => !/no endpoint/.test(e.message));
    // rates that cannot be read are the error once the scan is through
    answers['/state'] = { height: 0 };
    await assert.rejects(P.balances({ ...fakeWallet(), balance: () => 0n }), /no endpoint/);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stray, []);
  } finally { process.off('unhandledRejection', onStray); }
});

test('a host that reads the chain\'s height itself is asked for it, and the leader is asked for no state', async () => {
  asked = []; let n = 0;
  answers = { '/deposits': { deposits: [] }, '/pending-notes': { leaves: [], memos: [] } };
  W.configureV2Wallet({ scanState: async () => (++n < 2 ? { height: 0, syncing: true, retryMs: 100 } : { height: 0 }) });
  try {
    const r = await T.scanWallet(fakeWallet());
    assert.equal(n, 2, 'a host that is still reading is asked again');
    assert.equal(r.state.syncing, undefined);
    assert.equal(count('/state'), 0);
    assert.equal(count('/deposits'), 1, 'what waits at the leader is still asked of the leader');
  } finally { W.configureV2Wallet({ scanState: undefined }); }
});
