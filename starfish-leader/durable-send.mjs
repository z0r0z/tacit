// Opt-in durability for Starfish settlement and landing. Other callers retain send() behavior.
import { send, addressOf } from '../tacit-leader/rpc.mjs';
import { hexOf } from './abi.mjs';
const pending = (j, message) => Object.assign(new Error(message), { transactionPending: true, hashes: j.attempts.map(a => a.hash) });
const journalError = e => Object.assign(new Error(`transaction journal: ${e.message}`), { transactionJournal: true });
function load(store) { try { return store.load(); } catch (e) { throw journalError(e); } }
function save(store, j) { try { store.save(j); } catch (e) { throw journalError(e); } }
function identity(j, chainId, from) {
  if (j.chainId !== String(BigInt(chainId)) || j.from.toLowerCase() !== from.toLowerCase()) throw journalError(new Error('chain or sender mismatch'));
}
// Called under the leader's transaction lock before ANY of its key's transaction paths.
// An unknown outcome blocks new nonces. Rebroadcast only identical signed bytes, never a fresh transaction.
export async function recoverTransaction({ rpc, store, chainId, from }) {
  const j = load(store);
  if (!j) return null;
  identity(j, chainId, from);
  // Recheck even saved receipts after restart; a receipt can disappear in a reorg.
  const hadReceipt = Boolean(j.receipt);
  let unread = false;
  for (const a of j.attempts) {
    let receipt;
    try { receipt = await rpc.call('eth_getTransactionReceipt', [a.hash]); } catch { unread = true; continue; }
    if (receipt) {
      if (!['0x0', '0x1'].includes(receipt.status) || receipt.transactionHash?.toLowerCase() !== a.hash.toLowerCase()) throw pending(j, 'invalid receipt; transaction remains unresolved');
      j.receipt = receipt; save(store, j); return j;
    }
  }
  if (hadReceipt) { delete j.receipt; save(store, j); }
  if (unread) throw pending(j, 'receipt unavailable; transaction remains unresolved');
  let used;
  try { used = BigInt(await rpc.call('eth_getTransactionCount', [from, 'latest'])); }
  catch { throw pending(j, 'nonce unavailable; transaction remains unresolved'); }
  // Even when another process used the nonce, absence of a receipt is not enough evidence to forget this record.
  if (used > BigInt(j.nonce)) throw pending(j, 'nonce consumed without a known receipt; reconcile transaction journal before continuing');
  save(store, j); // ensure durability again before a recovery broadcast, including after an earlier fsync failure
  try { await rpc.call('eth_sendRawTransaction', [j.attempts.at(-1).raw]); } catch { /* accepted-but-disconnected and already-known remain unresolved */ }
  throw pending(j, 'saved transaction rebroadcast; waiting for its receipt');
}
export async function sendDurable(rpc, priv, to, data, { store, intent, ...options }) {
  const from = addressOf(priv), chainId = options.chainId;
  let j = await recoverTransaction({ rpc, store, chainId, from });
  const same = j && j.intent === intent && j.to.toLowerCase() === to.toLowerCase() && j.data.toLowerCase() === hexOf(data).toLowerCase();
  if (same && j.receipt?.status === '0x1') return j.receipt;
  // A confirmed reverted transaction permits a new attempt. An unresolved one never reaches here.
  j = null;
  const beforeBroadcast = tx => {
    if (!j) j = { v: 1, chainId: tx.chainId, from: tx.from, to: tx.to, data: tx.data, nonce: tx.nonce, intent, attempts: [] };
    if (j.nonce !== tx.nonce) throw journalError(new Error('replacement changed nonce'));
    j.attempts.push({ raw: tx.raw, hash: tx.txHash }); save(store, j);
  };
  try {
    const receipt = await send(rpc, priv, to, data, { ...options, wait: true, beforeBroadcast });
    j.receipt = receipt; save(store, j); return receipt;
  } catch (e) {
    if (e.transactionJournal) throw e;
    if (!j) throw e; // signing/estimation failed before a journal existed
    // Preserve the record on send errors: RPC rejection can hide acceptance by another endpoint.
    const resolved = await recoverTransaction({ rpc, store, chainId, from });
    if (resolved?.receipt?.status === '0x1') return resolved.receipt;
    // A known reverted receipt is saved and permits retry on the next attempt. It is our own call's failure: the send error
    // (which may say the nonce was taken) must not reach callers that excuse a taken nonce from failure accounting.
    if (resolved?.receipt?.status === '0x0') throw new Error(`tx ${resolved.receipt.transactionHash} reverted`);
    throw e;
  }
}
