#!/usr/bin/env node
// Deploy and use PraxisLocks (z0r0z/tacit-praxis, sol/) over a signet header relay (contracts/script/TestnetLightRelay.sol).
// Calls and claim data come from dapp/praxis/signet/gate.js, the same module the page uses.
//
//   deploy  --relay-artifact <forge json> --locks-artifact <forge json> [--anchor <height>] [--salt <32 bytes>] [--dry-run]
//           [--relay 0x..] takes up a run that stopped after its relay was anchored at --anchor
//           with --salt the claims contract goes through CreateX CREATE3; a salt that starts with the signer's address and
//           a zero byte can be used by that signer alone. --dry-run checks the anchor and the address and sends nothing.
//   advance --gate 0x..   bring the relay up to signet's tip (anyone may)
//   publish --gate 0x.. --output-key <32 bytes> --header <hex> --shares <hex> --uri <text>
//   reserve --gate 0x.. --output-key <32 bytes>
//   claim   --gate 0x.. --output-key <32 bytes> --txid <signet txid>
//   burn    --gate 0x.. --output-key <32 bytes> --redeem <32 bytes>
//   state   --gate 0x.. --output-key <32 bytes>
//
// Common: --rpc <url> --key <file> [--key-name <NAME>] [--esplora <url>] [--chain-id 11155111]
//   The key file holds the 0x private key alone, or, with --key-name, is an env file with a NAME=0x... line.
import { readFileSync } from 'node:fs';
import { secp, sha256, keccak_256, hmac, bytesToHex, hexToBytes, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import {
  SELECTOR, encodeCall, reverseHex, reserveData, burnData, advanceData, publishData, claimData, claimPlan, parseLock, esplora,
  sharedHeight, headerBatches,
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
  let text = readFileSync(arg('key'), 'utf8');
  const name = arg('key-name', '');
  if (name) text = text.match(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([0-9a-fA-Fx]+)`, 'm'))?.[1] || '';
  const key = text.trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error('no 32 byte hex key there');
  const address = '0x' + bytesToHex(keccak_256(secp.getPublicKey(hexToBytes(key), false).slice(1)).slice(-20));
  return (signer = { key, address, sign: makeEvmTx({ secp, keccak256: keccak_256 }).signEip1559 });
}

/** send one transaction and wait for it; `to` empty creates a contract */
async function send(label, to, data) {
  const { key, address, sign } = account();
  const [latest, nonce, price, tip, estimate] = await Promise.all([
    rpc('eth_getTransactionCount', [address, 'latest']),
    rpc('eth_getTransactionCount', [address, 'pending']),
    rpc('eth_gasPrice'),
    rpc('eth_maxPriorityFeePerGas').catch(() => '0x3b9aca00'),
    rpc('eth_estimateGas', [{ from: address, ...(to ? { to } : {}), data }]),
  ]);
  // a wallet that something else also sends from must be quiet
  if (BigInt(latest) !== BigInt(nonce)) throw new Error(`${label}: ${address} has a transaction pending, try again when it is mined`);
  // Sepolia nodes can suggest a tip of a few wei, which can leave a transaction pending for long
  const priority = BigInt(tip) > 10_000_000n ? BigInt(tip) : 10_000_000n;
  const tx = {
    chainId: CHAIN_ID, nonce: BigInt(nonce), maxPriorityFeePerGas: priority, maxFeePerGas: BigInt(price) * 2n + priority,
    // a margin on the estimate, within the most one transaction may use (EIP-7825)
    gasLimit: [(BigInt(estimate) * 13n) / 10n, 16_777_216n].reduce((a, b) => (a < b ? a : b)), to, value: 0n, data,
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

const CREATEX = '0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed';
const codeAt = (address) => rpc('eth_getCode', [address, 'latest']);

/** where CreateX CREATE3 puts a contract deployed by `from` with `salt`, which must be one only `from` can use */
async function saltedAddress(from, salt) {
  const x = salt.replace(/^0x/, '').toLowerCase();
  if (x.length !== 64 || '0x' + x.slice(0, 40) !== from || x.slice(40, 42) !== '00') {
    throw new Error('the salt must start with the signer\'s address and a zero byte');
  }
  const guarded = bytesToHex(keccak_256(hexToBytes(from.slice(2).padStart(64, '0') + x)));
  return '0x' + (await call(CREATEX, encodeCall('6cec2536', [['bytes32', guarded]]))).slice(-40);
}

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

  const salt = arg('salt', '');
  const salted = salt ? await saltedAddress(account().address, salt) : '';
  if (salted && (await codeAt(salted)) !== '0x') throw new Error(`${salted} already holds code: that salt is spent here`);
  console.log(`anchor ${anchor} ${anchorHash}, epoch from ${epochStart} at ${startBlock.timestamp}${salted ? `, claims at ${salted}` : ''}`);
  if (argv.includes('--dry-run')) return;

  let relay = arg('relay', '');
  if (relay) {
    // only a relay that is still on the checked anchor, or has moved on from it, is taken up
    if (!(await relayView(relay).knows(reverseHex(anchorHash)))) throw new Error(`${relay} does not hold the anchor ${anchor}`);
  } else {
    relay = (await send('relay', '', relayCode)).contractAddress;
    await send('anchor', relay, encodeCall(SELECTOR.initTestnetGenesis, [
      ['uint', epochStart], ['uint', target], ['uint', startBlock.timestamp], ['bytes32', reverseHex(anchorHash)], ['uint', anchor], ['uint', 1],
    ]));
  }
  const initCode = locksCode + relay.slice(2).padStart(64, '0');
  let gate = salted;
  if (salt) {
    await send('locks', CREATEX, encodeCall('9c36a286', [['bytes32', salt], ['bytes', initCode]]));
    if ((await codeAt(gate)) === '0x') throw new Error('no code at ' + gate);
  } else {
    gate = (await send('locks', '', initCode)).contractAddress;
  }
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

async function advance() {
  const relay = await relayOf(arg('gate'));
  const view = relayView(relay);
  const tip = await chain.tipHeight();
  const above = await sharedHeight({ chain, relay: view, from: Math.min(await view.tipHeight(), tip) });
  for (const headers of await headerBatches({ chain, above, to: tip })) await send('headers', relay, advanceData(headers));
  console.log(`relay at ${await view.tipHeight()}, signet at ${tip}`);
}

async function state() {
  const gate = arg('gate'), outputKey = arg('output-key').replace(/^0x/, '');
  const lock = parseLock(await call(gate, encodeCall(SELECTOR.locks, [['bytes32', outputKey]])));
  console.log(JSON.stringify(lock, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
}

const commands = {
  deploy,
  advance,
  claim,
  state,
  publish: () => send('publish', arg('gate'), publishData({ outputKey: arg('output-key'), header: arg('header'), shares: arg('shares'), uri: arg('uri') })),
  reserve: () => send('reserve', arg('gate'), reserveData(arg('output-key'))),
  burn: () => {
    const redeem = arg('redeem').replace(/^0x/, '');
    // a burn cannot be undone, and the contract does not check the key: refuse one that is no x-only public key
    try { secp.ProjectivePoint.fromHex('02' + redeem).assertValidity(); } catch { throw new Error('--redeem is not an x-only public key'); }
    return send('burn', arg('gate'), burnData(arg('output-key'), redeem));
  },
};
if (!commands[command]) { console.error('commands: ' + Object.keys(commands).join(' ')); process.exit(1); }
await commands[command]();
