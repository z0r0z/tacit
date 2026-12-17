// How a service that counts its callers by address counts an envelope that came through the private route (dapp/sealed-request.js, docs/EVM-POOL.md "Private route").
// A service behind a forwarder would see the forwarder's address for every person. A listed forwarder therefore sends a token for each caller (evm-pool-forwarder.js
// senderToken), and the service counts the envelope under an address made from that token. Shared by the relay API's gateway (server/sealed-api.mjs) and the Bitcoin
// pool relay's (btc-pool-relay-sealed.js).
import { randomBytes } from 'node:crypto';

export const TOKEN = /^[0-9a-f]{12}$/;
export const NOSTR_ROAD = '127.0.0.9';   // what evm-pool-keeper-nostr.js reports as the address of every envelope it carries

// The address a token stands for: in the first 64 bits, which is what a service counts an IPv6 caller by.
export const senderAddress = (token) => `fd00:${token.slice(0, 4)}:${token.slice(4, 8)}:${token.slice(8, 12)}::1`;
// The Nostr road carries no sender, so a read on it is counted under an address made for that request alone (reads stay unlinkable). A request that changes
// state (every carried method but GET) is counted under one of these few shared addresses instead, taken in turn: a service's per-sender limits then bind the road
// as a whole, at this many times one sender's allowance. Taking them in turn ties no request to another.
export const ROAD_WRITERS = ['000000000000', '000000000001', '000000000002', '000000000003'].map(senderAddress);

// → (method) → the address that request is counted under, for an envelope that came by the Nostr road.
export function makeRoadSender() {
  let writer = 0;
  return (method) => (method === 'GET' ? senderAddress(randomBytes(6).toString('hex')) : ROAD_WRITERS[writer++ % ROAD_WRITERS.length]);
}
