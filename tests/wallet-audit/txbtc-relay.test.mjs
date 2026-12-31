// node tests/wallet-audit/txbtc-relay.test.mjs
// Wallet -> JSON relay client -> shared worker checks. Synthetic reads, terms and proof bytes.
// See txbtc-relay.md for the sender configuration and the boundaries of this test.
import assert from 'node:assert/strict';
import { deploymentConfig } from '../../dapp/pool-v2/deployments.js';
import { poolKeys } from '../../dapp/pool-v2/keys.js';
import { createPoolV2Wallet } from '../../dapp/pool-v2/wallet.js';
import { makeRelay } from '../../dapp/pool-v2/relay.js';
import { VIEW, decodeTxCall } from '../../dapp/pool-v2/abi.js';
import { SEL, calldataTokens } from '../../dapp/pool-v2/dualmode.js';
import { taxisStatementV2 } from '../../dapp/pool-v2/exits.js';
import { checkSubmit, limitFor, quoteOf, RelayError } from '../../worker/src/pool-v2-relay.js';
import { fakeChain, stubProve, RELAYER, ETH, w32, hexOf, t, done } from './harness.mjs';

// ShieldedPoolV2.register on chain 1 for a synthetic token (0x44 repeated 20 times).
const ID = 50351758248107750833022082813486237896274509209118465148146140967462708707353n;
const NEXT = ID + 1n;
assert.equal(Number(ID), Number(NEXT)); // a Number key would conflate the two rates
const address = byte => '0x' + byte.repeat(20);
const pool = address('79'), adapter = address('90'), gate = address('6a'), dual = address('4d');
const vault = address('a7'), lock = address('10'), nftId = 7n, sats = 100_000_000n;
const entry = {
  chainId: 1, deployBlock: 3, contracts: { pool, adapter }, txbtcAsset: String(ID), verifier: 'ceremony', layout: 'dual',
  keeper: 'https://keeper.invalid', api: 'https://relay.invalid', relayers: [RELAYER],
  wasmSha256: 'ab'.repeat(32), zkeySha256: 'cd'.repeat(32),
};
const config = deploymentConfig(1, { 1: entry });
assert.equal(config.txbtcAsset, String(ID));
const rate = { weiPerUnit: '333333333300' };
const otherRates = { [ETH]: { weiPerUnit: '10000000000' }, [NEXT]: { weiPerUnit: '70000000000' } };
const terms = {
  chainId: '1', address: RELAYER, contracts: entry.contracts, assets: { ...otherRates, [ID]: rate },
  gasPriceWei: '2423828125', quoteMarginBps: 12500,
};

// Independently round the quoted cost up to whole sats, using the adapter's gas limit.
function expectedFee(mode, outs) {
  const gas = limitFor(terms, 'adapter', outs, mode, { exitBytes: 160 });
  const cost = BigInt(gas) * BigInt(terms.gasPriceWei) * 12500n;
  const divisor = BigInt(rate.weiPerUnit) * 10000n;
  return (cost + divisor - 1n) / divisor;
}

function lockViews(mode, asset) {
  const seed = new Uint8Array(32).fill(7);
  const statement = taxisStatementV2({ chainId: 1n, gate, seed, lockVersion: 1, horizon: 1_893_456_000 });
  return new Map([
    [pool + ':' + SEL.verifier, w32(dual)], [dual + ':' + SEL.fastOff, w32(mode === 'alone' ? 1 : 0)],
    [adapter + ':' + VIEW.gate, w32(gate)], [adapter + ':' + VIEW.commits, w32(1)],
    [adapter + ':' + VIEW.asset, w32(asset)], [adapter + ':' + VIEW.classId, w32(99)],
    [adapter + ':' + VIEW.lockNft, w32(lock)], [adapter + ':' + VIEW.vault, w32(vault)],
    [lock + ':' + VIEW.record + w32(nftId), [w32(42), w32(1), w32(sats), w32(1700000000), hexOf(seed), w32(8), w32(9), w32(99)].join('')],
    [vault + ':' + VIEW.escrowed + w32(nftId), w32(1)], [gate + ':' + VIEW.redeemKeyOf + hexOf(seed), w32(0)],
    [gate + ':' + VIEW.gateValues + hexOf(seed), w32(32) + w32(statement.length) + hexOf(statement).padEnd(Math.ceil(statement.length / 32) * 64, '0')],
  ]);
}

async function setup({ mode = 'fast', asset = ID, quoteTerms = terms, submitTerms = quoteTerms, change = true } = {}) {
  const chain = fakeChain(), root = new Uint8Array(32).fill(5), chainId = BigInt(config.chainId);
  chain.views = lockViews(mode, asset);
  const keys = poolKeys(root, { chainId, pool });
  const units = sats + (change ? 1_000_000n : expectedFee(mode, 0));
  chain.shield(5n, units, keys.depositInner(0), ID);
  const seen = { requests: [], confirmations: [] };
  const relay = makeRelay({ api: config.api, chainId, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.chainId, '1');
    assert.equal(body.to, adapter);
    seen.requests.push(url.split('/').at(-1));
    try {
      if (url.endsWith('/quote')) {
        assert.equal(body.asset, String(ID));
        assert.equal(body.exitBytes, '160');
        assert.equal(body.mode, mode);
        return Response.json(quoteOf(quoteTerms, body));
      }
      assert.ok(url.endsWith('/submit'));
      seen.submission = body;
      seen.job = checkSubmit(submitTerms, body);
      return Response.json({ id: seen.job.id, state: 'queued' });
    } catch (err) {
      if (!(err instanceof RelayError)) throw err;
      return Response.json({ error: err.message, needFee: err.needFee }, { status: err.status });
    }
  } });
  const wallet = createPoolV2Wallet({
    root, chainId, pool: config.pool, deployBlock: BigInt(config.deployBlock), rpc: chain.rpc, relay,
    layout: config.layout, txbtc: { asset: BigInt(config.txbtcAsset) }, relayers: config.relayers,
    confirm: async details => { seen.confirmations.push(details); return true; },
    prove: stubProve, garnish: { prove: async () => new Uint8Array(2048).fill(1) },
  });
  await wallet.sync();
  assert.equal(wallet.balance(ID), units);
  const redeem = (maxFee = 1_000_000n) => wallet.redeemToBitcoin({
    adapter, gate, nftId, expiry: BigInt(Math.floor(Date.now() / 1000) + 3600), maxFee,
  });
  return { seen, redeem };
}

for (const mode of ['fast', 'alone']) for (const outs of [0, 1]) {
  await t(mode + ': full-width txBTC ID, ' + outs + ' change notes', async () => {
    const { seen, redeem } = await setup({ mode, change: outs === 1 });
    const fee = expectedFee(mode, outs);
    const result = await redeem(fee);
    assert.deepEqual(seen.requests, ['quote', 'submit']);
    assert.equal(seen.confirmations.length, 1);
    assert.equal(seen.confirmations[0].asset, ID);
    assert.equal(seen.confirmations[0].fee, fee);
    const { job } = seen;
    assert.equal(result.id, job.id);
    assert.equal(job.kind, 'adapter');
    assert.equal(job.mode, mode);
    assert.equal(job.outs, outs);
    assert.equal(job.asset, String(ID));
    assert.equal(job.fee, String(fee));
    assert.equal(job.budgetWei, fee * BigInt(rate.weiPerUnit) / BigInt(job.gasLimit));
    assert.equal(decodeTxCall(job.data).fn, 'redeemToBitcoin');
    assert.equal(job.tx.asset, ID);
    assert.equal(job.tx.exit, sats);
    assert.equal(job.tx.recipient, adapter);
    assert.equal(job.tx.caller, adapter);
  });
}

for (const [name, bad, message] of [
  ['legacy id only', { assets: { 5: rate } }, /takes no fee/],
  ['unavailable rate with adjacent id priced', { assets: otherRates }, /takes no fee/],
  ['missing adapter', { contracts: { pool } }, /not a pool v2 contract/],
]) {
  for (const stage of ['quote', 'submit']) await t(name + ' at ' + stage, async () => {
    const { seen, redeem } = await setup({ [stage + 'Terms']: { ...terms, ...bad } });
    await assert.rejects(redeem(), e => e.status === 400 && e.rejected && message.test(e.message));
    assert.deepEqual(seen.requests, stage === 'quote' ? ['quote'] : ['quote', 'submit']);
    assert.equal(seen.confirmations.length, stage === 'quote' ? 0 : 1);
    assert.equal(seen.job, undefined);
  });
}

for (const mode of ['fast', 'alone']) await t(mode + ': exact fee required after repricing', async () => {
  const perSat = 10_000_000_000n, needPriceWei = 2_265_625_000n;
  const submitTerms = { ...terms, needPriceWei: String(needPriceWei), assets: { [ID]: { weiPerUnit: String(perSat) } } };
  const { seen, redeem } = await setup({ mode, submitTerms });
  await assert.rejects(redeem(), e => {
    assert.equal(e.status, 402);
    assert.equal(e.rejected, true);
    // Submission uses actual calldata, one change note and 100% of the required gas price.
    const { data } = seen.submission;
    const limit = limitFor(submitTerms, 'adapter', 1, mode, { tokens: calldataTokens(data), bytes: (data.length - 2) / 2 });
    const minimum = (BigInt(limit) * needPriceWei + perSat - 1n) / perSat;
    assert(minimum > decodeTxCall(data).tx.fee);
    assert.equal(e.needFee, String(minimum));
    return true;
  });
  assert.deepEqual(seen.requests, ['quote', 'submit']);
  assert.equal(seen.job, undefined);
});

await t('a second relayer refuses a spend paying the quoted relayer', async () => {
  const { seen, redeem } = await setup({ submitTerms: { ...terms, address: address('ab') } });
  await assert.rejects(redeem(), e => e.status === 400 && e.rejected && /does not pay this relayer/.test(e.message));
  assert.deepEqual(seen.requests, ['quote', 'submit']);
  assert.equal(decodeTxCall(seen.submission.data).tx.relayer.toLowerCase(), RELAYER.toLowerCase());
  assert.equal(seen.job, undefined);
});

await t('wrong adapter asset stops before quote, low fee cap before confirmation', async () => {
  const wrong = await setup({ asset: NEXT });
  await assert.rejects(wrong.redeem(), /another asset/);
  assert.deepEqual(wrong.seen.requests, []);
  const capped = await setup();
  await assert.rejects(capped.redeem(expectedFee('fast', 1) - 1n), /more than this wallet/);
  assert.deepEqual(capped.seen.requests, ['quote']);
  assert.equal(capped.seen.confirmations.length, 0);
});
done('txbtc-relay');
