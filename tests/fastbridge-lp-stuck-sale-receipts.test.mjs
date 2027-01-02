import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { TAC_BTC_ID } from '../dapp/bridge-in.js';
import { reconcileStuckSales, saleReceipt } from '../fastbridge-lp/lib/stuck-sale-receipts.mjs';

const hex = (c) => c.repeat(64);
const payoutScript = '0014' + '11'.repeat(20);
const sellerPub = '02' + hex('a');
const signature = '300602010102010183';
const otherSignature = '300602010202010183';
const config = { genesis: hex('0'), confirmations: 3, floorSatsPerTac: '180', payoutScript, sellerPub };
const txid = hex('b');
const payout = { scriptpubkey: payoutScript, value: 18_000 };

function sale(id, sig = signature) {
  return {
    asset_id: TAC_BTC_ID, seller_pubkey: sellerPub, seller_payout_script: payoutScript,
    asset_outpoint: { txid: hex(id), vout: 0 }, asset_opening: { amount: '10000000000', blinding: hex('f') },
    min_price_sats: 18_000, seller_asset_spend_sig: sig,
  };
}

function scenario() {
  const receipts = [saleReceipt(sale('1')), saleReceipt(sale('2', otherSignature)), saleReceipt(sale('3'))];
  const tx = {
    txid, status: { confirmed: true, block_hash: hex('c'), block_height: 100 },
    vin: [{ txid: hex('9'), vout: 0 }, ...receipts.slice(0, 2).map((r, i) => ({
      txid: r.txid, vout: r.vout, witness: [i === 0 ? signature : otherSignature, sellerPub],
    }))],
    vout: [payout, { ...payout }, { ...payout }],
  };
  const paths = new Map([
    ['/block-height/0', config.genesis], ['/blocks/tip/hash', hex('d')], ['/block/' + hex('d'), { height: 102 }],
    ['/block-height/100', tx.status.block_hash], ['/tx/' + txid, tx],
    ['/tx/' + hex('1') + '/outspend/0', { spent: true, txid, vin: 1 }],
    ['/tx/' + hex('2') + '/outspend/0', { spent: true, txid, vin: 2 }],
    ['/tx/' + hex('3') + '/outspend/0', { spent: false }],
    ['/tx/' + txid + '/outspend/1', { spent: false }], ['/tx/' + txid + '/outspend/2', { spent: false }],
  ]);
  const reads = [];
  const read = async (path) => {
    reads.push(path);
    assert.ok(paths.has(path), path);
    return paths.get(path);
  };
  return { paths, reads, receipts, tx, read, run: () => reconcileStuckSales({ config, receipts, read }) };
}

test('a receipt omits the spend signature, blinding and unrelated sale fields', () => {
  const receipt = saleReceipt(sale('1'));
  assert.equal(receipt.signatureHash.length, 64);
  assert.ok(!JSON.stringify(receipt).includes(signature));
  assert.ok(!JSON.stringify(receipt).includes(hex('f')));
  assert.throws(() => saleReceipt({ ...sale('1'), asset_id: hex('9') }), /TAC preauth/);
});

test('reconcile a partial batch once per outpoint, even for identical payouts', async () => {
  const { run, reads } = scenario();
  const report = await run();
  assert.deepEqual(report.lots.map((l) => l.state), ['proceeds-unspent', 'proceeds-unspent', 'unspent-source']);
  assert.deepEqual(report.lots.slice(0, 2).map((l) => l.payout), [txid + ':1', txid + ':2']);
  assert.equal(report.confirmedSats, '36000');
  assert.equal(report.settledTacBase, '20000000000');
  assert.equal(report.unspentSats, '36000');
  assert.equal(reads.filter((p) => p === '/tx/' + txid).length, 1);
  assert.deepEqual(await run(), report);
});

test('a restarted sweep keeps past fills but excludes a payout spent since the last run', async () => {
  const { run, paths, receipts, read } = scenario();
  assert.equal((await run()).unspentSats, '36000');
  paths.set('/tx/' + txid + '/outspend/2', { spent: true, txid: hex('e'), vin: 0 });
  const report = await reconcileStuckSales({ config, receipts: JSON.parse(JSON.stringify(receipts)), read });
  assert.equal(report.confirmedSats, '36000');
  assert.equal(report.unspentSats, '18000');
  assert.equal(report.lots[1].state, 'proceeds-spent');
});

test('moving a note yourself with an identical payout does not make a sale', async () => {
  const { tx, run } = scenario();
  tx.vin[1].witness = [otherSignature, sellerPub];
  const report = await run();
  assert.equal(report.lots[0].state, 'different-spend');
  assert.equal(report.confirmedSats, '18000');
});

test('a matching script at a different output cannot cover a short payout', async () => {
  const { tx, run } = scenario();
  tx.vout[1].value = 17_999;
  await assert.rejects(run, /signed payout does not match/);
});

test('a mempool fill or a fill below the confirmation threshold contributes zero sats', async () => {
  const { tx, paths, run } = scenario();
  for (const status of [{ confirmed: false }, { confirmed: true, block_hash: hex('d'), block_height: 102 }]) {
    tx.status = status;
    paths.set('/block-height/102', hex('d'));
    const report = await run();
    assert.equal(report.unspentSats, '0');
    assert.equal(report.lots[0].state, 'pending-confirmations');
  }
});

test('a changed tip, a stale block or a malformed outspend aborts the sweep', async () => {
  const { paths, receipts, read, run } = scenario();
  let tips = 0;
  await assert.rejects(reconcileStuckSales({
    config, receipts,
    read: async (path) => path === '/blocks/tip/hash' && ++tips === 2 ? hex('f') : read(path),
  }), /tip changed/);
  paths.set('/block-height/100', hex('f'));
  await assert.rejects(run, /outside the current/);
  paths.set('/tx/' + hex('1') + '/outspend/0', { spent: true });
  await assert.rejects(run, /invalid outspend/);
});

test('duplicate, under-floor and wrong-seller receipts fail before querying the node', async () => {
  const { receipts } = scenario();
  for (const [entries, message] of [
    [[receipts[0], receipts[0]], /duplicate/],
    [[{ ...receipts[0], amount: '10000000001' }], /below the configured floor/],
    [[{ ...receipts[0], payoutScript: '0014' + '22'.repeat(20) }], /configured seller and payout/],
  ]) {
    await assert.rejects(reconcileStuckSales({ config, receipts: entries, read: () => assert.fail('must not read') }), message);
  }
});

test('CLI reports a partial batch over a local Esplora-shaped fixture', async (t) => {
  const { paths, receipts } = scenario();
  const dir = await mkdtemp(join(tmpdir(), 'tac-stuck-receipts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = join(dir, 'manifest.json');
  await writeFile(manifest, JSON.stringify({ config, receipts }));
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || !paths.has(req.url)) { res.writeHead(404).end(); return; }
    const data = paths.get(req.url);
    res.end(typeof data === 'string' ? data : JSON.stringify(data));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const tool = new URL('../tools/fastbridge-lp-stuck-sales.mjs', import.meta.url);
  const { stdout } = await promisify(execFile)(process.execPath, [tool.pathname, 'report', manifest,
    `http://127.0.0.1:${server.address().port}`], { timeout: 15_000 });
  assert.equal(JSON.parse(stdout).unspentSats, '36000');
});
