
const NETWORKS = new Set(['mainnet', 'signet']);

export function identityMessage({ netName }) {
  if (!NETWORKS.has(netName)) throw new Error(`identity message: unknown network ${netName}`);
  return [
    'Tacit identity',
    '',
    'Signing this creates your Tacit private key. Anyone who has this signature controls all of your Tacit funds.',
    '',
    'Sign it only in a Tacit app you trust. Every Tacit app asks for exactly this message.',
    '',
    `network: ${netName}`,
    'version: 1',
  ].join('\n');
}

// The message the v2 wallet's key comes from. It is its own text, never the one above: a signature of the Tacit identity message (which every Tacit app asks for,
// so that one is the habit of anyone who signs in) gives the earlier Tacit key and nothing of v2, and this one gives the v2 root and nothing of the earlier key.
export function v2IdentityMessage({ netName }) {
  if (!NETWORKS.has(netName)) throw new Error(`identity message: unknown network ${netName}`);
  return [
    'Tacit v2 wallet',
    '',
    'Signing this creates the key of your Tacit v2 wallet, which holds your v2 funds. Anyone who has this signature controls all of your v2 funds.',
    '',
    'Sign it only on the Tacit v2 wallet page of a Tacit app you trust, when you are opening your v2 wallet. It is not the Tacit sign-in message: a page that asks for that one has no use for this one.',
    '',
    `network: ${netName}`,
    'purpose: tacit-v2-wallet-seed',
    'version: 1',
  ].join('\n');
}
