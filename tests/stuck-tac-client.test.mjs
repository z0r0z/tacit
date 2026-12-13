import assert from 'node:assert/strict';
import { makeLpService } from '../dapp/fastbridge-provider.js';
import { makeCounter } from '../dapp/fastbridge-http.js';
import { makeFastBridgeMarket, termsOf } from '../dapp/fastbridge-client.js';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { world, memStore, VALUE } from './lib/fastbridge-world.mjs';
import { configFor, bothDone } from './lib/lp-harness.mjs';

const classes = { clean: { haircutBps: 0, riskBps: 0, cost: '0' }, long: { haircutBps: 100, riskBps: 0, cost: '0' }, poolExit: { haircutBps: 200, riskBps: 0, cost: '0' } };
const w = world(), m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
let requested = null;
const config = { ...configFor(w), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet: async (ns) => new Map(ns.map(i => [`${i.txid}:${i.vout}`, { state: 'traced', hops: 0 }])) } };
const svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
await svc.start();
w.lpTick = () => svc.tick();
const counter = makeCounter(async (method, path, body) => { if (path === '/quote') requested = body; return svc.handle({ method, path, body, client: 'test' }); });
const ref = { kind: 'http', base: 'test', claimPub: bytesToHex(w.lW.wallet.pub) };
const market = makeFastBridgeMarket({ btc: w.uBtc, evm: w.uEvmCtx, store: w.userStore, seed: w.uKeys.seed, pins: { btcAsset: bytesToHex(w.etch.asset), evmAsset: config.quote.evmAsset }, now: w.clock.now, counterFor: () => counter });
const info = (await svc.handle({ method: 'GET', path: '/info' })).body;
const provider = { ref, terms: termsOf(info) };
assert.equal(provider.terms.stuckPolicy, true);
const mailbox = { ref: { ...ref, kind: 'mailbox' }, terms: { ...provider.terms, stuckPolicy: undefined } };
assert.equal((await market.quoteAll([mailbox], VALUE, { notes: [w.note] })).quotes.length, 1, 'capability is read from info when an older board ad does not contain it');
const result = await market.quoteAll([provider], VALUE, { notes: [w.note] });
assert.equal(result.quotes.length, 1, JSON.stringify(result.failed.map(x => String(x.error))));
const quote = result.quotes[0].quote;
assert.deepEqual(requested.outpoints, [{ txid: w.note.txid, vout: w.note.vout }]);
assert.deepEqual(quote.outpoints, requested.outpoints);
const other = { ...w.note, txid: 'ee'.repeat(32) };
await assert.rejects(() => market.start({ quotes: result.quotes, notes: [other] }), /do not cover|already part/);
assert.equal(w.evm.locks.leaves.length, 0);
await market.start({ quotes: result.quotes, notes: [other, w.note] });
w.userTick = () => market.clientFor(ref).tick();
await w.run(bothDone(w), 500);
assert.equal((await w.user()).noteInputs[0].txid, w.note.txid, 'lock spends the quoted note, not a different sufficient note');
assert.equal((await w.lp()).phase, 'done');

// Reject a response that claims different inputs or an inconsistent fee.
for (const mutate of [q => ({ ...q, outpoints: [{ txid: 'ff'.repeat(32), vout: 0 }] }), q => ({ ...q, fee: '-1' })]) {
  const fake = { ...counter, quote: async () => mutate({ ...quote, validUntil: w.clock.now() + 600 }) };
  const client = market.clientFor(ref);
  const { makeFastBridgeClient } = await import('../dapp/fastbridge-client.js');
  const bad = makeFastBridgeClient({ lp: fake, btc: w.uBtc, evm: w.uEvmCtx, store: memStore(), seed: w.uKeys.seed, now: w.clock.now, pins: { claimPub: ref.claimPub } });
  await assert.rejects(() => bad.quote(VALUE, { outpoints: requested.outpoints }));
  assert.ok(client);
}
console.log('protected client integration passed');
process.exit(0);
