#!/usr/bin/env node
// Deploy and use PraxisLocks (praxis/sol/) over a signet header relay (contracts/script/TestnetLightRelay.sol).
// Calls and claim data come from dapp/praxis/signet/gate.js, the same module the page uses.
//
//   deploy  --relay-artifact <forge json> --locks-artifact <forge json> [--anchor <height>] [--salt <32 bytes>] [--dry-run]
//           [--confirmations <blocks on the payment's, 1>] [--delay <Ethereum blocks the confirming header waits, 0>]
//           [--reserver 0x.. the one account that may reserve; a pool's locks are made by pool-deploy --new-locks]
//           [--relay 0x..] takes up a run that stopped after its relay was anchored at --anchor
//           with --salt the claims contract goes through CreateX CREATE3; a salt that starts with the signer's address and
//           a zero byte can be used by that signer alone. --dry-run checks the anchor and the address and sends nothing.
//   advance --gate 0x.. [--lookback n, 100]   bring the relay up to signet's tip (anyone may); through the locks contract when it has a
//           DELAY, so that the headers are noted and their wait starts
//   publish --gate 0x.. --output-key <32 bytes> --header <hex> --shares <hex> --uri <text>
//   reserve --gate 0x.. --output-key <32 bytes>
//   claim   --gate 0x.. --output-key <32 bytes> --txid <signet txid>
//   burn    --gate 0x.. --output-key <32 bytes> --redeem <32 bytes>
//   state   --gate 0x.. --output-key <32 bytes>
//
// The pool over the locks (praxis/sol/src/PraxisPool.sol):
//   pool-deploy  --pool-artifact <forge json> --factory <CanonicalAssetFactory> --gate 0x..
//                --makers 0x..,0x.. --gate-vkey <32 bytes> --words <9 numbers, comma-separated>
//                [--size <sats, 10000>] [--salt <32 bytes>] [--etch-first <the pool's token symbol>: a canonical
//                factory's token in a transaction of its own first, as a pool and that token pass the per-transaction gas cap]
//                --list-close <unix time> --horizon <unix time> --per-day <deposits>: the pool's dates and cap (horizon is at least
//                67 days after list-close: 7 days to deposit, 30 to redeem, 30 before the horizon)
//                --new-locks --relay 0x.. --locks-artifact <forge json> [--confirmations n] [--delay blocks]: first make
//                the pool its own locks contract, on which only the pool reserves (--gate is then not given)
//   pool-header  --pool 0x.. --seed <32 bytes>       the header every maker of that seed encrypts to, and its five inputs
//   pool-share   --pool 0x.. --seed <32 bytes> --point <33 bytes> --proof <64 bytes> --uri <text> [--output-key <32 bytes>]
//                (a maker, which is the account of --key: the proof must be that account's, `praxis share <maker>`;
//                the last maker's share lists the lock when it names the key)
//   pool-list    --pool 0x.. --seed <32 bytes> --output-key <32 bytes>  (anyone, once every maker shared)
//   pool-deposit --pool 0x.. --output-key <32 bytes> --txid <signet txid>  (anyone; mints to the account the payment's
//                OP_RETURN names: praxis-signet `fund --pool .. --account ..` makes such a payment; nothing is booked)
//   pool-redeem  --pool 0x.. --output-key <32 bytes> --redeem <32 bytes>  (burns what the lock minted, one lockful,
//                REDEEM_WAIT after its deposit)
//   pool-state   --pool 0x.. [--of 0x..] [--output-key <32 bytes>]
//
// Common: --rpc <url> --key <file> [--key-name <NAME>] [--esplora <url>] [--chain-id 11155111]
//   --hrp <tb|bc|bcrt, tb> the Bitcoin network's address prefix, for the history of a lock's output key.
//   The key file holds the 0x private key alone, or, with --key-name, is an env file with a NAME=0x... line.
//   --key-from-env <NAME> takes the key from that environment variable instead, for a scheduled run with no key on disk.
import { readFileSync } from 'node:fs';
import { secp, sha256, keccak_256, hmac, bytesToHex, hexToBytes, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import {
  SELECTOR, encodeCall, reverseHex, reserveData, burnData, advanceData, publishData, claimData, claimPlan, parseLock, esplora,
  sharedHeight, headerBatches, depositData, redeemData, relayView as relayViewOf,
  shareData, listSeedData, headerData, returnedBytes, witnessAddress, mintOf, BATCH_SIZE,
} from '../dapp/praxis/signet/gate.js';
import { taprootAddress, verifyShare } from './praxis-signet.mjs';
import { checkPoolDates, checkEtchSymbol, checkHrp, lowestStaleNote } from './praxis-pool-checks.mjs';

secp.etc.hmacSha256Sync = (key, ...m) => hmac(sha256, key, concatBytes(...m));

const argv = process.argv.slice(2);
const command = argv[0];
const arg = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  if (i >= 0) return argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error('missing --' + name);
};
const has = (name) => argv.includes('--' + name);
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
  // --key-from-env names an environment variable holding the key, so a scheduled run never writes one to disk
  const fromEnv = arg('key-from-env', '');
  let text = fromEnv ? (process.env[fromEnv] || '') : readFileSync(arg('key'), 'utf8');
  if (fromEnv && !text) throw new Error(`${fromEnv} is empty`);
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

const relayOf = async (gate) => '0x' + (await call(gate, '0x' + SELECTOR.relay)).slice(-40);
const relayView = (relay) => relayViewOf(call, relay);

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
  const initCode = locksCode + locksArgs(relay, arg('reserver', '0x' + '0'.repeat(40)));
  let gate = salted;
  if (salt) {
    await send('locks', CREATEX, encodeCall('9c36a286', [['bytes32', salt], ['bytes', initCode]]));
    if ((await codeAt(gate)) === '0x') throw new Error('no code at ' + gate);
  } else {
    gate = (await send('locks', '', initCode)).contractAddress;
  }
  console.log(JSON.stringify({ relay, gate, anchor, anchorHash }));
}

/** PraxisLocks' constructor words: relay, confirmations, delay, reserver */
function locksArgs(relay, reserver) {
  const word = (v) => BigInt(v).toString(16).padStart(64, '0');
  const confirmations = BigInt(arg('confirmations', '1')), delay = BigInt(arg('delay', '0'));
  if (confirmations < 1n) throw new Error('--confirmations is at least 1');
  return word(relay) + word(confirmations) + word(delay) + word(reserver);
}

/** a locks contract's depth and wait; one from before they were fixed at deploy has one confirmation and no wait */
async function depthOf(gate) {
  const read = (selector) => call(gate, '0x' + selector).then(BigInt, () => null);
  const [confirmations, delay] = await Promise.all([read(SELECTOR.confirmations), read(SELECTOR.delay)]);
  return confirmations === null ? { confirmations: 1, delay: 0n } : { confirmations: Number(confirmations), delay };
}

/** bring the relay far enough, then show the payment to `to` with the call data `data` makes */
async function show(label, to, data, gate) {
  const relay = await relayOf(gate);
  const { confirmations, delay } = await depthOf(gate);
  const plan = await claimPlan({ chain, relay: relayView(relay), txid: arg('txid'), outputKey: arg('output-key'), prefix: PREFIX, confirmations });
  if (plan.wait) { console.log(`the payment needs ${plan.wait} more block(s)`); process.exitCode = 2; return; }
  // with a wait, every header goes in ahead of the claim, noted: headers the claim brings along would not count yet
  const batches = delay ? [...plan.advances, plan.claim.newHeaders] : plan.advances;
  if (delay) plan.claim.newHeaders = '';
  for (const [i, headers] of batches.entries()) {
    if (!headers) continue;
    await send('headers', delay ? gate : relay, delay ? noteData('advance', headers, plan.advancesFrom + i * plan.batch) : advanceData(headers));
  }
  if (delay) {
    // the confirming header, the `confirmations`-th on the payment's, must have been noted `delay` blocks before
    const confirming = plan.claim.headers.replace(/^0x/, '').slice(160 * confirmations, 160 * (confirmations + 1));
    const hash = bytesToHex(sha256(sha256(hexToBytes(confirming))));
    let seen = BigInt(await call(gate, encodeCall(SELECTOR.seenAt, [['bytes32', hash]])));
    if (!seen) {
      await send('note', gate, noteData('note', plan.claim.headers, plan.claim.height));
      seen = BigInt(await call(gate, encodeCall(SELECTOR.seenAt, [['bytes32', hash]])));
    }
    const now = BigInt(await rpc('eth_blockNumber'));
    if (now < seen + delay) { console.log(`the payment's confirmations were noted at block ${seen}: send again after block ${seen + delay}`); process.exitCode = 2; return; }
  }
  await send(label, to, data(plan.claim));
}
// the locks contract notes headers by the height of the first: note(bytes,uint256), advance(bytes,uint256)
const noteData = (which, headers, height) => encodeCall(which === 'note' ? SELECTOR.note : SELECTOR.advance, [['bytes', headers], ['uint', height]]);
const claim = () => show('claim', arg('gate'), claimData, arg('gate'));

const lastAddress = (word) => '0x' + word.slice(-40);
const poolGate = async (pool) => lastAddress(await call(pool, '0x' + SELECTOR.poolLocks));
const poolToken = async (pool) => lastAddress(await call(pool, '0x' + SELECTOR.token));

/** the address CREATE gives `from` at `nonce`: keccak(rlp([from, nonce])) */
function createAddress(from, nonce) {
  const n = nonce === 0n ? '80' : nonce < 128n ? nonce.toString(16).padStart(2, '0') : (() => {
    const h = nonce.toString(16).padStart(nonce.toString(16).length + (nonce.toString(16).length % 2), '0');
    return (0x80 + h.length / 2).toString(16) + h;
  })();
  const body = '94' + from.slice(2).toLowerCase() + n;
  const list = (0xc0 + body.length / 2).toString(16) + body;
  return '0x' + bytesToHex(keccak_256(hexToBytes(list))).slice(-40);
}

async function poolDeploy() {
  const code = JSON.parse(readFileSync(arg('pool-artifact'), 'utf8')).bytecode.object;
  const size = BigInt(arg('size', '10000'));
  const word = (v) => BigInt(v).toString(16).padStart(64, '0');
  // the pool has the factory issue its token
  const factory = arg('factory');
  if ((await codeAt(factory)) === '0x') throw new Error('there is no factory at --factory on this chain');
  let initCode, makers, vkey, words;
  {
    makers = arg('makers').split(',').map((m) => m.trim().toLowerCase());
    if (!makers.length || makers.some((m) => !/^0x[0-9a-f]{40}$/.test(m)) || new Set(makers).size !== makers.length) {
      throw new Error('--makers is a comma-separated list of distinct addresses');
    }
    vkey = BigInt(arg('gate-vkey'));
    words = arg('words').split(',').map((w) => BigInt(w.trim()));
    if (words.length !== 9 || words.some((w) => w < 0n || w >= 1n << 64n)) throw new Error('--words is nine u64 numbers');
    // (factory, locks, size, makers offset, gateVkey, uint64[9], listClose, horizon, perDay) then the makers array;
    // the locks word is filled in below, once the locks contract's address is known
    const dates = [BigInt(arg('list-close')), BigInt(arg('horizon')), BigInt(arg('per-day'))];
    checkPoolDates({ listClose: dates[0], horizon: dates[1], perDay: dates[2], nowMs: Date.now() });
    initCode = code + word(factory) + 'LOCKS' + word(size) + word(32 * 17) + word(vkey) + words.map(word).join('')
      + dates.map(word).join('') + word(makers.length) + makers.map(word).join('');
  }
  // --new-locks: the pool's own locks contract, on which only the pool reserves, made first at the signer's next nonce
  const newLocks = has('new-locks');
  if (newLocks && (has('gate') || has('salt'))) throw new Error('--new-locks makes the locks contract: give neither --gate nor --salt');
  let gate = newLocks ? '' : arg('gate');
  const salt = arg('salt', '');
  // --etch-first <symbol>: the factory issues the pool's token in a transaction of its own, before the pool, which then
  // takes it up. A canonical factory's token and the pool do not fit one transaction under Sepolia's 16,777,216 gas cap.
  // The symbol must be the pool's own (PraxisPool's SYMBOL), or the pool etches another token after all.
  const etch = arg('etch-first', '');
  checkEtchSymbol(etch);
  const etchFor = async (at) => {
    if (!etch) return;
    // etchCanonical(address etcher, bytes32 salt, address minter, string symbol, uint8 decimals, bytes32 cid)
    await send('etch', factory, encodeCall('346e1d83', [['address', at], ['bytes32', '0'.repeat(64)], ['address', at], ['string', etch], ['uint', 18], ['bytes32', '0'.repeat(64)]]));
  };
  let pool;
  if (salt) {
    pool = await saltedAddress(account().address, salt);
    if ((await codeAt(pool)) !== '0x') throw new Error(`${pool} already holds code: that salt is spent here`);
    await etchFor(pool);
    await send('pool', CREATEX, encodeCall('9c36a286', [['bytes32', salt], ['bytes', initCode.replace('LOCKS', word(gate))]]));
  } else {
    // the pool is the signer's next contract after the locks contract and the etch: CREATE at nonce + 1 for each
    const nonce = BigInt(await rpc('eth_getTransactionCount', [account().address, 'pending'])) + (etch ? 1n : 0n) + (newLocks ? 1n : 0n);
    const expected = createAddress(account().address, nonce);
    if (newLocks) {
      const relay = arg('relay');
      if ((await codeAt(relay)) === '0x') throw new Error('there is no relay at --relay');
      const locksCode = JSON.parse(readFileSync(arg('locks-artifact'), 'utf8')).bytecode.object;
      gate = (await send('locks', '', locksCode + locksArgs(relay, expected))).contractAddress;
      console.log('locks', gate, 'for the pool at', expected);
    }
    await etchFor(expected);
    pool = (await send('pool', '', initCode.replace('LOCKS', word(gate)))).contractAddress;
    if (pool.toLowerCase() !== expected) throw new Error(`the pool landed at ${pool}, not ${expected}: its token is not the etched one`);
  }
  console.log('pool', pool);
  // a node can be a moment behind the receipt, and a load-balanced RPC can answer a call with an empty `0x` after
  // another node already showed the code (both 12-06 deploys failed here after landing)
  for (let i = 0; i < 5 && (await codeAt(pool)) === '0x'; i++) await new Promise((r) => setTimeout(r, 4000));
  for (let i = 0; i < 10 && (await call(pool, '0x' + SELECTOR.size)) === '0x'; i++) await new Promise((r) => setTimeout(r, 4000));
  const got = [await poolGate(pool), BigInt(await call(pool, '0x' + SELECTOR.size))];
  if (got[0] !== gate.toLowerCase() || got[1] !== size) throw new Error('the pool does not read back as asked: ' + got.join(' '));
  {
    const set = [];
    for (let i = 0; i < makers.length; i++) set.push(lastAddress(await call(pool, encodeCall(SELECTOR.makers, [['uint', i]]))));
    if (BigInt(await call(pool, '0x' + SELECTOR.makerCount)) !== BigInt(makers.length) || set.join() !== makers.join()
      || BigInt(await call(pool, '0x' + SELECTOR.gateVkey)) !== vkey) throw new Error('the pool does not read back its makers and gate as asked');
    console.log('makers', makers.join(' '));
  }
  const token = await poolToken(pool);
  if (lastAddress(await call(token, '0x' + SELECTOR.minter)) !== pool.toLowerCase() || BigInt(await call(token, '0x' + SELECTOR.decimals)) !== 18n) {
    throw new Error('the pool is not the minter of an 18 decimal token: ' + token);
  }
  console.log('token', token);
}

const lockOf = async (gate, key) => parseLock(await call(gate, encodeCall(SELECTOR.locks, [['bytes32', key]])));
const keyArg = () => arg('output-key').replace(/^0x/, '').toLowerCase();
// a lock is a taproot output: OP_1 PUSH32 <output key>
const PREFIX = '5120';
const history = async (key) => chain.address(witnessAddress(checkHrp(arg('hrp', 'tb')), 1, hexToBytes(key)));

const seedArg = () => {
  const s = arg('seed').replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('--seed is 32 bytes');
  return s;
};

async function poolHeader() {
  const header = returnedBytes(await call(arg('pool'), headerData(seedArg())));
  const inputs = header.slice(2 * 112).match(/.{64}/g).map((le) => BigInt('0x' + reverseHex(le)).toString());
  console.log('header', header);
  console.log(JSON.stringify({ public_inputs: inputs }));
}

async function poolShare() {
  const pool = arg('pool'), seed = seedArg();
  const point = arg('point').replace(/^0x/, '').toLowerCase(), proof = arg('proof').replace(/^0x/, '').toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(point) || !/^[0-9a-f]{128}$/.test(proof)) throw new Error('--point is 33 bytes, --proof 64');
  // the pool would refuse a proof over any other header: check it here before paying gas
  const header = returnedBytes(await call(pool, headerData(seed)));
  // the proof names its maker, and the pool takes the sender for it: this account
  const maker = hexToBytes(account().address.slice(2));
  if (!verifyShare(hexToBytes(header), { point: hexToBytes(point), proof: hexToBytes(proof), maker })) {
    throw new Error("the proof is not by the point over this pool's header for that seed and this account");
  }
  await send('share', pool, shareData({ seed, point, proof, uri: arg('uri'), outputKey: has('output-key') ? keyArg() : undefined }));
}

async function poolList() {
  const key = keyArg();
  // a lock that was ever paid may already be spoken for, or its key known
  const seen = await history(key);
  if (seen.chain_stats.funded_txo_count + seen.mempool_stats.funded_txo_count) throw new Error('that lock has been paid before: list only a new one');
  await send('list', arg('pool'), listSeedData(seedArg(), key));
}

async function poolDeposit() {
  const pool = arg('pool'), key = keyArg(), gate = await poolGate(pool);
  // checked before any header is paid for
  const word = async (selector, ...args) => BigInt(await call(pool, encodeCall(selector, args)));
  const seed = await call(pool, encodeCall(SELECTOR.seedOf, [['bytes32', key]]));
  if (BigInt(seed) === 0n || (await lockOf(gate, key)).reserver.toLowerCase() !== pool.toLowerCase()) throw new Error('this pool has not listed the lock');
  if (await word(SELECTOR.redeemKeyOf, ['bytes32', seed])) throw new Error('this lock was redeemed: its key is named and a payment now mints nothing');
  const size = BigInt(await call(pool, '0x' + SELECTOR.size));
  const tx = await chain.tx(arg('txid'));
  // a lock takes one payment, of exactly `size`: a second, or any other amount, mints nothing
  if (await word(SELECTOR.mintedOn, ['bytes32', key])) throw new Error('this lock already holds a payment: a second one mints nothing and its coin goes to the redeemer');
  if (!tx.vout.some((o) => o.scriptpubkey === PREFIX + key && BigInt(o.value) === size)) throw new Error(`that payment has no output of exactly ${size} sats to the lock`);
  // the pool mints to the account the payment's own OP_RETURN names, and to nobody if it names none or two
  const mint = mintOf(tx.vout);
  if (!mint) throw new Error('that payment has no OP_RETURN naming the account to mint to (one, tag PXMINT): it would mint nothing');
  console.log(`mints to ${mint.to}${mint.reference ? `, reference ${mint.reference}` : ''}`);
  await show('deposit', pool, depositData, gate);
}

async function poolRedeem() {
  const pool = arg('pool'), key = keyArg(), redeem = redeemKey();
  // the burn cannot be undone, and the record says only what the relay was once shown: ask Bitcoin
  const word = async (selector, ...args) => BigInt(await call(pool, encodeCall(selector, args)));
  const minted = await word(SELECTOR.mintedOn, ['bytes32', key]);
  if (!minted) throw new Error('nothing was deposited in this lock');
  // one payment per lock, so this is the lock's deposit
  const waitsUntil = (await word(SELECTOR.lastDepositAt, ['bytes32', key])) + BigInt(await call(pool, '0x' + SELECTOR.redeemWait));
  if (BigInt(Math.floor(Date.now() / 1000)) < waitsUntil) throw new Error(`this lock was deposited into lately: it can be redeemed after ${new Date(Number(waitsUntil) * 1000).toISOString()}`);
  const token = await poolToken(pool), me = account().address;
  if (BigInt(await call(token, encodeCall(SELECTOR.balanceOf, [['address', me]]))) < minted) throw new Error(`redeeming burns all that this lock minted, ${minted} units: ${me} holds less`);
  const seen = await history(key);
  if (!(seen.chain_stats.funded_txo_count)) throw new Error('signet shows no confirmed payment to this lock: pick another');
  if (seen.chain_stats.spent_txo_count + seen.mempool_stats.spent_txo_count) throw new Error('this lock has been spent from: pick another');
  await send('redeem', pool, redeemData(key, redeem));
}

async function poolState() {
  const pool = arg('pool'), token = await poolToken(pool);
  const read = async (to, data) => BigInt(await call(to, data)).toString();
  const of = arg('of', ''), outputKey = arg('output-key', '').replace(/^0x/, '');
  console.log(JSON.stringify({
    locks: await poolGate(pool),
    token,
    // size is in satoshis; the token's amounts are 1e10 to a satoshi
    size: await read(pool, '0x' + SELECTOR.size),
    totalSupply: await read(token, '0x' + SELECTOR.totalSupply),
    ...(of ? { balance: await read(token, encodeCall(SELECTOR.balanceOf, [['address', of]])) } : {}),
    ...(outputKey ? {
      mintedOn: await read(pool, encodeCall(SELECTOR.mintedOn, [['bytes32', outputKey]])),
      lastDepositAt: await read(pool, encodeCall(SELECTOR.lastDepositAt, [['bytes32', outputKey]])),
    } : {}),
  }, null, 1));
}

// a burn cannot be undone, and no contract checks the key: refuse one that is no x-only public key
function redeemKey() {
  const redeem = arg('redeem').replace(/^0x/, '');
  try { secp.ProjectivePoint.fromHex('02' + redeem).assertValidity(); } catch { throw new Error('--redeem is not an x-only public key'); }
  return redeem;
}

async function advance() {
  const gate = arg('gate');
  const relay = await relayOf(gate);
  const view = relayView(relay);
  const tip = await chain.tipHeight();
  const above = await sharedHeight({ chain, relay: view, from: Math.min(await view.tipHeight(), tip) });
  // a locks contract with a wait notes the headers as it extends the relay
  const { delay } = await depthOf(gate);
  for (const [i, headers] of (await headerBatches({ chain, above, to: tip })).entries()) {
    await send('headers', delay ? gate : relay, delay ? noteData('advance', headers, above + 1 + i * BATCH_SIZE) : advanceData(headers));
  }
  // The relay may have been moved back onto signet's chain by someone who did not note it (the shared relay's other
  // keepers advance it directly), and then nothing above is missing yet a fork's header is still noted at its height, with
  // its wait armed. Note signet's chain again from the lowest such height, so the fork's note is cleared.
  if (delay) await renoteStale(gate, view, tip);
  console.log(`relay at ${await view.tipHeight()}, signet at ${tip}`);
}

// `PraxisLocks.notedAt(uint256)`
const NOTED_AT = '25b8e7f1';
const MAX_NOTE = 300; // headers in one note: 45k gas each, within one transaction's 16.7M (EIP-7825)

async function renoteStale(gate, view, tip) {
  const top = Math.min(await view.tipHeight(), tip);
  // a note must end at the relay's chain within a few blocks of its tip, so the relay must be on signet's chain up to there
  if ((await view.tipHeight()) - top > 5) { console.log('the relay is past signet\'s tip: not re-noting'); return; }
  const lookback = Math.min(Number(arg('lookback', '100')), MAX_NOTE);
  const stale = await lowestStaleNote({
    notedAt: async (h) => call(gate, '0x' + NOTED_AT + h.toString(16).padStart(64, '0')),
    hashAt: async (h) => reverseHex(await chain.hashAt(h)),
    from: Math.max(1, top - lookback + 1),
    to: top,
  });
  if (stale === null) return;
  console.log(`a header noted at ${stale} is not on signet's chain: noting ${stale}..${top} again`);
  await send('note', gate, noteData('note', await chain.headers(stale, top), stale));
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
  burn: () => send('burn', arg('gate'), burnData(arg('output-key'), redeemKey())),
  'pool-deploy': poolDeploy,
  'pool-list': poolList,
  'pool-header': poolHeader,
  'pool-share': poolShare,
  'pool-deposit': poolDeposit,
  'pool-redeem': poolRedeem,
  'pool-state': poolState,
};
if (!commands[command]) { console.error('commands: ' + Object.keys(commands).join(' ')); process.exit(1); }
await commands[command]();
