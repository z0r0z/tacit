#!/usr/bin/env node
// The Bitcoin end of a one-share Praxis lock (z0r0z/tacit-praxis) on signet.
//
//   check <header file> <share file>           verify the share's signature and print the lock's address and output key
//   fund  <share file> <sats> [--send]         pay the lock
//         with --gate <PraxisLocks> --account <your address> [--rpc <url>]: it pays only a lock that account's
//         reservation holds in a finalized Sepolia block, with no claim moved on or burned. --no-claim skips the
//         contract, for a lock that is to carry no claim.
//   spend <share file> <key file> [--send]     spend the lock back with the opened key
//
// Common: --key <file holding the hex private key of the paying and receiving signet wallet>
// Nothing is broadcast without --send. The opened key is read from its file and never printed.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { secp, sha256, hexToBytes, bytesToHex, concatBytes, bech32 } from '../dapp/vendor/tacit-deps.min.js';
import { encodeCall, parseLock, SELECTOR } from '../dapp/praxis/signet/gate.js';

// BIP350: a witness v1 address takes the bech32m checksum, which the vendored encoder does not offer
function taprootAddress(hrp, xonly) {
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const words = [1, ...bech32.toWords(xonly)];
  const values = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31), ...words, 0, 0, 0, 0, 0, 0];
  let c = 1;
  for (const v of values) {
    const top = c >> 25;
    c = ((c & 0x1ffffff) << 5) ^ v;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >> i) & 1) c ^= g; });
  }
  c ^= 0x2bc830a3;
  const checksum = Array.from({ length: 6 }, (_, i) => (c >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...words, ...checksum].map((w) => alphabet[w]).join('');
}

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

export function readShare(path) {
  const [point, proof] = readFileSync(path, 'utf8').trim().split('\n');
  return { point: hexToBytes(point), proof: hexToBytes(proof) };
}
export const verifyShare = (header, { point, proof }) =>
  schnorrVerify(proof, sha256(concatBytes(new TextEncoder().encode('tacit-praxis/share/v1'), header, point)), point.slice(1));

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

// paying a lock whose claim someone else holds gives them the coins, so the contract is asked first
export async function assertMine({ rpc, gate, account, outputKey, fetchImpl = fetch }) {
  const res = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: gate, data: encodeCall(SELECTOR.locks, [['bytes32', outputKey]]) }, 'finalized'] }) });
  const j = await res.json();
  if (j.error || !/^0x[0-9a-f]{320}$/i.test(j.result || '')) throw new Error('could not read the lock from ' + gate);
  const lock = parseLock(j.result), me = account.toLowerCase();
  if (lock.reserver.toLowerCase() !== me) throw new Error('your reservation of this lock is not final: reserve it, wait, then pay');
  if (lock.burned) throw new Error('the claim of this lock was burned: pay nothing more to it');
  if (lock.claimed && lock.holder.toLowerCase() !== me) throw new Error('the claim of this lock is held by another account');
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
    if (gate && account) await assertMine({ rpc, gate, account, outputKey: lock.outputKey });
    else if (!rest.includes('--no-claim')) throw new Error('fund needs --gate and --account, or --no-claim');
    const utxos = (await prims.getUtxos(home)).sort((x, y) => y.value - x.value);
    const rate = await prims.getFeeRate();
    const picked = []; let total = 0, fee = 0;
    for (const u of utxos) { picked.push(u); total += u.value; fee = prims.feeFor(prims.estCommitVb(picked.length), rate); if (total >= sats + fee + 546) break; }
    if (total < sats + fee + 546) throw new Error(`not enough: ${total} sats`);
    const tx = { version: 2, locktime: 0,
      inputs: picked.map(u => ({ txid: u.txid, vout: u.vout, sequence: 0xfffffffd })),
      outputs: [{ value: sats, script: lock.script }, { value: total - sats - fee, script: homeScript }] };
    picked.forEach((u, i) => { tx.inputs[i].witness = prims.signP2wpkhInput(tx, i, u.value); });
    console.log(`fund ${lock.address} with ${sats} sats, fee ${fee}, change ${total - sats - fee} to ${home}`);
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
  } else throw new Error('check | fund | spend');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e.message); process.exit(1); });
