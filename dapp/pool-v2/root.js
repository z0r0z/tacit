// The v2 root a sign-in gives pool v2. It is the root Starfish V2 takes (starfish-spec: prf-wallet.js keyOf, evm-wallet.js deriveV2Root,
// front/main.js v2Of and v2Resign), byte for byte, so one sign-in serves V2 and pool v2; pool v2's keys then come from it under labels of
// their own (keys.js), so the two wallets share no visible key.
//   passkey               the passkey's second PRF output (salt SHA-256("tacit-chain-root-v1")), given at the touch that signs in
//   eth                   HMAC-SHA256(key = the signature of v2IdentityMessage, "tacit-v2-identity-root"), asked when the v2 wallet is opened
//                         and kept in this tab's memory only (v2Resign)
//   passkey, local, key   (a sign-in that holds the Tacit v1 key) with no root in memory: the root this device keeps sealed under the v1 key
//                         (tacit-chain-root.js keptRoot). The passkey sign-in sealed exactly its second PRF output there, so it is the same
//                         root. Whoever holds the v1 key already controls that user's v1 funds, so it also opening their v2 notes changes
//                         nothing about who controls what, and the user has no new secret to back up.
//   btc, ext              (a Bitcoin wallet's key) none: the card says so.
// No root is ever saved by pool v2: the sealed copy is main's, kept for the chain lane and the PQ keys.
export const V1_KEY_MODES = Object.freeze(['passkey', 'local', 'key']);

/** key: the page's sign-in ({ mode, priv, v2Root? }); keptRoot: tacit-chain-root.js keptRoot. -> Uint8Array(32) or null. */
export function v2RootOf(key, keptRoot) {
  if (!key) return null;
  if (key.v2Root instanceof Uint8Array && key.v2Root.length === 32) return key.v2Root;
  if (!V1_KEY_MODES.includes(key.mode) || !key.priv || typeof keptRoot !== 'function') return null;
  const kept = keptRoot(key.priv)?.root;
  return kept instanceof Uint8Array && kept.length === 32 ? kept : null;
}
