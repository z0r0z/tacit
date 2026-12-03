// What a holder signs to earn TAC on tETH held on Bitcoin, the one text the page signs (dapp/tacit.js signBtcHoldClaim) and the points service checks
// (worker-relay/src/lib/points-btchold.js): the Ethereum address that earns, then each note's outpoint and opening (amount, blinding). The signature is a
// BIP-340 Schnorr signature over SHA-256 of this text, by the key that controls every note listed.
export const BTCHOLD_TAG = 'tacit-points:teth-btc:v1';
export const BTCHOLD_MAX_NOTES = 20;

const hex = (h) => String(h).toLowerCase().replace(/^0x/, '');

export function btcHoldText({ address, notes }) {
  return [BTCHOLD_TAG, String(address).toLowerCase(), ...notes.map((n) => `${hex(n.txid)}:${Number(n.vout)}:${BigInt(n.amount)}:${hex(n.blinding)}`)].join('\n');
}

// The same for tETH put in the Bitcoin tETH pool (dapp/tacit.js signBtcPoolClaim; worker-relay/src/lib/points-btcpool.js): the address that earns, then each add's
// txid, signed by the key that holds each add's share note.
export const BTCPOOL_TAG = 'tacit-points:teth-btc-pool:v1';
export const BTCPOOL_MAX = 20;
export function btcPoolText({ address, deposits }) {
  return [BTCPOOL_TAG, String(address).toLowerCase(), ...deposits.map(hex)].join('\n');
}
