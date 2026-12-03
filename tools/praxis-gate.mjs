#!/usr/bin/env node
// Deploy and use PraxisLocks (z0r0z/tacit-praxis, sol/) over a signet header relay (contracts/script/TestnetLightRelay.sol).
// Calls and claim data come from dapp/praxis/signet/gate.js, the same module the page uses.
//
//   deploy  --relay-artifact <forge json> --locks-artifact <forge json> [--anchor <height>]
//   publish --gate 0x.. --output-key <32 bytes> --header <hex> --shares <hex> --uri <text>
//   reserve --gate 0x.. --output-key <32 bytes>
//   claim   --gate 0x.. --output-key <32 bytes> --txid <signet txid>
//   burn    --gate 0x.. --output-key <32 bytes> --redeem <32 bytes>
//   state   --gate 0x.. --output-key <32 bytes>
//
// Common: --rpc <url> --key <file holding 0x private key> [--esplora <url>] [--chain-id 11155111]
import { readFileSync } from 'node:fs';
import { secp, sha256, keccak_256, hmac, bytesToHex, hexToBytes, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import {
  SELECTOR, encodeCall, reverseHex, reserveData, burnData, advanceData, publishData, claimData, claimPlan, parseLock, esplora,
} from '../dapp/praxis/signet/gate.js';

secp.etc.hmacSha256Sync = (key, ...m) => hmac(sha256, key, concatBytes(...m));

const argv = process.argv.slice(2);
const command = argv[0];
const arg = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  if (i >= 0) return argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error('missing --' + name);
};
const RPC = arg('rpc', 'https://ethereum-sepolia-rpc.publicnode.com');
const CHAIN_ID = BigInt(arg('chain-id', '11155111'));
const chain = esplora(arg('esplora', 'https://mempool.space/signet/api'));

async function rpc(method, params = []) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}${j.error.data ? ' ' + JSON.stringify(j.error.data) : ''}`);
  return j.result;
}
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);

let signer;
function account() {
  if (signer) return signer;
  const key = readFileSync(arg('key'), 'utf8').trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error('the key file does not hold a 32 byte hex key');
  const address = '0x' + bytesToHex(keccak_256(secp.getPublicKey(hexToBytes(key), false).slice(1)).slice(-20));
  return (signer = { key, address, sign: makeEvmTx({ secp, keccak256: keccak_256 }).signEip1559 });
}

/** send one transaction and wait for it; `to` empty creates a contract */
async function send(label, to, data) {
  const { key, address, sign } = account();
  const [nonce, price, tip, estimate] = await Promise.all([
    rpc('eth_getTransactionCount', [address, 'pending']),
    rpc('eth_gasPrice'),
    rpc('eth_maxPriorityFeePerGas').catch(() => '0x3b9aca00'),
    rpc('eth_estimateGas', [{ from: address, ...(to ? { to } : {}), data }]),
  ]);
  const tx = {
    chainId: CHAIN_ID, nonce: BigInt(nonce), maxPriorityFeePerGas: BigInt(tip), maxFeePerGas: BigInt(price) * 2n + BigInt(tip),
    gasLimit: (BigInt(estimate) * 13n) / 10n, to, value: 0n, data,
  };
  const signed = sign(tx, key);
  await rpc('eth_sendRawTransaction', [signed.raw]);
  for (let i = 0; i < 90; i++) {
    const receipt = await rpc('eth_getTransactionReceipt', [signed.txHash]);
    if (receipt) {
      if (receipt.status !== '0x1') throw new Error(`${label} reverted: ${signed.txHash}`);
      console.log(`${label}: ${signed.txHash} (gas ${BigInt(receipt.gasUsed)})`);
      return receipt;
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw new Error(`${label} not mined yet: ${signed.txHash}`);
}

const relayOf = async (gate) => '0x' + (await call(gate, '0x' + 'b59589d1')).slice(-40);
const relayView = (relay) => ({
  tipHeight: async () => Number(BigInt(await call(relay, '0x' + SELECTOR.tipHeight))),
  knows: async (hash) => BigInt(await call(relay, encodeCall(SELECTOR.blockHeight, [['bytes32', hash]]))) !== 0n,
});

async function deploy() {
  const bytecode = (path) => JSON.parse(readFileSync(path, 'utf8')).bytecode.object;
  const relayCode = bytecode(arg('relay-artifact'));
  const locksCode = bytecode(arg('locks-artifact'));
  let anchor = Number(arg('anchor', String((await chain.tipHeight()) - 3)));
  // the last block of an epoch cannot anchor: the first difficulty change would measure from the wrong time
  if (anchor % 2016 === 2015) anchor -= 1;
  const epochStart = anchor - (anchor % 2016);
  const [anchorHash, startHash] = await Promise.all([chain.hashAt(anchor), chain.hashAt(epochStart)]);
  const [anchorBlock, startBlock] = await Promise.all([chain.json('/block/' + anchorHash), chain.json('/block/' + startHash)]);
  const bits = BigInt(anchorBlock.bits);
  const target = (bits & 0x7fffffn) << (8n * ((bits >> 24n) - 3n));

  const relay = (await send('relay', '', relayCode)).contractAddress;
  await send('anchor', relay, encodeCall(SELECTOR.initTestnetGenesis, [
    ['uint', epochStart], ['uint', target], ['uint', startBlock.timestamp], ['bytes32', reverseHex(anchorHash)], ['uint', anchor], ['uint', 1],
  ]));
  const gate = (await send('locks', '', locksCode + relay.slice(2).padStart(64, '0'))).contractAddress;
  console.log(JSON.stringify({ relay, gate, anchor, anchorHash }));
}

async function claim() {
  const gate = arg('gate'), outputKey = arg('output-key'), txid = arg('txid');
  const relay = await relayOf(gate);
  const plan = await claimPlan({ chain, relay: relayView(relay), txid, outputKey });
  if (plan.wait) { console.log(`the payment needs ${plan.wait} more block(s)`); process.exitCode = 2; return; }
  for (const headers of plan.advances) await send('headers', relay, advanceData(headers));
  await send('claim', gate, claimData(plan.claim));
}

async function state() {
  const gate = arg('gate'), outputKey = arg('output-key').replace(/^0x/, '');
  const lock = parseLock(await call(gate, encodeCall(SELECTOR.locks, [['bytes32', outputKey]])));
  console.log(JSON.stringify(lock, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
}

const commands = {
  deploy,
  claim,
  state,
  publish: () => send('publish', arg('gate'), publishData({ outputKey: arg('output-key'), header: arg('header'), shares: arg('shares'), uri: arg('uri') })),
  reserve: () => send('reserve', arg('gate'), reserveData(arg('output-key'))),
  burn: () => send('burn', arg('gate'), burnData(arg('output-key'), arg('redeem'))),
};
if (!commands[command]) { console.error('commands: ' + Object.keys(commands).join(' ')); process.exit(1); }
await commands[command]();
