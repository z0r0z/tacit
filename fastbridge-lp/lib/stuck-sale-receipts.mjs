import { createHash } from 'node:crypto';
import { TAC_BTC_ID } from '../../dapp/bridge-in.js';

const TAC = 100_000_000n;
const TXID = /^[0-9a-f]{64}$/;
const SCRIPT = /^(0014[0-9a-f]{40}|5120[0-9a-f]{64})$/;
const PUBKEY = /^0[23][0-9a-f]{64}$/;
const SIGNATURE = /^(?:[0-9a-f]{2}){8,72}83$/;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const positive = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const sats = (value) => Number.isSafeInteger(value) && value >= 546 && value <= 2_100_000_000_000_000;
const vout = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const hash = (hex) => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex');
const outpoint = (o) => `${o.txid}:${o.vout}`;

export function saleReceipt(sale) {
  if (sale?.asset_id !== TAC_BTC_ID || !matches(SIGNATURE, sale.seller_asset_spend_sig)) {
    throw new Error('expected a full TAC preauth sale with a SIGHASH_SINGLE|ANYONECANPAY signature');
  }
  const receipt = {
    txid: sale.asset_outpoint?.txid,
    vout: sale.asset_outpoint?.vout,
    amount: sale.asset_opening?.amount,
    priceSats: sale.min_price_sats,
    payoutScript: sale.seller_payout_script,
    sellerPub: sale.seller_pubkey,
    signatureHash: hash(sale.seller_asset_spend_sig),
  };
  validateReceipt(receipt);
  return receipt;
}

function validateReceipt(r) {
  if (!r || !matches(TXID, r.txid) || !vout(r.vout) || !positive(r.amount) || BigInt(r.amount) >= 2n ** 64n ||
      !sats(r.priceSats) || !matches(SCRIPT, r.payoutScript) || !matches(PUBKEY, r.sellerPub) || !matches(TXID, r.signatureHash)) {
    throw new Error('invalid sale receipt');
  }
}

function spender(o) {
  if (o?.spent === false) return null;
  if (o?.spent === true && matches(TXID, o.txid) && vout(o.vin)) return o;
  throw new Error('invalid outspend response');
}

// Read fresh on every sweep. A restart has no mutable balance to restore or replay.
export async function reconcileStuckSales({ config, receipts, read }) {
  if (!matches(TXID, config?.genesis) || !matches(SCRIPT, config?.payoutScript) || !matches(PUBKEY, config?.sellerPub) ||
      !positive(config?.floorSatsPerTac) || !Number.isInteger(config?.confirmations) || config.confirmations < 1 ||
      config.confirmations > 144 || !Array.isArray(receipts) || receipts.length > 256) {
    throw new Error('invalid reconciliation config or more than 256 sale receipts');
  }
  const seen = new Set();
  for (const r of receipts) {
    validateReceipt(r);
    const id = outpoint(r);
    if (seen.has(id)) throw new Error(`duplicate sale outpoint ${id}`);
    seen.add(id);
    if (r.payoutScript !== config.payoutScript || r.sellerPub !== config.sellerPub) {
      throw new Error(`sale ${id} does not match the configured seller and payout`);
    }
    if (BigInt(r.priceSats) * TAC < BigInt(config.floorSatsPerTac) * BigInt(r.amount)) {
      throw new Error(`sale ${id} is below the configured floor`);
    }
  }

  if (await read('/block-height/0') !== config.genesis) throw new Error('Bitcoin network mismatch');
  const tip = await read('/blocks/tip/hash');
  if (!matches(TXID, tip)) throw new Error('invalid Bitcoin tip');
  const { height } = await read(`/block/${tip}`);
  if (!Number.isSafeInteger(height) || height < 0) throw new Error('invalid Bitcoin tip height');

  const transactions = new Map();
  const blocks = new Map();
  async function lookup(cache, key, path) {
    if (!cache.has(key)) cache.set(key, await read(path));
    return cache.get(key);
  }
  let confirmedSats = 0n, unspentSats = 0n, settledTacBase = 0n;
  const lots = [];
  for (const r of receipts) {
    const lot = { source: outpoint(r), amount: r.amount, priceSats: r.priceSats, state: 'unspent-source' };
    lots.push(lot);
    const spend = spender(await read(`/tx/${r.txid}/outspend/${r.vout}`));
    if (!spend) continue;
    const tx = await lookup(transactions, spend.txid, `/tx/${spend.txid}`);
    const input = tx?.vin?.[spend.vin];
    if (tx?.txid !== spend.txid || input?.txid !== r.txid || input?.vout !== r.vout) {
      throw new Error(`outspend and transaction disagree for ${lot.source}`);
    }
    if (!Array.isArray(input.witness)) throw new Error(`missing witness for ${lot.source}`);
    const [sig, pub] = input.witness;
    const output = tx.vout?.[spend.vin];
    if (!matches(SIGNATURE, sig) || hash(sig) !== r.signatureHash || pub !== r.sellerPub) {
      lot.state = 'different-spend';
      continue;
    }
    if (!output || output.scriptpubkey !== r.payoutScript || output.value !== r.priceSats) {
      throw new Error(`signed payout does not match receipt for ${lot.source}`);
    }
    lot.payout = `${spend.txid}:${spend.vin}`;
    if (typeof tx.status?.confirmed !== 'boolean') throw new Error(`invalid confirmation response for ${lot.payout}`);
    lot.state = 'pending-confirmations';
    if (!tx.status.confirmed) continue;
    const blockHeight = tx.status.block_height;
    const blockHash = tx.status.block_hash;
    if (!Number.isSafeInteger(blockHeight) || blockHeight < 0 || blockHeight > height || !matches(TXID, blockHash) ||
        await lookup(blocks, blockHeight, `/block-height/${blockHeight}`) !== blockHash) {
      throw new Error(`payout ${lot.payout} is outside the current Bitcoin chain view`);
    }
    lot.confirmations = height - blockHeight + 1;
    if (lot.confirmations < config.confirmations) continue;
    confirmedSats += BigInt(output.value);
    settledTacBase += BigInt(r.amount);
    const payoutSpent = spender(await read(`/tx/${spend.txid}/outspend/${spend.vin}`));
    lot.state = payoutSpent ? 'proceeds-spent' : 'proceeds-unspent';
    if (payoutSpent) lot.payoutSpend = payoutSpent.txid;
    else unspentSats += BigInt(output.value);
  }

  if (await read('/blocks/tip/hash') !== tip) throw new Error('Bitcoin tip changed during reconciliation; retry');
  return {
    tip, settledTacBase: settledTacBase.toString(), confirmedSats: confirmedSats.toString(),
    unspentSats: unspentSats.toString(), lots,
  };
}
