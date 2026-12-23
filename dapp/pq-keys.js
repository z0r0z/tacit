// A key's post-quantum root, where this device keeps one (tacit-chain-root.js, sealed under the key), as the key set the Ethereum-pool wallets take
// (keys.pq; evm-pool-pq.js). Every page that opens those wallets puts it on through here, so they all read and write alike.
//   Reading with it only adds notes (memos and boxes only the root opens): a wallet with it keeps its state under a name of its own (pqTag), and the
//   state it had is left as it was.
//   Writing with it (new notes sealed with the root, its boxes given out, the address naming its key) only where the person turned post-quantum notes on:
//   words typed or made on the Pay page (kept with no passkey credential) or the switch there (PQ_WRITE). A root the passkey sign-in keeps for the Tacit
//   chain alone leaves how notes are written as it was, so no note becomes one that a device without the root cannot see.
import { secp, bytesToHex, hexToBytes } from './vendor/tacit-deps.min.js';

export const PQ_WRITE = (pub) => `tacit-pq-write-v1:${pub}`;
const KEYSETS = new Map();
const pubOf = (priv) => bytesToHex(secp.getPublicKey(typeof priv === 'string' ? hexToBytes(priv.replace(/^0x/, '')) : priv, true));

// → { …pqKeys(root), write } or null when this device keeps no root for the key. Never throws.
export async function pqFor(priv, store = globalThis.localStorage) {
  try {
    const { keptRoot } = await import('/tacit-chain-root.js'), kept = keptRoot(priv, store);
    if (!kept?.root) return null;
    const id = bytesToHex(kept.root);
    let set = KEYSETS.get(id);
    if (!set) { set = (await import('/evm-pool-pq.js')).pqKeys(kept.root); KEYSETS.set(id, set); if (KEYSETS.size > 8) KEYSETS.delete(KEYSETS.keys().next().value); }
    let on = false;
    try { on = store?.getItem(PQ_WRITE(pubOf(priv))) === '1'; } catch { on = false; }
    return { ...set, write: !kept.credentialId || on };
  } catch { return null; }
}
// `keys` (evmPoolKeys) with the root's key set put on, where there is one. → keys
export async function withPqKeys(keys, priv, store) {
  const pq = await pqFor(priv, store);
  if (pq) keys.pq = pq;
  return keys;
}
