import assert from 'node:assert/strict';
import { makeLpService } from '../dapp/fastbridge-provider.js';
import { makeCounter } from '../dapp/fastbridge-http.js';
import { hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { world, memStore, VALUE } from './lib/fastbridge-world.mjs';
import { configFor, bothDone } from './lib/lp-harness.mjs';

const classes = { clean: { haircutBps: 0, riskBps: 0, cost: '0' }, long: { haircutBps: 100, riskBps: 0, cost: '0' }, poolExit: { haircutBps: 200, riskBps: 0, cost: '0' } };
{
  const w = world(), m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
  const config = { ...configFor(w, { quote: { validSecs: 100 }, reserve: { reserveSecs: 900 } }), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet: async ns => new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'traced', hops: 0 }])) } };
  const create = () => makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
  const first = create();
  await first.start();
  const quote = await first.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE), outpoints: [{ txid: w.note.txid, vout: w.note.vout }] } });
  assert.equal((await first.handle({ method: 'POST', path: '/reserve', body: { quoteId: quote.body.id } })).body.ok, true);
  w.clock.advance(101);
  const restarted = create();
  await restarted.start();
  assert.ok(restarted.reservations.has(quote.body.id), 'an unbound reservation survives restart after quote expiry');
}
{
  const w = world(), m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
  const config = { ...configFor(w), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet: async ns => new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'unread' }])) } };
  const svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
  await svc.start();
  assert.equal((await svc.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE), outpoints: [{ txid: w.note.txid, vout: w.note.vout }] } })).status, 400);
  assert.equal((await quoteStore.list()).length, 0, 'unknown lineage creates no quote');
  await quoteStore.put({ id: 'ab'.repeat(16) });
  const unsafe = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
  await assert.rejects(() => unsafe.start(), /legacy records/);
}
for (const kind of ['clean', 'long', 'poolExit']) {
  let svc;
  const calls = [];
  const w = world({ userCounter: () => makeCounter(async (method, path, body) => { const r = await svc.handle({ method, path, body, client: 'test' }); calls.push({ path, result: r.body }); return r; }) });
  const m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
  const verdict = kind === 'clean' ? { state: 'traced', hops: 0 } : kind === 'long' ? { state: 'long', hops: 256 } : { state: 'unprovable', through: 'shielded', opcode: 0x6d };
  const config = { ...configFor(w, kind === 'clean' ? { quote: { validSecs: 100 }, reserve: { reserveSecs: 900 } } : {}), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet: async (ns, opt) => { assert.equal(opt.forceTrace, true); return new Map(ns.map(i => [`${i.txid}:${i.vout}`, verdict])); } } };
  svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
  await svc.start();
  w.lpTick = () => svc.tick();
  const outpoints = [{ txid: w.note.txid, vout: w.note.vout }];
  const info = await svc.handle({ method: 'GET', path: '/info' });
  assert.equal(info.body.stuckPolicy, true);
  const response = await svc.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE), outpoints, classification: 'clean' } });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const q = response.body;
  assert.equal(q.classification, kind, 'provider ignores the client class');
  const expected = kind === 'clean' ? VALUE : kind === 'long' ? VALUE - VALUE / 100n : VALUE - VALUE / 50n;
  assert.equal(BigInt(q.evmAmount), expected);
  if (kind === 'clean') {
    const changedId = q.id.slice(0, -1) + (q.id.endsWith('0') ? '1' : '0');
    assert.equal((await svc.handle({ method: 'POST', path: '/reserve', body: { quoteId: changedId } })).body.ok, false);
    assert.equal((await svc.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE), outpoints: [{ txid: 'bad', vout: 0 }] } })).status, 400);
    assert.throws(() => makeLpService({ config: { stuckPolicy: { enabled: true } } }), /isolated provider/);
  }
  if (kind !== 'clean') w.lEvm.fund(expected, 'exact-payout');
  const reserve = await svc.handle({ method: 'POST', path: '/reserve', body: { quoteId: q.id }, client: 'test' });
  assert.equal(reserve.body.ok, true, JSON.stringify(reserve.body));
  assert.equal((await svc.handle({ method: 'POST', path: '/reserve', body: { quoteId: 'aa'.repeat(16) } })).status, 400);
  if (kind === 'clean') {
    svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
    await svc.start();
    assert.ok(svc.reservations.has(q.id), 'the reservation is restored after restart');
    w.lpTick = () => svc.tick();
  }
  await w.userBl.start({ asset: w.etch.asset, amount: VALUE, notes: [w.note], counterClaimPub: hexToBytes(q.claimPub), evmAsset: q.evmAsset, evmAmount: BigInt(q.evmAmount), quoteId: q.id, takeSats: Number(q.takeSats || 0) });
  await w.run(bothDone(w), 500);
  assert.equal((await w.lp()).phase, 'done');
  assert.equal((await w.user()).phase, 'done');
  assert.ok(calls.some(c => c.path === '/extend' && c.result.ok), 'lock extended its reservation');
  assert.ok(calls.some(c => c.path === '/offer' && c.result.ok), 'offer was accepted through the API');
  assert.equal((await w.lp()).offer.evm.amount, q.evmAmount);
  assert.equal((await svc.handle({ method: 'POST', path: '/reserve', body: { quoteId: q.id } })).body.ok, false, 'a used quote cannot reserve again');
  const first = await w.lp();
  const replay = structuredClone(first.offer);
  replay.swapId = 'ff'.repeat(36);
  const again = await svc.handle({ method: 'POST', path: '/offer', body: { quoteId: q.id, offer: replay } });
  assert.equal(again.body.ok, false, 'a quote cannot be reused for another swap');
  assert.match(again.body.why, /used for another swap|expired|unknown/);
}
{
  const w = world(), m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
  const config = { ...configFor(w), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet: async ns => new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'traced', hops: 0 }])) } };
  const svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
  await svc.start();
  for (let i = 0; i < 128; i++) {
    const id = '03' + i.toString(16).padStart(64, '0');
    await quoteStore.put({ id, validUntil: w.clock.now() - 1, seenTxid: 'aa'.repeat(32) });
    await w.lpStore.put({ id: String(i), quoteId: id, phase: 'done' });
  }
  const activeId = '03' + 'fe'.repeat(32);
  await quoteStore.put({ id: activeId, validUntil: w.clock.now() - 1 });
  await w.lpStore.put({ id: 'active', quoteId: activeId, phase: 'taking' });
  const r = await svc.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE), outpoints: [{ txid: w.note.txid, vout: w.note.vout }] } });
  assert.equal(r.status, 200, 'completed expired quote records are cleaned before the limit rejects a new quote');
  assert.equal((await quoteStore.list()).length, 2);
  assert.ok(await quoteStore.get(activeId), 'an expired quote supporting an active swap is preserved');
  assert.equal((await w.lpStore.list()).length, 129, 'completed swaps remain as replay evidence');
}
{
  const w = world(), m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
  const config = { ...configFor(w), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet: async ns => new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'traced', hops: 0 }])) } };
  const svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
  await svc.start();
  for (let i = 0; i < 128; i++) await quoteStore.put({ id: '03' + i.toString(16).padStart(64, '0'), validUntil: w.clock.now() - 30000, seenTxid: 'aa'.repeat(32), reservedTxid: 'aa'.repeat(32) });
  const r = await svc.handle({ method: 'POST', path: '/quote', body: { amount: String(VALUE), outpoints: [{ txid: w.note.txid, vout: w.note.vout }] } });
  assert.equal(r.status, 200, 'old orphaned locks do not permanently exhaust quote capacity');
  assert.equal((await quoteStore.list()).length, 1);
}
console.log('isolated provider API lifecycle passed for all three classes');
process.exit(0);
