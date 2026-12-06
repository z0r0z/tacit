// Finishing a deposit of a provider's own TAC (or ETH) that is in the pool but whose SETTLE did not go through: the deposit was made and mined, then the relay did not answer
// the settle in time ("settle timed out ... which it may have taken all the same"). The pool holds such a deposit as pending: it is cleared only by a proof that consumes it,
// which is this key's own wrap op, so the deposit is safe and recoverable by whoever holds the key. What is here asks for that settle again and NEVER sends a deposit, so
// nothing is spent twice. The daemon's refill (lib/refill.mjs) uses it to settle a deposit it kept, and tools/fastbridge-lp-settle.mjs is the same by hand.
//
// `ux` is the pool wallet module (dapp/confidential-pool-ux.js); `settle({ sent })` asks for the settle (lib/shield-core.mjs settleDeposit with the module and the key bound).

export const DEPOSIT_STATUS = '0x7da9874f';                    // depositStatus(bytes32): 0 none, 1 pending, 2 consumed (contracts/src/ConfidentialPool.sol)
export const STATUS_NAME = { 0: 'not a deposit of the pool', 1: 'pending', 2: 'settled already' };
export const WRAP_SIGNATURE = 'Wrap(bytes32,bytes32,uint256)';

// What the pool says of a deposit now: 0 none, 1 pending, 2 consumed (settled); null when it could not be read (callers then go on as if it were not settled).
export async function depositCode(ux, depositId) {
  try { return Number(BigInt(await ux.rpc('eth_call', [{ to: ux.cfg.pool, data: DEPOSIT_STATUS + String(depositId).slice(2) }, 'latest']))); } catch { return null; }
}

// the topic of the pool's Wrap event, from the keccak the caller has
export const wrapTopic = (keccak256) => '0x' + Buffer.from(keccak256(Buffer.from(WRAP_SIGNATURE))).toString('hex');

// The pool's own Wrap event in a receipt: the deposit id, the asset id and the amount (token units).
export function wrapIn(receipt, { pool, topic }) {
  const lc = (v) => String(v || '').toLowerCase();
  const log = (receipt.logs || []).find((l) => lc(l.address) === lc(pool) && lc((l.topics || [])[0]) === lc(topic) && (l.topics || []).length === 3);
  if (!log) throw new Error('that transaction has no Wrap event of the pool: it is not a deposit into it');
  return { depositId: lc(log.topics[1]), assetId: lc(log.topics[2]), amountWei: BigInt(log.data) };
}

// The wrap index that makes the recorded deposit: the key's own notes are derived from (key, asset, index), so the id of the deposit they make is known without any network.
export function findIndex({ build, depositId, from = 0, max = 200 }) {
  for (let i = from; i < from + max; i++) {
    let w = null;
    try { w = build(i); } catch { continue; }
    if (w && String(w.depositId).toLowerCase() === String(depositId).toLowerCase()) return { index: i, built: w };
  }
  return null;
}

// Checks that `tx` is a deposit this key made which the pool holds pending, and (with `send`) asks for its settle. Nothing here sends a deposit.
//   -> { did: 'settled-already' | 'checked' | 'settled', ticker, depositId, amountWei, index?, result? }, or throws in words
export async function run({ ux, key, tx, topic, index = null, max = 200, send = false, settle, say = () => {} }) {
  const acct = ux.account(key);
  const [receipt, sentTx] = [await ux.rpc('eth_getTransactionReceipt', [tx]), await ux.rpc('eth_getTransactionByHash', [tx])];
  if (!receipt || !sentTx) throw new Error('that transaction is not on the chain (or not mined yet)');
  if (receipt.status !== '0x1') throw new Error('that transaction reverted: it deposited nothing');
  if (String(sentTx.from).toLowerCase() !== acct.address.toLowerCase()) throw new Error(`that deposit was sent from ${sentTx.from}, and this key is ${acct.address}: a settle is only made by the key that made the deposit`);
  const { depositId, assetId, amountWei } = wrapIn(receipt, { pool: ux.cfg.pool, topic });
  const ticker = Object.keys(ux.assetByTicker).find((t) => String(ux.assetByTicker[t].assetId).toLowerCase() === assetId);
  if (!ticker) throw new Error(`this build of the pool module does not know the asset ${assetId.slice(0, 12)}…`);
  const code = Number(BigInt(await ux.rpc('eth_call', [{ to: ux.cfg.pool, data: DEPOSIT_STATUS + depositId.slice(2) }, 'latest'])));
  say(`deposit ${depositId.slice(0, 14)}… of ${ticker}: the pool says ${STATUS_NAME[code] ?? code}`);
  if (code === 2) return { did: 'settled-already', ticker, depositId, amountWei };
  if (code !== 1) throw new Error('the pool has no pending deposit with that id: nothing to settle');
  const found = index != null
    ? (() => { const w = ux.buildWrap({ walletPriv: key, amountWei, ticker, index: Number(index) }); return String(w.depositId).toLowerCase() === depositId ? { index: Number(index), built: w } : null; })()
    : findIndex({ build: (i) => ux.buildWrap({ walletPriv: key, amountWei, ticker, index: i }), depositId, max });
  if (!found) throw new Error(index != null ? `index ${index} of this key does not make that deposit` : `none of the first ${max} indexes of this key makes that deposit: is this the key that sent it?`);
  say(`it is this key's wrap number ${found.index}`);
  if (!send) return { did: 'checked', ticker, depositId, amountWei, index: found.index };
  const result = await settle({ sent: { ...found.built, txHash: tx } });
  return { did: 'settled', ticker, depositId, amountWei, index: found.index, result };
}
