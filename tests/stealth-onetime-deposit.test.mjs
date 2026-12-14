// A one-time (ERC-5564) address depositing into the ETH pay pool itself (dapp/stealth-receive.js depositRoom, oneTimeSigner; the Move button of
// dapp/stealth-inbox.js through the front page's ctx.privateDeposit): how much it can put in after its gas, and the signer the wallet sends with.
//   node --test tests/stealth-onetime-deposit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { depositRoom, oneTimeSigner, DEPOSIT_GAS } from '../dapp/stealth-receive.js';
import { secp, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

const ROOT = new URL('../', import.meta.url);
const KEY = '0x' + '11'.repeat(32);
const ADDR = '0x' + bytesToHex(keccak_256(secp.getPublicKey(KEY.slice(2), false).slice(1)).slice(12));
const gwei = 10n ** 9n;
const node = ({ bal, base = gwei, chain = 1n, gas = 373_000n, sent = [] } = {}) => async (m, p) => {
  if (m === 'eth_getBalance') return '0x' + bal.toString(16);
  if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x' + base.toString(16) };
  if (m === 'eth_getTransactionCount') return '0x5';
  if (m === 'eth_chainId') return '0x' + chain.toString(16);
  if (m === 'eth_estimateGas') return '0x' + gas.toString(16);
  if (m === 'eth_sendRawTransaction') { sent.push(p[0]); return '0x' + 'ab'.repeat(32); }
  throw new Error(`unexpected ${m}`);
};

test('depositRoom keeps DEPOSIT_GAS at the base fee and a quarter plus the tip back, and rounds down to 10^12 wei', async () => {
  const bal = 34n * 10n ** 15n + 123_456_789n;
  const r = await depositRoom({ rpcCall: node({ bal }), address: ADDR });
  const fee = DEPOSIT_GAS * (gwei + gwei / 4n + 10n ** 8n);
  assert.equal(r.fee, fee);
  assert.equal(r.amount, (bal - fee) - ((bal - fee) % 10n ** 12n));
  assert.ok(r.amount + fee <= bal);
  const poor = await depositRoom({ rpcCall: node({ bal: fee - 1n }), address: ADDR });
  assert.equal(poor.amount, 0n, 'nothing when the fee takes it all');
});

test('oneTimeSigner signs for the chain asked, with gas above the estimate, and refuses what the balance cannot pay', async () => {
  const sent = [];
  const s = oneTimeSigner({ rpcCall: node({ bal: 10n ** 17n, sent }), hit: { stealthAddress: ADDR, stealthPrivateKey: KEY }, chainId: 1 });
  assert.equal(s.address.toLowerCase(), ADDR);
  const h = await s.send({ to: '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', data: '0x1234', value: 5n * 10n ** 16n });
  assert.equal(h, '0x' + 'ab'.repeat(32));
  assert.equal(sent.length, 1);
  assert.ok(sent[0].startsWith('0x02'), 'an EIP-1559 transaction');
  await assert.rejects(s.send({ to: ADDR.replace(/.$/, '0'), value: 10n ** 17n }), /too little ETH/);
  // a balance short of twice the base fee but over the base fee plus the tip still sends, at what it can pay
  const tight = [], gasL = 373_000n + 373_000n / 10n, v = 10n ** 16n;
  const t = oneTimeSigner({ rpcCall: node({ bal: v + gasL * (gwei + 10n ** 8n) + 1000n, sent: tight }), hit: { stealthAddress: ADDR, stealthPrivateKey: KEY }, chainId: 1 });
  await t.send({ to: ADDR.replace(/.$/, '0'), value: v });
  assert.equal(tight.length, 1);
  const short = oneTimeSigner({ rpcCall: node({ bal: v + gasL * gwei }), hit: { stealthAddress: ADDR, stealthPrivateKey: KEY }, chainId: 1 });
  await assert.rejects(short.send({ to: ADDR.replace(/.$/, '0'), value: v }), (e) => /too little ETH/.test(e.message) && e.poor === true, 'marked poor, so the inbox sizes it again');
  // what depositRoom keeps back covers the signer at the base fee and tip with the estimate a deposit gets (about 373,000)
  assert.ok(DEPOSIT_GAS >= gasL, 'the reserve covers the gas the signer asks for');
  const other = oneTimeSigner({ rpcCall: node({ bal: 10n ** 17n, chain: 8453n }), hit: { stealthAddress: ADDR, stealthPrivateKey: KEY }, chainId: 1 });
  await assert.rejects(other.send({ to: ADDR, value: 1n }), /another chain/);
  assert.throws(() => oneTimeSigner({ rpcCall: node({ bal: 1n }), hit: { stealthAddress: ADDR, stealthPrivateKey: KEY } }), /chain to sign for/);
});

test('the Move button deposits from the one-time address to this wallet (no keeper box, no minimum)', () => {
  const inbox = readFileSync(new URL('dapp/stealth-inbox.js', ROOT), 'utf8'), front = readFileSync(new URL('dapp/front/main.js', ROOT), 'utf8');
  assert.ok(/data-mineeth[^\n]*depositEth\(b\.dataset\.mineeth\)/.test(inbox), 'the button runs depositEth');
  assert.ok(/signer = SR\.oneTimeSigner\(\{ rpcCall: ctx\.rpc, hit,[\s\S]{0,900}ctx\.privateDeposit\(\{ signer, amount: room\.amount/.test(inbox), 'with the one-time address as the signer');
  assert.ok(!/privateBox|boxMin/.test(inbox + front), 'the deposit-address route and its minimum are gone');
  assert.ok(/privateDeposit: async \(\{ signer, amount, onStep \}\) =>[\s\S]{0,700}store: null, partial: true, signer,[\s\S]{0,400}W\.deposit\(\{ amount, onStep \}\)/.test(front), 'a wallet over the same keys, in memory, deposits it');
});
