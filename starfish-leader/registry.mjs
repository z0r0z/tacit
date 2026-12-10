// The leader's registrar: sends the registrations wallets hand the node (POST /register) to the ERC-6538 registry, paid from the leader's key,
// and keeps the node's address book filled from what the registry holds under the v2 scheme.
//
// A registration is `registerKeysOnBehalf(registrant, SCHEME, signature, hash)`, signed by the registrant (a tacit1 key's Ethereum address),
// with the whole v2 address after the call's arguments as extra calldata, which the registry ignores: the registry keeps the 32-byte hash (a
// short address's bytes) and the transaction carries the address. Anyone reads it back as the last 1,254 bytes of the transaction's calldata
// and checks it against the hash in its StealthMetaAddressSet log; the node's book (GET /address/SHORT) is the quick way.
//
//   REGISTRY            the ERC-6538 registry (default the canonical 0x6538…6538); with no code there the registrar is off. REGISTER=0 turns it off
//   REGISTER_PER_HOUR   registrations sent in an hour at most (default 30); the rest wait in the node
//   REGISTER_MAX_GWEI   none is sent while the base fee is above this (default 5)
//   `allowed()` (the leader's): none is sent while it says no (the leader paused, or below its minimum balance): a registration costs the leader gas
//   whoever posts it.
//   Each is simulated (estimated) before it is sent: one the registry would refuse (a bad signature, a used nonce) is given up on with its reason
//   and costs nothing.

import { keccak_256, sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { bytesOf, hexOf, calldataOf, decode, errorName } from './abi.mjs';
import { readLogs } from './reads.mjs';

export const REGISTRY = '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538';
/// keccak256("tacit-v2-address-registry")
export const SCHEME = '0xd595edc167df8217bed6d40e5b5e537217f0289fe7bfb442659d61d6e0658c72';
export const ADDRESS_LEN = 1254;
const te = new TextEncoder();
const T_SET = hexOf(keccak_256(te.encode('StealthMetaAddressSet(address,uint256,bytes)')));
const FINGERPRINT_DOMAIN = te.encode('tacit-v2-address-id');

/// The calldata a registration is sent with: the registry call, then the whole address.
export const registrationCalldata = ({ registrant, signature, hash, address }) =>
  concatBytes(calldataOf('registerKeysOnBehalf(address,uint256,bytes,bytes)', ['address', 'uint256', 'bytes', 'bytes'], [registrant, BigInt(SCHEME), bytesOf(signature), bytesOf(hash)]), bytesOf(address));

/// The whole address a registering transaction carries, if its last 1,254 bytes hash to `hash`; else null.
export function addressFromCalldata(input, hash) {
  const b = bytesOf(input);
  if (b.length < ADDRESS_LEN + 4) return null;
  const a = b.subarray(b.length - ADDRESS_LEN);
  return hexOf(sha256(concatBytes(FINGERPRINT_DOMAIN, a))) === hexOf(bytesOf(hash)) ? hexOf(a) : null;
}

export function makeRegistrar({ rpc, node, send, log, said, fromBlock, allowed = async () => true, env = process.env }) {
  const registry = (env.REGISTRY || REGISTRY).toLowerCase();
  const perHour = Number(env.REGISTER_PER_HOUR ?? 30), maxFee = BigInt(Math.round(Number(env.REGISTER_MAX_GWEI ?? 5) * 1e9));
  const logSpan = { n: 4000, good: 0 };
  const sent = [];                    // when each registration of the last hour was sent
  let on = env.REGISTER !== '0' ? null : false, scanned = fromBlock - 1, busy = false;

  async function start() {
    if (on !== null) return on;
    on = (await rpc.call('eth_getCode', [registry, 'latest'])).length > 2;
    log({ registrar: on ? registry : null, ...(on ? { perHour } : {}) });
    return on;
  }

  // the registrations waiting in the node, sent while the hour's allowance and the base fee allow
  async function sendWaiting() {
    const { registrations } = await node('GET', '/registrations');
    if (!registrations.length) return;
    if (!(await allowed())) return;
    const now = Date.now();
    while (sent.length && now - sent[0] > 3_600_000) sent.shift();
    const block = await rpc.call('eth_getBlockByNumber', ['latest', false]);
    if (BigInt(block.baseFeePerGas || 0) > maxFee) return;
    const done = [];
    for (const r of registrations) {
      if (sent.length >= perHour) break;
      try {
        const { hash } = await send(registry, registrationCalldata(r));
        sent.push(Date.now());
        done.push({ id: r.id, tx: hash });
      } catch (e) {
        // a refusal the registry gave (the estimate reverted) is final; anything else (an endpoint down) is tried again next time
        if (e?.rpc?.data !== undefined || /revert/i.test(String(e?.message))) done.push({ id: r.id, error: (errorName(e?.rpc?.data) || '') + ' ' + said(e) });
        else { log({ registrationNotSent: said(e) }); break; }
      }
    }
    if (done.length) { await node('POST', '/registrations', { done }); log({ registrations: done.map((d) => d.tx ? { sent: d.tx } : { refused: d.error }) }); }
  }

  // every address the registry holds under the scheme since the chain was deployed, into the node's book (which keeps each once)
  async function scan() {
    const head = Number(BigInt(await rpc.call('eth_blockNumber')));
    let kept = 0;
    for (let a = scanned + 1; a <= head; a += 4000) {
      const to = Math.min(a + 3999, head);
      // (an endpoint that refuses a range or an answer's size is asked for fewer blocks)
      const found = await readLogs((m, p) => rpc.call(m, p), { address: registry, topics: [T_SET, null, SCHEME] }, a, to, { span: logSpan, log });
      for (const lg of found) {
        const [entry] = decode(['bytes'], bytesOf(lg.data));
        const e = bytesOf(entry);
        let address = e.length === ADDRESS_LEN ? hexOf(e) : null;
        if (e.length === 32) address = addressFromCalldata((await rpc.call('eth_getTransactionByHash', [lg.transactionHash]))?.input || '0x', e);
        if (address) { await node('POST', '/address', { address }).then(() => kept++, () => {}); }
      }
      scanned = to;
    }
    if (kept) log({ addressesFromRegistry: kept });
  }

  return {
    async tick() {
      if (busy || !(await start())) return;
      busy = true;
      try { await sendWaiting(); await scan(); } catch (e) { log({ registrarError: said(e) }); } finally { busy = false; }
    },
  };
}
