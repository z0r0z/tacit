// How the stuck TAC loop comes back from a crash or a halt: an interrupted list or buy is looked up on the book and the chain and resumed, a send whose
// reply is lost halts with its journal kept, a call that never answers does not freeze the loop, and the operator's reset clears a halt without losing
// a record. Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-recovery.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeStuckLoop, resetStuckState } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { T, NOW, DAY_OF_NOW, cfg, memory, emptyBook, bidBook, askBook, note, pubHex, spkHex, chain, live, reads } from './_stuck-fixtures.mjs';

const N = note('a'), NK = `${N.txid}:0`, SALE = 'c'.repeat(64), REVEAL = 'd'.repeat(64);
const midList = () => ({ action: 'list', at: NOW, possibleLand: true, note: NK, amount: String(100n * T), unit: 100, ref: { txid: N.txid, vout: 0, amount: String(100n * T), expectedSats: 10000 } });
const midBuy = (at = NOW) => ({ action: 'buy', at, possibleLand: true, note: null, amount: null, ref: { txid: SALE, vout: 1, sats: 10000, amount: String(100n * T) } });
const base = (extra = {}) => ({ day: DAY_OF_NOW, daySold: '0', ...extra });
const bookReply = (sales) => async (u) => ({ ok: true, json: async () => (u.includes('preauth-sales') ? { sales } : {}) });

test('the live adapter says what became of an interrupted list: on the book, never sent, or already spent', async () => {
  const mine = { sale_id: '9'.repeat(32), seller_pubkey: pubHex, asset_outpoint: { txid: N.txid, vout: 0 } };
  assert.deepEqual(await live({ btc: chain(), fetchImpl: bookReply([mine]) }).reconcile(midList()), { status: 'listed', id: '9'.repeat(32) });
  assert.deepEqual(await live({ btc: chain(), fetchImpl: bookReply([{ ...mine, seller_pubkey: pubHex.slice(2) }]) }).reconcile(midList()), { status: 'listed', id: '9'.repeat(32) }, 'x-only spelling of my key');
  assert.equal((await live({ btc: chain(), fetchImpl: bookReply([{ ...mine, seller_pubkey: '03' + 'ee'.repeat(32) }]) }).reconcile(midList())).status, 'not-sent', 'someone else\'s sale of the same outpoint is not mine');
  assert.equal((await live({ btc: chain(), fetchImpl: bookReply([]) }).reconcile(midList())).status, 'not-sent');
  assert.equal((await live({ btc: chain({ [NK]: { txid: 'f'.repeat(64) } }), fetchImpl: bookReply([]) }).reconcile(midList())).status, 'spent');
});

test('an interrupted list found on the book is tracked as an open listing; one never sent frees its note; neither halts', async () => {
  const listed = memory(base({ pending: midList() }));
  const r = await makeStuckLoop({ cfg, ...listed, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'listed', id: 'sale-1' }), reconcileOpen: async () => ({ status: 'waiting' }) }).step();
  assert.notEqual(r.did, 'halted');
  assert.equal(listed.read().pending, null);
  assert.deepEqual(listed.read().open.map((o) => [o.id, o.note, o.expectedSats, o.at]), [['sale-1', NK, 10000, NOW]]);
  const spent = memory(base({ pending: midList() }));
  await makeStuckLoop({ cfg, ...spent, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'spent' }), reconcileOpen: async () => ({ status: 'filled', sats: 10000, fillUnit: 100 }) }).step();
  assert.equal(spent.read().proceedsSats, 10000, 'a note already taken is booked through its open listing');
  const never = memory(base({ pending: midList() }));
  let listedAgain = 0;
  const n = await makeStuckLoop({ cfg, ...never, now: () => NOW, ...reads({ notes: async () => [N], book: async () => askBook }), reconcile: async () => ({ status: 'not-sent' }), list: async () => { listedAgain++; return { id: 'sale-2' }; } }).step();
  assert.equal(n.did, 'list'); assert.equal(listedAgain, 1, 'the note is free to be listed again');
});

test('the live adapter says what became of an interrupted buy: never sent, bought, or taken by another buyer', async () => {
  assert.equal((await live({ btc: chain() }).reconcile(midBuy())).status, 'not-sent');
  const mineFirst = { [`${SALE}:1`]: { txid: REVEAL, vout: [{ value: 546, scriptpubkey: spkHex }, { value: 10000, scriptpubkey: '0014' + '33'.repeat(20) }] } };
  assert.deepEqual(await live({ btc: chain(mineFirst) }).reconcile(midBuy()), { status: 'bought', sats: 10000, note: { txid: REVEAL, vout: 0, amount: String(100n * T) } });
  assert.equal((await live({ btc: chain({ [`${SALE}:1`]: { txid: REVEAL, vout: [{ value: 546, scriptpubkey: '0014' + '44'.repeat(20) }] } }) }).reconcile(midBuy())).status, 'lost');
  assert.equal((await live({ btc: chain({ [`${SALE}:1`]: { txid: REVEAL, confirmed: false, vout: [] } }) }).reconcile(midBuy())).status, 'waiting');
});

test('an interrupted buy is booked if it landed, forgotten if it never went out or lost the sale, and halts if it stays unconfirmed past saleTimeoutSecs', async () => {
  const bought = memory(base({ proceedsSats: 10000, pending: midBuy() }));
  await makeStuckLoop({ cfg, ...bought, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'bought', sats: 10000, note: { txid: REVEAL, vout: 0 } }) }).step();
  assert.equal(bought.read().proceedsSats, 0); assert.equal(bought.read().pending, null); assert.deepEqual(bought.read().bought, [`${REVEAL}:0`]);
  for (const status of ['not-sent', 'lost']) {
    const m = memory(base({ proceedsSats: 10000, pending: midBuy() })), alerts = [];
    const r = await makeStuckLoop({ cfg, ...m, now: () => NOW, alert: (a) => alerts.push(a), ...reads(), reconcile: async () => ({ status }) }).step();
    assert.equal(r.did, 'hold-proceeds', status); assert.equal(m.read().proceedsSats, 10000, `${status}: the budget is intact`); assert.equal(m.read().pending, null);
    assert.equal(alerts.some((a) => /another buyer/.test(a.msg)), status === 'lost');
  }
  const slow = memory(base({ proceedsSats: 10000, pending: midBuy(NOW - cfg.saleTimeoutSecs) })), alerts = [];
  const r = await makeStuckLoop({ cfg, ...slow, now: () => NOW, alert: (a) => alerts.push(a), ...reads(), reconcile: async () => ({ status: 'waiting', spent: true }) }).step();
  assert.equal(r.did, 'halted'); assert.match(slow.read().halted, /unconfirmed/); assert.equal(slow.read().pending.action, 'buy', 'the journal is kept');
  assert.ok(alerts.some((a) => a.level === 'alert'));
});

test('a send whose reply is lost halts with its journal kept, and does not send again', async () => {
  const m = memory();
  let sent = 0;
  const loop = makeStuckLoop({ cfg, ...m, ...reads({ notes: async () => [N], book: async () => bidBook }), sell: async () => { sent++; assert.equal(m.read().pending.action, 'sell', 'persisted before send'); throw new Error('timeout'); } });
  assert.equal((await loop.step()).did, 'halted'); assert.match(m.read().halted, /reply was lost/);
  assert.equal((await loop.step()).did, 'halted'); assert.equal(sent, 1, 'does not double-send after uncertainty');
});

test('a claimed bid is not sent twice while its payment is unknown', async () => {
  const m = memory(); let sent = 0, checks = 0, books = 0;
  const loop = makeStuckLoop({ cfg, ...m, notes: async () => [N], verdicts: async () => ({}), book: async () => (++books === 1 ? bidBook : { ...bidBook, asks: [] }),
    sell: async () => { sent++; return { pending: true, ref: { txid: N.txid, vout: 0 } }; },
    reconcile: async () => (++checks === 1 ? { status: 'waiting' } : { status: 'filled', sats: 10000, fillUnit: 100 }) });
  assert.equal((await loop.step()).did, 'pending'); assert.equal((await loop.step()).did, 'pending'); assert.equal(sent, 1);
  assert.equal((await loop.step()).did, 'hold-proceeds'); assert.equal(m.read().proceedsSats, 10000);
});

test('a call that never answers does not freeze the loop: a read fails the look, a send halts as uncertain, and the next look runs', async () => {
  const { withDeadlines, startStuckLoop } = await import('../fastbridge-lp/lib/stuck-wire.mjs');
  const never = () => new Promise(() => {});
  const alerts = [];
  let state = {};
  const kv = { get: async () => state, put: async (r) => { state = r; } };
  const mkLoop = (d) => startStuckLoop({ cfg, stuckDeps: d, kv, swapStore: { list: async () => [] }, log: () => {}, alert: (a) => alerts.push(a), setTimer: () => ({}), setEvery: () => ({}) });
  const a = mkLoop(withDeadlines({ notes: never, verdicts: async () => ({}), book: async () => emptyBook, sell: never }, { readMs: 20, sendMs: 20 }));
  await a.go();
  assert.ok(alerts.some((x) => /look failed/.test(x.msg) && /notes did not answer/.test(x.error)), 'the hung read ends the look');
  await a.go();
  assert.equal(alerts.filter((x) => /look failed/.test(x.msg)).length, 2, 'the busy flag was cleared, so the next look ran');
  state = {};
  await mkLoop(withDeadlines({ notes: async () => [N], verdicts: async () => ({}), book: async () => bidBook, sell: never }, { readMs: 20, sendMs: 20 })).go();
  assert.match(state.halted || '', /sell reply was lost or failed after send: sell did not answer/);
  assert.equal(state.pending.action, 'sell', 'the record of the send is kept');
});

test('the reset clears a halt, keeps every record of money not yet booked, and logs itself; it can drop the journal into unbooked or release a held note', () => {
  const st = base({ halted: 'pending buy could not be reconciled (failed)', pending: midBuy(), open: [{ id: 'o' }], closing: [{ id: 'c' }], sales: [{ note: 's' }],
    lateSales: [{ note: 'late:0' }], unbooked: [{ id: 'u' }], quarantined: ['q:0'], bought: ['b:0'] });
  const plain = resetStuckState(st, { now: NOW });
  assert.equal(plain.state.halted, null); assert.equal(plain.state.pending.action, 'buy', 'the journal stays unless asked');
  assert.deepEqual(plain.state.resets, [{ at: NOW, halted: st.halted, droppedPending: null, released: [] }]);
  const full = resetStuckState(st, { dropPending: true, release: ['LATE:0', 'q:0', 'b:0', 'nope:1'], now: NOW }).state;
  assert.equal(full.pending, null); assert.deepEqual(full.unbooked.map((x) => x.id || x.action), ['u', 'buy']);
  assert.deepEqual([full.lateSales, full.quarantined, full.bought], [[], [], []]);
  assert.deepEqual([full.open, full.closing, full.sales].map((x) => x.length), [1, 1, 1]);
  assert.deepEqual(full.resets[0].released, ['late:0', 'q:0', 'b:0']);
  assert.equal(st.halted, 'pending buy could not be reconciled (failed)', 'the input is not changed');
});

test('a reset loop runs again, and a halt from an interrupted buy can be dropped from the journal', async () => {
  const m = memory(base({ halted: 'x', proceedsSats: 10000, pending: midBuy() }));
  const mk = () => makeStuckLoop({ cfg, ...m, now: () => NOW, ...reads(), reconcile: async () => ({ status: 'failed' }) });
  assert.equal((await mk().step()).did, 'halted');
  m.write(resetStuckState(m.read(), { now: NOW }).state);
  assert.equal((await mk().step()).did, 'halted', 'the same journal halts again');
  m.write(resetStuckState(m.read(), { dropPending: true, now: NOW }).state);
  assert.equal((await mk().step()).did, 'hold-proceeds');
});

test('tools/stuck-loop-reset.mjs shows the record without --yes and resets it with --yes', () => {
  const data = mkdtempSync(join(tmpdir(), 'stuck-reset-'));
  mkdirSync(join(data, 'upkeep'));
  const file = join(data, 'upkeep', 'stuck-loop.json');
  writeFileSync(file, JSON.stringify({ id: 'stuck-loop', halted: 'listing fill 50 was below floor 100', open: [{ id: 'o' }], pending: midBuy() }));
  const tool = new URL('../tools/stuck-loop-reset.mjs', import.meta.url).pathname;
  const look = execFileSync(process.execPath, [tool, data], { encoding: 'utf8' });
  assert.match(look, /below floor/); assert.match(look, /nothing changed/);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).halted, 'listing fill 50 was below floor 100');
  execFileSync(process.execPath, [tool, data, '--yes', '--drop-pending'], { encoding: 'utf8' });
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(after.halted, null); assert.equal(after.pending, null); assert.equal(after.open.length, 1); assert.equal(after.unbooked.length, 1); assert.equal(after.id, 'stuck-loop');
});

// Found on signet: the book view (`view=book`) carries no outpoint and no signatures, so a buy planned from it journalled ref.txid null, and a restart
// could not tell whether that buy had landed. The live book now reads the buyable asks in full; an ask it could not read is refused before anything is sent.
const SALE_NOTE = 'e'.repeat(64);
const viewSale = { kind: 'preauth', sale_id: 'ab'.repeat(16), asset_id: 'aa', expiry: Math.floor(Date.now() / 1000) + 3600, min_price_sats: 1000, asset_opening: { amount: String(10n * T) }, seller_pubkey: 'other' };
const fullSale = { ...viewSale, asset_outpoint: { txid: SALE_NOTE, vout: 1, value: 546 }, seller_payout_script: '0014' + '11'.repeat(20), sig: '22'.repeat(64) };
const bookFetch = ({ full = true } = {}) => async (u) => ({ ok: true, json: async () => (u.includes('/preauth-sales/') ? (full ? { ok: true, sale: fullSale } : {}) : u.includes('preauth-sales') ? { sales: [viewSale] } : u.includes('bid-intents') ? { bids: [] } : { listings: [] }) });

test('the live book reads a buyable ask in full, so a buy journals the outpoint it spends and a restart can find it', async () => {
  const lv = live({ fetchImpl: bookFetch() });
  const b = await lv.book();
  assert.equal(b.asks[0].raw.asset_outpoint.txid, SALE_NOTE);
  const store = memory(base({ proceedsSats: 10000 }));
  const loop = makeStuckLoop({ cfg, ...store, ...reads({ book: lv.book }), buy: async () => { throw new Error('reply lost'); } });
  await loop.step();
  const st = await store.load();
  assert.equal(st.pending.action, 'buy');
  assert.equal(st.pending.ref.txid, SALE_NOTE);
  assert.equal(st.pending.ref.vout, 1);
});

test('an ask the book could not read in full is refused before anything is sent', async () => {
  let takes = 0;
  const lv = live({ fetchImpl: bookFetch({ full: false }), tacit: { takePreauthSale: async () => { takes++; return {}; } } });
  const b = await lv.book();
  assert.equal(b.asks[0].raw.asset_outpoint, undefined);
  await assert.rejects(lv.buy({ plan: { fills: [{ ask: b.asks[0], sats: 1000, amount: 10n * T }] } }), (e) => e.preflight === true);
  assert.equal(takes, 0);
});

// Found on signet after the interrupted buy was booked: the book still listed the sale whose note the buy had spent, so the same look planned that sale
// again, the take refused it as stale, and the refusal halted the loop. The live book now leaves out an ask whose note is spent on the chain.
test('a sale the book still lists after its note was spent is not planned again, so booking an interrupted buy does not end in a halt', async () => {
  const spent = chain({ [SALE_NOTE + ':1']: { txid: 'd'.repeat(64) } });
  const lv = live({ fetchImpl: bookFetch(), btc: spent });
  assert.equal((await lv.book()).asks.length, 0);
  assert.equal((await live({ fetchImpl: bookFetch() }).book()).asks.length, 1, 'no chain reader: the ask stays');
  assert.equal((await live({ fetchImpl: bookFetch(), btc: chain() }).book()).asks.length, 1, 'note unspent: the ask stays');
  assert.equal((await live({ fetchImpl: bookFetch(), btc: { outspend: async () => { throw new Error('explorer down'); } } }).book()).asks.length, 1, 'chain unreadable: the ask stays');
  let takes = 0;
  const store = memory(base({ proceedsSats: 10000, pending: { action: 'buy', at: NOW, possibleLand: true, note: null, amount: null, ref: { txid: SALE_NOTE, vout: 1, sats: 1000, amount: String(10n * T) } } }));
  const loop = makeStuckLoop({ cfg, ...store, ...reads({ book: lv.book }), reconcile: async () => ({ status: 'bought', sats: 1000, note: { txid: 'd'.repeat(64), vout: 0, amount: String(10n * T) } }), buy: async () => { takes++; throw new Error('asset outpoint already spent'); } });
  const r = await loop.step();
  const st = await store.load();
  assert.equal(takes, 0);
  assert.equal(st.halted ?? null, null);
  assert.equal(st.pending ?? null, null);
  assert.deepEqual(st.bought, ['d'.repeat(64) + ':0']);
  assert.equal(r.did, 'hold-proceeds');
});
