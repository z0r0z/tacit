#!/usr/bin/env node
// The Bitcoin end of a one-share Praxis lock (praxis/) on signet.
//
//   check <header file> <share file>           verify the share's signature (it names its maker) and print the lock's address and output key
//   fund  <share file> <sats> [--send]         pay the lock
//         with --gate <PraxisLocks> --account <your address> [--rpc <url>]: it pays only a lock that account's
//         reservation holds in a finalized Sepolia block, with no claim moved on or burned. --no-claim skips the
//         contract, for a lock that is to carry no claim.
//         with --pool <PraxisPool> --account <the Ethereum account to mint to> [--ref <32 bytes>] [--rpc <url>]: a deposit.
//         Nothing is booked: the payment carries an OP_RETURN naming --account (and --ref), which is what the pool mints
//         to. It pays only a listed lock nothing has been paid to, before the pool's listClose, with the pool's size or
//         more. Show the payment promptly (pool-deposit): every payment shown mints, and a lock is not redeemable
//         until REDEEM_WAIT after its last deposit.
//   spend <share file> <key file> [--send]     spend the lock back with the opened key
//   broadcast <hex file> [--send]               send a transaction made elsewhere (a PQSB spend)
//
// Common: --key <file holding the hex private key of the paying and receiving signet wallet>
// Nothing is broadcast without --send. The opened key is read from its file and never printed.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { secp, sha256, hexToBytes, bytesToHex, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { encodeCall, parseLock, reverseHex, esplora, taprootAddress, mintScript, SELECTOR } from '../dapp/praxis/signet/gate.js';

export { taprootAddress };

const API = 'https://mempool.space/signet/api';
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = secp.ProjectivePoint.BASE;
const int = b => BigInt('0x' + bytesToHex(b));
const b32 = n => hexToBytes((((n % N) + N) % N).toString(16).padStart(64, '0'));
const tagged = (tag, ...m) => { const t = sha256(new TextEncoder().encode(tag)); return sha256(concatBytes(t, t, ...m)); };

export function schnorrVerify(sig, msg, xonly) {
  const P = secp.ProjectivePoint.fromHex('02' + bytesToHex(xonly));
  const r = sig.slice(0, 32), s = int(sig.slice(32));
  if (s === 0n || s >= N) return false;
  const e = int(tagged('BIP0340/challenge', r, xonly, msg)) % N;
  const Rp = G.multiply(s).add(P.multiply(e).negate());
  if (Rp.equals(secp.ProjectivePoint.ZERO)) return false;
  const rb = Rp.toRawBytes(true);
  return rb[0] === 2 && bytesToHex(rb.slice(1)) === bytesToHex(r);
}

// a share file is three lines: the point (33 bytes), the proof of possession (64) and the maker's address (20), in hex
export function readShare(path) {
  const [point, proof, maker] = readFileSync(path, 'utf8').trim().split('\n');
  return { point: hexToBytes(point), proof: hexToBytes(proof), maker: maker ? hexToBytes(maker.replace(/^0x/, '')) : undefined };
}
// the proof signs sha256("tacit-praxis/share/v2" || header || maker || point): it is the maker's alone
export function verifyShare(header, { point, proof, maker }) {
  if (!maker || maker.length !== 20) throw new Error('a share needs its maker: 20 bytes');
  return schnorrVerify(proof, sha256(concatBytes(new TextEncoder().encode('tacit-praxis/share/v2'), header, maker, point)), point.slice(1));
}

// BIP-86 style: the lock's point is the internal key, no script tree
export function lockOutput(prims, point) {
  const { Q_xonly } = prims.tweakedOutputKey(point.slice(1), new Uint8Array(0));
  return { outputKey: bytesToHex(Q_xonly), script: prims.p2trScript(Q_xonly), address: taprootAddress('tb', Q_xonly) };
}
export function lockSpendKey(point, secret) {
  const d = int(secret);
  if (bytesToHex(G.multiply(d).toRawBytes(true)) !== bytesToHex(point)) throw new Error('the key does not match the lock point');
  const even = point[0] === 2 ? d : N - d;
  return b32(even + int(tagged('TapTweak', point.slice(1))));
}

const get = async p => { const r = await fetch(API + p); if (!r.ok) throw new Error(`${p}: http ${r.status}`); return r; };
export function wallet(priv) {
  return makeBtcWallet({
    priv, hrp: 'tb',
    fetchUtxos: async a => (await get(`/address/${a}/utxo`)).json(),
    broadcastTx: async hex => {
      const r = await fetch(API + '/tx', { method: 'POST', body: hex });
      const t = await r.text();
      if (!r.ok) throw new Error(t);
      return t;
    },
    fetchFeeRate: async () => (await (await get('/v1/fees/recommended')).json()).halfHourFee,
  });
}

const asker = (rpc, fetchImpl) => async (method, params) => {
  const res = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error || typeof j.result !== 'string') throw new Error(`${method} failed at ${rpc}`);
  return j.result;
};
const caller = (ask) => async (to, data, tag) => {
  const result = await ask('eth_call', [{ to, data }, tag]);
  if (!/^0x([0-9a-f]{64})+$/i.test(result)) throw new Error('could not read ' + to);
  return result;
};
const readLock = async (call, gate, outputKey, tag) => parseLock(await call(gate, encodeCall(SELECTOR.locks, [['bytes32', outputKey]]), tag));

// paying a lock whose claim someone else holds gives them the coins, so the contract is asked first
export async function assertMine({ rpc, gate, account, outputKey, fetchImpl = fetch }) {
  const call = caller(asker(rpc, fetchImpl)), me = account.toLowerCase();
  if ((await readLock(call, gate, outputKey, 'finalized')).reserver.toLowerCase() !== me) throw new Error('your reservation of this lock is not final: reserve it, wait, then pay');
  // a burn or a transfer counts as soon as it is mined
  const lock = await readLock(call, gate, outputKey, 'latest');
  if (lock.burned) throw new Error('the claim of this lock was burned: pay nothing more to it');
  if (lock.claimed && lock.holder.toLowerCase() !== me) throw new Error('the claim of this lock is held by another account');
}

/** the outputs of a payment: the lock, the OP_RETURN naming who the pool mints to (a pool deposit only), the change */
export const paymentOutputs = ({ lockScript, sats, memo, change, homeScript }) =>
  [{ value: sats, script: lockScript }, ...(memo ? [{ value: 0, script: memo }] : []), { value: change, script: homeScript }];

// Pay-first: nothing is booked. The payment itself names the account the pool mints to (an OP_RETURN), and every payment
// shown mints, so pay a lock nobody has paid, before the pool's `listClose`, and show the payment promptly.
export async function assertDeposit({ rpc, pool, account, outputKey, sats, chain, now = Date.now() / 1000, fetchImpl = fetch }) {
  const ask = asker(rpc, fetchImpl), call = caller(ask);
  const address = async (to, data, tag = 'latest') => '0x' + (await call(to, data, tag)).slice(-40);
  const number = async (to, data) => BigInt(await call(to, data, 'latest'));
  if (BigInt(await ask('eth_chainId', [])) !== 11155111n) throw new Error('that RPC is not Sepolia');
  if (!/^0x[0-9a-fA-F]{40}$/.test(account) || /^0x0{40}$/.test(account)) throw new Error('--account is the Ethereum account to mint to');
  const gate = await address(pool, '0x' + SELECTOR.poolLocks);
  const size = Number(await number(pool, '0x' + SELECTOR.size));
  if (!Number.isInteger(sats) || sats !== size) throw new Error(`a deposit to this pool is exactly ${size} sats: any other amount mints nothing`);
  if (BigInt(now) >= (await number(pool, '0x' + SELECTOR.listClose))) throw new Error('the pool took its last payments at listClose: a payment now cannot mint');
  const lock = await readLock(call, gate, outputKey, 'latest');
  if (lock.reserver.toLowerCase() !== pool.toLowerCase()) throw new Error('this pool has not listed the lock');
  const seed = await call(pool, encodeCall(SELECTOR.seedOf, [['bytes32', outputKey]]), 'latest');
  if ((await number(pool, encodeCall(SELECTOR.redeemKeyOf, [['bytes32', seed]]))) !== 0n) throw new Error('this lock was redeemed: its key is named, pay nothing more to it');
  if ((await number(pool, encodeCall(SELECTOR.mintedOn, [['bytes32', outputKey]]))) !== 0n) throw new Error('this lock has minted for a payment already: pay another');
  // the deposit's proof is checked against the relay, which has to be on signet's chain
  const relay = await address(gate, '0x' + SELECTOR.relay);
  const height = Number(await number(relay, '0x' + SELECTOR.tipHeight));
  const tip = (await call(relay, '0x' + SELECTOR.tip, 'latest')).slice(2);
  if (reverseHex(await chain.hashAt(height).catch(() => '00'.repeat(32))) !== tip) {
    throw new Error('could not match the Sepolia header relay to signet\'s chain: run advance, or wait');
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const send = rest.includes('--send');
  const k = rest.indexOf('--key');
  if (k < 0 || !rest[k + 1]) throw new Error('--key <file> is required');
  const key = hexToBytes(readFileSync(rest[k + 1], 'utf8').trim().replace(/^0x/, ''));
  const taken = new Set([k, k + 1]);
  const option = (name, fallback) => {
    const i = rest.indexOf(name);
    if (i < 0) return fallback;
    taken.add(i).add(i + 1);
    return rest[i + 1];
  };
  const gate = option('--gate'), account = option('--account'), rpc = option('--rpc', 'https://ethereum-sepolia-rpc.publicnode.com');
  const pool = option('--pool'), ref = option('--ref');
  const a = rest.filter((x, i) => x !== '--send' && x !== '--no-claim' && !taken.has(i));
  const { wallet: w, prims } = wallet(key);
  const home = w.address(), homeScript = prims.p2wpkhScript(w.pub);
  const finish = async tx => {
    const hex = bytesToHex(prims.serializeTx(tx));
    console.log('txid', prims.txid(tx), `(${hex.length / 2} bytes)`);
    if (send) { await prims.broadcast(hex); console.log('sent'); } else console.log('not sent (add --send)');
  };
  if (cmd === 'check') {
    const header = new Uint8Array(readFileSync(a[0])), share = readShare(a[1]);
    if (header.length !== 272) throw new Error('header must be 272 bytes');
    if (!verifyShare(header, share)) throw new Error('the share signature does NOT verify');
    const lock = lockOutput(prims, share.point);
    console.log('share signature verifies; lock address', lock.address, 'output key', lock.outputKey);
  } else if (cmd === 'fund') {
    const share = readShare(a[0]), sats = Number(a[1]);
    if (!Number.isInteger(sats) || sats < 1000 || sats > 20000) throw new Error('between 1000 and 20000 sats');
    const lock = lockOutput(prims, share.point);
    if (pool) {
      if (!account) throw new Error('--account <your address> is required with --pool');
      const chain = esplora(API);
      await assertDeposit({ rpc, pool, account, outputKey: lock.outputKey, sats, chain });
      // only the key's holder can have spent from the lock
      const seen = await chain.address(lock.address);
      if (seen.chain_stats.spent_txo_count + seen.mempool_stats.spent_txo_count) throw new Error('this lock has been spent from: its key is out');
      // a lock takes one payment: a second one mints nothing (`AlreadyPaid`) and its coin goes to whoever redeems the lock.
      // A payment still in the mempool counts. Pay a lock with no history.
      if (seen.chain_stats.funded_txo_count + seen.mempool_stats.funded_txo_count) throw new Error('this lock has been paid before: pay another');
    } else if (gate && account) await assertMine({ rpc, gate, account, outputKey: lock.outputKey });
    else if (!rest.includes('--no-claim')) throw new Error('fund needs --gate and --account, --pool and --account, or --no-claim');
    const utxos = (await prims.getUtxos(home)).sort((x, y) => y.value - x.value);
    const rate = await prims.getFeeRate();
    // a pool deposit carries the OP_RETURN that names who is minted to: a value (8), a length (1) and the script
    const memo = pool ? hexToBytes(mintScript(account, ref)) : null;
    const extra = memo ? 9 + memo.length : 0;
    const picked = []; let total = 0, fee = 0;
    for (const u of utxos) { picked.push(u); total += u.value; fee = prims.feeFor(prims.estCommitVb(picked.length) + extra, rate); if (total >= sats + fee + 546) break; }
    if (total < sats + fee + 546) throw new Error(`not enough: ${total} sats`);
    const tx = { version: 2, locktime: 0,
      inputs: picked.map(u => ({ txid: u.txid, vout: u.vout, sequence: 0xfffffffd })),
      outputs: paymentOutputs({ lockScript: lock.script, sats, memo, change: total - sats - fee, homeScript }) };
    picked.forEach((u, i) => { tx.inputs[i].witness = prims.signP2wpkhInput(tx, i, u.value); });
    console.log(`fund ${lock.address} with ${sats} sats${memo ? `, minting to ${account}` : ''}, fee ${fee}, change ${total - sats - fee} to ${home}`);
    await finish(tx);
  } else if (cmd === 'spend') {
    const share = readShare(a[0]);
    const priv = lockSpendKey(share.point, hexToBytes(readFileSync(a[1], 'utf8').trim()));
    const lock = lockOutput(prims, share.point);
    const utxos = await prims.getUtxos(lock.address);
    if (!utxos.length) throw new Error('the lock holds nothing');
    const u = utxos[0];
    const fee = prims.feeFor(111, await prims.getFeeRate());
    const tx = { version: 2, locktime: 0, inputs: [{ txid: u.txid, vout: u.vout, sequence: 0xfffffffd }],
      outputs: [{ value: u.value - fee, script: homeScript }] };
    tx.inputs[0].witness = prims.signTaprootKeypathInput(tx, 0, [{ value: u.value, script: lock.script }], priv);
    console.log(`spend ${u.value} sats from ${lock.address} back to ${home}, fee ${fee}`);
    await finish(tx);
  } else if (cmd === 'broadcast') {
    // a transaction made elsewhere (a PQSB spend from `qsb2 p2wsh spend`)
    const hex = readFileSync(a[0], 'utf8').trim();
    if (!/^[0-9a-f]+$/i.test(hex)) throw new Error('the file holds no transaction hex');
    if (send) { const txid = await prims.broadcast(hex); console.log('sent', txid || ''); } else console.log(`${hex.length / 2} bytes, not sent (add --send)`);
  } else throw new Error('check | fund | spend | broadcast');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e.message); process.exit(1); });
