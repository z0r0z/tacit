import assert from 'node:assert/strict';
import { makeLpService } from '../dapp/fastbridge-provider.js';
import { makeCounter } from '../dapp/fastbridge-http.js';
import { makeFastBridgeMarket, termsOf } from '../dapp/fastbridge-client.js';
import { makeProviderLineage } from '../fastbridge-lp/lib/lineage.mjs';
import { traceBurnDepositProvenance } from '../worker/src/burndep-live-tracer.js';
import { makeBurnDepositTracer } from '../dapp/burn-deposit-tracer.js';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { cxfer, scalar } from './lib/btc-sim.mjs';
import { pool, sha256 } from './lib/chain-sim.mjs';
import { world, memStore, VALUE } from './lib/fastbridge-world.mjs';
import { configFor, bothDone } from './lib/lp-harness.mjs';

const w = world(), P = w.uW.prims, script = P.p2wpkhScript(w.uW.wallet.pub), nextBlind = scalar('lineage-e2e');
const transfer = cxfer(w.etch.asset, [{ txid: w.note.txid, vout: w.note.vout, value: w.note.value, spk: script, r: w.note.blinding,
  sign: (tx, idx, prevouts) => P.signP2wpkhInput(tx, idx, prevouts[idx].value) }], [{ value: VALUE, r: nextBlind, script }]);
w.btc.addConfirmed(transfer);
const note = { txid: transfer.txid, vout: 0, value: 546, amount: VALUE, blinding: nextBlind };
// Transaction fixtures are locally generated; only the transport is mocked.
const txs = new Map();
for (const op of [w.etch, transfer]) {
  const commitmentId = P.txid(op.commitTx);
  txs.set(op.txid, { json: op.esplora, hex: bytesToHex(P.serializeTx(op.reveal)) });
  txs.set(commitmentId, { json: { status: { confirmed: true }, vin: [] }, hex: bytesToHex(P.serializeTx(op.commitTx)) });
}
const apiText = async (_env, path) => {
  const m = /^\/tx\/([0-9a-f]{64})(\/hex)?$/.exec(path), tx = m && txs.get(m[1]);
  if (!tx) throw new Error('fixture not found: ' + path);
  return m[2] ? tx.hex : JSON.stringify(tx.json);
};
let walks = 0;
const fetchImpl = async (_url, req) => {
  const body = JSON.parse(req.body);
  walks++;
  try {
    const r = await traceBurnDepositProvenance({ env: {}, apiText, apiRawBytes: async () => { throw new Error('offline'); }, network: 'signet', outpointKey: pool.outpointKey, sha256,
      trace: makeBurnDepositTracer({ outpointKey: pool.outpointKey }).trace, note: body.note, leaves: [{ txid: w.etch.txid, vout: 0 }], maxDepth: body.maxDepth });
    return { ok: true, status: 200, json: async () => ({ ok: true, hops: r.cxfers.length, bundle: { cxfers: r.cxfers } }) };
  } catch (e) { return { ok: false, status: 502, json: async () => ({ error: 'trace failed: ' + e.message }) }; }
};
const vet = makeProviderLineage({ base: 'https://worker.test', network: 'signet', assetId: bytesToHex(w.etch.asset), fetchImpl });
const classes = Object.fromEntries(['clean', 'long', 'poolExit'].map(k => [k, { haircutBps: 0, riskBps: 0, cost: '0' }]));
const m = memStore(), quoteStore = { ...m, del: async id => m.m.delete(id) };
const config = { ...configFor(w), stuckPolicy: { enabled: true, isolated: true, pricing: { classes }, vet } };
const svc = makeLpService({ seed: w.lKeys.seed, btc: w.lBtc, evm: w.lEvmCtx, swaps: w.lpStore, quoteStore, config, now: w.clock.now });
await svc.start(); w.lpTick = () => svc.tick();
const counter = makeCounter((method, path, body) => svc.handle({ method, path, body, client: 'fixture' }));
const ref = { kind: 'http', base: 'fixture', claimPub: bytesToHex(w.lW.wallet.pub) };
const market = makeFastBridgeMarket({ btc: w.uBtc, evm: w.uEvmCtx, store: w.userStore, seed: w.uKeys.seed, pins: { btcAsset: bytesToHex(w.etch.asset), evmAsset: config.quote.evmAsset }, now: w.clock.now, counterFor: () => counter });
const provider = { ref, terms: termsOf((await svc.handle({ method: 'GET', path: '/info' })).body) };
const quotes = await market.quoteAll([provider], VALUE, { notes: [note] });
assert.equal(quotes.quotes.length, 1, quotes.failed.map(x => String(x.error)).join());
assert.equal(quotes.quotes[0].quote.classification, 'clean');
await market.start({ quotes: quotes.quotes, notes: [note] });
w.userTick = () => market.clientFor(ref).tick();
await w.run(bothDone(w), 500);
assert.ok(walks >= 2, 'the provider walked the actual input at quote and again at offer');
console.log('real tracer fixture: quote, independent recheck and settlement passed');
process.exit(0);
