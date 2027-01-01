// The provider's Ethereum account: one transaction at a time, each written down before it is sent, and sent again (at the same
// nonce, for more gas) while no block has it. A step is named by its key, so a restart or a second pass finds the send it already
// made and never makes it twice.
import { makeEvmTx } from '../../dapp/evm-tx.js';
import { gasAddress, broadcastRaw, TIP_WEI } from '../../dapp/pool-v2/escrow.js';
import { secp, keccak_256, bytesToHex } from '../../dapp/vendor/tacit-deps.min.js';

const REPLACE_AFTER_SECS = 90;
/** The tip a send starts with. One still waiting after REPLACE_AFTER_SECS goes again at TIP_WEI or more. */
export const FIRST_TIP_WEI = TIP_WEI / 10n;

export function makeEthAccount({ rpc, rpcs = [rpc], priv, chainId, store, maxFeeCapWei = 200_000_000_000n, now = () => Math.floor(Date.now() / 1000), log = () => {} }) {
  const address = gasAddress(priv);
  const { signEip1559 } = makeEvmTx({ secp, keccak256: keccak_256 });
  let chain = Promise.resolve();
  const turn = (f) => { const p = chain.then(f, f); chain = p.catch(() => {}); return p; };

  async function fees(prior) {
    const base = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).baseFeePerGas ?? 0);
    let tip = prior ? TIP_WEI : FIRST_TIP_WEI, maxFee = 2n * base + tip;
    if (prior) {
      const t = (BigInt(prior.tip) * 1125n) / 1000n + 1n, m = (BigInt(prior.maxFee) * 1125n) / 1000n + 1n;
      if (t > tip) tip = t;
      if (m > maxFee) maxFee = m;
    }
    if (maxFee > maxFeeCapWei) throw new Error(`gas is over the cap this provider pays (${maxFee} wei)`);
    return { tip, maxFee };
  }
  async function sign(rec, prior) {
    const { tip, maxFee } = await fees(prior);
    const signed = signEip1559({ chainId: BigInt(chainId), nonce: rec.nonce, maxPriorityFeePerGas: tip, maxFeePerGas: maxFee, gasLimit: BigInt(rec.gasLimit), to: rec.to, value: BigInt(rec.value), data: rec.data }, bytesToHex(priv));
    return { ...rec, tip: tip.toString(), maxFee: maxFee.toString(), raw: signed.raw, txHash: signed.txHash, hashes: [...(rec.hashes ?? []), signed.txHash], at: now() };
  }
  const receiptOf = async (rec) => {
    for (const h of [...rec.hashes].reverse()) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; }
    return null;
  };
  // the next nonce not spoken for by a send of ours that no block has yet
  async function nextNonce() {
    let n = Number(await rpc('eth_getTransactionCount', [address, 'pending']));
    for (const r of await store.list()) if (!r.mined && r.nonce >= n) n = r.nonce + 1;
    return n;
  }

  /**
   * Sends the step `key` once. Resolves { state: 'mined' | 'reverted' | 'pending', txHash, block? }. A call that reverts in
   * simulation is not sent (throws). `gas`: a limit, or null to take the node's estimate and a quarter.
   */
  const send = (key, { to, data = '0x', value = 0n, gas = null }) => turn(async () => {
    let rec = await store.get(key);
    if (!rec) {
      const call = { from: address, to, data, value: '0x' + BigInt(value).toString(16) };
      let gasLimit = gas;
      if (gasLimit == null) gasLimit = (BigInt(await rpc('eth_estimateGas', [call])) * 5n) / 4n;
      else await rpc('eth_call', [{ ...call, gas: '0x' + BigInt(gasLimit).toString(16) }, 'latest']);
      rec = await sign({ id: key, to, data, value: BigInt(value).toString(), gasLimit: BigInt(gasLimit).toString(), nonce: await nextNonce() });
      await store.put(rec);
      await broadcastRaw(rpcs, rec.raw);
      log({ level: 'info', msg: 'sent', step: key, tx: rec.txHash });
    }
    return follow(rec);
  });
  async function follow(rec) {
    const r = await receiptOf(rec);
    if (r) {
      if (!rec.mined) await store.put({ ...rec, mined: true });
      return { state: r.status === '0x1' ? 'mined' : 'reverted', txHash: r.transactionHash, block: BigInt(r.blockNumber) };
    }
    if (now() - rec.at >= REPLACE_AFTER_SECS) {
      try { rec = await sign(rec, rec); await store.put(rec); } catch (e) { log({ level: 'warn', msg: 'not replaced', step: rec.id, error: String(e.message || e) }); }
    }
    await broadcastRaw(rpcs, rec.raw).catch(() => {});
    return { state: 'pending', txHash: rec.txHash };
  }
  /** Follows a step already sent; null when it never was. */
  const check = (key) => turn(async () => { const rec = await store.get(key); return rec ? follow(rec) : null; });
  /** Forgets a step whose transaction reverted, so that it can be sent again. */
  const forget = (key) => turn(() => store.del(key));
  return { address, send, check, forget };
}
