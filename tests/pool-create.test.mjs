import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3.js';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import { makeConfidentialPoolUx } from '../dapp/confidential-pool-ux.js';
import { walletSettle } from '../dapp/farm-ops.js';
import { checkFirstMint, seed } from '../dapp/farm/create.js';

test('starting price is in whole tokens even with different note precisions', () => {
  assert.deepEqual(seed('0.1', '1500', 8, 8), { a: 10000000n, b: 15000000000n, shares: 387297334n });
  assert.equal(seed('2', '0.5', 6, 8).b, 100000000n);
  assert.equal(seed('1.25', '2', 8, 6).b, 2500000n);
  assert.throws(() => seed('0.00000001', '1', 8, 6), /fraction/);
  assert.throws(() => seed('1e4', '1', 8, 8));
  assert.throws(() => seed('1000', '1', 0, 0), /minimum/);
  assert.equal(seed('1001', '1', 0, 0).shares, 1n);
  assert.throws(() => seed('18446744073709551616', '1', 0, 0), /limit/);
});

const assetA = '0x' + '01'.repeat(32), assetB = '0x' + '02'.repeat(32);
const pair = { assetA, assetB, feeBps: 30 };
test('first mint must match the selected assets and fee, including reversed input', () => {
  checkFirstMint(pair, [assetB, assetA], 30);
  assert.throws(() => checkFirstMint(null, [assetA, assetB], 30));
  assert.throws(() => checkFirstMint(pair, [assetA, assetB], 5));
  assert.throws(() => checkFirstMint(pair, [assetA, assetA], 30));
});

test('wallet simulates and sends atomic createPairAndSettle with the selected pair', async () => {
  const t = makeConfidentialPoolUx({ secp, sha256, keccak256: keccak_256, network: 'mainnet', fetchImpl: assert.fail });
  let sent = 0, simulated;
  t.rpc = async (method, [tx]) => { assert.equal(method, 'eth_estimateGas'); simulated = tx; return '0x100000'; };
  const wallet = { sendTx: async tx => {
    sent++;
    assert.equal(tx.to, t.cfg.pool);
    assert.equal(tx.data, simulated.data);
    const sig = 'createPairAndSettle(bytes32,bytes32,uint32,bytes,bytes,bytes[])';
    const selector = Buffer.from(keccak_256(Buffer.from(sig))).toString('hex').slice(0, 8);
    assert.equal(tx.data.slice(0, 202), '0x' + selector + assetA.slice(2) + assetB.slice(2) + '1e'.padStart(64, '0'));
    return 'hash';
  }, receipt: async () => ({ status: '0x1' }) };
  const settle = walletSettle(t, wallet, 'gas', { create: true });
  const proof = { pair, publicValues: '0xab', proof: '0xcd', memos: ['0x1234'] };
  assert.equal((await settle(proof)).txHash, 'hash');
  t.rpc = async () => { throw Error('unavailable'); };
  await assert.rejects(settle(proof), /simulate/);
  assert.equal(sent, 1);
});

test('a competing first deposit during proving prevents submission', async () => {
  const { mountCreate } = await import('../dapp/farm/create.js');
  const { covering } = await import('../dapp/farm/position.js');
  const plain = String;
  const elements = new Map();
  const el = key => {
    if (!elements.has(key)) elements.set(key, { value: '', removeAttribute() {} });
    return elements.get(key);
  };
  const host = { querySelector: el, querySelectorAll: key => [el(key + '0'), el(key + '1')] };
  const assets = [assetA,assetB].map((assetId,i) => ({ assetId, underlying: assetId.slice(0,42), ticker: 'Coin' + i, tacitDecimals: 8 }));
  const notes = assets.map(row => ({ asset: row.assetId, value: 10n ** 10n }));
  let funded = false, sent = 0, builds = 0;
  const t = { cfg: { chainId: 1, pool: 'contract' }, assets, knownRegistrations: () => [], routePoolId: () => 'id',
    balance: async () => ({ notes }), lpAdd: args => {
      builds++;
      assert.equal(args.contributeA, 100000000n);
      assert.equal(args.contributeB, 250000000n);
      funded = true;
      return args.selfSettle({ pair });
    } };
  el('.tier').value = '30';
  await mountCreate(host, { getUx: () => t, current: () => true, busy: () => false, lock() {}, icons() {},
    covering, plain, contract: 'contract', esc: String, extraTokens: [], W: { account: 'gas' },
    openKey() {}, session: () => ({ unlocked: true, key: { pubHex: 'key' }, priv() {} }),
    read: () => funded ? { totalShares: 10n } : null, run: () => ({ wait() {} }),
    asset: id => ({ underlying: id.slice(0,42), decimals: 8, unitScale: 1n }),
    walletSettle: () => () => { sent++; } });
  el('.pick0').value = assets[0].underlying;
  el('.pick1').value = assets[1].underlying;
  el('.pick1').onchange();
  await new Promise(resolve => setTimeout(resolve, 300));
  el('.price').value = '2.5';
  el('.amount').value = '1';
  el('.amount').oninput();
  await el('.next').onclick();
  assert.equal(builds, 0);
  await el('.next').onclick();
  assert.equal(builds, 1);
  assert.equal(sent, 0);
  assert.equal(el('.existing').href, '#pool-id');
});
